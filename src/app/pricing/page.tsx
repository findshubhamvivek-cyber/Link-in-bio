import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { PricingClient } from "@/components/marketing/pricing-client";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import { getPricingPlans } from "@/lib/billing/plans";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Simple, transparent pricing with USD and INR support and no link breakage.",
};

export default async function PricingPage() {
  const reqHeaders = await headers();
  const env = getEnv();
  const plans = getPricingPlans();

  let signedIn = false;
  try {
    const session = await getAuth().api.getSession({ headers: reqHeaders });
    signedIn = Boolean(session?.user?.id);
  } catch {
    signedIn = false;
  }

  return (
    <div className="min-h-screen bg-[var(--color-canvas)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-canvas)]/95 backdrop-blur-xs">
        <div className="mx-auto flex h-20 max-w-5xl items-center justify-between px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em]"
          >
            <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
            <span>{env.APP_NAME}</span>
          </Link>
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Home
            </Link>
            <Link
              href={signedIn ? "/dashboard?tab=billing" : "/signup"}
              className="inline-flex h-10 items-center rounded-full bg-[var(--color-brand)] px-5 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-brand-hover)]"
            >
              {signedIn ? "Open billing" : "Get started"}
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-16 lg:py-20">
        <div className="mx-auto mb-12 max-w-2xl text-center space-y-3">
          <h1 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
            Simple plans built for calm creator growth.
          </h1>
          <p className="text-base leading-relaxed text-[var(--color-ink-secondary)]">
            Start free for {env.TRIAL_DURATION_DAYS} days with no card required. Pay in USD or
            INR (including UPI Autopay), and save by billing annually.
          </p>
        </div>

        <PricingClient
          appName={env.APP_NAME}
          plans={plans}
          trialDurationDays={env.TRIAL_DURATION_DAYS}
          liteMaxLinks={env.LITE_MAX_LINKS}
          signedIn={signedIn}
        />
      </main>

      <footer className="border-t border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-xs text-[var(--color-ink-secondary)]">
          <span>&copy; {new Date().getUTCFullYear()} {env.LEGAL_ENTITY_NAME}</span>
          <nav className="flex flex-wrap items-center gap-5" aria-label="Footer">
            <Link href="/tools" className="hover:text-[var(--color-ink)] hover:underline">
              Free tools
            </Link>
            <Link href="/pricing" className="hover:text-[var(--color-ink)] hover:underline">
              Pricing
            </Link>
            <Link href="/support" className="hover:text-[var(--color-ink)] hover:underline">
              Support &amp; Report
            </Link>
            <Link href="/privacy" className="hover:text-[var(--color-ink)] hover:underline">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-[var(--color-ink)] hover:underline">
              Terms of Service
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
