# Linklease — Release v1.1 Architecture & Implementation Plan

> **Status:** Draft for approval (implementation not started)
> **Baseline:** Linklease v1.0 (Phases 1–4 complete on `main`, commit `e86430c`)
> **Target Scale & Infra:** Same Hetzner CX33 (4 vCPU / 8 GB RAM / 80 GB NVMe) + Cloudflare Free/SaaS + R2 + PostgreSQL 16 + dual Redis (`queue` / `cache`)
> **Design System:** Airbnb design principles (`#FFFFFF` canvas, `#F7F7F7` subtle surfaces, `#222222` ink, 1px `#EBEBEB` hairlines, Plus Jakarta Sans, pill controls, warm terracotta `#E05A47` accent)
> **Engineering Guardrails:** Zero hardcoding (`src/config/env.ts`, `src/config/design-tokens.ts`, `data/*.json`), expand/contract migrations only, public bio `< 10 KB` JS / `< 30 KB` HTML, and focused high-signal test suites per phase.

---

## 1. Executive Summary & v1.0 → v1.1 Delta

Linklease v1.0 delivered the core foundation: clean-room auth + TOTP 2FA, multi-profile workspaces, 6 block types, 6 link layouts, 6 theme presets, plain-HTML edge-cached rendering, Cloudflare Tag Purge batching, SSRF-safe importer + private prospect previews + claim matrix + coupons, Dodo Payments billing (USD/INR + UPI Autopay), Lite mode continuity, outbox reminders, `/_e` analytics beacon + partitioned storage, and DPDP/GDPR compliance.

**Release v1.1** closes the feature gap to full creator-tier parity with Liinks across **4 structured, independently verifiable phases** (~4 weeks total):

| Category | v1.0 Baseline | v1.1 Target |
| :--- | :--- | :--- |
| **Content Block Types** | 6 (`LINK`, `SOCIALS`, `TEXT`, `DIVIDER`, `MEDIA`, `FOLDER`) | **18** (+`FORM`, `COUNTDOWN`, `FILE_DOWNLOAD`, `ANNOUNCE`, `FAQ`, `TESTIMONIALS`, `TIMELINE`, `RESUME`, `CALENDAR`, `QUOTE`, `MARQUEE`, `INSTAGRAM`) |
| **Link & Card Layouts** | 6 (`button`, `button_caption`, `thumbnail_basic`, `thumbnail_highlight`, `grid_2`, `grid_3`) | **16** (+10 layouts: caption variants, full-bleed image button, horizontal carousel, announcement banner/card/popup, compact/callout/minimal cards) |
| **Media Embeds** | 3 (YouTube, Spotify, Vimeo) | **9** (+Apple Music, SoundCloud, Twitch, TikTok, Bandcamp, Audiomack — all allow-listed iframe origins) |
| **Social Platforms** | 18 | **45+** (+payment handles, podcast/newsletter/shop platforms, optional top/bottom row placement) |
| **Header Layouts** | 2 (`classic`, `banner`) | **4** (+`business` compact row with vCard action, `headshot` full-bleed hero with soft scrim & optional content sheet) |
| **Background Modes** | 3 (`solid`, `gradient`, `image`) | **6** (+`split`, `animated` shaders with reduced-motion fallback, desktop background override + image scrim control) |
| **Button Styles** | 3 (`flat`, `outline`, `shadow`) | **6** (+`concave`, `convex`, `frosted_glass`, optional solid neo-brutalist offset shadow & subtle hover/pulse effects) |
| **Theme Presets** | 6 | **10** (4 new original presets in `data/theme-presets.json`) |
| **Page Structure & Recovery** | Single stack, immediate delete | **Multi-Tab Navigation** (direct tab URLs on Pro), **30-day Block Trash & Restore**, **vCard (`.vcf`) download** |
| **Scheduling & Access Gates** | Manual `isHidden` toggle | **Publish/Unpublish scheduling** (BullMQ delayed purge jobs) + **Password, Age, Confirmation & Email/Lead Gates** |
| **Domains, QR & Shortlinks** | Platform slug only | **Pro Custom Domains** (Cloudflare for SaaS), **Dynamic & Static QR Studio**, **Branded Shortlinks** (Web Risk scanned) |
| **Growth & Integrations** | Manual prospects + single URL import | **Bulk CSV Prospect Seeder**, **Admin Claim-Reversal UI**, **Instagram Business API Auto-Sync** (R2 thumbnail mirroring) |

---

## 2. Architectural Invariants & Pitfall Mitigations (Locked Before Coding)

### 2.1 Public Page Performance Budget (`< 10 KB` JS, `< 30 KB` HTML)
Public bio pages MUST remain plain HTML served from `src/lib/renderer/serve-bio.ts` with zero React hydration:
- **Zero-JS blocks by default:** `FAQ` (`<details>/<summary>`), `MARQUEE` (CSS `@keyframes`), `CAROUSEL` (`scroll-snap-type: x mandatory`), `TIMELINE`, `RESUME`, `CALENDAR`, `QUOTE`, `TESTIMONIALS`, `ANNOUNCE_BANNER`/`CARD`, and `mesh_gradient` / `aurora_wave` / `grain_noise` animated backgrounds run on pure CSS + SVG with `@media (prefers-reduced-motion: reduce)` static fallbacks.
- **Conditional micro-scripts only:** `renderPublicBioHtml` appends small vanilla helpers *only* when the page actually contains the feature:
  - Base share + `/_e` beacon + consent-gated pixels: `~2.5 KB` (existing v1.0)
  - Countdown ticker (`[data-ll-countdown]`): `~0.7 KB`
  - Tab switcher / Popup announcer (`[data-ll-tabs]`, `[data-ll-popup]`): `~0.6 KB`
  - Form submit + Gate unlock modal (`[data-ll-form]`, `[data-ll-gate]`): `~1.6 KB`
  - Total worst-case uncompressed JS stays **< 5.5 KB** (~2.2 KB gzipped), well under the 10 KB cap.

### 2.2 Security Contract for Gated Content & File Downloads
- **Zero secret leakage in cached HTML:** When a block has `gateConfig.type !== "none"`, `serve-bio.ts` **strips `url`, `fileUploadId`, and download links** before rendering HTML. The edge-cached page contains only `data-ll-gate-block="<blockId>"`, lock type, and prompt copy.
- **Unlock endpoint (`POST /api/public/unlock`):** Runs uncached (`Cache-Control: private, no-store`), enforces Redis sliding-window rate limits per IP+block, verifies scrypt password hashes (`node:crypto`), minimum age / DOB check, 1-click confirmation, or lead form capture (recording into `form_submissions`), and returns either `{ destinationUrl }` or a 60-second signed R2 download URL (`Content-Disposition: attachment`).
- **Private file storage:** `FILE_DOWNLOAD` uploads go to a private R2 key prefix (`files/<workspaceId>/<uploadId>/<safeName>`) up to `UPLOAD_FILE_MAX_BYTES` (default 8 MB, configurable in `env.ts`) with an allow-listed MIME/extension table in `data/download-file-types.json` (PDF, ZIP, PNG, JPG, WebP, MP3, EPUB, DOCX, CSV — no executables/HTML/SVG to prevent stored XSS).

### 2.3 Zero-IO `proxy.ts` + Custom Domain Routing
- `src/proxy.ts` remains **100% synchronous with zero DB/Redis calls**:
  - When `requestHost` is neither `APP_HOST`, `PUBLIC_HOST`, nor localhost/loopback (and path is not `/_next`, `/api`, `/_e`, `/icon.svg`), `proxy.ts` rewrites the request to internal route `/custom-host` passing `x-ll-custom-host` and `x-ll-custom-path` headers.
  - `src/app/custom-host/route.ts` looks up the normalized hostname in `redis-cache` (`cd:<host>`, 60s positive TTL, 30s negative TTL) falling back to `custom_domains` in PostgreSQL:
    - `targetType === "PROFILE"`: serves `/` (bio), `/<tabSlug>` (Pro direct tab), or `/vcf` (vCard) with shared **`Cache-Tag: p-<profileId>, s-<slug>, d-<domainId>`** so one purge invalidates both `linklease.co/<slug>` and `creator.com`.
    - `targetType === "SHORTLINK"`: delegates `/<code>` to `handleShortLinkRedirect(domainId, code)` with Web Risk verdict check and Redis click analytics enqueue.
- **Cloudflare for SaaS:** Uses Cloudflare Custom Hostnames API (`POST/GET/DELETE /zones/:zoneId/custom_hostnames`). Free tier includes 100 custom hostnames. Rejects IPs, reserved/platform hosts, wildcards, and duplicate claims across workspaces.

### 2.4 Lite Mode Degradation Matrix for All v1.1 Features
Consistent with v1.0 Plan §5.2 (**nothing deleted, instant restoration on reactivation**):

| v1.1 Feature | Behavior in `LITE` Mode |
| :--- | :--- |
| New 12 block types, tabs, trash, vCard | Hidden on public page; preserved intact in DB; Studio read-only except selecting up to 5 Lite links. |
| Scheduling & Content Gates | Paused (gated/scheduled blocks hidden in Lite; delayed jobs skipped if workspace is Lite). |
| Custom Domain (`PROFILE`) | Returns `302 Temporary Redirect` (`Cache-Control: public, s-maxage=300`, `Cache-Tag: p-<id>, d-<id>`) to `PUBLIC_URL/<slug>` so visitors reach the creator's live Lite page without broken TLS while white-label hosting pauses until reactivation. |
| Existing Shortlinks & Dynamic QR Codes | **Continue redirecting** so printed flyers/business cards never break; creating/editing/analytics breakdown locked in Studio until reactivation. |
| Form Submissions & CSV Export | New public form submissions paused (form block hidden); creator can still export previously captured leads via Account Data Export. |
| Instagram Auto-Sync | Scheduled sync paused in Lite mode; existing synced items preserved and restored on reactivation. |

### 2.5 Third-Party Token Encryption at Rest
- Add `src/lib/trust/encryption.ts` implementing **AES-256-GCM** with key versioning (`v1:<iv>:<tag>:<ciphertext>`) keyed by `TOKEN_ENCRYPTION_KEY` (32-byte hex/base64 validated in `src/config/env.ts`) for storing Meta/Instagram long-lived OAuth tokens and any future OAuth secrets.

### 2.6 Dependency Footprint
- Only **1 new runtime dependency** across all 4 phases of v1.1: `qrcode` (+ `@types/qrcode` devDep) for Studio QR matrix generation & PNG rendering.
- All other capabilities (AES-256-GCM, scrypt gate hashing, RFC 6350 vCard builder, RFC 4180 CSV parser/sanitizer, Cloudflare for SaaS client, Meta Instagram Graph client) use Node.js built-ins and existing packages.

---

## 3. Data Model Additions (Expand/Contract Migrations)

Every phase introduces a single additive Drizzle migration (`0003`–`0006`). Existing v1.0 tables remain backward-compatible.

### Migration `0003_v1_1_blocks_tabs_trash` (Phase 1)
- **Alter `block_type` enum:** add `FORM`, `COUNTDOWN`, `FILE_DOWNLOAD`, `ANNOUNCE`, `FAQ`, `TESTIMONIALS`, `TIMELINE`, `RESUME`, `CALENDAR`, `QUOTE`, `MARQUEE`, `INSTAGRAM`.
- **New table `profile_tabs`:**
  - `id` (uuid PK), `profile_id` (FK → `profiles.id` cascade), `slug` (`citext`), `label` (text), `order_key` (text), `is_default` (boolean), `is_visible` (boolean), `created_at`, `updated_at`.
  - Unique index: `(profile_id, slug)`.
- **Alter `blocks`:**
  - `tab_id` (uuid nullable FK → `profile_tabs.id` `onDelete: "set null"`; `NULL` = default tab for zero-downtime compatibility with v1.0 blocks).
  - `file_upload_id` (uuid nullable FK → `uploads.id` `onDelete: "set null"`).
  - `deleted_at` (timestamptz nullable) + index `(profile_id, deleted_at)` for 30-day trash recovery.
- **Alter `profiles`:**
  - `vcard_config` (`jsonb`, default `{}` — enabled flag, full name, org, title, email, phone, website, location, note).
- **New table `form_submissions`:**
  - `id` (uuid PK), `profile_id` (FK → `profiles.id` cascade), `block_id` (FK → `blocks.id` cascade), `workspace_id` (FK → `workspaces.id` cascade), `email` (`citext` nullable), `answers` (`jsonb`), `source_type` (enum `FORM | LEAD_GATE`), `submitter_ip_hash` (text), `created_at` (timestamptz).
  - Indexes: `(block_id, created_at DESC)`, `(workspace_id, created_at DESC)`.

### Migration `0004_v1_1_scheduling_gates` (Phase 2)
- **Alter `blocks`:**
  - `publish_at` (timestamptz nullable), `unpublish_at` (timestamptz nullable).
  - `gate_config` (`jsonb` nullable — `{ v: 1, type: "password" | "age" | "confirmation" | "lead", passwordHash?, hint?, minAge?, confirmLabel?, leadPrompt?, requireName? }`).
  - Partial index on `(publish_at, unpublish_at)` where non-null for schedule auditing.

### Migration `0005_v1_1_domains_qr_shortlinks` (Phase 3)
- **New enums:** `custom_domain_target_enum` (`PROFILE | SHORTLINK`), `custom_domain_status_enum` (`PENDING_DNS | PENDING_SSL | ACTIVE | FAILED`), `qr_target_type_enum` (`PROFILE | BLOCK | SHORTLINK | CUSTOM_URL`).
- **New table `custom_domains`:**
  - `id` (uuid PK), `workspace_id` (FK cascade), `profile_id` (uuid nullable FK `set null`), `hostname` (`citext` unique), `target_type`, `status`, `ssl_status` (text), `cf_hostname_id` (text nullable), `txt_name` (text nullable), `txt_value` (text nullable), `cname_target` (text), `last_checked_at`, `verified_at`, `last_error`, `created_at`, `updated_at`.
- **New table `short_links`:**
  - `id` (uuid PK), `workspace_id` (FK cascade), `profile_id` (uuid nullable FK `set null`), `domain_id` (uuid nullable FK → `custom_domains.id` `set null`), `code` (`citext`), `title` (text), `destination_url` (text), `is_active` (boolean default true), `click_count` (integer default 0), `last_verdict` (`link_verdict`), `created_at`, `updated_at`.
  - Unique partial indexes: unique `(domain_id, code)` when `domain_id IS NOT NULL`, and unique `(code)` when `domain_id IS NULL`.
- **New table `qr_codes`:**
  - `id` (uuid PK), `workspace_id` (FK cascade), `profile_id` (uuid nullable FK `set null`), `short_link_id` (uuid nullable FK `set null`), `name` (text), `is_dynamic` (boolean default true), `short_code` (`citext` unique nullable), `target_type`, `destination_url` (text), `design` (`jsonb` — moduleShape, eyeFrameShape, eyePupilShape, fgColor, fgGradientEnd, bgColor, logoUploadId, frameStyle, frameLabel), `scan_count` (integer default 0), `created_at`, `updated_at`.
- **Alter `analytics_event_type` enum:** add `SHORTLINK_CLICK`, `QR_SCAN`.

### Migration `0006_v1_1_bulk_ops_instagram` (Phase 4)
- **Alter `prospect_status` enum:** add `REVERSED`.
- **New table `prospect_import_batches`:**
  - `id` (uuid PK), `created_by_admin_id` (FK → `users.id` restrict), `batch_tag` (text), `grant_plan` (`plan_tier`), `grant_days` (integer), `total_rows` (integer), `created_count` (integer), `skipped_count` (integer), `failed_count` (integer), `status` (`QUEUED | PROCESSING | COMPLETED | FAILED`), `rows_report` (`jsonb` — per-row slug/source/status/error/previewUrl/claimUrl), `created_at`, `completed_at`.
- **New table `instagram_connections`:**
  - `id` (uuid PK), `workspace_id` (FK cascade), `profile_id` (FK cascade unique), `ig_user_id` (text), `ig_username` (text), `access_token_enc` (text — AES-256-GCM v1 envelope), `token_expires_at` (timestamptz), `auto_sync_enabled` (boolean default true), `sync_block_id` (uuid nullable FK → `blocks.id` `set null`), `last_synced_at` (timestamptz nullable), `last_error` (text nullable), `created_at`, `updated_at`.

---

## 4. Zero-Hardcoding Registry (New Config Files & Env Vars)

### Data Config Files (`data/*.json`, loaded via static ES imports for standalone Docker)
1. `data/embed-providers.json` — expand from 3 to 9 allow-listed iframe providers (`youtube`, `spotify`, `vimeo`, `apple_music`, `soundcloud`, `twitch`, `tiktok`, `bandcamp`, `audiomack`).
2. `data/social-platforms.json` — expand from 18 to 45+ platforms & payment handles.
3. `data/theme-presets.json` — expand from 6 to 10 curated original presets (covering `business`/`headshot` headers, `split`/`animated` backgrounds, and tactile button styles).
4. `data/block-catalog.json` — single source of truth for all 18 block types (label, category, default layout, description, Lite support flag, Pro-only flag if any) + all 16 link layouts.
5. `data/download-file-types.json` — allow-listed MIME types, file extensions, and labels for `FILE_DOWNLOAD` blocks.
6. `data/shader-presets.json` — safe token definitions for animated backgrounds (`mesh_gradient`, `grain_gradient`, `aurora_wave`) and tactile style metadata.
7. `data/qr-styles.json` — supported module shapes, eye shapes, frame styles, and minimum WCAG contrast ratio (`3.0`) for scannability verification.
8. `data/reserved-slugs.json` — add new v1.1 route prefixes (`q`, `s`, `custom-host`).

### New Zod-Validated Env Vars (`src/config/env.ts` + `.env.example` + CI)
- **Phase 1:** `BLOCK_TRASH_RETENTION_DAYS` (30), `BLOCK_TRASH_CLEANUP_INTERVAL_SECONDS` (86400), `UPLOAD_FILE_MAX_BYTES` (8388608), `UPLOAD_FILE_PRESIGN_GET_TTL_SECONDS` (60), `RATE_LIMIT_FORM_MAX` (10), `RATE_LIMIT_FORM_WINDOW_SECONDS` (300), `MAX_TABS_PER_PROFILE` (6).
- **Phase 2:** `RATE_LIMIT_GATE_MAX` (10), `RATE_LIMIT_GATE_WINDOW_SECONDS` (300), `GATE_MAX_PASSWORD_LENGTH` (128).
- **Phase 3:** `CF_SAAS_FALLBACK_ORIGIN` (optional host, e.g. `origin.linklease.co`), `DOMAIN_CACHE_TTL_SECONDS` (60), `DOMAIN_NEGATIVE_CACHE_TTL_SECONDS` (30), `DOMAIN_VERIFY_POLL_INTERVAL_SECONDS` (120), `MAX_CUSTOM_DOMAINS_PRO` (5), `MAX_SHORTLINKS_PER_WORKSPACE` (500), `SHORTLINK_CODE_MIN_LENGTH` (3), `SHORTLINK_CODE_MAX_LENGTH` (32), `QR_MIN_CONTRAST_RATIO` (3.0).
- **Phase 4:** `TOKEN_ENCRYPTION_KEY` (optional 64-hex AES-256 key; required when Instagram connect is invoked), `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_BASE_URL` (required URL), `META_OAUTH_AUTHORIZE_URL` (required URL), `INSTAGRAM_SYNC_INTERVAL_SECONDS` (21600 = 6h), `INSTAGRAM_TOKEN_REFRESH_INTERVAL_SECONDS` (86400), `INSTAGRAM_TOKEN_REFRESH_THRESHOLD_DAYS` (14), `INSTAGRAM_MAX_IMPORT_POSTS` (12), `BULK_PROSPECT_MAX_ROWS` (100).

---

## 5. Detailed 4-Phase Implementation Roadmap

### v1.1 Phase 1 — Expanded Blocks, Layouts, Theme Engine, Tabs, Trash & vCard (~1.5 weeks)
**Goal:** Deliver the complete visual & content creation toolkit (17 core block types, 16 layouts, 4 headers, 6 backgrounds incl. animated, 6 tactile button styles, 10 presets, multi-tab nav, 30-day trash, vCard, Forms + CSV export, and File Downloads).

**Deliverables:**
1. **Migration `0003` + Schemas:**
   - Extend `src/lib/schemas/bio.ts`: `themeSchemaV1` (backward-compatible defaults for `headerLayout`, `backgroundMode`, `animatedPreset`, `splitSecondaryColor`, `imageScrimOpacity`, `desktopBackgroundColor`, `enableSheet`, `buttonStyle`, `attentionEffect`, `socialIconsPosition`), `vcardConfigSchema`, and Zod schemas for all 11 new core block types (`FORM`, `COUNTDOWN`, `FILE_DOWNLOAD`, `ANNOUNCE`, `FAQ`, `TESTIMONIALS`, `TIMELINE`, `RESUME`, `CALENDAR`, `QUOTE`, `MARQUEE`) + 10 new layouts.
   - Update all existing `blocks` queries across routers & renderers to filter `isNull(blocks.deletedAt)` cleanly!
2. **Backend & Public Endpoints:**
   - `tabRouter` (`tab.list`, `tab.create`, `tab.update`, `tab.reorder`, `tab.delete` — Lite-guarded, Pro direct-tab URLs).
   - `formRouter` (`form.listSubmissions`, `form.exportCsv` with CSV formula-injection escaping, `form.deleteSubmission`).
   - `blockRouter` upgrades: soft-delete (`block.delete` sets `deletedAt`), `block.listTrash`, `block.restore`, `block.purgeDeleted`, plus `upload.requestFilePresignedUrl` for `FILE_DOWNLOAD` private files.
   - Public routes:
     - `POST /api/public/forms/[blockId]/submit` (honeypot, Redis rate limit, optional Turnstile, Zod validation against block schema, optional creator alert email).
     - `GET /api/public/files/[blockId]` (verifies block is public, ungated, not suspended, workspace FULL -> redirects to 60s signed R2 `Content-Disposition: attachment` URL).
     - `GET /bio/[slug]/vcf` (and `proxy.ts` rewrite `/<slug>/vcf` -> `/bio/[slug]/vcf`) returning RFC 6350 `.vcf` (`text/vcard; charset=utf-8`, `Cache-Tag: p-<profileId>`).
     - Pro direct tab route `/<slug>/<tabSlug>` rewritten cleanly in `proxy.ts` -> `/bio/[slug]?tab=<tabSlug>` (cached under same `Cache-Tag: p-<profileId>`!).
   - Worker job: daily `block-trash-cleanup` purging `blocks` past `BLOCK_TRASH_RETENTION_DAYS`.
3. **Public Renderer (`html.ts`, `view-model.ts`) & Airbnb Studio UI:**
   - Render all 17 core block types, 16 layouts, 4 headers, 6 backgrounds (including reduced-motion-safe animated shaders), 6 tactile button styles, and multi-tab bar in both plain HTML (`< 5.5 KB` total inline JS) and Studio `ProfileRenderer`.
   - Studio upgrades: categorized Airbnb Block Picker modal (driven by `data/block-catalog.json`), Tab Manager bar, Trash drawer with 1-click Restore, Form Submissions inbox + CSV download, vCard editor in Settings, and upgraded Appearance panel (4 headers, 6 backgrounds, 6 tactile button styles, 10 presets).
4. **Required Phase 1 Tests (`tests/v1_1-phase1-blocks-tabs-forms.test.ts`):**
   - Block schema validation + rendering of new blocks/headers/tactile styles/animated shaders + inline JS strictly `< 10 KB` + Lite mode strips all v1.1 blocks & tabs.
   - Multi-tab CRUD + Pro direct tab URL rendering + soft-delete trash (`deletedAt` hidden from public bio -> restored cleanly -> expired trash purged).
   - Public form submission HTTP boundary (validation, honeypot, rate limit, CSV export formula-injection escaping), `.vcf` RFC 6350 response headers, and `FILE_DOWNLOAD` signed download redirect.

---

### v1.1 Phase 2 — Block Scheduling & Content Gates (~0.5–1 week)
**Goal:** Add time-based block visibility with exact edge cache invalidation and secure server-verified content locks.

**Deliverables:**
1. **Migration `0004` + Schemas:**
   - Add `publishAt`, `unpublishAt`, and `gateConfig` to `blocks` (`src/lib/schemas/bio.ts`: `gateConfigSchema` supporting `password`, `age`, `confirmation`, `lead`).
2. **Delayed Cache-Purge Scheduling Engine:**
   - `src/lib/scheduling/schedule-purge.ts` + BullMQ queue `schedule-purge`:
     - Whenever a block with `publishAt` or `unpublishAt` is created, updated, restored, or deleted, remove obsolete delayed jobs (`sched:pub:<blockId>`, `sched:unpub:<blockId>`) and enqueue new delayed jobs targeting exact UTC timestamps.
     - Worker marks profile dirty (`markProfileDirty`) on trigger so Cloudflare refreshes within 15s.
   - `view-model.ts` filters scheduled blocks cleanly (`(!publishAt || now >= publishAt) && (!unpublishAt || now < unpublishAt)`), plus Studio preview supports a subtle "Scheduled" pill badge.
3. **Secure Content Gates (`src/lib/gates/unlock.ts` + `POST /api/public/unlock`):**
   - Password hashing with `node:crypto.scrypt` + per-block random salt stored in `gateConfig.passwordHash` (never returned to Studio queries or public HTML!).
   - `serve-bio.ts` strips destination `url` and `fileUploadId` for gated blocks from rendered HTML; public inline micro-script opens a lightweight native `<dialog>` lock modal and POSTs to `/api/public/unlock`.
   - `/api/public/unlock` enforces rate limiting per IP+block, validates password (`timingSafeEqual`), age check (`>= minAge`), confirmation flag, or lead email (saving a `LEAD_GATE` row to `form_submissions`), and returns `{ unlocked: true, destinationUrl }` (or 60s signed R2 URL for gated `FILE_DOWNLOAD`).
4. **Studio UI:**
   - Clean Schedule accordion (Start / End date-time inputs in creator's local timezone) and Access Gate accordion (None / Password / Age / Confirmation / Lead Capture) inside the block editor.
5. **Required Phase 2 Tests (`tests/v1_1-phase2-scheduling-gates.test.ts`):**
   - Scheduling window visibility (`before publishAt` hidden, `during window` visible, `after unpublishAt` hidden) + BullMQ delayed job creation, replacement on reschedule, removal on delete, and purge trigger execution.
   - Gate security invariants: public HTML NEVER contains gated destination URL or password hash; `POST /api/public/unlock` rejects wrong password (`403`) & underage (`403`), rate-limits brute force (`429`), unlocks with valid password/age/confirmation, and records `form_submissions` on lead-gated unlock.

---

### v1.1 Phase 3 — Custom Domains (Cloudflare for SaaS), QR Studio & Shortlinks (~1 week)
**Goal:** Turn Pro workspaces into white-label brand hubs with custom domains, dynamic/static QR Studio, and Web-Risk-protected shortlinks.

**Deliverables:**
1. **Migration `0005` + Config:**
   - Create `custom_domains`, `short_links`, `qr_codes` tables; extend `analytics_event_type` with `SHORTLINK_CLICK` and `QR_SCAN`; install `qrcode` + `@types/qrcode`.
2. **Cloudflare for SaaS Custom Domains (`src/lib/domains/cloudflare-saas.ts`, `src/server/trpc/routers/domain.ts`):**
   - Pro-plan gated (`workspace.plan === "PRO"` and FULL access; up to `MAX_CUSTOM_DOMAINS_PRO`).
   - Strict hostname validator (RFC 1123 FQDN, blocks IPs, `localhost`, platform hosts, wildcards).
   - Cloudflare Custom Hostnames API client (injectable `fetcher`) creating custom hostname, polling verification/SSL status via BullMQ `domain-verify` job, and deleting on removal.
   - Zero-IO `proxy.ts` custom-host rewrite -> `src/app/custom-host/route.ts` with 60s `redis-cache` resolution, shared `Cache-Tag: p-<profileId>, d-<domainId>`, and Lite-mode `302` redirect to `PUBLIC_URL/<slug>`.
3. **Branded Shortlinks (`src/lib/shortlinks/service.ts`, `src/server/trpc/routers/shortlink.ts`, `src/app/s/[code]/route.ts`):**
   - Mandatory Google Web Risk scan on create/update (blocks malicious URLs when `web_risk_enforce_block` enabled) + nightly re-scan of active shortlinks.
   - `GET /s/[code]` (platform) and custom `SHORTLINK` domain `/<code>`: returns `302` redirect with `Cache-Control: no-store`, increments analytics via Redis queue (`SHORTLINK_CLICK`), continues working in Lite mode so links never break.
4. **QR Code Studio (`src/lib/qr/generator.ts`, `src/server/trpc/routers/qr.ts`, `src/app/q/[code]/route.ts`):**
   - Generates crisp custom SVG QR codes (custom module shapes: `square`, `dots`, `rounded`, `diamond`; eye frame/pupil styles; solid/gradient foreground; optional center logo; optional Airbnb-styled print frame) + server/client PNG export.
   - Live WCAG relative-luminance contrast calculator (`>= QR_MIN_CONTRAST_RATIO`) warning creators if low-contrast colors hurt scannability.
   - Dynamic QR redirect `/q/[code]` logs `QR_SCAN` into Redis analytics pipeline and redirects to current target URL (editable anytime without reprinting!).
5. **Studio UI:**
   - New Studio sections/tabs (cleanly grouped under **Growth Tools** or dedicated **Domains**, **QR Studio**, and **Shortlinks** views inside Studio — zero clutter, Airbnb cards):
     - DNS setup guide showing exact `CNAME` / `TXT` values + copy buttons + live status badge (`Pending DNS` -> `Issuing SSL` -> `Active`).
     - Interactive live SVG QR Designer with scannability badge + 1-click SVG/PNG download.
     - Shortlink manager with click counts, copy button, and domain picker.
6. **Required Phase 3 Tests (`tests/v1_1-phase3-domains-qr-shortlinks.test.ts`):**
   - Custom domain validation (rejects IPs/platform hosts/duplicates), Cloudflare SaaS API mock lifecycle (`PENDING_DNS` -> `ACTIVE`), `proxy.ts` + `/custom-host` routing (`PROFILE` HTML with shared `Cache-Tag`, Lite-mode `302` fallback, `SHORTLINK` custom host redirect).
   - Shortlink creation with Web Risk malicious URL rejection + `/s/[code]` 302 redirect + analytics queue push.
   - Dynamic QR SVG generation, WCAG low-contrast rejection/warning, destination retargeting without changing `/q/[code]`, and scan redirect + `QR_SCAN` analytics tracking.

---

### v1.1 Phase 4 — Bulk CSV Prospect Seeder, Admin Claim Reversal & Instagram Auto-Sync (~1 week)
**Goal:** Complete outbound growth automation at scale and launch Meta-approved Instagram Business auto-sync.

**Deliverables:**
1. **Migration `0006` + AES-256-GCM Secret Encryption (`src/lib/trust/encryption.ts`):**
   - Versioned AES-256-GCM encrypt/decrypt helper (`v1:<iv>:<tag>:<ciphertext>`) for OAuth tokens at rest.
2. **Bulk CSV Prospect Seeder (`src/lib/growth/bulk-prospects.ts`, `admin.startBulkProspectImport`, `admin.getBulkImportBatch`):**
   - Admin uploads CSV (`slug,source_url,display_name,bio`) up to `BULK_PROSPECT_MAX_ROWS` (100 rows/batch).
   - BullMQ worker `bulk-prospect-import` processes rows sequentially with rate-friendly concurrency: validates slug, checks `prospect_opt_outs` registry, runs existing SSRF-safe importer when `source_url` provided, creates private prospect profile + hashed tokens, records per-row outcome, and exports a DM-ready CSV containing `slug, status, preview_url, claim_url, remove_url` (raw tokens displayed once in the downloadable batch output, never persisted in plaintext outside the admin download or cleared after export!).
   - **Security improvement:** Store only encrypted or ephemeral short-lived Redis download payload (15-min TTL) for the raw claim URLs CSV so raw claim tokens are NEVER stored unhashed in PostgreSQL!
3. **Admin Claim-Reversal UI (`src/lib/growth/claim-reversal.ts`, `admin.reverseClaim`):**
   - Atomic transaction reversing a `CLAIMED` prospect (requires admin 2FA + explicit `reason` logged to `admin_audit_log`): blocks reversal if workspace has an active paid Dodo subscription unless explicit `overridePaidCheck` + audit note is supplied; moves profile back to prospect pool (`isNoindex: true`), removes claim `promo_grants`, resets workspace status cleanly, marks claim `REVERSED` (or optionally issues a fresh replacement claim link), and marks profile dirty for edge purge.
   - Wired directly into `/admin/prospects` alongside the Bulk CSV Import tab.
4. **Instagram Business Auto-Sync (`src/lib/integrations/instagram.ts`, `src/app/api/integrations/instagram/callback/route.ts`, `instagramRouter`):**
   - Feature-flagged via `instagram_sync_enabled` in `feature_flags` (turns on cleanly once Meta App Review approves `instagram_business_basic`).
   - CSRF-protected OAuth state (`redis-cache` 10-min nonce bound to `userId` + `profileId`), exchanges code for long-lived token, encrypts via AES-256-GCM, stores in `instagram_connections`.
   - Sync service (`syncInstagramProfile`): fetches up to `INSTAGRAM_MAX_IMPORT_POSTS` (12) recent posts, downloads & converts thumbnails to WebP via Sharp into R2 (so Instagram CDN URL expiry NEVER breaks creator pages!), extracts first valid `https://` URL from each post caption (running Web Risk scan!), and updates the profile's `INSTAGRAM` block + marks profile dirty.
   - Scheduled BullMQ jobs: `instagram-sync` (every 6h for `autoSyncEnabled` active/full workspaces) + `instagram-token-refresh` (daily, refreshes tokens within 14 days of expiry).
   - Studio UI: Instagram Sync card inside Settings/Content (when feature flag enabled) + `INSTAGRAM` grid block rendered cleanly in plain HTML (`html.ts`) and live preview (`profile-renderer.tsx`).
5. **Required Phase 4 Tests (`tests/v1_1-phase4-ops-instagram.test.ts`):**
   - Bulk CSV prospect import: validates CSV parsing, skips opted-out & taken slugs cleanly, creates valid prospects via worker job, never persists raw claim tokens in DB, and records `admin_audit_log`.
   - Admin claim reversal: atomically transfers profile back to prospect pool, revokes `promo_grants`, logs `admin_audit_log`, purges cache tags, and blocks accidental reversal of paid Dodo workspaces.
   - Instagram auto-sync: AES-256-GCM round-trip encryption + tamper rejection, OAuth state validation, mocked Graph API post sync -> WebP R2 thumbnail mirroring -> caption URL extraction (with Web Risk filtering) -> `INSTAGRAM` block HTML rendering, and proactive token refresh before expiry.

---

## 6. Verification Checklist (Enforced After Every v1.1 Phase)

Per `phase-verification-guardrails`, no v1.1 phase is declared done until ALL of the following pass:
1. **Zero-hardcoding `rg` audit** across `src/` (no raw hex outside tokens/CSS/SVG, no hardcoded provider/API URLs, no brand literals or sample personas).
2. **`pnpm run typecheck && pnpm run lint && pnpm run test`** — 0 errors, 0 warnings, all v1.0 + v1.1 tests green.
3. **Public page budget check** — inline public bio JS verified `< 10 KB` uncompressed and HTML `< 30 KB` with zero cookies on public responses.
4. **Secret-free Docker Compose production build & boot** (`web` + `worker` + `postgres` + `redis-queue` + `redis-cache` all healthy, worker logs confirming new scheduled jobs initialized).
5. **Live browser verification** of every new UI flow (desktop + mobile preview, Airbnb design consistency, zero console/network errors).
6. **Local git commit per phase** on `main` (pushed only when explicitly requested).

---

## 7. Open Decisions Before Starting v1.1 Phase 1

1. **Git Push of v1.0:** Phases 2–4 of v1.0 (`e778be8`, `4118f93`, `e86430c`) are currently committed locally on `main` ahead of `origin/main` — confirm whether to push v1.0 before beginning v1.1.
2. **Plan Gating Split (Starter vs. Pro in v1.1):** Recommended parity with §1.4:
   - **Starter ($5/mo):** All 18 block types, 16 layouts, 4 headers, 6 backgrounds/shaders, 6 button styles, multi-tab nav, trash, vCard, scheduling, content gates, forms + CSV, QR Studio, Instagram auto-sync.
   - **Pro ($12/mo):** Custom Domains (profile + branded shortlinks), Direct Tab Deep-Linking (`/<slug>/<tab>`), up to 5 profiles, and Custom OG metadata.
3. **Shortlinks & Dynamic QR in Lite Mode:** Recommended above — **keep existing redirects working** so printed materials never break, while locking creation/editing and detailed analytics until reactivation.
4. **Meta App Review (`instagram_business_basic`):** Because Meta App Review takes 1–3 weeks, Phase 4 builds the complete Instagram sync behind the `instagram_sync_enabled` feature flag (tested with mocked Meta Graph API) so it activates with a single toggle once Meta approves.
