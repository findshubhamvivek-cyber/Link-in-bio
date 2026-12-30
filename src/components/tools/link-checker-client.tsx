"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Search,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import Script from "next/script";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type { LinkCheckReport } from "@/lib/tools/link-checker";

export function LinkCheckerClient({
  turnstileSiteKey,
  turnstileScriptUrl,
  placeholderUrl,
}: {
  turnstileSiteKey: string;
  turnstileScriptUrl: string;
  placeholderUrl: string;
}) {
  const [urlInput, setUrlInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<LinkCheckReport | null>(null);
  const [previewImgFailed, setPreviewImgFailed] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPreviewImgFailed(false);

    const trimmed = urlInput.trim();
    if (!trimmed) {
      setError("Enter a public URL to inspect.");
      return;
    }

    const formData = new FormData(event.currentTarget);
    const honeypot = String(formData.get("_hp") ?? "");
    const turnstileToken = String(formData.get("cf-turnstile-response") ?? "");

    setLoading(true);
    try {
      const response = await fetch("/api/tools/check-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: trimmed,
          _hp: honeypot,
          turnstileToken: turnstileToken || undefined,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as LinkCheckReport & {
        error?: string;
      };
      if (!response.ok || !data.finalUrl) {
        setReport(null);
        setError(data.error ?? "Unable to inspect that URL right now.");
        return;
      }
      setReport(data);
    } catch {
      setReport(null);
      setError("Network error while inspecting URL. Please try again.");
    } finally {
      setLoading(false);
      const ts =
        typeof window !== "undefined"
          ? (window as unknown as { turnstile?: { reset?: () => void } }).turnstile
          : undefined;
      if (typeof ts?.reset === "function") {
        try {
          ts.reset();
        } catch {
          // Ignore reset errors if widget is unmounted
        }
      }
    }
  }

  const cardTitle =
    report?.metadata.ogTitle ??
    report?.metadata.twitterTitle ??
    report?.metadata.title ??
    report?.finalUrl ??
    "";
  const cardDesc =
    report?.metadata.ogDescription ??
    report?.metadata.twitterDescription ??
    report?.metadata.description ??
    "No meta description found on this page.";
  const cardImage = report?.metadata.ogImage ?? report?.metadata.twitterImage ?? null;

  return (
    <div className="space-y-6">
      {turnstileSiteKey ? (
        <Script src={turnstileScriptUrl} strategy="lazyOnload" />
      ) : null}

      <Card className="p-6 sm:p-7">
        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="text"
            name="_hp"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="hidden"
          />
          <div>
            <label
              htmlFor="link-checker-url"
              className="mb-1.5 block text-sm font-semibold text-[var(--color-ink)]"
            >
              Public URL to inspect
            </label>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Input
                id="link-checker-url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={placeholderUrl}
                required
              />
              <Button type="submit" disabled={loading} className="shrink-0">
                <Search className="h-4 w-4" />
                {loading ? "Inspecting..." : "Check link"}
              </Button>
            </div>
          </div>

          {turnstileSiteKey ? (
            <div className="cf-turnstile" data-sitekey={turnstileSiteKey} />
          ) : null}

          {error ? (
            <p
              role="alert"
              className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-4 py-3 text-sm font-medium text-[var(--color-danger)]"
            >
              {error}
            </p>
          ) : null}
        </form>
      </Card>

      {report ? (
        <div className="grid gap-6 lg:grid-cols-12">
          <Card className="space-y-5 p-6 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold tracking-[-0.01em]">Diagnostic summary</h2>
              <div className="flex flex-wrap items-center gap-2">
                <PillBadge tone={report.ok ? "success" : "danger"}>
                  HTTP {report.status}
                </PillBadge>
                <PillBadge tone={report.isHttps ? "success" : "warning"}>
                  {report.isHttps ? "HTTPS" : "HTTP only"}
                </PillBadge>
                <PillBadge tone="neutral">{report.totalLatencyMs} ms</PillBadge>
              </div>
            </div>

            <div className="space-y-2.5">
              {report.checks.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3"
                >
                  {item.status === "pass" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]" />
                  ) : item.status === "warn" ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-danger)]" />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--color-ink)]">{item.label}</p>
                    <p className="text-xs text-[var(--color-ink-secondary)]">{item.detail}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
                Redirect trace ({report.hops.length} hop{report.hops.length === 1 ? "" : "s"})
              </h3>
              <div className="divide-y divide-[var(--color-border)] rounded-[var(--radius-md)] border border-[var(--color-border)]">
                {report.hops.map((hop, idx) => (
                  <div
                    key={`${hop.url}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                  >
                    <span className="min-w-0 flex-1 break-all font-mono text-[var(--color-ink)]">
                      {idx + 1}. {hop.url}
                    </span>
                    <span className="shrink-0 font-semibold text-[var(--color-ink-secondary)]">
                      {hop.status} &middot; {hop.latencyMs} ms
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          <Card className="space-y-5 p-6 lg:col-span-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold tracking-[-0.01em]">Social Share Preview</h2>
              {report.safety.policyStatus === "blocked" ? (
                <PillBadge tone="danger">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Flagged
                </PillBadge>
              ) : null}
            </div>

            <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)]">
              {cardImage && !previewImgFailed ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={cardImage}
                  alt="Open Graph preview"
                  referrerPolicy="no-referrer"
                  onError={() => setPreviewImgFailed(true)}
                  className="aspect-[1.91/1] w-full border-b border-[var(--color-border)] object-cover"
                />
              ) : (
                <div className="grid aspect-[1.91/1] w-full place-items-center border-b border-[var(--color-border)] px-4 text-center text-xs text-[var(--color-ink-tertiary)]">
                  No Open Graph or Twitter preview image found
                </div>
              )}
              <div className="space-y-1 p-4">
                <p className="truncate text-xs uppercase tracking-wide text-[var(--color-ink-tertiary)]">
                  {report.metadata.ogSiteName ?? new URL(report.finalUrl).hostname}
                </p>
                <p className="line-clamp-2 text-sm font-bold text-[var(--color-ink)]">{cardTitle}</p>
                <p className="line-clamp-2 text-xs text-[var(--color-ink-secondary)]">{cardDesc}</p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <p className="font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
                Extracted metadata
              </p>
              <dl className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--color-border)] p-3.5">
                <div className="flex justify-between gap-3">
                  <dt className="text-[var(--color-ink-secondary)]">Canonical</dt>
                  <dd className="max-w-[65%] truncate font-mono text-[var(--color-ink)]">
                    {report.metadata.canonicalUrl ?? "Not set"}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[var(--color-ink-secondary)]">Twitter card</dt>
                  <dd className="font-mono text-[var(--color-ink)]">
                    {report.metadata.twitterCard ?? "Not set"}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[var(--color-ink-secondary)]">Robots</dt>
                  <dd className="font-mono text-[var(--color-ink)]">
                    {report.metadata.robots ?? "Default (indexable)"}
                  </dd>
                </div>
              </dl>

              <a
                href={report.finalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1.5 pt-1 font-semibold text-[var(--color-brand)] hover:underline"
              >
                Open final destination
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
