# Linklease — Architecture & Implementation Plan (v3)

> **Status:** Pre-implementation blueprint, revision 3 (2026-12-22). No code has been written yet.
> **What changed from v2:**
> - Expired pages now drop to a "Lite" page with a **Made with Linklease** badge instead of going offline.
> - Hosting is sized for **3–4k users** on the cheapest Hetzner setup that can carry it.
> - Public pages are rendered as plain HTML.
> - A concierge pilot gates the growth engine.
> - Analytics tables are partitioned from day 1.
> - v1.0 scope has been cut.
> - Fixes from the principal-engineer review are applied (see §12).
>
> **Supersedes:** `docs/LINK_IN_BIO_ANALYSIS_AND_BLUEPRINT.md` Part 4 (free tier, \$3/mo, Stripe). That document is kept only as competitive research.
> **Target scale (this plan):** **3,000–4,000 active creators**, about 6–8M public bio views a month. There is a clear upgrade path to 15k (§6.3).

---

## 1. Locked Decisions

| Area | Decision | Notes / Guardrails |
| :--- | :--- | :--- |
| Brand & repo | **Linklease**: all code, copy and presets are original | Captured Liinks files move to a git-ignored `_reference/` folder on Day 1 of Phase 1 and are never deployed. |
| Design system | **Airbnb design principles** with warm terracotta (`#E05A47`) accent | Crisp `#FFFFFF` canvas, `#F7F7F7` subtle surfaces, `#222222` ink, 1px `#EBEBEB` hairlines, generous whitespace, Plus Jakarta Sans typography, pill controls, soft layered elevation. All tokens centralized in CSS variables; zero hardcoded values. |
| Outbound growth | **Private preview link → Claim link → promo grant** | Unclaimed pages are reachable **only** at `/p/<previewToken>`. The public slug returns 404 until the page is claimed (§3.2). |
| Growth validation | **Concierge pilot before building the growth engine** | 30–50 hand-built pages, DM'd in weeks 2–3. Go/no-go thresholds are in §3.1. |
| Promo | **Pro for 180 days by default** (some batches at 90 days); one promo per workspace | When the promo ends unpaid, the page drops to **Lite** (§5.2). If the creator pays, the renewal CTA defaults to Starter. |
| Organic trial | **14 days, no card** | Page goes live immediately but stays `noindex` until the email is verified. |
| **After expiry** | **"Lite" page with a "Made with Linklease" badge** (decided 2026-12-22) | Page stays online, nothing is deleted, and it works as a viral ad instead of a dead bio link (§5.2). |
| Pay-early window | Checkout only appears in the **last 30 days of a promo** or the **last 7 days of a trial** | Keeps Dodo's `trial_period_days` ≤ 30. |
| Billing | **Dodo Payments** (Merchant of Record) | Global cards plus Indian UPI and UPI Autopay; VAT/GST handled by Dodo. |
| Pricing | **USD:** Starter \$5/mo (\$48/yr), Pro \$12/mo (\$120/yr). **INR (recommended):** Starter **₹249/mo** (₹1,999/yr), Pro **₹499/mo** (₹4,999/yr), GST-inclusive display | Annual plans pushed hardest. INR is final only after checking Dodo's fixed per-transaction fee in Week 0. |
| **Hosting** | **One Hetzner CX33** (4 vCPU / 8 GB / 80 GB), **Nuremberg or Falkenstein**, about **€8.99/mo including IPv4** | §6.2 explains why, lists fallbacks and gives the scale path. |
| Public rendering | **Plain-HTML route handler** (no App Router hydration on public bios) | JS budget under 10 KB. The RSC cache-poisoning risk can't occur. |
| Framework versions | **Latest stable at scaffold time** (Next.js 16.x today) | Check versions on Day 1. |
| Scope | **v1.0 (about 10 weeks, solo) → v1.1 → v1.2** | Cut list in §10. |

---

## 2. Verified Technical Findings & Design Consequences

| # | Finding | Design consequence |
| :--- | :--- | :--- |
| 1 | **Next.js 16**: `middleware.ts` is now **`proxy.ts`**; caching uses `cacheComponents` / `'use cache'` / `updateTag`. Next.js 15 maintenance ends 31 Jan 2027. | Use `proxy.ts` for host routing (`app.` vs root vs custom domains). **Don't use the Next.js data cache for public pages** (finding 3). |
| 2 | Any hydrated App Router page ships about 85–100 KB of base JS. Liinks ships about 1.5 MB. | Public bios are rendered by a **route handler** that returns `renderToString(<ProfileRenderer/>)` HTML plus a small vanilla script of about 5 KB (beacon, folder toggle, lazy embeds). Studio uses the same React components on the client. |
| 3 | Cloudflare **ignores `Vary`**. Next.js serves HTML and RSC on the same URL, which can poison the cache. | Route-handler HTML has no RSC variant, so the problem goes away on public pages. Keep a Cache Rule that **bypasses on the `RSC` header or `_rsc`** anyway, for safety. |
| 4 | **Purge by Cache-Tag works on all plans**, including Free. Free is limited to about 5 purge requests/min with ≤100 tags per request. | A **purge batcher** runs every 15 s with up to 100 tags per request. It has a backlog queue and an alert. Hostname/prefix purge is the emergency lever. |
| 5 | Two cache layers (Next.js plus CDN) get invalidated in different ways. | **Cloudflare is the only HTML cache.** Origin renders straight from Postgres; at about 5% miss rate that's cheap. No fortedigital handler is needed until there are multiple replicas. |
| 6 | A short `s-maxage` makes every Cloudflare location revalidate often. | Use `s-maxage=86400` + `stale-while-revalidate=86400` + `stale-if-error=86400`, **Tiered Cache on (free)**, and purge as the real invalidation. |
| 7 | Cloudflare doesn't cache responses that set cookies. | The public route **never sets cookies**. A test checks that `cf-cache-status: HIT` appears on the second request. |
| 8 | Dodo supports `trial_period_days`, UPI Autopay, Standard Webhooks, and dispute/refund events. | Test UPI Autopay with a ≤30-day trial in **Week 0** (for a possible ₹1–2 authorisation charge and how the mandate's start date is shown). |
| 9 | BullMQ needs Redis `noeviction`; a cache wants `allkeys-lru`. The policy is per instance. | Two Redis containers: `redis-queue` (noeviction, AOF) and `redis-cache` (allkeys-lru, no persistence, small). |
| 10 | Resend supports `Idempotency-Key`; **SES doesn't**. | **Resend only.** |
| 11 | Google Safe Browsing Lookup v4 is for **non-commercial** use only. | Use **Google Web Risk API**. Nightly re-scans use the **Update API** (a local hash-prefix list) to keep billed lookups low. Check pricing in Week 0. |
| 12 | Hetzner (2026): CPX/CCX cost about 2.4–3× more since 15 Jun 2026. CX/CAX only rose about 1.3×. CX/CAX stock is **often "not available"**. | Use the CX line, order in Week 0, and build **multi-arch (amd64 + arm64)** images so CAX works as a fallback. |
| 13 | DPDP §3(c)(ii) excludes personal data **made public by the person themselves**. GDPR has no such exemption. | Outbound seeding is **India-first**. EU creators need a legitimate-interest assessment, and legal sign-off is still needed. |

---

## 3. Outbound Growth Engine

### 3.1 Concierge pilot (weeks 2–3) — go/no-go gate
- Hand-build **30–50 pages** with the v0 renderer and seed data by hand.
- DM each creator a private preview link and a claim link. Track the **DM reply rate**, **preview opens** and **claims**.
- **Go:** claim rate ≥ **5% of DMs** (or ≥ 25% of replies). **Iterate:** 2–5%; change the message, niche or offer and re-run 30 more. **Rethink:** < 2% after two rounds.
- Also record which DMs land in Instagram "Requests" and the account's sending limits. This sets your realistic outreach throughput.

### 3.2 Seeding & privacy-first previews
- Prospect pages are reachable **only at `/p/<previewToken>`**, always `noindex`. `linklease.co/<slug>` is reserved but **returns 404** until claimed. This removes the impersonation risk.
- **Importer (v1.0):** one source URL at a time (Linktree and generic website first; Beacons/Liinks if time allows). SSRF-hardened: private IPs blocked after DNS resolution, 5 s timeout, 2 MB cap, no redirects into private ranges. Polite: identifying User-Agent, respects robots.txt, rate-limited. **Instagram is never scraped.**
- **Niche templates** and **Duplicate profile**.
- Target: about **60 seconds per prospect page**. Bulk CSV creation is deferred to v1.1.

### 3.3 Lifecycle

```mermaid
flowchart LR
    subgraph Seed["1. Founder seeding"]
        A1["Create prospect via importer or template\nstatus PROSPECT, private /p/token only"]
        A2["DM creator preview URL + claim URL"]
        A1 --> A2
    end

    subgraph Claim["2A. Claim"]
        C1["Creator opens /claim/:token"]
        C2["Own email + password or Google\nverify 6-digit code"]
        C3["Atomic transaction:\ncreate or attach user, move profile,\nwrite promo grant, invalidate token"]
        C4["Slug goes live and indexable"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph Out["2B. Opt-out or timeout"]
        R1["/claim/:token/remove or 30-day TTL"]
        R2["Delete prospect, free slug,\nrecord opt-out hash if removed"]
        R1 --> R2
    end

    subgraph Org["2C. Organic signup"]
        O1["/signup, no card, Turnstile"]
        O2["With coupon: PROMO\nWithout: 14-day TRIAL"]
        O1 --> O2
    end

    A2 --> C1
    A2 --> R1
    C4 --> E["Entitlement engine"]
    O2 --> E
    E --> P["Dodo checkout\nfinal 30d promo / 7d trial"]
    E --> L["Lite page at expiry\nMade with Linklease badge"]
    L --> P
```

### 3.4 Promo grants & coupons
- **The claim token carries the grant itself** (`plan`, `durationDays`), so claims don't reserve coupons. At claim time a `promo_grants` row is written (`source = CLAIM`, `claim_id`) for reporting.
- **Standalone coupons** (organic signup or billing page): Crockford Base32 `LL6M-XXXX-XXXX`, batches with `batchTag`, `durationDays`, CSV export. Redemption is atomic: `UPDATE … WHERE status='AVAILABLE' AND redeemed_count < max_redemptions AND (redeem_by IS NULL OR redeem_by > now()) RETURNING *`, plus a `promo_grants` insert in the same transaction.
- **Anti-stacking:** `UNIQUE (workspace_id)` on `promo_grants`, and **one owned workspace per user in v1.0** (`UNIQUE (owner_id)` on `workspaces`).
- Rate limits: coupon redemption 5 per 15 min per IP + user; `/claim/:token` 10/min/IP.

### 3.5 Claim edge cases

| Claimant situation | Result |
| :--- | :--- |
| New email | Create user + workspace, move profile, write promo grant → `PROMO`. |
| Existing user, no promo yet, `TRIALING` | User must **log in normally** if the account has a password+2FA or Google login (the email code alone isn't enough). Move profile, write grant; promo replaces trial. |
| Existing user who already had a promo | Move profile, no grant. Show "Page added to your account." Admin is notified. |
| Existing paid user | Move profile if within the profile limit, otherwise prompt to upgrade. No grant. |
| Existing user on **Lite** | Move profile, no grant (one promo per workspace). Show the reactivation CTA. |
| Token used / expired / removed | Friendly dead-end page with a "Create your own page" CTA. |

### 3.6 Claim-hijack protection
- Tokens are 32 random bytes, stored as SHA-256 hashes, single use, 30-day TTL.
- The email must be verified **inside** the claim flow (6-digit code, 10-minute expiry, 5 attempts) before the transaction commits.
- Wrongful claims are reversed manually by an admin through an audited SQL runbook. A self-serve reversal UI is v1.1.

### 3.7 Admin outreach funnel
`/admin/prospects`, per prospect and per batch: `CREATED → PREVIEW_VIEWED → CLAIMED → ACTIVE (>50 views) → CONVERTED_TO_PAID`, plus `OPTED_OUT`, `EXPIRED_RECYCLED`, `LITE`.

---

## 4. Trust & Safety (v1.0)

A single phishing page can get `linklease.co` flagged, which breaks **every** customer's link, Lite pages included.

| Control | Implementation |
| :--- | :--- |
| Signup abuse | Turnstile on signup, claim and forms; Redis rate limits per IP/ASN; disposable-email blocklist. |
| Link scanning | Every saved URL checked with **Web Risk API**; verdicts cached in `link_scans`; nightly re-scan via the Update API; flagged links are disabled and the profile is queued for review. Lite pages are scanned too. |
| Indexing gate | Organic pages are `noindex` until the email is verified. Prospects are never indexable (private preview only). |
| Content rules | Keyword/domain blocklist (crypto-doubling, credential phishing, shortener chains) → held for review. |
| Slug policy | Reserved list, brand/celebrity watch list, homoglyph check (Latin vs Cyrillic look-alikes). |
| Reporting | "Report" link on every public page → `abuse_reports` → admin queue → one-click **suspend** (shows a neutral "unavailable" page). |
| Monitoring | Weekly automated check of `linklease.co` in Safe Browsing / Transparency Report, with alerts. |

---

## 5. Entitlements, Lite Mode, Billing & Reminders

### 5.1 Single source of truth
The public page state is decided **in this order**:
1. `is_suspended` → "unavailable" page.
2. Profile belongs to a `PROSPECT` workspace → slug returns 404 (only `/p/<token>` works).
3. `now() < access_expires_at` **or** `now() < grace_ends_at` → **Full** page.
4. Otherwise → **Lite** page.

`subscription_status` (`PROSPECT | TRIALING | PROMO | ACTIVE | ON_HOLD | LITE`) only describes the state, for the UI, reminders and analytics. Entitlement sources only move dates:
- Trial: `access_expires_at = signup + 14d`.
- Promo grant: `access_expires_at = grant + durationDays`.
- Dodo `subscription.active/renewed`: `access_expires_at = current_period_end + 1 day`.
- Dodo `on_hold` / `payment.failed`: `grace_ends_at = now + 3 days`.
- Dodo dispute opened / chargeback: access ends immediately, the account is flagged for review, and the page drops to Lite.

**A paying customer must never drop to Lite because a webhook was late.** Before moving a workspace that has a `dodo_subscription_id` to Lite, the worker **calls the Dodo API right then** and applies the live state.

### 5.2 Lite mode (after expiry)
| Aspect | Lite behaviour |
| :--- | :--- |
| Availability | Page stays **online and indexable** at the same slug. Nothing is deleted. |
| Branding | Sticky **"Made with Linklease"** footer badge linking to `/signup?ref=<slug>`, tracked as a referral source. |
| Content | Avatar, name, bio, socials row, and the **first 5 visible links** (the creator chooses which 5). Other blocks are hidden, not deleted. |
| Theme | Falls back to a neutral Linklease Lite theme. Custom themes, fonts, shaders and button styles return on reactivation. |
| Disabled | Embeds, forms, tracking pixels, extra profiles (read-only), custom domain (v1.1), and Pro features. |
| Analytics | Still collected. Studio shows totals only ("1,240 views this month"); the detailed dashboard is locked as a conversion hook. |
| Studio | Read-only except choosing the 5 Lite links and the **Reactivate** CTA (Dodo checkout). |
| Reactivation | Payment instantly restores the full page from saved data; the profile is purged from the CDN. |

### 5.3 Dodo integration
- `checkoutSessions.create` (USD or INR product); `trial_period_days = ceil(remaining free days)`, always ≤ 30 because of the pay-early window.
- Webhooks: Standard Webhooks signature check, de-duplicated by `webhook-id` in `billing_webhook_events`. **Order-independent:** on any event, fetch the current subscription state from Dodo and apply that.
- Handled events: `subscription.*`, `payment.*`, **`dispute.*`, `refund.*`**.
- A nightly reconciliation compares every subscribed workspace with Dodo, fixes drift and raises alerts.
- Customer Portal for mandate/card updates and cancellation.

### 5.4 Reminder cadence (email + in-app banner)
| State | Milestones | Notes |
| :--- | :--- | :--- |
| `PROMO` | T-30d, T-14d, T-7d, T-3d, T-1d | T-30d includes a stats recap; checkout CTA from T-30d. Copy: "Keep your full page — or it switches to Lite on <date>." |
| `TRIALING` | T-7d (tips), T-3d, T-1d | Checkout CTA from T-7d. |
| `ACTIVE` annual | T-7d renewal notice | |
| `ON_HOLD` | Day 0, Day 2, Day 3 | Page stays Full during the 3-day grace period. |
| `LITE` | T=0 "Your page is now Lite"; win-back at T+7d and T+30d | Win-back uses Lite traffic: "312 people visited your page this month — unlock your full page." |

**Rules:**
- Send **only the latest milestone crossed** and skip older missed ones (no bursts after an outage).
- Send at about **10:00 in the user's time zone** (`users.timezone`, captured at signup).

### 5.5 Exactly-once delivery (outbox)
1. An hourly `entitlement-lifecycle` job finds workspaces that crossed a milestone (indexed on `access_expires_at`, batches of 500).
2. `INSERT … subscription_notifications (status='PENDING') ON CONFLICT (workspace_id, cycle_end_date, milestone) DO NOTHING`.
3. The sender calls **Resend** with `Idempotency-Key = notification.id`, then marks the row `SENT`.
4. A retry sweeper re-sends `PENDING` rows older than 15 min (max 5 attempts, then `FAILED` + alert).
5. The Lite transition marks the profile dirty for the purge batcher.

Email: `mail.linklease.co` (SPF/DKIM/DMARC), RFC 8058 unsubscribe for non-transactional mail, and bounce/complaint webhooks that suppress sends.

---

## 6. Architecture & Deployment

```mermaid
flowchart TB
    subgraph CF["Cloudflare (Free plan)"]
        WAF["WAF + Turnstile + DDoS"]
        Rules["Cache Rules: cache public bio HTML,\nbypass app., auth, api, RSC header"]
        Edge["Edge cache + Tiered Cache\ns-maxage=86400, SWR, stale-if-error\nCache-Tag per profile"]
        R2["R2 + cdn.linklease.co"]
        Tunnel["Cloudflare Tunnel"]
    end

    subgraph VPS["Hetzner CX33 - Nuremberg/Falkenstein - Docker Compose via Coolify"]
        CFD["cloudflared"]
        Web["Next.js web\nproxy.ts: app. vs public vs custom host\npublic bios = HTML route handler"]
        Worker["Worker (BullMQ):\nreminders, purge batcher, analytics flush,\nimporter, link scans, images, reconciliation"]
        PG[("PostgreSQL 16\n+ WAL-G to R2")]
        RQ[("redis-queue\nnoeviction, AOF")]
        RC[("redis-cache\nallkeys-lru")]
    end

    subgraph Ext["External"]
        Dodo["Dodo Payments"]
        Mail["Resend"]
        WR["Google Web Risk"]
    end

    WAF --> Rules --> Edge --> Tunnel --> CFD --> Web
    Web --> PG
    Web --> RQ
    Web --> RC
    Web --> R2
    Web --> Dodo
    Worker --> PG
    Worker --> RQ
    Worker --> R2
    Worker --> Mail
    Worker --> WR
    Worker --> Dodo
    Worker --> CF
    PG --> R2
```

### 6.1 Hosts, rendering & caching contract
- **`app.linklease.co`**: Studio, auth, admin and checkout. Host-only cookies, `private, no-store`. Separating it from public pages means XSS in user content can't reach a session.
- **`linklease.co/<slug>`**: public bio from the HTML route handler. `Cache-Control: public, s-maxage=86400, stale-while-revalidate=86400, stale-if-error=86400`, `Cache-Tag: p-<profileId>, s-<slug>`. **Sets no cookies.**
- **`linklease.co/`** marketing, pricing and legal pages: normal Next.js pages (static).
- **Edits:** the Studio preview updates instantly; the server marks the profile dirty → purge batcher → public page updates in about **15–20 s**.
- **Scheduled content (v1.1):** saving a block with `publish_at`/`unpublish_at` queues delayed jobs that mark the profile dirty at those times.
- **Performance budget:** public JS < 10 KB, HTML < 30 KB, **field p75 LCP ≤ 1.5 s** (stretch goal 1.0 s), measured with `web-vitals` through the beacon.

### 6.2 Hosting choice for 3–4k users (cheapest viable)

**Chosen: Hetzner Cloud CX33**: 4 shared vCPU (x86), 8 GB RAM, 80 GB NVMe, 20 TB traffic. **€8.49 + €0.50 IPv4 = €8.99/mo**, excluding VAT.

| Why | Detail |
| :--- | :--- |
| Cheapest line | Since the 15 Jun 2026 price rise, CX (cost-optimised) is the cheapest by far: CPX32 is €35.49 and CCX13 is €42.99. CX23 (2 vCPU / 4 GB, €5.99) is too small for Postgres + Next.js + worker + 2 Redis + Coolify. |
| Region | **Nuremberg (nbg1) or Falkenstein (fsn1)**. CX costs the same in all EU locations; Helsinki's 15% cut only applies to CPX/CCX. Germany is about 20–30 ms closer to India than Helsinki, which helps Studio latency. US and Singapore have much worse pricing and only 1 TB / 0.5 TB of included traffic. |
| Capacity | At 3–4k creators: about 2.5 req/s average to the edge, under 1 render/s at the origin, about 5–10 beacon req/s at peak, about 18M raw event rows (90 days). Comfortable on 4 vCPU / 8 GB. |
| Memory plan | Postgres 2.5 GB (`shared_buffers` 2 GB), web 1 GB, worker 1 GB (CPU-capped via compose), redis-queue 256 MB, redis-cache 256 MB, Coolify about 1 GB, OS about 1 GB headroom. |
| Disk plan | About 25 GB OS/images/Coolify, about 10–15 GB Postgres incl. analytics; media lives on R2. Alert at 70%. |

**Availability fallback:** CX/CAX are often shown as "not available", so **order in Week 0** and keep the server (don't rescale; a rescale moves it to the current price list).
- If no CX33 is available: **CAX21** (4 Arm vCPU / 8 GB, €10.99 incl. IPv4). Images are built multi-arch from day 1.
- If neither is available: **CX43** (8 vCPU / 16 GB, €16.49).

**Monthly cost at 3–4k users:**
| Item | Cost |
| :--- | :--- |
| Hetzner CX33 + IPv4 | €8.99 (about \$10) |
| Cloudflare (Free plan, Tunnel, Tiered Cache, Turnstile) | \$0 |
| R2 (about 10–15 GB media + backups) | \$0–1 |
| Resend (Free → Pro once over 3k emails/mo) | \$0–20 |
| Web Risk API | \$0–5 (check in Week 0) |
| Domain | about \$1 |
| **Total** | **about \$11–37/mo** |

**Staging:** a CX23 (€5.99, billed hourly) created from the same compose file when needed and destroyed afterwards.

### 6.3 Scale path beyond 4k
| Trigger | Action |
| :--- | :--- |
| CPU > 60% sustained, or Postgres cache-hit < 99% | Move Postgres + redis-queue to a **second CX33** on a Hetzner private network (about +€9). |
| More than 8k creators | App box → CX43; DB box → CX43 (about €33 total). Add the fortedigital cache handler only if you go to 2+ web replicas. |
| More than 15k creators | Revisit: dedicated server or managed Postgres; PgBouncer. |

### 6.4 Backups & DR
- **WAL-G** continuous WAL archiving + daily base backups to a private R2 bucket → point-in-time recovery (RPO about 1 min). 14 days of PITR, 12 monthly base backups.
- **Monthly automated restore drill** into a throwaway container, with row-count checks.
- **RTO target < 1 h:** a documented runbook (new CX33 → compose up → WAL-G restore → tunnel switch), timed during the first drill.
- `stale-if-error` keeps cached public pages online while the origin is down (verified in staging during Phase 2).

### 6.5 Security & network
- **No inbound ports**: all traffic arrives through the Cloudflare Tunnel; SSH and the Coolify UI only over **Tailscale**. Hetzner firewall denies everything inbound.
- Better Auth with its default scrypt hashing (no extra native dependencies); admin accounts require **TOTP**; every admin action goes to `admin_audit_log`.
- AES-256-GCM for stored third-party secrets, with a versioned key.
- Strict CSP; **oEmbed is never rendered as provider HTML**: iframes are built from allow-listed URL patterns with `sandbox`. `custom_styles` are validated against a schema of tokens; raw CSS is never accepted.
- HSTS, secure cookies, CSRF protection on mutations; secrets only in Coolify env vars.
- Coolify is patched monthly and reachable only over Tailscale.

### 6.6 Delivery & operations
- **CI (GitHub Actions):** typecheck → lint → unit/integration tests → build **multi-arch** image → push to GHCR → Coolify deploy webhook.
- **Migrations:** expand/contract only (add → backfill → switch → drop in a later release), so deploys cause zero downtime.
- **Feature flags:** a small `feature_flags` table, cached in redis-cache.
- **Observability:** Sentry, Pino JSON logs, uptime checks (public page, `/api/health`, tunnel), and alerts on purge backlog, queue depth, disk at 70%, and a failed restore drill.

---

## 7. Analytics
- **Beacon endpoint:** a neutral path (`/_e`, not `/api/track`, which ad blockers block). It's lean: no auth, no DB, no session; it pushes to redis-queue only. Bot filtering by UA, plus 30-minute dedup on `(dailySaltedIpHash, uaHash, profileId)`. No raw IPs are stored.
- **Link clicks:** `sendBeacon` on `pointerdown`; the `<a href>` always points at the real URL, so navigation never depends on JS.
- **Storage:** `analytics_events` uses **native monthly range partitions from day 1**; **raw data kept for 90 days** (old partitions are dropped). A 5-second bulk flush from Redis.
- **Rollups:** `analytics_hourly_rollups` (permanent), grouped into days **in the creator's time zone** at query time, so IST "today" is correct.
- **Volume model (3–4k creators):** about 6–8M views + about 1–2M clicks a month, minus bots and duplicates → about **5–7M raw rows a month**, about 18M rows kept.

---

## 8. Privacy & Compliance (DPDP 2023 / GDPR)
- Privacy Policy, Terms, named **Grievance Officer**.
- Self-service **account deletion** (30-day soft delete, then hard delete including R2 objects) and **data export** (JSON + CSV).
- Prospect hygiene: **India-first seeding**, only public info, private preview URL only, 1-click removal, 30-day TTL, salted opt-out registry.
- **Consent banner for EU/UK visitors on creator pages that use tracking pixels**; pixels load only after consent. (Pixels are disabled on Lite pages.)
- *Get legal advice before scaling outbound seeding or seeding outside India.*

---

## 9. Data Model (Drizzle + PostgreSQL 16)

**Identity & tenancy**
- `users` (`email` citext unique, `email_verified_at`, `password_hash`, `role`, `timezone`, `totp_secret_enc`, `email_bounced_at`, `deleted_at`)
- `sessions`, `oauth_accounts` (Better Auth)
- `workspaces` (`owner_id` **UNIQUE** in v1.0, `plan`, `subscription_status`, `access_expires_at`, `grace_ends_at`, `dodo_customer_id`, `dodo_subscription_id`, `profile_limit`)
- `workspace_members` (`role`: OWNER | ADMIN | EDITOR)

**Growth & billing**
- `prospect_claims` (`claim_token_hash`, `preview_token_hash`, `profile_id`, `grant_plan`, `grant_days`, `source_url`, `created_by_admin_id`, `preview_views`, `claimed_by_user_id`, `claimed_at`, `expires_at`)
- `prospect_opt_outs` (`slug_hash`, `source_hash`, `opted_out_at`)
- `templates` (`name`, `niche`, `snapshot` jsonb, `is_active`)
- `coupons` (`code` unique, `batch_tag`, `plan_granted`, `duration_days`, `max_redemptions`, `redeemed_count`, `status` AVAILABLE | REDEEMED | REVOKED, `redeem_by`)
- `promo_grants` (`workspace_id` **UNIQUE**, `source` CLAIM | COUPON, `claim_id`, `coupon_id`, `user_id`, `plan`, `granted_until`, `created_at`)
- `billing_webhook_events` (`webhook_id` unique, `type`, `payload`, `processed_at`)
- `subscription_notifications` (`workspace_id`, `cycle_end_date`, `milestone`, `status`, `attempts`, `provider_message_id`; **UNIQUE (workspace_id, cycle_end_date, milestone)**)

**Bio engine**
- `profiles` (`slug` citext unique, `display_name`, `bio`, `avatar_upload_id`, `theme` jsonb with `v`, `seo` jsonb, `settings` jsonb, `lite_link_ids` uuid[], `is_noindex`, `is_suspended`)
- `slug_redirects` (`old_slug` citext unique, `profile_id`, `expires_at` +90 days)
- `blocks` (`profile_id`, `parent_folder_id`, `order_key` fractional index, `type`, `layout`, `title`, `url`, `thumbnail_upload_id`, `data` jsonb with `v`, `custom_styles` jsonb, `is_hidden`)
- `uploads` (`r2_key`, `mime`, `size`, `width`, `height`, `variants` jsonb)
- `forms`, `form_responses`, `subscribers` (UNIQUE `profile_id, email`)

**Trust, audit, analytics, ops**
- `link_scans`, `abuse_reports`, `admin_audit_log`, `feature_flags`
- `analytics_events` (monthly partitions, 90 days) + `analytics_hourly_rollups` (permanent)

**Versioned JSON:** `theme` and `block.data` carry `v`. They're validated with Zod **on write**; `migrateTheme` / `migrateBlockData` run on read and save; CI loads fixtures of every past version.

**Added in v1.1:** `profile_pages` (tabs), `publish_at`/`unpublish_at`/`deleted_at` on blocks, `protect_gates`, `custom_domains`, `short_links`, `qr_codes`, `social_connections`. **v1.2:** `ai_edit_sessions`, `api_keys`.

---

## 10. Roadmap (solo developer)

```mermaid
flowchart LR
    W0["Week 0: order CX33, KYC, domain, email, Meta, Dodo UPI test"] --> P1["Wk 1-2: foundation + renderer v0"]
    P1 --> Pilot["Wk 2-3: concierge pilot"]
    P1 --> P2["Wk 3-5: Studio, 6 blocks, edge cache, T&S"]
    Pilot --> Gate{"Claim rate >= 5%?"}
    P2 --> P3["Wk 5-7: importer, claim, outbound launch"]
    Gate -->|go| P3
    Gate -->|iterate| Pilot
    P3 --> P4["Wk 7-10: Dodo, Lite mode, reminders, analytics, organic opens"]
    P4 --> Hard["Hard deadline: first promo T-30d"]
```

### Week 0: long-lead tasks (in parallel)
- **Order the Hetzner CX33 (Nuremberg/Falkenstein)** while there's stock. Set up the Cloudflare zone, Tunnel, Tailscale, GitHub/GHCR and Sentry.
- Confirm the domain; run a basic trademark search.
- **Dodo** KYC; create USD + INR products; **test UPI Autopay with a ≤30-day trial**; confirm the fixed per-transaction fee → finalise INR prices.
- Resend: `mail.linklease.co` SPF/DKIM/DMARC.
- **Meta Business Verification** + app registration (for v1.1 Instagram sync).
- Web Risk API key + pricing check.

### Phase 1: Foundation (weeks 1–2)
- `_reference/` archive; scaffold latest Next.js (`standalone`), TypeScript, Tailwind, Drizzle + Postgres 16, both Redis containers, BullMQ worker, Docker Compose (multi-arch), Coolify deploy, CI pipeline.
- Better Auth (email/password, Google, email verification, admin TOTP), tRPC, `proxy.ts` host routing (`app.` vs public), R2 direct uploads + image variants, `/api/health`.
- **Renderer v0:** HTML route handler + `<ProfileRenderer/>` with Link, Socials and Text blocks. This is enough for the pilot.
- Turnstile, rate limits, disposable-email blocklist, `admin_audit_log`, Web Risk scan service.
- **Verify:** clean boot from compose on amd64 and arm64; tests for auth, workspace/profile CRUD, citext slugs + reserved list, upload variants, scan verdicts, rate limits.

### Concierge pilot (weeks 2–3, in parallel with Phase 2)
- Pages created with the renderer and admin SQL/seed scripts; manual claim (admin-assisted). Measure against the §3.1 thresholds.

### Phase 2: Studio, public page & caching (weeks 3–5)
- Theme engine: **2 header layouts**, backgrounds (solid, gradient, image), **3 button styles** (flat, outline, shadow), font pairs, **6 original presets**, versioned theme JSON.
- **6 block types:** Link (6 layouts), Socials, Text, Divider, Media (allow-listed iframe embeds), Folder. Drag-and-drop ordering, slug redirects.
- Cloudflare Cache Rules, Tiered Cache, Cache-Tag headers, **purge batcher**, `stale-if-error` test, report link, suspended state.
- **Verify:** Playwright for all blocks on mobile/desktop; public JS < 10 KB; `cf-cache-status: HIT` on second request; RSC-header bypass test; edit → public update ≤ 20 s; origin-down test serves stale.

### Phase 3: Growth engine & outbound launch (weeks 5–7)
- Importer (Linktree + website), templates, duplicate profile, private `/p/<token>` previews.
- Claim flow with in-flow email verification, every row of the §3.5 matrix, `/remove` + opt-out registry, 30-day TTL cleanup.
- Promo grants, coupon batch studio (generate, CSV export, atomic redeem), anti-stacking.
- Admin outreach funnel.
- **Outbound seeding starts at the end of this phase.** Organic signup stays on a waitlist.
- **Verify:** a test for every matrix row; concurrent redemption has exactly 1 winner; SSRF tests (private IPs, redirects, oversized bodies); prospect slug returns 404 until claimed.

### Phase 4: Billing, Lite mode, reminders, analytics, hardening (weeks 7–10)
- Dodo checkout (USD + INR/UPI Autopay), pay-early window, webhook verification + idempotency + fetching current state, dispute/refund handling, live check before moving to Lite, nightly reconciliation, Customer Portal.
- **Lite mode** (§5.2) with the Made with Linklease badge + referral tracking; reactivation flow.
- Entitlement engine, reminder outbox + sender + sweeper, latest-milestone-only rule, time-zone send window, in-app banners, React Email templates.
- Beacon `/_e`, partitioned events, hourly rollups, Studio analytics (full vs Lite views).
- Landing, pricing and legal pages; account deletion + export; pixel consent banner.
- WAL-G PITR + restore drill + RTO runbook; Sentry, logs, alerts; Safe Browsing self-check.
- **k6 against the origin** (through the tunnel): 50 uncached renders/s + 300 beacons/s + 20 Studio writes/s, 0% errors, p95 < 300 ms.
- **Organic signup opens when this phase passes.**
- **Hard deadline:** billing and Lite mode must be live before **(first claim date + promo length − 30 days)**.

### Release 1.1 (about 4 weeks — detailed in `docs/V1_1_ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md`)
- **Moved out of v1.0:** Form block (email signup + CSV export), Countdown block, tabs, scheduling (with delayed purge jobs), trash, vCard, 2 more header layouts, tactile button styles, animated shader backgrounds, 4 more presets, bulk CSV prospects, admin claim-reversal UI.
- **Planned v1.1 features:** the remaining 9 block types + 10 layouts; password/age/form gates; custom domains (Cloudflare for SaaS; purge tags shared across hostnames); QR studio + shortlinks; Instagram auto-sync once Meta approves.
- **Phased breakdown:** Phase 1 (Blocks, Layouts, Theme Engine, Tabs, Trash & vCard), Phase 2 (Scheduling & Content Gates), Phase 3 (Custom Domains, QR Studio & Shortlinks), Phase 4 (Bulk CSV Prospects, Admin Claim Reversal & Instagram Auto-Sync).

### Release 1.2 (post-traction)
AI page editor, AI wordmarks, visitor AI chat; ESP integrations; public REST API + scoped keys; `/tools/*` SEO micro-tools; scale-out per §6.3.

---

## 11. Open Items
1. **INR prices:** recommended ₹249 / ₹499 monthly and ₹1,999 / ₹4,999 yearly. Final after checking Dodo's fees in Week 0.
2. Dodo UPI Autopay with a ≤30-day trial: test in Week 0.
3. Cloudflare `stale-if-error` behaviour: verify in Phase 2.
4. Web Risk API pricing at nightly re-scan volume: Week 0.
5. Hetzner CX33 stock in nbg1/fsn1: order in Week 0 (fallback CAX21 → CX43).
6. Legal review of outbound seeding, the Lite-mode terms and the privacy policy before scaling outreach.

---

## 12. Review Changes Applied in v3
| Review finding | Resolution |
| :--- | :--- |
| Stale Hetzner costs | CX33 chosen with June 2026 prices; fallbacks and stock risk recorded (§6.2). |
| Analytics partitioning contradiction | Monthly partitions from day 1, 90-day raw retention, hourly rollups (§7). |
| Growth loop untested | Concierge pilot with go/no-go thresholds (§3.1). |
| `s-maxage=60` wastes the edge cache | 1-day TTL + Tiered Cache + tag purge (§2 #6). |
| Scheduled blocks don't refresh the cache | Delayed purge jobs (with scheduling in v1.1, §6.1). |
| Prospect impersonation | Private `/p/<token>` previews; slug returns 404 until claimed (§3.2). |
| Two cache layers | Cloudflare is the only HTML cache; plain-HTML route handler (§2 #2–5). |
| SES has no idempotency key | Resend only (§2 #10). |
| Origin exposed | Cloudflare Tunnel, no inbound ports, Tailscale for admin (§6.5). |
| Timeline too optimistic | Cuts applied; about 10 weeks solo (§10). |
| Taking pages offline loses growth | **Lite mode with "Made with Linklease" badge** (§5.2). |
| Late webhook could hit a paying user | Live Dodo check before moving to Lite; dispute/refund handling (§5.1, §5.3). |
| UTC rollups wrong for IST | Hourly rollups grouped in the creator's time zone (§7). |
| Workspace-stacking loophole | `UNIQUE (owner_id)` in v1.0 (§3.4). |
| Reserved-coupon state | Claim tokens carry the grant; coupons only for organic (§3.4). |
| Claim into 2FA/Google accounts | A normal login is required (§3.5). |
| Reminder bursts after outages | Latest-milestone-only rule + time-zone send window (§5.4). |
| Same-origin XSS risk | `app.` subdomain, iframe-only embeds, token-schema styles (§6.1, §6.5). |
| Safe Browsing licence | Web Risk API (§2 #11). |
| Missing staging/CI/migrations/RTO | §6.4, §6.6. |
| k6 hits Cloudflare, not the origin | k6 runs against the origin through the tunnel (§10, Phase 4). |
| Unrealistic LCP target | Field p75 ≤ 1.5 s; JS < 10 KB (§6.1). |
| GDPR seeding exposure | India-first seeding (§2 #13, §8). |
