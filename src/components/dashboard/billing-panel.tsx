"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CreditCard,
  Download,
  ExternalLink,
  Globe,
  Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import { authClient } from "@/lib/auth-client";
import type { BillingCurrency, BillingInterval, PlanTier } from "@/lib/billing/plans";
import { useTRPC } from "@/trpc/client";

const FALLBACK_TIMEZONES = [
  "UTC",
  "Asia/Kolkata",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Singapore",
  "Australia/Sydney",
] as const;

function getAvailableTimezones(): string[] {
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    const values = intl.supportedValuesOf?.("timeZone");
    if (Array.isArray(values) && values.length > 0) {
      return values.includes("UTC") ? values : ["UTC", ...values];
    }
  } catch {
    // Fallback below
  }
  return [...FALLBACK_TIMEZONES];
}

function formatHourLabel(hour24: number): string {
  const normalized = ((Math.floor(hour24) % 24) + 24) % 24;
  const period = normalized >= 12 ? "PM" : "AM";
  const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${h12}:00 ${period}`;
}

interface BillingPanelProps {
  userTimezone: string;
  userRole: "USER" | "ADMIN";
}

function triggerBrowserDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function BillingPanel({ userTimezone, userRole }: BillingPanelProps) {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const summaryQuery = useQuery(trpc.billing.summary.queryOptions());
  const [currency, setCurrency] = useState<BillingCurrency>("USD");
  const [interval, setInterval] = useState<BillingInterval>("YEARLY");
  const [billingMessage, setBillingMessage] = useState<string | null>(null);

  const [timezoneDraft, setTimezoneDraft] = useState<string | null>(null);
  const [timezoneFeedback, setTimezoneFeedback] = useState<string | null>(null);

  const [exportingFormat, setExportingFormat] = useState<"json" | "csv" | null>(null);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const [deletePhrase, setDeletePhrase] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const timezoneOptions = getAvailableTimezones();

  const checkoutMutation = useMutation(
    trpc.billing.createCheckoutSession.mutationOptions({
      onSuccess: (res) => {
        window.location.assign(res.checkoutUrl);
      },
      onError: (err) => setBillingMessage(err.message),
    })
  );

  const portalMutation = useMutation(
    trpc.billing.createPortalSession.mutationOptions({
      onSuccess: (res) => {
        window.location.assign(res.portalUrl);
      },
      onError: (err) => setBillingMessage(err.message),
    })
  );

  const updateTimezoneMutation = useMutation(
    trpc.account.updateTimezone.mutationOptions({
      onSuccess: async (res) => {
        setTimezoneDraft(null);
        setTimezoneFeedback(`Timezone saved (${res.timezone}).`);
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
      },
      onError: (err) => setTimezoneFeedback(err.message),
    })
  );

  const deleteAccountMutation = useMutation(
    trpc.account.requestDeletion.mutationOptions({
      onSuccess: async () => {
        await authClient.signOut();
        router.push("/");
        router.refresh();
      },
      onError: (err) => setDeleteError(err.message),
    })
  );

  async function handleExport(format: "json" | "csv") {
    setExportingFormat(format);
    setExportFeedback(null);
    try {
      const data = await queryClient.fetchQuery(trpc.account.exportData.queryOptions());
      const stamp = data.exportedAt.slice(0, 10);
      if (format === "json") {
        triggerBrowserDownload(
          `account-export-${stamp}.json`,
          data.json,
          "application/json;charset=utf-8"
        );
      } else {
        triggerBrowserDownload(
          `account-export-${stamp}.csv`,
          data.csv,
          "text/csv;charset=utf-8"
        );
      }
      setExportFeedback(`Downloaded ${format.toUpperCase()} export.`);
    } catch (err) {
      setExportFeedback(err instanceof Error ? err.message : "Could not export data.");
    } finally {
      setExportingFormat(null);
    }
  }

  function handleStartCheckout(tier: PlanTier) {
    setBillingMessage(null);
    checkoutMutation.mutate({ tier, interval, currency });
  }

  function handleSaveTimezone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTimezoneFeedback(null);
    updateTimezoneMutation.mutate({ timezone: (timezoneDraft ?? userTimezone).trim() });
  }

  function handleDeleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDeleteError(null);
    if (deletePhrase.trim() !== "DELETE MY ACCOUNT") {
      setDeleteError('Type "DELETE MY ACCOUNT" exactly to confirm.');
      return;
    }
    deleteAccountMutation.mutate({ confirmationPhrase: "DELETE MY ACCOUNT" });
  }

  if (summaryQuery.isLoading) {
    return (
      <Card className="p-8 text-center text-sm text-[var(--color-ink-secondary)]">
        Loading billing details...
      </Card>
    );
  }

  const summary = summaryQuery.data;
  if (!summary) {
    return (
      <Card className="p-6 text-sm text-[var(--color-danger)]">
        {summaryQuery.error?.message ?? "Unable to load billing summary."}
      </Card>
    );
  }

  const effectiveTimezone = timezoneDraft ?? userTimezone;
  const expiresLabel = new Date(summary.workspace.accessExpiresAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const reminderHourLabel = formatHourLabel(summary.reminderTargetHour);

  return (
    <div className="space-y-6">
      {/* Current Subscription Status Card */}
      <Card className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold tracking-[-0.02em]">
                {summary.workspace.plan} Plan
              </h2>
              <PillBadge tone={summary.accessMode === "FULL" ? "success" : "warning"}>
                {summary.workspace.subscriptionStatus} · {summary.accessMode}
              </PillBadge>
            </div>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              {summary.workspace.subscriptionStatus === "LITE"
                ? `Lite mode active since ${expiresLabel}. Reactivate anytime to restore full access.`
                : summary.workspace.subscriptionStatus === "ON_HOLD" && summary.workspace.graceEndsAt
                  ? `Grace period active through ${new Date(summary.workspace.graceEndsAt).toLocaleDateString()}. Update payment method to avoid Lite mode.`
                  : `Full access active through ${expiresLabel} · Up to ${summary.workspace.profileLimit} profile(s).`}
            </p>
          </div>

          {summary.workspace.dodoCustomerId ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={portalMutation.isPending}
              onClick={() => portalMutation.mutate()}
            >
              <CreditCard className="h-4 w-4" />
              {portalMutation.isPending ? "Opening portal..." : "Manage subscription"}
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          ) : null}
        </div>

        {summary.eligibility.reason === "DISPUTE_BLOCKED" ? (
          <p
            role="alert"
            className="rounded-[var(--radius-md)] border border-[var(--color-danger)]/35 bg-[var(--color-danger-tint)]/40 px-4 py-3 text-xs font-medium text-[var(--color-danger)]"
          >
            New checkouts are paused on this workspace while an open billing dispute is under
            review. Contact support once the dispute is resolved.
          </p>
        ) : summary.eligibility.reason === "USE_BILLING_PORTAL" ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-warning)]/40 bg-[var(--color-warning-tint)]/50 px-4 py-3 text-xs text-[var(--color-ink)]">
            <span>
              Your existing subscription payment is on hold. Update your card or UPI mandate in the
              Billing Portal to resume without creating a duplicate charge.
            </span>
            {summary.workspace.dodoCustomerId ? (
              <Button
                type="button"
                size="sm"
                disabled={portalMutation.isPending}
                onClick={() => portalMutation.mutate()}
              >
                <CreditCard className="h-3.5 w-3.5" />
                Update payment method
              </Button>
            ) : null}
          </div>
        ) : summary.eligibility.reason === "OUTSIDE_PAY_EARLY_WINDOW" &&
          summary.eligibility.payEarlyOpensAt ? (
          <p className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-xs text-[var(--color-ink-secondary)]">
            You still have{" "}
            <strong>{summary.eligibility.remainingFreeDays} free days</strong> remaining. Early
            checkout opens automatically on{" "}
            <strong>
              {new Date(summary.eligibility.payEarlyOpensAt).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </strong>{" "}
            so you keep every free day without early charges.
          </p>
        ) : summary.eligibility.reason === "PAY_EARLY_WINDOW" ? (
          <p className="rounded-[var(--radius-md)] border border-[var(--color-brand)]/30 bg-[var(--color-brand-tint)] px-4 py-3 text-xs text-[var(--color-ink)]">
            Early checkout is open: subscribe now and your first charge waits{" "}
            <strong>{summary.eligibility.trialPeriodDays} days</strong> until your current free
            period finishes.
          </p>
        ) : null}

        {billingMessage ? (
          <p role="alert" className="text-xs font-medium text-[var(--color-danger)]">
            {billingMessage}
          </p>
        ) : null}
      </Card>

      {/* Plan Selection & Checkout */}
      {summary.workspace.subscriptionStatus !== "ACTIVE" ? (
        <Card className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold tracking-[-0.02em]">
                {summary.workspace.subscriptionStatus === "LITE"
                  ? "Reactivate your full page"
                  : "Choose a plan"}
              </h3>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Cards &amp; Indian UPI Autopay processed securely by Dodo Payments.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5">
                {(["YEARLY", "MONTHLY"] as const).map((intv) => (
                  <button
                    key={intv}
                    type="button"
                    onClick={() => setInterval(intv)}
                    className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer ${
                      interval === intv
                        ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-2xs"
                        : "text-[var(--color-ink-secondary)]"
                    }`}
                  >
                    {intv === "YEARLY" ? "Annual" : "Monthly"}
                  </button>
                ))}
              </div>
              <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5">
                {(["USD", "INR"] as const).map((curr) => (
                  <button
                    key={curr}
                    type="button"
                    onClick={() => setCurrency(curr)}
                    className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer ${
                      currency === curr
                        ? "bg-[var(--color-ink)] text-white"
                        : "text-[var(--color-ink-secondary)]"
                    }`}
                  >
                    {curr}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {summary.plans.map((plan) => {
              const price =
                interval === "YEARLY"
                  ? plan.prices[currency].yearly
                  : plan.prices[currency].monthly;
              const productKey = `${plan.tier}_${interval}_${currency}`;
              const productConfigured = Boolean(
                summary.billingConfigured && summary.configuredProducts[productKey]
              );
              const disabled =
                !summary.eligibility.canCheckout ||
                !productConfigured ||
                checkoutMutation.isPending;

              const ctaLabel =
                summary.eligibility.reason === "DISPUTE_BLOCKED"
                  ? "Paused during dispute review"
                  : summary.eligibility.reason === "USE_BILLING_PORTAL"
                    ? "Use Billing Portal above"
                    : !summary.eligibility.canCheckout
                      ? "Available closer to renewal"
                      : !productConfigured
                        ? "Checkout unavailable in dev"
                        : checkoutMutation.isPending
                          ? "Redirecting..."
                          : `Select ${plan.name}`;

              return (
                <div
                  key={plan.tier}
                  className={`flex flex-col justify-between rounded-[var(--radius-lg)] border p-5 ${
                    plan.highlighted
                      ? "border-[var(--color-brand)] bg-[var(--color-canvas)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface)]/50"
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="font-bold">{plan.name}</p>
                      {price.savingsLabel ? (
                        <PillBadge tone="brand">{price.savingsLabel}</PillBadge>
                      ) : null}
                    </div>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl font-bold tracking-[-0.02em]">
                        {price.display}
                      </span>
                      <span className="text-xs text-[var(--color-ink-secondary)]">
                        {price.periodLabel}
                      </span>
                    </div>
                    <ul className="space-y-1.5 text-xs text-[var(--color-ink-secondary)]">
                      {plan.features.map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-brand)]" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-5">
                    <Button
                      type="button"
                      variant={plan.highlighted ? "primary" : "secondary"}
                      size="sm"
                      className="w-full"
                      disabled={disabled}
                      onClick={() => handleStartCheckout(plan.tier)}
                    >
                      {ctaLabel}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {/* Timezone Preference */}
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-[var(--color-brand)]" />
          <div>
            <h3 className="text-base font-bold tracking-[-0.02em]">Timezone preference</h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Used to group your analytics days accurately and deliver reminders around{" "}
              {reminderHourLabel} local time.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveTimezone} className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Timezone"
            value={effectiveTimezone}
            onChange={(e) => setTimezoneDraft(e.target.value)}
            className="h-10 max-w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
          >
            {!timezoneOptions.includes(effectiveTimezone) ? (
              <option value={effectiveTimezone}>{effectiveTimezone}</option>
            ) : null}
            {timezoneOptions.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={updateTimezoneMutation.isPending}
          >
            {updateTimezoneMutation.isPending ? "Saving..." : "Save timezone"}
          </Button>
        </form>
        {timezoneFeedback ? (
          <p className="text-xs text-[var(--color-ink-secondary)]">{timezoneFeedback}</p>
        ) : null}
      </Card>

      {/* Data Export (DPDP 2023 / GDPR) */}
      <Card className="space-y-4 p-6">
        <div>
          <h3 className="text-base font-bold tracking-[-0.02em]">Export your data</h3>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            Download a portable copy of your profiles, links, blocks, and hourly analytics
            history at any time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={exportingFormat !== null}
            onClick={() => void handleExport("json")}
          >
            <Download className="h-4 w-4" />
            {exportingFormat === "json" ? "Preparing JSON..." : "Download JSON"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={exportingFormat !== null}
            onClick={() => void handleExport("csv")}
          >
            <Download className="h-4 w-4" />
            {exportingFormat === "csv" ? "Preparing CSV..." : "Download CSV"}
          </Button>
        </div>
        {exportFeedback ? (
          <p className="text-xs text-[var(--color-ink-secondary)]">{exportFeedback}</p>
        ) : null}
      </Card>

      {/* Self-service Account Deletion */}
      {userRole !== "ADMIN" ? (
        <Card className="space-y-4 border-[var(--color-danger)]/30 p-6">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-danger)]" />
            <div>
              <h3 className="text-base font-bold tracking-[-0.02em] text-[var(--color-danger)]">
                Delete account
              </h3>
              <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                Immediately signs out all sessions, cancels active billing subscriptions, and takes
                your pages offline. All records and uploaded media objects are permanently purged
                after the {summary.accountDeletionGraceDays}-day recovery window.
              </p>
            </div>
          </div>

          <form onSubmit={handleDeleteAccount} className="flex flex-wrap items-center gap-2.5">
            <Input
              className="max-w-xs"
              placeholder='Type "DELETE MY ACCOUNT"'
              value={deletePhrase}
              onChange={(e) => setDeletePhrase(e.target.value)}
            />
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={deleteAccountMutation.isPending}
            >
              <Trash2 className="h-4 w-4" />
              {deleteAccountMutation.isPending ? "Deleting..." : "Request deletion"}
            </Button>
          </form>

          {deleteError ? (
            <p role="alert" className="text-xs font-medium text-[var(--color-danger)]">
              {deleteError}
            </p>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
