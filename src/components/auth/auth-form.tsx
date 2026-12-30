"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Card, Input } from "@/components/ui/primitives";
import { authClient } from "@/lib/auth-client";
import { useTRPC } from "@/trpc/client";

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: { sitekey: string; callback: (token: string) => void }
      ) => string;
      remove?: (widgetId: string) => void;
    };
  }
}

interface AuthFormProps {
  mode: "login" | "signup";
  appName: string;
  googleEnabled: boolean;
  turnstileSiteKey: string;
  turnstileScriptUrl: string;
  minPasswordLength: number;
  trialDurationDays: number;
  redirectTo?: string;
  organicSignupEnabled?: boolean;
  couponPrefix?: string;
  referredBySlug?: string;
}

export function AuthForm({
  mode,
  appName,
  googleEnabled,
  turnstileSiteKey,
  turnstileScriptUrl,
  minPasswordLength,
  trialDurationDays,
  redirectTo = "/dashboard",
  organicSignupEnabled = true,
  couponPrefix = "",
  referredBySlug,
}: AuthFormProps) {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const redeemCouponMutation = useMutation(trpc.coupon.redeem.mutationOptions());
  const recordReferralMutation = useMutation(trpc.account.recordReferral.mutationOptions());

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [waitlistJoined, setWaitlistJoined] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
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

  async function handleWaitlistSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          turnstileToken: turnstileToken || undefined,
        }),
      });
      const data = (await response.json()) as { joined?: boolean; error?: string };
      if (!response.ok) {
        setError(data.error ?? "Could not join waitlist.");
        return;
      }
      setWaitlistJoined(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const customHeaders = turnstileToken
        ? { "x-turnstile-token": turnstileToken }
        : undefined;

      if (mode === "signup") {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        const result = await authClient.signUp.email(
          {
            name: name.trim(),
            email: email.trim(),
            password,
            // @ts-expect-error Better Auth additionalField timezone is configured on the server
            timezone,
          },
          { headers: customHeaders }
        );

        if (result.error) {
          setError(result.error.message ?? "Could not create account.");
          return;
        }

        // Redeem optional standalone promo coupon immediately after signup
        if (promoCode.trim().length > 0) {
          try {
            await redeemCouponMutation.mutateAsync({ code: promoCode.trim() });
          } catch {
            // Account is already created; user can retry code in Studio Settings
          }
        }

        // Attribute Lite badge referral if visitor arrived via /signup?ref=<slug>
        if (referredBySlug) {
          try {
            await recordReferralMutation.mutateAsync({ slug: referredBySlug });
          } catch {
            // Non-blocking referral attribution
          }
        }

        queryClient.clear();
        router.push(redirectTo);
        router.refresh();
        return;
      }

      const result = await authClient.signIn.email(
        {
          email: email.trim(),
          password,
        },
        { headers: customHeaders }
      );

      if (result.error) {
        setError(result.error.message ?? "Invalid email or password.");
        return;
      }

      if (
        result.data &&
        "twoFactorRedirect" in result.data &&
        result.data.twoFactorRedirect
      ) {
        setNeedsTotp(true);
        return;
      }

      queryClient.clear();
      router.push(redirectTo);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTotpSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await authClient.twoFactor.verifyTotp({
        code: totpCode.trim(),
      });
      if (result.error) {
        setError(result.error.message ?? "Invalid verification code.");
        return;
      }
      router.push(redirectTo);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setSubmitting(true);
    try {
      if (typeof window !== "undefined") {
        try {
          if (referredBySlug?.trim()) {
            window.sessionStorage.setItem("ll_pending_ref", referredBySlug.trim());
          }
          if (promoCode.trim()) {
            window.sessionStorage.setItem("ll_pending_promo", promoCode.trim());
          }
        } catch {
          // Non-fatal if browser blocks sessionStorage
        }
      }
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: redirectTo,
      });
      if (result.error) {
        setError(result.error.message ?? "Google sign-in failed.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed.");
    } finally {
      setSubmitting(false);
    }
  }

  const showWaitlist = mode === "signup" && !organicSignupEnabled;

  return (
    <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
      <Link
        href="/"
        className="mb-8 inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em] text-[var(--color-ink)]"
      >
        <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
        <span>{appName}</span>
      </Link>

      <Card className="w-full max-w-[440px] p-8 shadow-[var(--shadow-elevated)]">
        {showWaitlist ? (
          waitlistJoined ? (
            <div className="space-y-4 text-center">
              <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-success-tint)] text-[var(--color-success)]">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <h1 className="text-2xl font-bold tracking-[-0.025em]">
                You&apos;re on the waitlist
              </h1>
              <p className="text-sm text-[var(--color-ink-secondary)]">
                We&apos;ll notify <strong>{email}</strong> as soon as open registration launches.
                Already received a personal claim link? Open it directly to activate your page now.
              </p>
              <Link href="/login" className="inline-block pt-1">
                <Button variant="secondary" size="md">
                  Sign in to existing account
                </Button>
              </Link>
            </div>
          ) : (
            <form onSubmit={handleWaitlistSubmit} className="space-y-5">
              <div className="space-y-1.5">
                <h1 className="text-2xl font-bold tracking-[-0.025em]">
                  Join early access
                </h1>
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  {appName} is currently onboarding creators by invite. Join the waitlist to get
                  notified when public signups open.
                </p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="waitlist-email" className="block text-sm font-medium">
                  Email address
                </label>
                <Input
                  id="waitlist-email"
                  type="email"
                  autoComplete="email"
                  placeholder="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              {turnstileSiteKey ? <div ref={turnstileRef} className="pt-1" /> : null}
              {error ? (
                <p
                  role="alert"
                  className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
                >
                  {error}
                </p>
              ) : null}
              <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                {submitting ? "Joining..." : "Join waitlist"}
                <ArrowRight className="h-4 w-4" />
              </Button>
              <p className="text-center text-sm text-[var(--color-ink-secondary)]">
                Already have an account?{" "}
                <Link
                  href="/login"
                  className="font-semibold text-[var(--color-ink)] underline underline-offset-4"
                >
                  Sign in
                </Link>
              </p>
            </form>
          )
        ) : needsTotp ? (
          <form onSubmit={handleTotpSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-brand-tint)] text-[var(--color-brand)]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <h1 className="text-2xl font-bold tracking-[-0.025em]">Two-factor check</h1>
              <p className="text-sm text-[var(--color-ink-secondary)]">
                Enter the 6-digit code from your authenticator app.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="totp-code" className="block text-sm font-medium">
                Authenticator code
              </label>
              <Input
                id="totp-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                required
              />
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
              >
                {error}
              </p>
            ) : null}

            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting ? "Verifying..." : "Continue"}
            </Button>
          </form>
        ) : (
          <div className="space-y-6">
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold tracking-[-0.025em]">
                {mode === "signup" ? "Create your account" : "Welcome back"}
              </h1>
              <p className="text-sm text-[var(--color-ink-secondary)]">
                {mode === "signup"
                  ? `Start your ${trialDurationDays}-day free trial with no credit card.`
                  : `Sign in to manage your ${appName} pages.`}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === "signup" ? (
                <div className="space-y-1.5">
                  <label htmlFor="auth-name" className="block text-sm font-medium">
                    Your name
                  </label>
                  <Input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    placeholder="Full name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </div>
              ) : null}

              <div className="space-y-1.5">
                <label htmlFor="auth-email" className="block text-sm font-medium">
                  Email address
                </label>
                <Input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  placeholder="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="auth-password" className="block text-sm font-medium">
                  Password
                </label>
                <Input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  placeholder={`Minimum ${minPasswordLength} characters`}
                  minLength={minPasswordLength}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>

              {mode === "signup" ? (
                <div className="space-y-1.5">
                  <label htmlFor="auth-promo-code" className="block text-sm font-medium">
                    Promo code <span className="text-[var(--color-ink-tertiary)]">(optional)</span>
                  </label>
                  <Input
                    id="auth-promo-code"
                    type="text"
                    placeholder={couponPrefix ? `${couponPrefix}-XXXX-XXXX` : "Enter promo code"}
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                  />
                </div>
              ) : null}

              {turnstileSiteKey ? <div ref={turnstileRef} className="pt-1" /> : null}

              {error ? (
                <p
                  role="alert"
                  className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
                >
                  {error}
                </p>
              ) : null}

              <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                {submitting
                  ? mode === "signup"
                    ? "Creating account..."
                    : "Signing in..."
                  : mode === "signup"
                    ? "Start free trial"
                    : "Sign in"}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </form>

            {googleEnabled ? (
              <>
                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-[var(--color-border)]" />
                  <span className="mx-3 text-xs font-medium text-[var(--color-ink-tertiary)]">
                    or
                  </span>
                  <div className="flex-grow border-t border-[var(--color-border)]" />
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  className="w-full"
                  onClick={handleGoogleSignIn}
                  disabled={submitting}
                >
                  Continue with Google
                </Button>
              </>
            ) : null}

            <p className="pt-1 text-center text-sm text-[var(--color-ink-secondary)]">
              {mode === "signup" ? (
                <>
                  Already have an account?{" "}
                  <Link
                    href="/login"
                    className="font-semibold text-[var(--color-ink)] underline underline-offset-4"
                  >
                    Sign in
                  </Link>
                </>
              ) : (
                <>
                  New to {appName}?{" "}
                  <Link
                    href="/signup"
                    className="font-semibold text-[var(--color-ink)] underline underline-offset-4"
                  >
                    Create an account
                  </Link>
                </>
              )}
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}
