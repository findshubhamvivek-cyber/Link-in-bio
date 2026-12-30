"use client";

import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Flag } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Card, Input, TextArea } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

interface ReportAbuseFormProps {
  appName: string;
  initialSlug: string;
  turnstileSiteKey?: string;
  turnstileScriptUrl?: string;
}

export function ReportAbuseForm({
  appName,
  initialSlug,
  turnstileSiteKey = "",
  turnstileScriptUrl = "",
}: ReportAbuseFormProps) {
  const trpc = useTRPC();
  const [slug, setSlug] = useState(initialSlug);
  const [reason, setReason] = useState<
    "phishing_or_malware" | "impersonation" | "spam_or_scam" | "illegal_content" | "other"
  >("phishing_or_malware");
  const [details, setDetails] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const turnstileRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!turnstileSiteKey || !turnstileScriptUrl || !turnstileRef.current) return;

    let widgetId: string | undefined;
    const mountWidget = () => {
      if (window.turnstile && turnstileRef.current) {
        widgetId = window.turnstile.render(turnstileRef.current, {
          sitekey: turnstileSiteKey,
          callback: (token: string) => setTurnstileToken(token),
        });
      }
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const script = document.createElement("script");
      script.src = turnstileScriptUrl;
      script.async = true;
      script.defer = true;
      script.onload = mountWidget;
      document.head.appendChild(script);
    }

    return () => {
      if (widgetId && window.turnstile?.remove) {
        window.turnstile.remove(widgetId);
      }
    };
  }, [turnstileSiteKey, turnstileScriptUrl]);

  const submitMutation = useMutation(
    trpc.report.submit.mutationOptions({
      onSuccess: (data) => {
        setSubmittedId(data.reportId);
      },
    })
  );

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitMutation.mutate({
      slug: slug.trim().replace(/^@/, ""),
      reason,
      details: details.trim(),
      turnstileToken: turnstileToken || undefined,
    });
  }

  return (
    <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
      <Link
        href="/"
        className="mb-8 inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em] text-[var(--color-ink)]"
      >
        <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
        <span>{appName}</span>
      </Link>

      <Card className="w-full max-w-[460px] p-8 shadow-[var(--shadow-elevated)]">
        {submittedId ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-success-tint)] text-[var(--color-success)]">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-[-0.025em]">Report received</h1>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Thank you for helping keep {appName} safe. Our trust team will review @{slug}.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-brand-tint)] text-[var(--color-brand)]">
                <Flag className="h-5 w-5" />
              </div>
              <h1 className="text-2xl font-bold tracking-[-0.025em]">Report a page</h1>
              <p className="text-sm text-[var(--color-ink-secondary)]">
                Flag phishing, impersonation, or harmful links on {appName}.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="report-slug" className="block text-sm font-medium">
                Page handle
              </label>
              <Input
                id="report-slug"
                placeholder="Handle"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="report-reason" className="block text-sm font-medium">
                Reason
              </label>
              <select
                id="report-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value as typeof reason)}
                className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
              >
                <option value="phishing_or_malware">Phishing or malicious link</option>
                <option value="impersonation">Impersonation</option>
                <option value="spam_or_scam">Spam or scam</option>
                <option value="illegal_content">Illegal content</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="report-details" className="block text-sm font-medium">
                Additional context
              </label>
              <TextArea
                id="report-details"
                rows={3}
                placeholder="Describe the issue..."
                value={details}
                onChange={(e) => setDetails(e.target.value)}
              />
            </div>

            {turnstileSiteKey ? <div ref={turnstileRef} className="pt-1" /> : null}

            {submitMutation.error ? (
              <p
                role="alert"
                className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
              >
                {submitMutation.error.message}
              </p>
            ) : null}

            <Button
              type="submit"
              size="lg"
              className="w-full"
              disabled={submitMutation.isPending}
            >
              {submitMutation.isPending ? "Submitting..." : "Submit report"}
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
