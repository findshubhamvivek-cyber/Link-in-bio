import { ArrowRight, Layers, ShieldCheck, Zap } from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { Card } from "@/components/ui/primitives";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import { getInitials } from "@/lib/renderer/view-model";

export default async function HomePage() {
  const reqHeaders = await headers();
  const env = getEnv();
  let signedIn = false;
  try {
    const session = await getAuth().api.getSession({ headers: reqHeaders });
    signedIn = Boolean(session?.user?.id);
  } catch {
    signedIn = false;
  }

  const brandInitials = getInitials(env.APP_NAME);

  return (
    <div className="min-h-screen bg-[var(--color-canvas)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-canvas)]/95 backdrop-blur-xs">
        <div className="mx-auto flex h-20 max-w-6xl items-center justify-between px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em]"
          >
            <span
              className="h-3 w-3 rounded-full bg-[var(--color-brand)]"
              aria-hidden="true"
            />
            <span>{env.APP_NAME}</span>
          </Link>

          <nav className="flex items-center gap-3" aria-label="Primary">
            <Link
              href="/tools"
              className="inline-flex h-11 items-center rounded-full px-4 text-sm font-semibold text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface)]"
            >
              Free tools
            </Link>
            <Link
              href="/pricing"
              className="inline-flex h-11 items-center rounded-full px-4 text-sm font-semibold text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface)]"
            >
              Pricing
            </Link>
            {signedIn ? (
              <Link
                href="/dashboard"
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[var(--color-brand)] px-5 text-sm font-semibold text-white transition-all hover:bg-[var(--color-brand-hover)] active:scale-[0.98]"
              >
                Open studio
                <ArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <>
                <Link
                  href="/login"
                  className="inline-flex h-11 items-center rounded-full px-4 text-sm font-semibold text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface)]"
                >
                  Log in
                </Link>
                <Link
                  href="/signup"
                  className="inline-flex h-11 items-center gap-2 rounded-full bg-[var(--color-brand)] px-5 text-sm font-semibold text-white transition-all hover:bg-[var(--color-brand-hover)] active:scale-[0.98]"
                >
                  Get started
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-20 lg:py-28">
        <section className="grid items-center gap-16 lg:grid-cols-12">
          <div className="space-y-7 lg:col-span-7">
            <h1 className="text-4xl font-bold tracking-[-0.035em] text-[var(--color-ink)] sm:text-5xl lg:text-[54px] lg:leading-[1.08]">
              One calm, instant home for every link you share.
            </h1>
            <p className="max-w-xl text-lg leading-relaxed text-[var(--color-ink-secondary)]">
              Build a crisp mobile-first page in minutes. Delivered as lightweight HTML so
              visitors coming from Instagram open your links immediately.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href={signedIn ? "/dashboard" : "/signup"}
                className="inline-flex h-12 items-center gap-2 rounded-full bg-[var(--color-brand)] px-7 text-[15px] font-semibold text-white shadow-[var(--shadow-pill)] transition-all hover:bg-[var(--color-brand-hover)] active:scale-[0.98]"
              >
                {signedIn
                  ? "Go to your workspace"
                  : `Start your ${env.TRIAL_DURATION_DAYS}-day trial`}
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/pricing"
                className="inline-flex h-12 items-center rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-6 text-[15px] font-semibold text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface)]"
              >
                View pricing
              </Link>
            </div>
            <p className="text-sm text-[var(--color-ink-tertiary)]">
              No card required to start. Keep your handle and links safe even if you pause later.
            </p>
          </div>

          <div className="lg:col-span-5">
            <Card className="overflow-hidden p-8 shadow-[var(--shadow-elevated)]">
              <div className="flex flex-col items-center text-center">
                <div className="grid h-16 w-16 place-items-center rounded-full border border-[var(--color-border)] bg-[var(--color-brand-tint)] text-lg font-bold text-[var(--color-brand-active)]">
                  {brandInitials}
                </div>
                <p className="mt-4 text-lg font-bold tracking-[-0.02em]">Your Creator Page</p>
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Clean links, social pills, and short notes
                </p>
              </div>

              <div className="mt-7 space-y-3">
                <div className="flex items-center justify-between rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-canvas)] px-5 py-4 shadow-[var(--shadow-pill)]">
                  <div>
                    <p className="text-sm font-semibold">Primary destination</p>
                    <p className="text-xs text-[var(--color-ink-secondary)]">
                      Direct, fast link card with subtle depth
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 text-[var(--color-brand)]" />
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-4">
                  <div>
                    <p className="text-sm font-semibold">Featured release or booking</p>
                    <p className="text-xs text-[var(--color-ink-secondary)]">
                      Checked automatically for link safety
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 text-[var(--color-brand)]" />
                </div>
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  <span className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-1.5 text-xs font-semibold">
                    Instagram
                  </span>
                  <span className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-1.5 text-xs font-semibold">
                    YouTube
                  </span>
                  <span className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-1.5 text-xs font-semibold">
                    Website
                  </span>
                </div>
              </div>
            </Card>
          </div>
        </section>

        <section
          className="mt-24 grid gap-6 border-t border-[var(--color-border)] pt-16 md:grid-cols-3"
          aria-label="Core architecture principles"
        >
          <div className="space-y-2.5">
            <Zap className="h-5 w-5 text-[var(--color-brand)]" />
            <h2 className="text-base font-semibold tracking-[-0.01em]">
              Lightweight plain-HTML pages
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Served as plain HTML from the edge without heavy client frameworks slowing down
              in-app browsers.
            </p>
          </div>

          <div className="space-y-2.5">
            <Layers className="h-5 w-5 text-[var(--color-brand)]" />
            <h2 className="text-base font-semibold tracking-[-0.01em]">
              Multi-profile workspace
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Manage handles, blocks, and media uploads from one uncluttered studio with
              instant preview.
            </p>
          </div>

          <div className="space-y-2.5">
            <ShieldCheck className="h-5 w-5 text-[var(--color-brand)]" />
            <h2 className="text-base font-semibold tracking-[-0.01em]">
              Protected domain trust
            </h2>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Outbound URL scanning, TOTP two-factor security, and strict handle safeguards keep
              creator links deliverable.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-xs text-[var(--color-ink-secondary)]">
          <span>
            &copy; {new Date().getUTCFullYear()} {env.LEGAL_ENTITY_NAME}
          </span>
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
