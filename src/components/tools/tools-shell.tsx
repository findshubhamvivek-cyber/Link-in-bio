import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

export function ToolsShell({
  appName,
  legalEntityName,
  signedIn,
  children,
}: {
  appName: string;
  legalEntityName: string;
  signedIn: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen flex flex-col bg-[var(--color-canvas)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-canvas)]/95 backdrop-blur-xs">
        <div className="mx-auto flex h-20 max-w-6xl items-center justify-between px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em]"
          >
            <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
            <span>{appName}</span>
          </Link>

          <nav className="flex items-center gap-2 sm:gap-3" aria-label="Primary">
            <Link
              href="/tools"
              className="inline-flex h-10 items-center rounded-full px-3.5 text-sm font-semibold text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface)]"
            >
              Free tools
            </Link>
            <Link
              href="/pricing"
              className="inline-flex h-10 items-center rounded-full px-3.5 text-sm font-semibold text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)]"
            >
              Pricing
            </Link>
            <Link
              href={signedIn ? "/dashboard" : "/signup"}
              className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--color-brand)] px-4 sm:px-5 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-brand-hover)]"
            >
              {signedIn ? "Open studio" : "Get started"}
              <ArrowRight className="h-4 w-4" />
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-12 lg:py-16">{children}</main>

      <footer className="border-t border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-xs text-[var(--color-ink-secondary)]">
          <span>
            &copy; {new Date().getUTCFullYear()} {legalEntityName}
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
