import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Card } from "@/components/ui/primitives";
import { getEnv } from "@/config/env";

export const metadata: Metadata = {
  title: "Privacy Policy",
};

export default async function PrivacyPage() {
  await headers();
  const env = getEnv();

  return (
    <div className="min-h-screen bg-[var(--color-surface)] text-[var(--color-ink)]">
      <header className="border-b border-[var(--color-border)] bg-[var(--color-canvas)]">
        <div className="mx-auto flex h-18 max-w-4xl items-center justify-between px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-base font-bold tracking-[-0.025em]"
          >
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
            <span>{env.APP_NAME}</span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to home
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-12">
        <Card className="space-y-8 p-8 sm:p-10">
          <div className="space-y-2 border-b border-[var(--color-border)] pb-6">
            <h1 className="text-3xl font-bold tracking-[-0.03em]">Privacy Policy</h1>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Applies to {env.APP_NAME}, operated by {env.LEGAL_ENTITY_NAME} ({env.LEGAL_JURISDICTION}).
            </p>
          </div>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">1. Information we collect</h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              When you create an account on {env.APP_NAME}, we collect your name, email address,
              password hash (or Google OAuth identifier), timezone preference, and the profile
              content, links, and uploaded images you choose to publish. Payments are processed by
              our Merchant of Record, Dodo Payments; we store only subscription identifiers and
              plan status, never raw card or UPI credentials.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              2. Privacy-preserving page analytics &amp; optional pixels
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Public bio pages record lightweight views and outbound link clicks without setting
              tracking cookies or storing raw visitor IP addresses. Short-lived deduplication uses
              a daily salted one-way hash in memory. Raw event rows are automatically purged after{" "}
              {env.ANALYTICS_RAW_RETENTION_DAYS} days while aggregated hourly counts remain
              available to creators. If a creator enables optional Meta Pixel or Google Analytics
              tags on a Full-mode page, visitors are shown an explicit opt-in consent bar and
              third-party scripts do not load until accepted. Tracking pixels are disabled on Lite
              pages.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              3. Creator preview invitations &amp; opt-out rights
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Unclaimed creator previews built from publicly available links are accessible only via
              private preview tokens with search-engine indexing disabled. Every invitation
              includes a one-click removal link that immediately deletes the preview and adds a
              one-way salted hash to our suppression registry so the handle is never seeded again.
              Unclaimed previews expire automatically after {env.PROSPECT_TTL_DAYS} days.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              4. Data portability, deletion &amp; email preferences (DPDP 2023 / GDPR)
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              You can export your complete account data in JSON or CSV format directly from Studio
              Billing &amp; Account at any time. Self-service account deletion immediately revokes
              all active sessions and takes your public pages offline; all database records and
              uploaded media objects are permanently deleted after the{" "}
              {env.ACCOUNT_DELETION_GRACE_DAYS}-day recovery window. Non-transactional win-back
              emails include one-click RFC 8058 unsubscribe headers.
            </p>
          </section>

          <section className="space-y-2.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
            <h2 className="text-base font-bold tracking-[-0.02em]">
              5. Grievance Officer &amp; Privacy Contact
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              In accordance with India&apos;s Digital Personal Data Protection Act, 2023 and GDPR
              contact standards, you may reach our designated Grievance Officer for data access,
              correction, erasure, or takedown requests:
            </p>
            <dl className="grid gap-1 text-sm pt-1">
              <div>
                <dt className="inline font-semibold">Officer: </dt>
                <dd className="inline text-[var(--color-ink-secondary)]">
                  {env.LEGAL_GRIEVANCE_OFFICER_NAME}
                </dd>
              </div>
              <div>
                <dt className="inline font-semibold">Grievance email: </dt>
                <dd className="inline text-[var(--color-ink-secondary)]">
                  <a
                    href={`mailto:${env.LEGAL_GRIEVANCE_OFFICER_EMAIL}`}
                    className="underline hover:text-[var(--color-ink)]"
                  >
                    {env.LEGAL_GRIEVANCE_OFFICER_EMAIL}
                  </a>
                </dd>
              </div>
              <div>
                <dt className="inline font-semibold">General support: </dt>
                <dd className="inline text-[var(--color-ink-secondary)]">
                  <a
                    href={`mailto:${env.LEGAL_SUPPORT_EMAIL}`}
                    className="underline hover:text-[var(--color-ink)]"
                  >
                    {env.LEGAL_SUPPORT_EMAIL}
                  </a>
                </dd>
              </div>
            </dl>
          </section>
        </Card>
      </main>
    </div>
  );
}
