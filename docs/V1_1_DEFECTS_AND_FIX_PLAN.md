# Release v1.0 Phase 4 & v1.1 — Complete Defect Register & Remediation Plan

**Source Plans:** [ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md](./ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md) (v1.0) & [V1_1_ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md](./V1_1_ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md) (v1.1)  
**Baseline Commit:** `702650f` (`main`, with uncommitted v1.0 Phases 1–3 hardening edits present in the working tree)  
**Scope:** Complete read-only audit findings across **v1.0 Phase 4** (Billing, Entitlements, Reminders, Partitioned Analytics, Compliance & Ops) and **v1.1 Phases 1–4**, cross-phase lifecycle gaps, and hardcoding / config drift.

---

## 1. Executive Summary

| Scope / Phase | 🔴 Critical | 🟠 High | 🟡 Medium | Total Defect Groups |
| :--- | :---: | :---: | :---: | :---: |
| **v1.0 Phase 4** — Dodo Billing, Reminders, Partitioned Analytics & Compliance | 3 | 3 | 0 | **6** |
| **v1.1 Phase 1** — Expanded Blocks, Themes, Tabs, Trash, Forms & vCard | 2 | 5 | 3 | **10** |
| **v1.1 Phase 2** — Block Scheduling & Content Gates | 2 | 2 | 1 | **5** |
| **v1.1 Phase 3** — Custom Domains, QR Studio & Shortlinks | 2 | 3 | 1 | **6** |
| **v1.1 Phase 4** — Encryption, Bulk CSV Seeder, Claim Reversal & Instagram Sync | 2 | 3 | 0 | **5** |
| **Cross-Phase** — Analytics, Profile Lifecycle & Billing Transitions | 0 | 1 | 1 | **2** |
| **Total Remaining Defects** | **11** | **17** | **6** | **34** |

> **Plus:** Section 8 documents all hardcoding and config-drift items identified across v1.0 Phase 4 and v1.1 Phases 1–4.

### Overall Audit & Fix Status Across the Entire Codebase
- **v1.0 Phases 1–3:** Audited and **fixed in the local working tree** (uncommitted on top of `702650f`; verified with `tests/audit-hardening.test.ts`).
- **v1.0 Phase 4:** **Audited in full** — 6 defect groups (`V1P4-01`–`V1P4-06`) + hardcoding items documented in Section 2 & Section 8 below.
- **v1.1 Phases 1–4:** **Audited in full** — 26 phase defect groups + 2 cross-phase defect groups documented in Sections 3–7 & Section 8 below.

---

## 2. v1.0 Phase 4 Defects — Dodo Billing, Reminders, Partitioned Analytics, Compliance & Ops

### `V1P4-01` 🔴 Critical — Dodo Webhook Idempotency Burn on Transient Failure, Metadata Trust & `pending` Plan Escalation
- **Where:** `src/lib/billing/webhooks.ts:101-158, 208-253, 281-394`, `src/app/api/webhooks/dodo/route.ts:47-65`
- **Problem:**
  1. **Permanent webhook drop on retry:** `processDodoWebhookEvent` (`lines 281-290`) commits `INSERT INTO billing_webhook_events` *outside* a transaction **before** calling `fetchSubscription(subscriptionId)` (`line 348`) and `applyLiveDodoSubscriptionState(...)` (`line 370`). If the live Dodo API call fails (timeout/502) or the DB update throws, `/api/webhooks/dodo` returns `HTTP 500` so Dodo retries — **and on retry, `ON CONFLICT DO NOTHING` sees the already-inserted `webhookId`, returns `{ duplicate: true }` (`HTTP 200`), and permanently drops the payment/renewal/dispute event.**
  2. **`pending` checkout privilege escalation:** In `applyLiveDodoSubscriptionState` (`lines 101-157`), when `snapshot.status === "pending"` (e.g., an unapproved UPI Autopay mandate or abandoned checkout), none of the `active` / `on_hold` / `cancelled` branches run, **yet `lines 142-157` still execute `UPDATE workspaces SET plan = resolvedTier, profileLimit = getProfileLimitForTier(resolvedTier), dodoSubscriptionId = ...`**, upgrading a `STARTER` / `LITE` workspace to `PRO` (`profileLimit = 5`) without payment!
  3. **Unverified `metadata.workspace_id` & payload fallback:** `resolveWorkspaceIdForWebhook` (`lines 217-219`) trusts `data.metadata.workspace_id` *before* matching `dodoSubscriptionId`/`dodoCustomerId` without checking whether that `subscriptionId`/`customerId` belongs to another workspace (or conflicts with an existing active `dodoSubscriptionId`), and falls back to raw webhook payload fields (`lines 349-355`) if `DODO_API_KEY` is unset.
- **Fix:**
  - Claim webhook processing atomically *with* the DB state update (or track `status: "PROCESSING" | "PROCESSED"` on `billing_webhook_events` and delete/retry failed rows so `500` retries always re-execute).
  - Do **not** upgrade `plan`, `profileLimit`, or overwrite an active `dodoSubscriptionId` when `snapshot.status === "pending"`.
  - Match existing `dodoSubscriptionId` / `dodoCustomerId` first, and verify no cross-workspace `dodoCustomerId` / `dodoSubscriptionId` hijack is possible.

### `V1P4-02` 🔴 Critical — Account Deletion Never Cancels Active Dodo Subscriptions & Has No 30-Day Recovery Path
- **Where:** `src/lib/compliance/hard-delete.ts:490-691`, `src/server/trpc/routers/account.ts:72-87`, `src/lib/auth.ts`, `src/app/dashboard/page.tsx:56-61`
- **Problem:**
  1. **Zombie recurring charges after account deletion:** Neither `softDeleteUserAccount` nor `purgeExpiredDeletedAccounts` cancels `workspaces.dodoSubscriptionId` via the Dodo Payments API (nor blocks/warns if an active paid subscription exists). After 30 days, `users` and `workspaces` are hard-deleted from Postgres while **Dodo continues charging the user's card or UPI Autopay every billing cycle forever** with no workspace left to receive webhooks or open the billing portal.
  2. **Promised 30-day recovery window is unimplemented:** `BillingPanel` (`line 465`) and `PrivacyPage` (`line 95`) promise a 30-day recovery window, yet there is no restore endpoint or UI — signing in during the 30-day grace period creates a Better Auth session cookie, hits `isNull(users.deletedAt)` on `/dashboard`, and redirects back to `/login` with no way to cancel deletion.
- **Fix:**
  - Cancel active Dodo subscriptions (`cancel_at_next_billing_date` or immediate cancel via Dodo API) during `softDeleteUserAccount` (and verify cancellation before hard-delete in `purgeExpiredDeletedAccounts`; fail-safe if Dodo cancellation errors).
  - Provide a clean self-service `"Cancel scheduled deletion & restore account"` screen/endpoint when a soft-deleted user authenticates within the 30-day grace window (unsuspending their non-moderation-suspended profiles and purging edge cache).

### `V1P4-03` 🔴 Critical — Analytics Flush Loses Events on Error (`LPOP` Without Fallback), Partition-Miss Batch Crash & Referral/Beacon Spoofing
- **Where:** `src/lib/analytics/pipeline.ts:150-356`, `src/lib/analytics/beacon.ts:66, 123-125`, `src/app/api/e/route.ts:13-20`, `src/server/trpc/routers/account.ts:45-70`, `src/components/auth/auth-form.tsx:232-248`
- **Problem:**
  1. **Irreversible `LPOP` data loss & non-transactional rollup drift:** `flushAnalyticsEventsBatch` (`line 150`) destructively pops up to 1,000 events from `redis-queue` before writing to Postgres, executes raw `INSERT INTO analytics_events` (`lines 207-219`) and `INSERT INTO analytics_hourly_rollups` (`lines 258-285`) outside a single transaction, and never re-queues popped items if Postgres throws.
  2. **Single out-of-range `occurredAt` crashes the entire 1,000-event batch:** If even 1 event in `validEvents` has an `occurredAt` outside the `[currentMonth - 1 .. currentMonth + 2]` partitions (e.g., delayed queue backlog across a month rollover), PostgreSQL aborts the multi-row `INSERT` and **drops all 999 valid events in the batch**.
  3. **Unbounded `/api/e` body read & spoofable `pageMode` / `LITE_REFERRAL`:**
     - `/api/e` (`line 13`) reads `await request.text()` into memory *before* checking `text.length <= 2048`.
     - `ingestAnalyticsBeacon` trusts client-supplied `m` (`FULL` vs `LITE`).
     - `account.recordReferral` (`account.ts:45-70`) allows self-referral (crediting a profile in the user's own workspace or crediting `FULL` / `PROSPECT` profiles that aren't even in Lite mode), while **Google OAuth signups** (`auth-form.tsx:232-248`) drop `referredBySlug` and `promoCode` completely across the OAuth redirect!
- **Fix:**
  - Wrap the raw insert + hourly rollup upsert in a single `db.transaction(...)`, filter/clamp `occurredAt` to existing partition bounds (or auto-ensure partitions for observed months), and `LPUSH` raw items back onto `redis-queue` if the DB transaction fails.
  - Enforce streaming byte-limit check on `/api/e` (`Content-Length` + reader byte cap).
  - Validate in `recordLiteReferralSignup` that the target profile exists, does not belong to the caller, is not `PROSPECT`, and is currently in Lite mode; persist `referredBySlug` / `promoCode` across Google OAuth via short-lived `sessionStorage` / post-login callback hook.

### `V1P4-04` 🟠 High — Pay-Early Promo Wipeout, Over-Broad `refund.*` Dispute Lock, Duplicate `ON_HOLD` Checkouts & Missing Plan-Change Cache Purge
- **Where:** `src/lib/billing/webhooks.ts:114-140, 171-206, 322-335`, `src/lib/billing/plans.ts:149-160`, `src/server/trpc/routers/billing.ts:47-109`
- **Problem:**
  1. **Pay-early cancellation wipes remaining `PROMO` grant:** If a `PROMO` user with 25 days left subscribes early and cancels during the trial (`status: "cancelled"` with `expiresAt <= now`), `applyLiveDodoSubscriptionState` (`lines 127-139`) immediately sets `subscriptionStatus = "LITE"` and `accessExpiresAt = now`, destroying their remaining `promo_grants.grantedUntil` entitlement.
  2. **All `refund.*` events flag paying users as chargeback disputes, while real `disputeFlaggedAt` users can still re-checkout:** `eventType.startsWith("refund.")` (`line 322`) drops workspaces to `LITE` with `disputeFlaggedAt = now` even on `refund.failed` or partial goodwill refunds; conversely, `computeBillingEligibility` (`plans.ts:150-160`) never blocks `disputeFlaggedAt != null` from starting a new checkout, and `flagWorkspaceDisputeToLite` never creates an admin review/alert record (Plan v1.0 §5.1).
  3. **Duplicate subscriptions on `ON_HOLD`:** `computeBillingEligibility` (`plans.ts:150-160`) sets `canCheckout: true` for `ON_HOLD` workspaces that already have a retrying `dodoSubscriptionId`, risking double billing instead of directing them to the Dodo Customer Portal (or cancelling the old subscription first).
  4. **No edge cache purge on `ACTIVE` plan tier change:** `applyLiveDodoSubscriptionState` (`lines 114-116`) does not set `shouldPurgeCache = true` when `workspace.plan !== resolvedTier` while remaining `ACTIVE` (`PRO` ↔ `STARTER`), leaving stale Pro/Starter HTML cached at Cloudflare for 24h.
- **Fix:**
  - Preserve `promo_grants.grantedUntil` (and remaining signup trial if applicable) as a floor when a cancelled early-checkout subscription ends before the free grant expires (and keep `subscriptionStatus = "PROMO"` while `grantedUntil > now`).
  - Only set `disputeFlaggedAt` on `dispute.*` (not `refund.failed` or partial refunds — on `refund.succeeded`, re-fetch live Dodo subscription state!), block new checkouts while `disputeFlaggedAt != null` until admin clears it, and log/email an admin alert on dispute.
  - Direct `ON_HOLD` workspaces with an existing `dodoSubscriptionId` to Customer Portal mandate/card update (or cancel the prior subscription before creating a new checkout) and lock workspace row on checkout session creation.
  - Set `shouldPurgeCache = true` whenever `workspace.plan !== resolvedTier` (and purge custom domains too).

### `V1P4-05` 🟠 High — `runEntitlementLifecycle` `OFFSET` Pagination Skip Bug, Fragile 1-Hour Send Window, Missing Timeouts & Unbounded Reconciliation
- **Where:** `src/lib/billing/lifecycle.ts:53, 363-518`, `src/lib/billing/reminders.ts:359`, `src/lib/billing/dodo.ts:223, 265, 298`, `src/lib/email.ts:62`, `src/lib/billing/webhooks.ts:415-452`
- **Problem:**
  1. **`LIMIT` + `OFFSET` skips workspaces under mutation:** `runEntitlementLifecycle` paginates `ORDER BY workspaces.access_expires_at ASC LIMIT 500 OFFSET offset` (`lines 381-383`). Whenever `applyLiveDodoSubscriptionState` (`lines 402-407`) renews a workspace (`access_expires_at` jumps +30d/+365d to the end of the index), subsequent rows shift backward and are **skipped** on the next `OFFSET` page!
  2. **Exact-hour send window (`localHour === 10`) drops reminders on any delay:** If the worker restarts or lags past the target clock hour (or `ENTITLEMENT_LIFECYCLE_INTERVAL_SECONDS > 3600`), `getLocalHourInTimezone === targetHour` misses the entire day — causing final `T-1d` reminders to never send. Also `buildInAppEntitlementBanner` (`reminders.ts:359`) formats `accessExpiresAt` in UTC `.toISOString().slice(0, 10)` instead of `user.timezone`.
  3. **Zero HTTP timeouts & silent nightly reconciliation:** None of the `fetch` calls in `dodo.ts` (`lines 223, 265, 298`) or `email.ts` (`line 62`) pass `AbortSignal.timeout(...)`. `reconcileAllDodoSubscriptions` (`webhooks.ts:415-452`) loads all subscribed workspaces in one unbounded query and never alerts `ADMIN_ALERT_EMAIL` on drift or errors (Plan v1.0 §5.3).
- **Fix:**
  - Replace `OFFSET` pagination in `runEntitlementLifecycle` with keyset cursor pagination on `workspaces.id` (`WHERE id > lastId ORDER BY id ASC LIMIT batchSize`).
  - Change `isWithinUserSendWindow` to `localHour >= targetHour` (safe because `UNIQUE(workspace_id, cycle_end_date, milestone)` guarantees once-per-milestone delivery) and pass `timezone` into `buildInAppEntitlementBanner`.
  - Add `AbortSignal.timeout(...)` to all Dodo and Resend fetches, paginate `reconcileAllDodoSubscriptions` by cursor, and send an admin alert email when reconciliation detects drift/errors or when a notification hits `FAILED`.

### `V1P4-06` 🟠 High — Webhook Body/Bounce/Unsubscribe Hardening, Tracking Pixel Pro-Plan Drift, Safe Browsing Alert Gap & Analytics Local-Day Cutoff
- **Where:** `src/app/api/webhooks/dodo/route.ts:16`, `src/app/api/webhooks/resend/route.ts:18, 53-77`, `src/app/api/email/unsubscribe/route.ts:62-68`, `src/server/trpc/routers/profile.ts:338, 486`, `src/lib/renderer/pixels.ts:28-34`, `src/lib/trust/safe-browsing-check.ts:10-41`, `src/lib/analytics/pipeline.ts:417, 456-491`
- **Problem:**
  1. **Webhook & unsubscribe hardening:** `/api/webhooks/dodo` and `/api/webhooks/resend` call `await request.text()` without a payload byte cap; `/api/webhooks/resend` lacks `svix-id` replay deduplication and permanently sets `users.emailBouncedAt` even on transient soft bounces (`bounce.type !== "Permanent"`); and `/api/email/unsubscribe` (`lines 62-68`) interpolates `env.APP_NAME` / `env.APP_URL` into HTML without `escapeHtml(...)`.
  2. **Tracking Pixels not Pro-gated:** `data/pricing-plans.json:47` lists `"Consent-gated Meta Pixel & Google Analytics support"` as a **Pro** feature (and Plan v1.0 §5.2 lists tracking pixels among Pro/Full features), yet neither `profile.update` nor `hasActiveTrackingPixels` checks `workspace.plan === "PRO"`, allowing Starter workspaces to configure and serve tracking pixels.
  3. **Weekly Safe Browsing check never alerts & omits CDN/custom domains:** `runWeeklySafeBrowsingSelfCheck` only logs `logger.error` without sending an alert email (`ADMIN_ALERT_EMAIL`) or checking `S3_PUBLIC_BASE_URL` / active `custom_domains`.
  4. **Analytics partial earliest local day:** `getProfileAnalytics` (`pipeline.ts:417`) computes `since = now - days * 86400s` (rolling timestamp) instead of aligning `since` to `00:00:00` of the earliest day in `safeTz`, making the first bar in `dailySeries` undercount earlier hours of that local day.
- **Fix:**
  - Cap webhook request body sizes (e.g., 256 KB), deduplicate Resend `svix-id` in Redis, only set permanent `emailBouncedAt` on hard bounces / spam complaints, and HTML-escape all dynamic strings in `/api/email/unsubscribe`.
  - Gate `trackingPixels` saving & public rendering on `workspace.plan === "PRO"` (or align `pricing-plans.json` if intended for Starter too).
  - Send `ADMIN_ALERT_EMAIL` + audit alert when `runWeeklySafeBrowsingSelfCheck` flags any own/CDN/custom domain.
  - Align `since` in `getProfileAnalytics` to local midnight of the start date in `safeTz`.

---

## 3. v1.1 Phase 1 Defects — Blocks, Layouts, Theme Engine, Tabs, Trash, Forms & vCard

### `P1-01` 🔴 Critical — `BlockEditForm` Cannot Edit Data of the 12 New v1.1 Block Types
- **Where:** `src/components/dashboard/block-editor-panel.tsx:201-416`, `src/components/dashboard/v1-block-composer.tsx`
- **Problem:**
  - `BlockEditForm` only initializes type-specific state for the original v1.0 block types (`LINK`, `SOCIALS`, `TEXT`, `DIVIDER`, `MEDIA`, `FOLDER`). For all 12 new v1.1 block types (`FORM`, `COUNTDOWN`, `FILE_DOWNLOAD`, `ANNOUNCE`, `FAQ`, `TESTIMONIALS`, `TIMELINE`, `RESUME`, `CALENDAR`, `QUOTE`, `MARQUEE`, `INSTAGRAM`), creators can only edit the heading/title and cannot modify block contents after creation.
  - `V1BlockComposer` also omits `select` form fields, rating picker, resume `summary`, item delete buttons, and `targetFolderId` selection.
- **Fix:**
  - Add complete edit forms/state bindings for all 12 v1.1 block types (reusing shared editors with `V1BlockComposer` to avoid drift).
  - Add `select` options editor, testimonial rating picker, resume `summary` input, per-item remove buttons, and `targetFolderId` selector.

### `P1-02` 🔴 Critical — Public Form Submissions Always Fail in Production When Turnstile Is Enabled
- **Where:** `src/app/api/public/forms/[blockId]/submit/route.ts:87-98`, `src/lib/renderer/html.ts:362, 641`, CSP config
- **Problem:**
  - `POST /api/public/forms/[blockId]/submit` requires a valid `turnstileToken` whenever `TURNSTILE_SECRET_KEY` is configured.
  - `html.ts` never renders the Cloudflare Turnstile widget or attaches `turnstileToken` to the `fetch` JSON body, and the Content-Security-Policy blocks `challenges.cloudflare.com`.
  - Result: **100% of public form submissions return `400 Verification check failed`** in production.
- **Fix:**
  - Render Turnstile lazily inside forms when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is configured, include `turnstileToken` in the submit payload, and allowlist `challenges.cloudflare.com` in CSP directives while keeping inline bio JS `< 10 KB`.

### `P1-03` 🟠 High — Hiding a Tab Leaks All Its Blocks onto the Public Default Tab
- **Where:** `src/lib/renderer/view-model.ts:275-309`, `src/lib/renderer/serve-bio.ts:193-210`
- **Problem:**
  - `serve-bio.ts` filters `profileTabs` by `eq(profileTabs.isVisible, true)`.
  - `view-model.ts` builds `validTabIds` from only visible tabs, and any block whose `tabId` is not in `validTabIds` falls back to `tab.id === defaultTab.id` — **dumping all blocks of a hidden tab publicly onto the default tab**.
- **Fix:**
  - Load all tabs (including hidden ones) and explicitly exclude blocks whose `tabId` belongs to a tab with `isVisible = false`.

### `P1-04` 🟠 High — Private R2 Bucket Fallback, Missing Upload Verification & Orphaned Files
- **Where:** `src/lib/storage/s3.ts:40-57`, `src/server/trpc/routers/upload.ts:198-234`, `block.ts`, `profile.ts`
- **Problem:**
  - `isPrivateFileStorageConfigured()` and `getPrivateFileBucket()` fall back to the **public** `S3_BUCKET` when `S3_PRIVATE_BUCKET` is unset.
  - `upload.confirmFileUpload` marks private uploads `READY` without verifying object existence/size/MIME via R2 `HeadObject`.
  - `thumbnailUploadId` and `avatarUploadId` checks do not enforce `isPrivate = false`.
  - `FILE_DOWNLOAD` allows null `fileUploadId` and `LINK` updates allow `url: null`.
  - Permanent trash/block/profile deletes leak orphaned private R2 objects.
- **Fix:**
  - Require explicit `S3_PRIVATE_BUCKET` (never silently store private/gated files in the public CDN bucket), verify `HeadObject` in `confirmFileUpload`, enforce `isPrivate = false` on avatar/thumbnail lookups, enforce required `fileUploadId`/`url`, and delete orphaned private R2 objects on permanent purge.

### `P1-05` 🟠 High — Folder / Tab Move Desync Causes Child Blocks to Disappear
- **Where:** `src/lib/renderer/view-model.ts:190-212`, `src/server/trpc/routers/block.ts`
- **Problem:**
  - Moving a `FOLDER` across tabs or moving a block into a folder leaves `child.tabId !== folder.tabId`, causing `buildNodesForSubset` to drop child blocks completely.
- **Fix:**
  - Cascade `tabId` to child blocks whenever a folder moves tabs, and force `child.tabId = folder.tabId` when setting `parentFolderId`.

### `P1-06` 🟠 High — Safety Scanning Gaps & Invalid BullMQ `jobId` Colons (`:`)
- **Where:** `src/lib/trust/block-urls.ts:26-121`, `src/server/trpc/routers/upload.ts:124`, `src/worker/processors/link-scan-processor.ts:96`
- **Problem:**
  - `extractBlockOutboundUrls` and `extractBlockTexts` skip `FORM` fields (phishing gap), `INSTAGRAM` captions/URLs, and `vcardConfig`.
  - `upload.ts:124` (`img:${upload.id}`) and `link-scan-processor.ts:96` (`link-scan:${job.blockId}:...`) pass `:` in BullMQ `jobId`s — **BullMQ v5 throws `Custom Id cannot contain :`**.
- **Fix:**
  - Extend `block-urls.ts` to cover `FORM`, `INSTAGRAM`, and `vcardConfig`, and replace `:` with `-` in all BullMQ `jobId`s repo-wide.

### `P1-07` 🟠 High — HTML Injection in Creator Form-Alert Email & Missing Bounce Check
- **Where:** `src/app/api/public/forms/[blockId]/submit/route.ts:156-177`
- **Problem:**
  - `${f.label}` and `${record.profile.slug}` are interpolated unescaped into the HTML email body, and `users.emailBouncedAt` is not checked before sending.
- **Fix:**
  - Escape all dynamic values with `escapeHtml` and suppress alert delivery when `ownerEmailBouncedAt` is non-null.

### `P1-08` 🟡 Medium — Custom Domains Break `/<slug>/<tab>` & `/<slug>/vcf` Links, Twitch Parent Host & `/vcf` 404 Cache-Tag
- **Where:** `src/lib/renderer/view-model.ts:292-296, 354`, `src/app/custom-host/route.ts:177-195`
- **Problem:**
  - On custom domains, `view-model.ts` emits `/<slug>/<tab>` and `/<slug>/vcf` instead of `/<tab>` and `/vcf`; Twitch embeds omit the custom domain `parent` parameter; `/vcf` 404 paths need consistent `d-<domainId>` cache tags.
- **Fix:**
  - Emit root-relative `/<tab>` and `/vcf` on custom hosts, include the active host in Twitch `parent`, and tag custom-host `/vcf` 404s with `d-<domainId>`.

### `P1-09` 🟡 Medium — `tabRouter` Concurrency, Default-Tab Invariants & Missing Tab Management UI
- **Where:** `src/server/trpc/routers/tab.ts`, `src/components/dashboard/tabs-and-trash-bar.tsx`
- **Problem:**
  - Missing `FOR UPDATE` profile lock on `MAX_TABS_PER_PROFILE` / `isDefault`; allows 0 default tabs or hidden default tab; partial reorders clobber omitted tabs; `TabsAndTrashBar` lacks rename/slug/visibility/reorder controls.
- **Fix:**
  - Lock `profiles` row, enforce one visible default tab invariant, validate full tab reorders, and add rename/slug/visibility/reorder UI in `TabsAndTrashBar`.

### `P1-10` 🟡 Medium — Preview Drift, Countdown Pre-Launch CTA, Form `select` Validation, CSV History & Duplicate Name Overflow
- **Where:** `src/components/bio/profile-renderer.tsx`, `src/lib/renderer/html.ts`, `src/lib/schemas/bio.ts`, `src/lib/forms/csv.ts`, `src/server/trpc/routers/profile.ts`
- **Problem:**
  - `ProfileRenderer` preview omits `popupBlock`, CTAs, form field variants, and marquee track; countdown pre-launch CTA/grid squeezes on narrow viewports; `formFieldSchema` permits empty `select` options; CSV export drops historical field keys; `profile.duplicate` overflows 80-char `displayName`.
- **Fix:**
  - Sync `ProfileRenderer` with `html.ts`, fix countdown CSS, require non-empty `select` options, export union of historical answer keys in CSV, and truncate `displayName` before appending `" (Copy)"`.

---

## 4. v1.1 Phase 2 Defects — Block Scheduling & Content Gates

### `P2-01` 🔴 Critical — Cross-Tenant Gate-Bypass IDOR in Analytics Top Links
- **Where:** `src/lib/analytics/pipeline.ts:516-523`
- **Problem:**
  - `getProfileAnalytics` queries `blocks` by `inArray(blocks.id, validBlockIds)` **without `eq(blocks.profileId, input.profileId)`** and without redacting `url` on gated blocks — allowing a spoofed `/_e` click beacon to leak any other creator's gated block `title` and secret `url`.
- **Fix:**
  - Scope strictly by `and(eq(blocks.profileId, input.profileId), inArray(blocks.id, validBlockIds))` and redact `url` whenever `gateConfig` is set.

### `P2-02` 🔴 Critical — Public Unlock, File Download & Form Submit Ignore Folder/Tab Visibility & Schedules
- **Where:** `src/lib/gates/unlock.ts`, `src/app/api/public/files/[blockId]/route.ts`, `src/app/api/public/forms/[blockId]/submit/route.ts:100-132`
- **Problem:**
  - All 3 public routes check only the block itself and ignore parent folder (`parentFolderId`) and tab (`tabId`) `isHidden`, `deletedAt`, `isVisible`, and schedule windows.
- **Fix:**
  - Enforce a shared `isBlockPubliclyAccessible` helper checking block + parent folder + tab + profile suspension + workspace full access across all 3 endpoints.

### `P2-03` 🟠 High — Missing Schedule/Gate Controls on Create & Leaked Private `filename`
- **Where:** `src/components/dashboard/block-editor-panel.tsx`, `src/components/dashboard/v1-block-composer.tsx`, `src/lib/renderer/html.ts`, `src/lib/renderer/view-model.ts`
- **Problem:**
  - Blocks cannot be created with an initial Schedule or Access Gate (forcing ungated public creation first), and gated `FILE_DOWNLOAD` blocks leak `fileMeta.filename` in public HTML.
- **Fix:**
  - Support `publishAt`, `unpublishAt`, and `gate` in `block.create` + Studio creation UI, and strip `fileMeta.filename` on gated `FILE_DOWNLOAD` blocks.

### `P2-04` 🟠 High — Event-Loop Blocking `scryptSync`, Missing `LEAD_GATE` Protections & Premature Click Beacon
- **Where:** `src/lib/gates/unlock.ts:30, 46`, `html.ts`
- **Problem:**
  - Synchronous `scryptSync` blocks the main Node event loop; `LEAD_GATE` skips `isDisposableEmail` & honeypot; `calculateAgeFromDob` lacks upper age sanity bound; gated button `pointerdown` fires `CLICK` beacon prior to unlock.
- **Fix:**
  - Use async Promise-wrapped `crypto.scrypt`, add `isDisposableEmail` + honeypot to `LEAD_GATE`, bound DOB years realistically, and fire `CLICK` only after unlock.

### `P2-05` 🟡 Medium — Fixed Schedule Reconcile Lookback & Orphaned BullMQ Delayed Jobs
- **Where:** `src/lib/scheduling/schedule-purge.ts:142-144`, trash/account/prospect deletion paths
- **Problem:**
  - Fixed 360s lookback misses transitions after >6-minute outages, and bulk block deletions leave orphaned delayed `schedule-purge` jobs in BullMQ.
- **Fix:**
  - Persist a `lastReconciledAt` watermark and remove delayed jobs whenever blocks are bulk-deleted.

---

## 5. v1.1 Phase 3 Defects — Custom Domains, QR Studio & Branded Shortlinks

### `P3-01` 🔴 Critical — Downgrading `PRO` → `STARTER` Never Deactivates Custom Domains
- **Where:** `src/app/custom-host/route.ts:87-116, 139-175`, `src/server/trpc/routers/domain.ts:160-252`
- **Problem:**
  - `handleCustomHostRequest` checks Lite mode (`!isWorkspaceFullAccess`) **but never checks `workspace.plan === "PRO"`**, so workspaces downgraded to Starter (\$5/mo) keep serving white-label Pro domains (`PROFILE` and `SHORTLINK`) indefinitely; `SHORTLINK` root `/` redirect also skips `isSuspended` and `PROSPECT` checks; `domain.attachTarget` and `domain.verify` omit `plan === "PRO"`.
- **Fix:**
  - Require `workspace.plan === "PRO"` in `custom-host` (302-redirecting non-Pro `PROFILE` domains to `PUBLIC_URL/<slug>`), validate `isSuspended` & `PROSPECT` on `SHORTLINK` `/` root redirects, gate `domain.attachTarget`/`verify` on `PRO`, and purge domain caches on plan downgrade.

### `P3-02` 🔴 Critical — QR Studio Center Logo (`logoUploadId`) & `BLOCK` Target Type Are Unwired
- **Where:** `src/server/trpc/routers/qr.ts:33, 55-81, 122-248, 302-378, 418-422`, `src/lib/qr/generator.ts:137-236, 322-387`, `src/components/dashboard/growth-tools-panel.tsx:651-655`
- **Problem:**
  - `qrRouter` never validates `logoUploadId` ownership, never loads the logo from `uploads`/R2, and never passes `logoDataUri` to `buildQrSvg`, while `GrowthToolsPanel` has no logo picker UI.
  - `qrTargetInputSchema` accepts `"BLOCK"`, but `qr.create`, `qr.update`, `handleDynamicQrRedirect`, and `GrowthToolsPanel` have zero `"BLOCK"` logic or UI.
- **Fix:**
  - Wire `logoUploadId` validation + safe data-URI loading + Studio logo picker, and implement end-to-end `"BLOCK"` target selection and dynamic resolution.

### `P3-03` 🟠 High — Bot Traffic & Unthrottled Writes Inflate `clickCount` / `scanCount` & Pollute Analytics
- **Where:** `src/lib/shortlinks/service.ts:141-163`, `src/lib/qr/generator.ts:389-411`, `src/lib/analytics/beacon.ts:171-208`
- **Problem:**
  - Synchronous `click_count + 1` / `scan_count + 1` DB updates run on every `GET` before bot filtering or deduplication, and `enqueueServerAnalyticsEvent` lacks 30-min Redis dedup and treats empty `User-Agent` as `"Mozilla/5.0"`.
- **Fix:**
  - Apply bot filtering (including empty UA) and 30-min Redis dedup before incrementing counters and enqueueing events.

### `P3-04` 🟠 High — Cloudflare SaaS Missing Timeouts, Quota Race, Orphaned Hostnames & Host Parsing Bugs
- **Where:** `src/lib/domains/cloudflare-saas.ts:37-98, 225-332, 525-558`, `src/server/trpc/routers/domain.ts:59-157, 277-284`, `src/app/custom-host/route.ts:75-85`
- **Problem:**
  - No `AbortSignal.timeout(...)` on Cloudflare SaaS API calls; `domain.create` lacks `FOR UPDATE` workspace lock and leaks Cloudflare hostnames on DB insert failure; `domain.delete` swallows Cloudflare delete errors and leaks free-tier quota slots; `stripPortAndNormalizeHost` breaks IPv6/multi-host headers; `pollPendingCustomDomains` lacks `orderBy(asc(lastCheckedAt))`; pending-domain `404` omits `Cache-Tag: d-${domain.id}`; `normalizeAndValidateHostname` omits `S3_PUBLIC_BASE_URL` host & punycode/watchlist checks.
- **Fix:**
  - Add timeouts, workspace lock, rollback/retry cleanup for Cloudflare hostnames, IPv6-safe `stripPort`, ordered verification polling, `Cache-Tag: d-${domain.id}` on known pending domains, and CDN/punycode/watchlist hostname guards.

### `P3-05` 🟠 High — Trust & Safety Gaps, Self-Redirect Loops & Unverified Shortlink Domains
- **Where:** `src/server/trpc/routers/shortlink.ts:88-135, 253-263`, `src/server/trpc/routers/qr.ts:197-205, 339-348`, `src/lib/shortlinks/service.ts:180-219`
- **Problem:**
  - Skips `evaluateContentRules`; allows self-referential `/s/*` and `/q/*` redirect loops; allows binding shortlinks to unverified (`PENDING_DNS`/`FAILED`) custom domains; `rescanActiveShortLinks` lacks `orderBy(asc(updatedAt))` and abuse review queueing.
- **Fix:**
  - Run `evaluateContentRules`, reject internal/self redirect chains, require `ACTIVE` custom domains, and order + report unsafe shortlinks on nightly rescan.

### `P3-06` 🟡 Medium — QR `SHORTLINK` Target Bypass, `qr.update` State Corruption, Quota Races & List N+1 CPU Work
- **Where:** `src/server/trpc/routers/qr.ts:60-85, 106-116, 170-171, 208-219, 294-366`, `src/lib/qr/generator.ts:383-386`, `src/lib/shortlinks/service.ts:14`, `src/components/dashboard/growth-tools-panel.tsx:138-140`
- **Problem:**
  - `SHORTLINK`-targeted QRs store/redirect to raw `destinationUrl` instead of the shortlink URL (bypassing retargeting & `clickCount`); `qr.update` allows null FK target switches, stale FKs on `CUSTOM_URL` switch, and `1.0:1` invisible contrast; missing `FOR UPDATE` quota locks & `23505` collision retries; `CODE_PATTERN` allows `a--b`; `qr.list` runs N+1 synchronous SVG generation; `GrowthToolsPanel` fires all 3 list queries eagerly.
- **Fix:**
  - Route `SHORTLINK` QRs via shortlink URL / click accounting, tighten `qr.update` transitions & minimum contrast enforcement, lock quotas + retry `23505`, fix `CODE_PATTERN`, and lazy-load QR SVGs and inactive sub-tab queries.

---

## 6. v1.1 Phase 4 Defects — Encryption, Bulk CSV Seeder, Claim Reversal & Instagram Auto-Sync

### `P4-01` 🔴 Critical — Claim Reversal Leaks Instagram Connections, Breaks Shared Uploads, Leaves Old Redirects/PII, Clobbers Valid Grants & Deadlocks Paid Override UI
- **Where:** `src/lib/growth/claim-reversal.ts:72-313`, `src/components/admin/prospects-admin-client.tsx:1114-1124`
- **Problem:**
  - Never deletes `instagram_connections` on reversal (leaving the wrong claimant's OAuth token syncing onto the reversed/re-claimed profile and still mutable by the old claimant); moves `uploads` blindly even when shared by other profiles while missing `ig-mirror/` R2 uploads; fails to detach `short_links.profileId` / `qr_codes.profileId`, clean `form_submissions`, restore renamed `prospectSlug` / clear `slug_redirects`, or remove delayed `schedule-purge` jobs; clobbers valid remaining `TRIALING` or `COUPON` entitlements to `LITE`; and hides the `overridePaidCheck` UI checkbox when `dodoSubscriptionId != null` on a `LITE` workspace.
- **Fix:**
  - Atomically delete `instagram_connections` + prune `ig-mirror/` objects, check shared upload references, detach `short_links`/`qr_codes`, clear/handle `form_submissions`, restore `lockedClaim.prospectSlug` + delete stale `slug_redirects`, clear scheduled jobs, recompute remaining valid workspace entitlements, and expose `hasDodoSubscription` to the Admin UI.

### `P4-02` 🔴 Critical — Unbounded Memory Read, Missing Pixel-Bomb Guard, Missing Timeouts & R2 Leak in Instagram Sync
- **Where:** `src/lib/integrations/instagram.ts:136-223, 307-369, 391-588, 594-731`
- **Problem:**
  - `mirrorInstagramThumbnailToR2` lacks `https:`/SSRF host checks, buffers unbounded `resp.arrayBuffer()` before checking `UPLOAD_MAX_BYTES`, and calls `sharp(rawBuf)` without `{ limitInputPixels: env.UPLOAD_MAX_INPUT_PIXELS }`; zero `AbortSignal.timeout(...)` on all 6 Meta/CDN fetches; synchronous 12-post sync inside HTTP requests; permanent R2 + `uploads` leak as old posts roll off or on `disconnect`; missing `orderBy` in `syncAllEnabledInstagramConnections`; missing `gt(tokenExpiresAt, now)` + `orderBy` in `refreshExpiringInstagramTokens` (dead-token starvation); unvalidated `post.permalink` and missing `evaluateContentRules` on captions.
- **Fix:**
  - Add `https:` + SSRF-safe host validation, streamed byte cap, `limitInputPixels`, and `AbortSignal.timeout(...)`; offload sync to BullMQ; prune obsolete `ig-mirror/` R2 objects + `uploads` rows on sync/disconnect; add `orderBy` and `gt(tokenExpiresAt, now)` to worker sweeps; validate `permalink` and run `evaluateContentRules`.

### `P4-03` 🟠 High — Non-Atomic OAuth CSRF Nonce, Missing Callback Ownership Re-Check & Silent Error / Wrong Profile Redirect
- **Where:** `src/lib/integrations/instagram.ts:100-130, 371-382, 525-540`, `src/app/api/integrations/instagram/callback/route.ts:14-97`, `src/app/dashboard/page.tsx:33-67`, `src/components/dashboard/workspace-studio.tsx:111-123`
- **Problem:**
  - Separate `GET` + `DEL` instead of atomic `GETDEL`; callback skips DB re-check of `profileId` ownership & full-access state; dashboard ignores `?ig=connected` / `?ig_error=...` and drops `profileId` (resetting multi-profile Pro users to Profile #1); block upsert uses unlocked `parseInt(orderKey)`, `tabId: null`, and desynced `layout`.
- **Fix:**
  - Use `redis.getdel`, re-verify profile ownership & full access in callback, pass `profileId` and render `ig` / `ig_error` banners in Studio, and lock/align `orderKey`, default `tabId`, and `layout`.

### `P4-04` 🟠 High — Bulk CSV Seeder Stuck `PROCESSING` Batches, Plaintext Tokens in Cache Redis & CSV Quote Bug
- **Where:** `src/lib/growth/bulk-prospects.ts:41-96, 225-487`, `src/worker/queues.ts:221-230`, `src/server/trpc/routers/admin.ts:615-669`, `src/components/admin/prospects-admin-client.tsx:131, 630-643`
- **Problem:**
  - Worker restart leaves batches permanently stuck in `PROCESSING` (and failed `queue.add` leaves orphaned `QUEUED` rows); raw claim URLs live in plaintext in evictable `redis-cache` and UI shows `"Download DM CSV"` even after TTL expiry; `parseCsvRecords` toggles `inQuotes` on mid-field quotes; missing rate/concurrency limit on `startBulkProspectImport`.
- **Fix:**
  - Add stale-`PROCESSING` recovery + enqueue rollback, encrypt ephemeral CSV payloads in Redis + return `csvAvailable` to UI, enforce RFC 4180 field-start quotes, and cap concurrent active batches.

### `P4-05` 🟠 High — Loose `TOKEN_ENCRYPTION_KEY` Base64 & Envelope Hex Validation
- **Where:** `src/config/env.ts:250-258`, `src/lib/trust/encryption.ts:10-65`
- **Problem:**
  - `Buffer.from(v, "base64")` silently ignores non-base64 characters and `env.ts` omits `.trim()` before regex matching; `decryptSecret` skips strict hex validation on envelope parts.
- **Fix:**
  - Trim and enforce canonical 44-char base64 or 64-char hex on `TOKEN_ENCRYPTION_KEY`, and validate even-length hex on all envelope parts in `decryptSecret`.

---

## 7. Cross-Phase Lifecycle & Analytics Gaps

### `XP-01` 🟠 High — `SHORTLINK_CLICK` & `QR_SCAN` Are Ignored in Analytics & Dropped When `profileId` Is Null
- **Where:** `src/lib/analytics/pipeline.ts:433-491`, `src/components/dashboard/analytics-panel.tsx:80-117`, `src/lib/shortlinks/service.ts:149-163`, `src/lib/qr/generator.ts:397-411`
- **Problem:**
  - `getProfileAnalytics` and `AnalyticsPanel` ignore `SHORTLINK_CLICK` and `QR_SCAN` rollups; events are dropped when `profileId = null`; `GrowthToolsPanel` exposes detailed counts in Lite mode.
- **Fix:**
  - Aggregate and display `shortlinkClicks` & `qrScans` in `getProfileAnalytics` / `AnalyticsPanel`, handle workspace-default attribution when `profileId` is omitted, and lock detailed counts in Lite mode.

### `XP-02` 🟡 Medium — `profile.delete`, Slug Rename & Billing Downgrades Leave Stale Domain Caches, QR URLs & R2 Objects
- **Where:** `src/server/trpc/routers/profile.ts:448-525, 895-932`, `src/lib/billing/plans.ts:199-218`
- **Problem:**
  - `profile.delete` leaves stale custom-domain Redis/edge caches and orphaned `ig-mirror/` R2 objects; slug rename leaves stale `PROFILE` QR `destination_url`s and unpurged `SHORTLINK` custom domains; workspace transitions to `LITE`/`STARTER` only purge `p-<profileId>` and miss `d-<domainId>`.
- **Fix:**
  - Invalidate custom domain Redis + `d-<domainId>` tags in `markWorkspaceProfilesDirty`, `profile.delete`, and slug rename; prune `ig-mirror/` objects on `profile.delete`; update `PROFILE` QR `destination_url` on slug rename.

---

## 8. Hardcoding & Config-Drift Register (v1.0 Phase 4 + v1.1 Phases 1–4)

| Scope | File & Line | Hardcoded Literal / Drift | Target Source |
| :--- | :--- | :--- | :--- |
| v1.0 P4 | `src/lib/billing/dodo.ts:77` & `webhooks.ts:105` | Webhook tolerance `300`s, fallback cycle `365 : 30` days | Env config |
| v1.0 P4 | `src/lib/billing/lifecycle.ts:88-179, 303` | Milestone day arrays (`30,14,7,3,1`, etc.), `30 * DAY_MS` views window, error slice `500` | Config constants / `env.ts` |
| v1.0 P4 | `src/lib/billing/reminders.ts:214, 324` | Hardcoded `"top 5 links"` in `LITE_T0` email & in-app banner | `${env.LITE_MAX_LINKS}` |
| v1.0 P4 | `src/components/dashboard/billing-panel.tsx:20-29, 338, 379, 465` | Only 8 `COMMON_TIMEZONES`, `.slice(0, 4)` clipping plan features, hardcoded `"10:00 AM"` & `"30-day"` copy | `Intl.supportedValuesOf("timeZone")`, full `plan.features`, server props |
| v1.0 P4 | `src/app/api/e/route.ts:14` & `pipeline.ts:60, 508, 551` & `hard-delete.ts:565` | `2048` byte cap, partition offsets `[-1..2]`, top links/referrers `.limit(10)`/`.limit(8)`, `.limit(100)` without `orderBy` | `env.ts` + deterministic `orderBy` |
| v1.0 P4 | `data/pricing-plans.json:6, 20-21, 31` | Stale v1.0 copy (`"All 6 block types & 6 link card layouts"`, `"6 curated themes"`) & static `profileLimit` | Updated v1.1 feature matrix + `DEFAULT_*_PROFILE_LIMIT` |
| v1.1 P1 | `src/components/dashboard/v1-block-composer.tsx:66` | Default countdown `"2027-01-15T18:00"`, item caps `10`/`8` vs schema `15`/`10` | Relative future date + shared schema constants |
| v1.1 P1 | `src/components/dashboard/appearance-panel.tsx:216, 569` | Split `46%`, scrim default `0.35` (vs renderer `0.55`) | Shared theme token/schema defaults |
| v1.1 P1 | `src/components/dashboard/tabs-and-trash-bar.tsx:254` | Hardcoded `"30 days"` copy | `BLOCK_TRASH_RETENTION_DAYS` prop |
| v1.1 P1 | `src/server/trpc/routers/tab.ts:11` & `form.ts:46, 114` | Hardcoded `RESERVED_TAB_SLUGS`, `.limit(5000)` | `data/reserved-slugs.json` & env/pagination |
| v1.1 P2 | `src/lib/gates/unlock.ts:22`, `bio.ts`, `schedule-purge.ts:143` | `SCRYPT_KEYLEN = 64`, `minAge` `13–25`/`18`, `+ 60`s lookback buffer | Shared schema/env config + `lastReconciledAt` |
| v1.1 P3 | `src/app/custom-host/route.ts:111, 171`, `cloudflare-saas.ts:535`, `shortlinks/service.ts:16, 68, 192` | `s-maxage=300`, `.limit(100)`/`.limit(500)`, random code length `7`/`8`, hardcoded `https://` | Env config + `PUBLIC_URL` scheme in dev/test |
| v1.1 P3 | `src/lib/qr/generator.ts:146-152, 239-241, 259, 289`, `qr.ts:387`, `growth-tools-panel.tsx:361, 452, 1002, 1113, 1368, 1571` | `"Scan to open"` vs `"Scan me"`, pill width heuristic, PNG bounds `256`/`1024`/`2048`, fallbacks `?? 100`/`500`/`5` | `data/qr-styles.json` & server-returned limits |
| v1.1 P4 | `src/lib/integrations/instagram.ts:221, 334, 612, 671, 699` & `instagram-sync-card.tsx:136` | `.resize({ width: 640 })`, `60 * 86400` TTL, `.limit(200)`/`.limit(100)`, `"every 6 hours"` | `UPLOAD_VARIANT_WIDTHS` (`md`), env sweep limits & dynamic interval label |
| v1.1 P4 | `src/server/trpc/routers/admin.ts:618-621` & `prospects-admin-client.tsx:342, 415, 558-559, 941-942` | `500_000` CSV cap, `min={7} max={365}`, fallbacks `?? 100` / `?? 50` | `env.ts` / server props |

---

## 9. Unified Remediation Schedule (4 Waves)

1. **Wave 1 — Security, Billing Integrity & Cross-Tenant Isolation (🔴 Critical Blockers):**
   - **v1.0 Phase 4:** `V1P4-01` (transactional/retryable Dodo webhook idempotency + block `pending` plan escalation + strict workspace matching), `V1P4-02` (cancel Dodo subscription on account delete + 30-day self-service restore), `V1P4-03` (transactional analytics flush with Redis re-queue + partition guard + `/api/e` stream cap + referral validation).
   - **v1.1:** `P2-01` (analytics IDOR), `P2-02` (public route tab/folder visibility), `P1-02` (Turnstile form submit + CSP), `P1-04` (private R2 bucket & `HeadObject`), `P1-06` (BullMQ `:` jobId fix + `FORM`/`INSTAGRAM`/`vcardConfig` safety scans), `P1-07` (email HTML escaping + bounce check), `P4-01` (claim reversal Instagram/upload/entitlement cleanup), `P4-02` (Instagram SSRF/byte-cap/`limitInputPixels`/timeouts), `P4-05` (`TOKEN_ENCRYPTION_KEY` strict validation).
2. **Wave 2 — Plan Entitlements, Billing Lifecycle & Unwired Spec Deliverables:**
   - **v1.0 Phase 4:** `V1P4-04` (preserve promo floor on early cancel, distinguish `dispute.*` vs `refund.*`, block `disputeFlaggedAt` & duplicate `ON_HOLD` checkouts, purge cache on plan tier change), `V1P4-05` (keyset pagination in `runEntitlementLifecycle`, `localHour >= targetHour` send window, timezone-formatted banners, Dodo/Resend timeouts, paginated reconciliation alerts), `V1P4-06` (webhook body cap, Resend `svix-id` dedup & hard-bounce filter, unsubscribe HTML escape, Pro pixel gating, Safe Browsing email alerts, local-midnight analytics window).
   - **v1.1:** `P3-01` (`PRO` → `STARTER` custom domain deactivation), `P3-02` (QR center logo + `BLOCK` target), `P1-01` (`BlockEditForm` for all 12 v1.1 types + composer gaps), `P1-03` (hidden tab leak), `P1-05` (folder/tab move cascade), `P1-09` (`tabRouter` locks/invariants + UI), `P2-03` (schedule/gate on create + hide gated filename).
3. **Wave 3 — Edge Caching, Concurrency, Queues & Cross-Phase Analytics:**
   - `P3-03` (bot-filtered deduped shortlink/QR counters), `P3-04` (Cloudflare SaaS timeouts, quota lock, orphan cleanup, IPv6 host strip, polling order, 404 cache tag), `P3-05` (content rules, redirect-loop guard, active domain check, rescan ordering), `P3-06` (QR `SHORTLINK` routing, `qr.update` holes, lazy SVG), `P4-03` (`GETDEL`, callback re-check, `ig_error` & `profileId` UI), `P4-04` (bulk CSV zombie recovery, encrypted Redis CSV, quote parser), `P2-04` (async `scrypt`, `LEAD_GATE` protections, DOB bounds, click beacon timing), `P2-05` (`lastReconciledAt` + orphan delayed jobs), `XP-01`, `XP-02`.
4. **Wave 4 — Zero-Hardcoding Cleanup, Pricing/Copy Sync, Regression Tests & Full Verification:**
   - Resolve all Section 8 items (including updating `data/pricing-plans.json` for v1.1 parity), fix `P1-08` & `P1-10` (custom-domain links, preview drift, countdown CTA, CSV history, duplicate name length), add regression tests for every Critical/High defect, and run full verification (`typecheck`, `lint`, `test`, public JS/HTML budget check, secret-free Docker Compose boot, and live browser QA).
