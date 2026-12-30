"use client";

import { ArrowRight, CheckCircle2, ExternalLink, Lock, MailCheck, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";

interface ClaimFlowClientProps {
  token: string;
  appName: string;
  publicBaseUrl: string;
  slug: string;
  displayName: string;
  bio: string;
  grantPlan: "STARTER" | "PRO";
  grantDays: number;
  minPasswordLength: number;
  turnstileSiteKey?: string;
  turnstileScriptUrl?: string;
  authenticatedUser: {
    id: string;
    email: string;
    name: string;
  } | null;
}

interface CompletedState {
  outcome: string;
  message: string;
  slug: string;
  showReactivationCta: boolean;
}

export function ClaimFlowClient({
  token,
  appName,
  publicBaseUrl,
  slug,
  displayName,
  bio,
  grantPlan,
  grantDays,
  minPasswordLength,
  turnstileSiteKey = "",
  turnstileScriptUrl = "",
  authenticatedUser,
}: ClaimFlowClientProps) {
  const [step, setStep] = useState<"email" | "verify" | "login_required" | "done">("email");
  const [email, setEmail] = useState(authenticatedUser?.email ?? "");
  const [code, setCode] = useState("");
  const [name, setName] = useState(authenticatedUser?.name ?? displayName);
  const [password, setPassword] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState<CompletedState | null>(null);
  const turnstileRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (step !== "email" || !turnstileSiteKey || !turnstileScriptUrl || !turnstileRef.current) {
      return;
    }

    let widgetId: string | undefined;
    const mountWidget = () => {
      if (window.turnstile && turnstileRef.current) {
        widgetId = window.turnstile.render(turnstileRef.current, {
          sitekey: turnstileSiteKey,
          callback: (tok: string) => setTurnstileToken(tok),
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
  }, [step, turnstileSiteKey, turnstileScriptUrl]);

  async function handleSendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setInfoMessage(null);
    setSubmitting(true);

    try {
      const response = await fetch("/api/claim/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          email: email.trim(),
          turnstileToken: turnstileToken || undefined,
        }),
      });

      const data = (await response.json()) as {
        status?: "CODE_SENT" | "LOGIN_REQUIRED";
        message?: string;
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? "Could not send verification code.");
        return;
      }

      if (data.status === "LOGIN_REQUIRED") {
        setInfoMessage(
          data.message ??
            "An account with this email already exists. Sign in first to claim this page."
        );
        setStep("login_required");
        return;
      }

      setInfoMessage(`We sent a 6-digit verification code to ${email.trim()}.`);
      setStep("verify");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error. Please retry.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteClaim(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const response = await fetch("/api/claim/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          email: email.trim(),
          code: code.trim(),
          ...(authenticatedUser
            ? {}
            : { name: name.trim(), password, timezone }),
        }),
      });

      const data = (await response.json()) as {
        outcome?: string;
        message?: string;
        slug?: string;
        showReactivationCta?: boolean;
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? "Could not verify code or complete claim.");
        return;
      }

      setCompleted({
        outcome: data.outcome ?? "CLAIMED_WITH_PROMO",
        message: data.message ?? "Your page is now live.",
        slug: data.slug ?? slug,
        showReactivationCta: Boolean(data.showReactivationCta),
      });
      setStep("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error. Please retry.");
    } finally {
      setSubmitting(false);
    }
  }

  const cleanPublicBase = publicBaseUrl.replace(/\/$/, "");

  return (
    <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
      <Link
        href="/"
        className="mb-8 inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em] text-[var(--color-ink)]"
      >
        <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
        <span>{appName}</span>
      </Link>

      <Card className="w-full max-w-[480px] p-8 shadow-[var(--shadow-elevated)]">
        {step === "done" && completed ? (
          <div className="space-y-6 text-center">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-success-tint)] text-[var(--color-success)]">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div className="space-y-2">
              <h1 className="text-2xl font-bold tracking-[-0.025em]">
                {completed.outcome === "UPGRADE_REQUIRED"
                  ? "Workspace limit reached"
                  : `@${completed.slug} is yours`}
              </h1>
              <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
                {completed.message}
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
              <Link href="/dashboard">
                <Button size="lg" className="w-full sm:w-auto">
                  {completed.showReactivationCta ? "Open Studio & Reactivate" : "Open Studio"}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
              {completed.outcome !== "UPGRADE_REQUIRED" ? (
                <a
                  href={`${cleanPublicBase}/${encodeURIComponent(completed.slug)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Button variant="secondary" size="lg" className="w-full sm:w-auto">
                    View live page
                    <ExternalLink className="h-4 w-4" />
                  </Button>
                </a>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="space-y-2">
              <PillBadge tone="brand">
                <Sparkles className="h-3.5 w-3.5" />
                {grantDays} days of {grantPlan} included &middot; No card required
              </PillBadge>
              <h1 className="text-2xl font-bold tracking-[-0.025em]">
                Claim @{slug}
              </h1>
              <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
                We prepared a preview page for <strong>{displayName}</strong>
                {bio ? ` — "${bio}"` : ""}. Verify your email to transfer ownership and publish it live.
              </p>
            </div>

            {step === "login_required" ? (
              <div className="space-y-4 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
                <div className="flex items-start gap-3">
                  <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-brand)]" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold">Sign in to your existing account</p>
                    <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                      {infoMessage}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link href={`/login?next=${encodeURIComponent(`/claim/${token}`)}`}>
                    <Button size="md">
                      Sign in &amp; return here
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  </Link>
                  <Button
                    type="button"
                    variant="ghost"
                    size="md"
                    onClick={() => {
                      setStep("email");
                      setInfoMessage(null);
                    }}
                  >
                    Use another email
                  </Button>
                </div>
              </div>
            ) : null}

            {step === "email" ? (
              <form onSubmit={handleSendCode} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="claim-email" className="block text-sm font-medium">
                    Your email address
                  </label>
                  <Input
                    id="claim-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@domain.com"
                    value={email}
                    readOnly={Boolean(authenticatedUser)}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                  {authenticatedUser ? (
                    <p className="text-xs text-[var(--color-ink-secondary)]">
                      Signed in as {authenticatedUser.email}. We will confirm with a 6-digit code before adding @{slug}.
                    </p>
                  ) : null}
                </div>

                {turnstileSiteKey ? <div ref={turnstileRef} /> : null}

                {error ? (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
                  >
                    {error}
                  </p>
                ) : null}

                <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                  <MailCheck className="h-4 w-4" />
                  {submitting ? "Sending code..." : "Send 6-digit verification code"}
                </Button>
              </form>
            ) : null}

            {step === "verify" ? (
              <form onSubmit={handleCompleteClaim} className="space-y-4">
                {infoMessage ? (
                  <p className="rounded-[var(--radius-md)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-ink-secondary)]">
                    {infoMessage}
                  </p>
                ) : null}

                <div className="space-y-1.5">
                  <label htmlFor="claim-code" className="block text-sm font-medium">
                    6-digit verification code
                  </label>
                  <Input
                    id="claim-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="123456"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                  />
                </div>

                {!authenticatedUser ? (
                  <>
                    <div className="space-y-1.5">
                      <label htmlFor="claim-name" className="block text-sm font-medium">
                        Your name
                      </label>
                      <Input
                        id="claim-name"
                        type="text"
                        autoComplete="name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="claim-password" className="block text-sm font-medium">
                        Set a password
                      </label>
                      <Input
                        id="claim-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={minPasswordLength}
                        placeholder={`Minimum ${minPasswordLength} characters`}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                      />
                    </div>
                  </>
                ) : null}

                {error ? (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
                  >
                    {error}
                  </p>
                ) : null}

                <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                  {submitting ? "Activating page..." : `Claim @${slug}`}
                  <ArrowRight className="h-4 w-4" />
                </Button>

                <button
                  type="button"
                  onClick={() => {
                    setStep("email");
                    setCode("");
                    setError(null);
                  }}
                  className="block w-full text-center text-xs font-medium text-[var(--color-ink-secondary)] hover:underline cursor-pointer"
                >
                  Change email or resend code
                </button>
              </form>
            ) : null}

            <div className="border-t border-[var(--color-border)] pt-4 text-center text-xs text-[var(--color-ink-secondary)]">
              Not interested or not your page?{" "}
              <Link
                href={`/claim/${token}/remove`}
                className="font-semibold text-[var(--color-ink)] underline underline-offset-4"
              >
                Remove preview &amp; opt out
              </Link>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
