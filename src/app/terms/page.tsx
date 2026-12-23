import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Card } from "@/components/ui/primitives";
import { getEnv } from "@/config/env";

export const metadata: Metadata = {
  title: "Terms of Service",
};

export default async function TermsPage() {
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
            <h1 className="text-3xl font-bold tracking-[-0.03em]">Terms of Service</h1>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Governing use of {env.APP_NAME}, operated by {env.LEGAL_ENTITY_NAME} ({env.LEGAL_JURISDICTION}).
            </p>
          </div>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">1. Accounts &amp; workspaces</h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              You are responsible for safeguarding your login credentials and published content.
              Each user account owns one workspace, and promotional grants or coupon codes are
              limited to one redemption per workspace. We reserve the right to reclaim abusive,
              impersonating, or infringing handles.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              2. Acceptable use &amp; link safety
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              You may not publish phishing links, malware, credential-harvesting pages, illegal
              goods, or deceptive impersonation content. Outbound links are automatically checked
              against threat-intelligence feeds, and reported pages may be suspended immediately
              under our abuse review workflow.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              3. Billing, renewals &amp; Lite mode continuity
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Organic signups receive a {env.TRIAL_DURATION_DAYS}-day trial without a payment card.
              Paid subscriptions are processed by Dodo Payments as Merchant of Record, including
              applicable taxes and GST. If a renewal payment fails, your page stays in Full mode
              during the {env.DODO_GRACE_PERIOD_DAYS}-day grace period. After expiry or an open
              payment dispute/refund, your workspace transitions to Lite mode: your page stays
              online with up to {env.LITE_MAX_LINKS} links and a &ldquo;Made with {env.APP_NAME}
              &rdquo; badge, and all saved data returns immediately upon reactivation.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              4. Governing law &amp; contact
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              These terms are governed by the laws of {env.LEGAL_JURISDICTION}. Questions or legal
              notices may be sent to{" "}
              <a
                href={`mailto:${env.LEGAL_SUPPORT_EMAIL}`}
                className="underline hover:text-[var(--color-ink)]"
              >
                {env.LEGAL_SUPPORT_EMAIL}
              </a>{" "}
              or reported via our{" "}
              <Link href="/support" className="underline hover:text-[var(--color-ink)]">
                Support &amp; Abuse page
              </Link>
              .
            </p>
          </section>
        </Card>
      </main>
    </div>
  );
}
