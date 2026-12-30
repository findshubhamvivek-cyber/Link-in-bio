# Linklease — Release v1.2 Architecture & Implementation Plan

> **Status:** Complete (All 4 phases implemented & verified)  
> **Baseline:** Linklease v1.0 + v1.1 + v1.2 Phases 1–4 (58/58 integration tests passing)  
> **Source Roadmap:** [ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md](./ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md) §6.3, §9, §10 (`Release 1.2`)  
> **Target Scale & Infra:** Same single-VPS Hetzner CX33 baseline (`web`, `worker`, PostgreSQL 16, dual Redis `queue`/`cache`, Cloudflare Edge + R2) with clean Phase 4 scale-out hooks beyond 4k creators.  
> **Engineering Guardrails:** Zero hardcoding (`src/config/env.ts`, `src/config/design-tokens.ts`, `data/*.json`), expand/contract Drizzle migrations only, `< 10 KB` public bio JS budget preserved, strict host/tenant/CSRF/SSRF/rate-limit boundaries, and minimal high-signal regression tests per phase.

---

## 1. Executive Summary & 4-Phase Roadmap

Release v1.2 extends Linklease from a complete creator bio & growth platform into an extensible, automated, AI-assisted ecosystem across **4 independently verifiable phases**:

| Phase | Scope | Core Deliverables | New Tables / Migrations |
| :--- | :--- | :--- | :--- |
| **Phase 1** | **Public REST API (`/api/v1/*`) & Scoped API Keys** | Scoped Bearer API keys (Pro), REST CRUD for workspace/profiles/blocks/shortlinks/analytics/submissions, dynamic OpenAPI 3.1 JSON spec, per-key & per-workspace rate limits, Studio API Keys UI, GDPR export/deletion integration | `0008_v1_2_api_keys` (`api_keys`) |
| **Phase 2** | **ESP Integrations & Automated Lead Sync** | Mailchimp, Kit (ConvertKit), Beehiiv, and Custom HMAC-Signed Webhooks syncing `FORM` & `LEAD_GATE` leads asynchronously via BullMQ with AES-256-GCM credentials, SSRF-pinned outbound fetch, retry/DLQ, and Studio Integrations panel | `0009_v1_2_esp_integrations` (`esp_connections`, `esp_delivery_logs`) |
| **Phase 3** | **AI Studio & Visitor AI Chat** | Provider-agnostic LLM client (`AI_API_BASE_URL` / `AI_API_KEY` / `AI_MODEL`), schema-validated AI page editor with preview diff + 1-click apply/undo (`ai_edit_sessions`), sanitized SVG AI wordmark generator, and opt-in lazy-loaded public Visitor AI Chat (Turnstile + grounded profile context + token quotas) | `0010_v1_2_ai_studio` (`ai_edit_sessions`, `ai_usage_ledger`) |
| **Phase 4** | **`/tools/*` SEO Micro-Tools & Scale-Out Readiness (§6.3)** | Zero-auth creator micro-tools on `PUBLIC_HOST` (`/tools`, QR generator, UTM builder, bio link checker, vCard generator, username availability checker) with JSON-LD & sitemap wiring + PgBouncer/read-replica & readiness probe config | None (config + static/dynamic routes) |

---

## 2. Phase 1 Detailed Specification — Public REST API (`/api/v1/*`) & Scoped API Keys

### 2.1 Security, Token Format & Authentication Invariants
- **Token format:** `<API_KEY_PREFIX>_<12-hex publicId>_<32-byte base64url secret>` (default prefix `ll_live`, configurable via `env.API_KEY_PREFIX`).
- **Storage hygiene:**
  - Store **only** `keyPrefix` (first visible identifier segment, e.g. `ll_live_a1b2c3d4e5f6`) and `keyHash` (HMAC-SHA-256 keyed with `BETTER_AUTH_SECRET`, hex-encoded, verified via `crypto.timingSafeEqual`).
  - Raw API keys are returned **once** at creation or rotation and are **never** stored in PostgreSQL, logs, or GDPR exports.
- **Authentication & authorization gates (checked on every `/api/v1/*` request):**
  1. **Host isolation:** `src/proxy.ts` already routes unknown custom domains to `/custom-host` *before* `/api`, so `/api/v1/*` is **never** exposed on custom creator domains (`404`).
  2. **Bearer extraction:** Require `Authorization: Bearer <token>` (reject missing, non-Bearer, or malformed tokens with `401` + `WWW-Authenticate: Bearer`).
  3. **Key lookup & constant-time verify:** Lookup by `keyHash` (indexed unique), then double-check with `timingSafeEqual`. Reject revoked (`revokedAt IS NOT NULL`) or expired (`expiresAt <= now`) keys with `401`.
  4. **Account & tenancy checks:**
     - Reject soft-deleted owners (`users.deletedAt IS NOT NULL`) with `401`.
     - Reject `PROSPECT` workspaces with `403`.
     - Require `workspace.plan === "PRO"` for API access (`403` when downgraded to `STARTER`, matching Pro custom domains).
     - Enforce Lite-mode matrix (§2.3): read scopes work in `LITE` (with Lite-mode analytics/count masking), while write scopes return `403` until reactivation.
  5. **Scope enforcement:** Every route requires its declared scope from `data/api-scopes.json` (`403 insufficient_scope` with required scope name in JSON error).
  6. **Rate limiting (on `redis-cache` `allkeys-lru`):**
     - Dual sliding-window counters using `checkRateLimit` (TTL self-healing):
       - Per-key limit: `RATE_LIMIT_API_KEY_MAX` / `RATE_LIMIT_API_KEY_WINDOW_SECONDS` (default `120` req / `60`s).
       - Per-workspace aggregate limit: `RATE_LIMIT_API_WORKSPACE_MAX` / `RATE_LIMIT_API_WORKSPACE_WINDOW_SECONDS` (default `300` req / `60`s).
     - Attach `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` on every authenticated response, plus `Retry-After` on `429`.
  7. **Debounced `lastUsedAt` tracking:** Avoid Postgres write amplification on high-QPS reads by debouncing `UPDATE api_keys SET last_used_at = now` via a `redis-cache` sentinel key (`apikey:touch:<id>`, TTL `API_KEY_LAST_USED_DEBOUNCE_SECONDS`, default `300`s).
  8. **Payload & response hygiene:**
     - Every `POST`/`PATCH` route reads the body via `readBoundedTextBody(request, env.API_V1_MAX_BODY_BYTES)` (default `131072` bytes = 128 KB) → returns `413` before buffering oversized payloads and `400` on invalid JSON.
     - Every `/api/v1/*` response sets `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and `Vary: Authorization`.
     - Consistent JSON error envelope: `{ error: { code, message, details? } }`.

### 2.2 Scope Catalog (`data/api-scopes.json` — Single Source of Truth)
| Scope | Category | Access | Description |
| :--- | :--- | :--- | :--- |
| `workspace:read` | Workspace | Read | Read workspace plan, status, limits, and profile count |
| `profiles:read` | Profiles | Read | List and inspect bio profiles and tabs |
| `profiles:write` | Profiles | Write | Create, update, and delete bio profiles |
| `blocks:read` | Blocks | Read | List blocks and folder hierarchy on profiles (gate hashes stripped) |
| `blocks:write` | Blocks | Write | Create, update, reorder, and soft-delete blocks |
| `shortlinks:read` | Shortlinks | Read | List branded shortlinks (counts masked in Lite mode) |
| `shortlinks:write` | Shortlinks | Write | Create, update, and delete branded shortlinks |
| `forms:read` | Leads | Read | List captured form & lead-gate submissions (paginated, IP hashes omitted) |
| `analytics:read` | Analytics | Read | Read timezone-aware profile analytics summaries & rollups |

### 2.3 Plan Gating & Lite-Mode Degradation Matrix
| State | Studio API Key UI | `GET` (Read Scopes) | `POST`/`PATCH`/`DELETE` (Write Scopes) |
| :--- | :--- | :--- | :--- |
| **Pro + Full Access (`ACTIVE` / `PROMO` / `TRIALING` / `ON_HOLD`)** | Create, rotate, revoke up to `MAX_API_KEYS_PER_WORKSPACE` active keys | Allowed | Allowed |
| **Pro + `LITE` Mode** | Read-only list + revoke allowed; create/rotate locked until reactivation | Allowed (analytics/shortlink/QR counts respect Lite masking) | Blocked (`403 lite_mode_read_only`) |
| **Starter (`STARTER`)** | Pro upgrade gate (existing keys remain revocable if downgraded from Pro) | Blocked (`403 pro_plan_required`) | Blocked (`403 pro_plan_required`) |
| **Soft-deleted user** | N/A | Blocked (`401`) | Blocked (`401`) |

### 2.4 Data Model — Migration `0008_v1_2_api_keys`
New table `api_keys`:
- `id` (`uuid` PK, defaultRandom)
- `workspace_id` (`uuid` NOT NULL FK → `workspaces.id` `ON DELETE CASCADE`)
- `created_by_user_id` (`text` NOT NULL FK → `users.id` `ON DELETE CASCADE`)
- `name` (`text` NOT NULL, 1–80 chars)
- `key_prefix` (`text` NOT NULL — display hint e.g. `ll_live_a1b2c3d4e5f6`)
- `key_hash` (`text` NOT NULL UNIQUE — HMAC-SHA-256 hex digest)
- `scopes` (`text[]` NOT NULL)
- `last_used_at` (`timestamptz` nullable)
- `expires_at` (`timestamptz` nullable)
- `revoked_at` (`timestamptz` nullable)
- `created_at` (`timestamptz` NOT NULL defaultNow)
- `updated_at` (`timestamptz` NOT NULL defaultNow)
- Indexes: `(workspace_id, revoked_at)`, `(key_hash)` unique.

### 2.5 Public REST API v1 Endpoints
| Method & Path | Required Scope | Parity & Edge-Case Guarantees |
| :--- | :--- | :--- |
| `GET /api/v1/openapi.json` | Public (no auth) | Dynamic OpenAPI 3.1 JSON spec generated from `env.APP_URL`, `env.APP_NAME`, and `data/api-scopes.json` (calls `await headers()` for secret-free Docker build safety) |
| `GET /api/v1/workspace` | `workspace:read` | Returns workspace ID, name, plan, subscriptionStatus, isFullAccess, profileLimit, profileCount, and current key's scopes |
| `GET /api/v1/profiles` | `profiles:read` | Lists workspace profiles ordered by `createdAt ASC` with public URLs & active tabs |
| `POST /api/v1/profiles` | `profiles:write` | Locks workspace row (`FOR UPDATE`) for `profileLimit`, validates slug (reserved/watchlist/punycode), runs `evaluateContentRules`, creates profile + purges edge cache |
| `GET /api/v1/profiles/[profileId]` | `profiles:read` | Tenant-scoped profile detail + tabs (404 on foreign or invalid UUID) |
| `PATCH /api/v1/profiles/[profileId]` | `profiles:write` | Updates displayName, bio, slug (with 90-day `slug_redirects` + stale redirect cleanup + `PROFILE` QR destination sync), SEO, vcardConfig, trackingPixels (Pro); runs `evaluateContentRules` + purges profile & custom domains |
| `DELETE /api/v1/profiles/[profileId]` | `profiles:write` | Cleans up `ig-mirror/` R2 uploads, removes delayed `schedule-purge` jobs, invalidates custom domain caches & edge tags, deletes profile |
| `GET /api/v1/profiles/[profileId]/blocks` | `blocks:read` | Lists active non-deleted blocks with `migrateBlockData` and sanitized `gate` (`passwordHash` ALWAYS stripped) |
| `POST /api/v1/profiles/[profileId]/blocks` | `blocks:write` | Full Zod block validation, tab & folder ownership check (no folder-in-folder), `evaluateContentRules` + Web Risk scan (`scanOutboundUrl`), monotonic `max(orderKey)+1` under profile lock, schedule-purge BullMQ job registration, edge cache purge |
| `PATCH /api/v1/profiles/[profileId]/blocks/[blockId]` | `blocks:write` | Full field/data/schedule/gate/visibility updates, folder `tabId` cascade to children, cycle guard, Web Risk + content rules, schedule-purge job sync, edge cache purge |
| `DELETE /api/v1/profiles/[profileId]/blocks/[blockId]` | `blocks:write` | Soft-deletes block (and folder children) to 30-day trash, removes delayed `schedule-purge` jobs, purges edge cache |
| `POST /api/v1/profiles/[profileId]/blocks/reorder` | `blocks:write` | Reorders specified blocks while preserving omitted siblings (zero silent clobbering) |
| `GET /api/v1/profiles/[profileId]/analytics` | `analytics:read` | Delegates to `getProfileAnalytics` (`days` clamped `1..90`, creator timezone, Lite locking, cross-tenant IDOR & gated URL redaction) |
| `GET /api/v1/profiles/[profileId]/submissions` | `forms:read` | Cursor/limit paginated (`limit` clamped `1..API_V1_MAX_PAGE_SIZE`) form & lead-gate submissions with `submitterIpHash` omitted |
| `GET /api/v1/shortlinks` | `shortlinks:read` | Lists workspace shortlinks with `clickCount: null` when in Lite mode |
| `POST /api/v1/shortlinks` | `shortlinks:write` | `FOR UPDATE` workspace quota lock (`MAX_SHORTLINKS_PER_WORKSPACE`), active custom domain check, `assertSafeRedirectDestination` (self-loop + content rules), Web Risk check, `23505` collision retry |
| `PATCH /api/v1/shortlinks/[shortLinkId]` | `shortlinks:write` | Re-runs `assertSafeRedirectDestination` + Web Risk when destination changes, validates active domain, toggles `isActive` |
| `DELETE /api/v1/shortlinks/[shortLinkId]` | `shortlinks:write` | Deletes shortlink + invalidates associated custom domain cache tag if present |

### 2.6 Studio UI & GDPR Lifecycle
- **tRPC router (`src/server/trpc/routers/api-key.ts`):** `list`, `create` (with `FOR UPDATE` quota lock on `MAX_API_KEYS_PER_WORKSPACE`), `rotate` (atomic transaction: revoke old key + mint new key with identical name/scopes/remaining expiry), `revoke`.
- **Studio UI (`Tools` → `API Keys` sub-tab):** Dedicated `src/components/dashboard/api-keys-section.tsx` mounted in `GrowthToolsPanel` with:
  - Pro plan upgrade callout on Starter (while still displaying/allowing revocation of any historical keys after downgrade).
  - Lite-mode read-only banner (revocation remains allowed).
  - Create form driven dynamically by server scope catalog + configurable expiry bounds (`API_KEY_MIN_EXPIRY_DAYS`..`API_KEY_MAX_EXPIRY_DAYS`).
  - One-time plaintext secret reveal & copy banner with explicit security notice.
  - Active/revoked key list showing prefix, scope pills, last used, expiry, and `Rotate` / `Revoke` controls.
  - Live link to `/api/v1/openapi.json` and copyable cURL quickstart built from `appBaseUrl`.
- **GDPR Export (`src/lib/compliance/hard-delete.ts`):** Exports `apiKeys` metadata (`id`, `name`, `keyPrefix`, `scopes`, `lastUsedAt`, `expiresAt`, `revokedAt`, `createdAt`) — strictly omitting `keyHash`.
- **Pricing sync (`data/pricing-plans.json`):** Adds `"Public REST API & scoped API keys"` to Pro plan features.

### 2.7 Edge Cases Explicitly Addressed on First Write
1. **Concurrent key quota race:** `SELECT ... FOR UPDATE` on `workspaces` row inside `db.transaction` before counting active keys (`revokedAt IS NULL`) against `MAX_API_KEYS_PER_WORKSPACE`.
2. **Atomic key rotation:** Revoking old key and inserting replacement key occur in one Postgres transaction so a crash cannot leave zero keys or exceed quota.
3. **Revoked / expired / soft-deleted owner / Starter downgrade:** All rejected immediately without stale cache grace; zero `keyHash` leakage anywhere.
4. **Malformed UUID path params:** Every `[profileId]`, `[blockId]`, `[shortLinkId]` validates UUID regex up front and returns clean `404` JSON instead of PostgreSQL `22P02` `500` errors.
5. **Custom domain host leak:** `/api/v1/*` on a custom domain hits `/custom-host` and returns `404`, never exposing API routes on creator domains.
6. **High-QPS read write-amplification:** `lastUsedAt` updates debounced via `redis-cache`.
7. **Oversized payloads & invalid JSON:** Streaming byte cap (`readBoundedTextBody`) returns `413` before full body allocation; malformed JSON returns `400`.
8. **Secret-free Docker build safety:** `GET /api/v1/openapi.json` calls `await headers()` before `getEnv()` so `next build` without `.env` never crashes prerendering.

---

## 3. Phase 2 Detailed Specification — ESP Integrations & Automated Lead Sync

### 3.1 Provider Catalog (`data/esp-providers.json` — Single Source of Truth)
| Provider ID | Outbound Endpoint (Config-Driven) | Auth / Signing | Requires Email | Config Fields |
| :--- | :--- | :--- | :--- | :--- |
| `MAILCHIMP` | `PUT https://<dc>.${ESP_MAILCHIMP_API_DOMAIN}/3.0/lists/<listId>/members/<md5(lower(email))>` (+ optional `/tags` call) | HTTP Basic (`anystring:<apiKey>`) | Yes | `datacenter` (`/^[a-z]{2,4}\d{1,3}$/`), `listId`, `doubleOptIn`, `tag` |
| `KIT` | `POST ${ESP_KIT_API_BASE_URL}/v4/subscribers` (+ optional `/v4/forms/<formId>/subscribers` & `/v4/tags/<tagId>/subscribers`) | `X-Kit-Api-Key: <apiKey>` | Yes | `formId?`, `tagId?` |
| `BEEHIIV` | `POST ${ESP_BEEHIIV_API_BASE_URL}/v2/publications/<publicationId>/subscriptions` | `Authorization: Bearer <apiKey>` | Yes | `publicationId`, `sendWelcomeEmail`, `utmSource?` |
| `WEBHOOK` | `POST <targetUrl>` (strict `https://` only, SSRF DNS-pinned) | Standard Webhooks HMAC-SHA-256 (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<b64>`) | No (delivers all form/lead-gate submissions) | `targetUrl` |

### 3.2 Security, SSRF, Credential & Tenancy Invariants
1. **AES-256-GCM credential encryption at rest:** Every provider API key and Webhook signing secret is encrypted using `encryptSecret` (`TOKEN_ENCRYPTION_KEY`) into `esp_connections.secret_enc`. Only a non-sensitive masked suffix (`secret_hint`, e.g. `••••a1b2`) is returned in API/UI reads. When `TOKEN_ENCRYPTION_KEY` is unset, creating/updating secrets fails cleanly with `PRECONDITION_FAILED` and the Studio UI shows an explicit operator callout.
2. **One-time Webhook secret generation & atomic rotation:** Creating a `WEBHOOK` connection with a blank secret auto-generates `whsec_<32-byte-base64>` and reveals it **once** in the response. Rotating a `WEBHOOK` secret replaces `secret_enc` and `secret_hint` atomically and returns the new secret once.
3. **SSRF DNS-pinning & zero redirect following:**
   - Custom webhook URLs MUST use `https://` (port 443 only), MUST NOT contain embedded credentials, MUST NOT target platform hosts (`APP_HOST`, `PUBLIC_HOST`, `APP_URL`/`PUBLIC_URL` hosts) to prevent self-DoS/feedback loops, and MUST resolve strictly to public IPv4/IPv6 addresses via `resolveAndAssertPublicUrl`.
   - Validation runs **both** at connection save/update time and at delivery time immediately before opening a socket pinned strictly to the resolved IP address with preserved TLS SNI (`servername`) and `Host` header.
   - Outbound ESP requests NEVER follow HTTP `3xx` redirects (`redirect_blocked`), preventing secret-bearing webhook requests from bouncing onto internal metadata or RFC1918 targets.
   - Every response enforces `ESP_DELIVERY_TIMEOUT_MS` and streaming byte cap `ESP_MAX_RESPONSE_BYTES`.
4. **Provider URL / path injection defense:** Mailchimp `datacenter` (`/^[a-z]{2,4}\d{1,3}$/`) and all provider IDs (`listId`, `publicationId`, `formId`, `tagId` — `/^[a-zA-Z0-9_-]{1,80}$/`) are strictly validated before interpolation.
5. **PII hygiene:** Outbound payloads NEVER include `submitterIpHash` or internal workspace secrets.
6. **Plan & Lite-mode matrix:** Available on Starter and Pro full-access workspaces (`ACTIVE` / `PROMO` / `TRIALING` / `ON_HOLD`), capped at `ESP_MAX_CONNECTIONS_PER_WORKSPACE` under a `FOR UPDATE` workspace transaction lock. In `LITE` mode, automated sync pauses cleanly (no failed logs or retries), creation/updates/tests are blocked, and deletion remains allowed.

### 3.3 Data Model — Migration `0009_v1_2_esp_integrations`
1. `esp_connections`:
   - `id` (`uuid` PK), `workspace_id` (`uuid` FK → `workspaces.id` CASCADE), `profile_id` (`uuid` nullable FK → `profiles.id` CASCADE — `NULL` means all workspace profiles), `provider` (`esp_provider`), `label` (`text`), `is_enabled` (`boolean` default `true`), `secret_enc` (`text`), `secret_hint` (`text`), `config` (`jsonb`), `sync_form_submissions` (`boolean` default `true`), `sync_lead_gates` (`boolean` default `true`), `last_synced_at` (`timestamptz`), `last_error` (`text`), `consecutive_failures` (`integer` default `0`), `created_at`, `updated_at`.
   - Indexes: `(workspace_id, is_enabled)`, `(profile_id)`.
2. `esp_delivery_logs`:
   - `id` (`uuid` PK), `workspace_id` (`uuid` FK CASCADE), `connection_id` (`uuid` FK CASCADE), `submission_id` (`uuid` nullable FK → `form_submissions.id` SET NULL — `NULL` for manual test pings), `status` (`esp_delivery_status`: `PENDING | DELIVERED | FAILED | SKIPPED`), `attempts` (`integer` default `0`), `http_status` (`integer` nullable), `error_message` (`text` nullable), `delivered_at` (`timestamptz` nullable), `created_at`, `updated_at`.
   - Indexes: `UNIQUE(connection_id, submission_id)` (idempotency guard for submissions while allowing multiple `NULL` test logs), `(connection_id, created_at)`, `(created_at)`.

### 3.4 Async Delivery, Retry, Circuit Breaker & Lifecycle Hooks
- **Non-blocking enqueue:** Both public `FORM` submissions (`src/app/api/public/forms/[blockId]/submit/route.ts`) and `LEAD_GATE` unlocks (`src/lib/gates/unlock.ts`) enqueue `esp-sync` BullMQ jobs (`jobId: "esp-sync-<submissionId>"`, no colons) inside a safe `.catch(...)` so Redis blips never break visitor submissions.
- **Idempotency & retry classification:**
  - Already `DELIVERED` or `SKIPPED` `(connectionId, submissionId)` rows are skipped on BullMQ retries — zero duplicate emails/webhooks.
  - Transient errors (`408`, `429`, `5xx`, network/timeout errors) throw `TransientEspDeliveryError` before the final attempt so BullMQ retries with exponential backoff (`ESP_DELIVERY_MAX_ATTEMPTS`, `ESP_DELIVERY_BACKOFF_MS`).
  - Permanent `4xx` errors (e.g., `400`, `401`, `403`, `404`, `422`) and `3xx` redirect blocks are marked `FAILED` immediately without wasting retries.
- **Circuit breaker:** When a connection reaches `ESP_AUTO_DISABLE_FAILURE_THRESHOLD` consecutive permanent/final failures, `is_enabled` is automatically set to `false` with a clear `last_error`. Re-enabling or updating credentials resets `consecutive_failures = 0` and `last_error = null`.
- **Lifecycle cleanup hooks:**
  - `reverseProspectClaim` deletes profile-scoped `esp_connections` (`profile_id = profileRow.id`) while preserving workspace-wide connections.
  - `exportUserAccountData` exports safe `espConnections` metadata (strictly omitting `secretEnc`).
  - `runMaintenanceCleanup` prunes `esp_delivery_logs` older than `ESP_DELIVERY_LOG_RETENTION_DAYS`.

---

## 4. Phase 3 Detailed Specification — AI Studio & Visitor AI Chat

### 4.1 Provider-Agnostic LLM Architecture & Concurrency-Safe Quotas
- **OpenAI-compatible client (`src/lib/ai/client.ts`):** Configured purely via env vars (`AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_REQUEST_TIMEOUT_MS`), supporting any OpenAI-compatible provider (OpenAI, OpenRouter, Groq, Together, Gemini OpenAI endpoint, Ollama/vLLM) with zero hardcoded URLs or model IDs. When unconfigured, AI Studio renders a clear operator setup notice and Visitor AI Chat returns `503` cleanly without crashing.
- **Race-proof monthly token quotas (`ai_usage_ledger`):**
  - Starter monthly cap: `AI_QUOTA_STARTER_MONTHLY_TOKENS` (default `50,000`); Pro monthly cap: `AI_QUOTA_PRO_MONTHLY_TOKENS` (default `250,000`), tracked per UTC month (`YYYY-MM`).
  - Before every LLM call, a short `SELECT ... FOR UPDATE` transaction on `workspaces` verifies `(usedTokens + reservedMaxTokens) <= monthlyQuota` and inserts a reservation row in `ai_usage_ledger`.
  - After the HTTP call finishes outside the DB transaction, the row is finalized with actual token usage; on upstream errors/timeouts the reservation row is deleted so failed calls never consume creator quota.

### 4.2 Schema-Validated AI Page Editor (`ai_edit_sessions`)
- Creators describe edits in natural language; the LLM outputs JSON strictly validated by `aiProfilePatchSchema` (only `displayName`, `bio`, `seo.title`, `seo.description`, restricted `ThemeConfig` fields without arbitrary image URLs, `blockEdits` on existing profile block IDs excluding `url`/gate mutations, and optional `blockOrder`).
- All proposed text passes `evaluateContentRules` before preview creation and before applying.
- **Preview → 1-Click Apply → 1-Click Undo:** Previews compute structured before/after diffs (`diffEntries`), applying captures a fresh `beforeSnapshot` under a `FOR UPDATE` session lock and purges edge/custom-domain caches, and Undo restores the exact pre-apply snapshot and purges edge caches.

### 4.3 Sanitized SVG AI Wordmark Generator
- Style catalog driven by `data/ai-wordmark-styles.json` (`clean_modern`, `editorial_serif`, `bold_geometric`, `monogram_badge`, `soft_organic`).
- Strict allowlist SVG sanitizer (`src/lib/ai/svg-sanitizer.ts`) enforces `AI_WORDMARK_MAX_SVG_BYTES`, strips/rejects `<script>`, `<foreignObject>`, `<style>`, `<use>`, `<image>`, `<a>`, `<animate>`, event handlers (`on*`), `javascript:`/`data:`/`expression(`, and external `url(...)`, permitting only basic vector/text/gradient primitives and local `#id` gradient fills. Re-validated on save AND on render; automatically hidden in Lite mode.

### 4.4 Opt-In Grounded Visitor AI Chat (`POST /api/public/chat/[profileId]`)
- **Public bio `< 10 KB` JS budget preserved:** Disabled by default (0 extra bytes emitted). When opted-in on Full-access workspaces, renders a compact floating launcher + native `<dialog>` chat sheet with lazy-loaded Turnstile and `textContent`-only rendering (zero `innerHTML` XSS surface), keeping total inline JS well under `10 KB`.
- **Works on custom domains:** `/api/public/chat/[profileId]` passes through `src/proxy.ts` `UNIVERSAL_PASSTHROUGH_PREFIXES` (`"/api/public"`).
- **Strict grounding & privacy:** Grounding context includes ONLY publicly visible, non-hidden, in-schedule-window blocks and NEVER leaks gated block destination URLs, gate hashes, private file keys, hidden tabs, or creator emails. Enforces rate limits (`RATE_LIMIT_AI_CHAT_MAX`), optional Turnstile verification, honeypot trapping, bounded body size, and workspace monthly token quotas.

### 4.5 Data Model — Migration `0010_v1_2_ai_studio` & Lifecycle Hooks
- New enums: `ai_feature` (`PAGE_EDITOR`, `WORDMARK`, `VISITOR_CHAT`), `ai_edit_session_status` (`PREVIEW`, `APPLIED`, `UNDONE`, `DISCARDED`).
- New tables: `ai_edit_sessions`, `ai_usage_ledger`.
- Profile-level wordmark and chat settings stored backward-compatibly inside `profiles.settings` JSONB.
- `reverseProspectClaim` strips claimant `wordmarkSvg`/`wordmarkEnabled`/`aiChat` settings and deletes profile-scoped `ai_edit_sessions`.
- `exportUserAccountData` exports `aiEditSessions` and monthly `aiUsageSummary`.
- `runMaintenanceCleanup` prunes `ai_edit_sessions` older than `AI_EDIT_SESSION_RETENTION_DAYS`.

---

## 5. Phase 4 Detailed Specification — `/tools/*` SEO Micro-Tools & Scale-Out Readiness (§6.3)

### 5.1 Zero-Auth Creator SEO Micro-Tools (`PUBLIC_HOST/tools/*`)
- **Single source of truth (`data/seo-tools.json`, `data/utm-presets.json`, `data/qr-styles.json`):**
  1. `/tools` — Free Creator Tools Hub (`CollectionPage` + `ItemList` + `BreadcrumbList` JSON-LD).
  2. `/tools/qr-code-generator` — Styled SVG & PNG QR Code Generator reusing `buildQrSvg`, `renderQrPngBuffer`, `evaluateQrContrast`, and `POST /api/tools/qr`.
  3. `/tools/utm-builder` — UTM Campaign Link Builder backed by `data/utm-presets.json`, preserving existing query params and hash fragments cleanly.
  4. `/tools/bio-link-checker` — Bio Link & Open Graph Debugger backed by `POST /api/tools/check-link` with SSRF-pinned DNS resolution, per-hop redirect re-validation, platform self-DoS protection, bounded HTML streaming, cached link-safety/content-rule checks, optional Turnstile verification, and IP rate limiting.
  5. `/tools/vcard-generator` — Digital Business Card (`.vcf`) Generator reusing `buildVcardContent` (RFC 6350 / vCard 3.0) with live contact card preview and instant `.vcf` download.
  6. `/tools/username-checker` — Bio Handle Availability Checker backed by `POST /api/tools/username-check` reusing `checkSlugAvailability` over `getReadDb()`, returning availability + watchlist-filtered handle suggestions without leaking private account or prospect data.
- **Host isolation & SEO wiring:**
  - `"/tools"` added to `PLATFORM_SYSTEM_PREFIXES` in `src/proxy.ts` so `/tools` and `/tools/*` serve on `PUBLIC_HOST`/loopback without colliding with `/:slug` bio rewrites and never leak onto custom creator domains (`404`).
  - Tool APIs live under `/api/tools/*` (covered by `PLATFORM_SYSTEM_PREFIXES` `"/api"` so blocked on custom domains and disallowed in `/robots.txt`).
  - `src/app/sitemap.ts` includes `/tools` and every tool slug from `data/seo-tools.json`.
  - Every page emits canonical URLs on `PUBLIC_URL`, Open Graph/Twitter tags, and XSS-escaped JSON-LD (`WebApplication`, `FAQPage`, `BreadcrumbList`).

### 5.2 Scale-Out Readiness Beyond 4k Creators (§6.3)
- **PgBouncer-safe pooling & optional read-replica routing (`src/db/index.ts`):**
  - `DB_POOLER_MODE` (`direct` | `transaction` | `session`) safely omits unsupported startup `statement_timeout` parameters when running behind PgBouncer transaction pooling.
  - `DATABASE_READ_URL` (optional) lazily provisions a dedicated read pool (`DB_READ_POOL_MAX`) via `getReadDb()`/`getReadPool()`; when unset on single-VPS deployments, it aliases the primary pool with zero extra connections.
  - High-read public paths (`renderBioResponseForSlug`, `sitemap`, `checkPublicUsernameAvailability`) default to `getReadDb()` while all mutations and transactional reads stay on primary `getDb()`.
- **Multi-replica liveness & readiness probes:**
  - `GET /api/health/live` — zero-IO process liveness probe (`200`, `Cache-Control: private, no-store`).
  - `GET /api/health/ready` — strict dependency readiness probe enforcing `HEALTH_CHECK_TIMEOUT_MS`, verifying primary Postgres, optional separate read replica, `redis-queue`, `redis-cache`, and graceful shutdown drain state (`503` while draining or degraded).
  - `GET /api/health` — backward-compatible full status endpoint with timeout guard and pool saturation metrics (never leaking raw internal errors).
- **Optional Compose scale profile (`docker-compose.yml`):**
  - Opt-in `pgbouncer` service under `profiles: ["scale"]`, bound strictly to `127.0.0.1:${PGBOUNCER_PORT:-6432}:5432` in `transaction` pool mode — zero overhead on the default single-VPS `--profile app` stack.

