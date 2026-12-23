"use client";

import { ArrowRight, Check, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Card, PillBadge } from "@/components/ui/primitives";
import type { BillingCurrency, BillingInterval, PricingPlan } from "@/lib/billing/plans";

interface PricingClientProps {
  appName: string;
  plans: PricingPlan[];
  trialDurationDays: number;
  liteMaxLinks: number;
  signedIn: boolean;
}

export function PricingClient({
  appName,
  plans,
  trialDurationDays,
  liteMaxLinks,
  signedIn,
}: PricingClientProps) {
  const [currency, setCurrency] = useState<BillingCurrency>("USD");
  const [interval, setInterval] = useState<BillingInterval>("YEARLY");

  return (
    <div className="space-y-12">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-center gap-4">
        <div
          className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-1"
          role="group"
          aria-label="Billing interval"
        >
          <button
            type="button"
            onClick={() => setInterval("YEARLY")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold transition-all cursor-pointer ${
              interval === "YEARLY"
                ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-xs"
                : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            }`}
          >
            Annual
            <span className="rounded-full bg-[var(--color-brand-tint)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-brand-active)]">
              Best value
            </span>
          </button>
          <button
            type="button"
            onClick={() => setInterval("MONTHLY")}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition-all cursor-pointer ${
              interval === "MONTHLY"
                ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-xs"
                : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            }`}
          >
            Monthly
          </button>
        </div>

        <div
          className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-1"
          role="group"
          aria-label="Currency"
        >
          {(["USD", "INR"] as const).map((curr) => (
            <button
              key={curr}
              type="button"
              onClick={() => setCurrency(curr)}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-all cursor-pointer ${
                currency === curr
                  ? "bg-[var(--color-ink)] text-white shadow-xs"
                  : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              }`}
            >
              {curr === "USD" ? "USD ($)" : "INR (₹ / UPI)"}
            </button>
          ))}
        </div>
      </div>

      {/* Plan cards */}
      <div className="grid gap-6 md:grid-cols-2">
        {plans.map((plan) => {
          const price =
            interval === "YEARLY"
              ? plan.prices[currency].yearly
              : plan.prices[currency].monthly;
          const ctaHref = signedIn ? "/dashboard?tab=billing" : "/signup";

          return (
            <Card
              key={plan.tier}
              className={`flex flex-col justify-between p-8 transition-shadow ${
                plan.highlighted
                  ? "border-[var(--color-brand)] shadow-[var(--shadow-elevated)]"
                  : "shadow-[var(--shadow-card)]"
              }`}
            >
              <div className="space-y-6">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold tracking-[-0.02em]">{plan.name}</h2>
                    <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">
                      {plan.tagline}
                    </p>
                  </div>
                  {plan.highlighted ? (
                    <PillBadge tone="brand">
                      <Sparkles className="h-3 w-3" />
                      Popular
                    </PillBadge>
                  ) : null}
                </div>

                <div className="border-y border-[var(--color-border)] py-5">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-4xl font-bold tracking-[-0.03em]">
                      {price.display}
                    </span>
                    <span className="text-sm font-medium text-[var(--color-ink-secondary)]">
                      {price.periodLabel}
                    </span>
                  </div>
                  {price.effectiveMonthly || price.savingsLabel ? (
                    <p className="mt-1.5 text-xs font-medium text-[var(--color-brand-active)]">
                      {price.effectiveMonthly ? `${price.effectiveMonthly} billed yearly` : ""}
                      {price.effectiveMonthly && price.savingsLabel ? " · " : ""}
                      {price.savingsLabel ?? ""}
                    </p>
                  ) : (
                    <p className="mt-1.5 text-xs text-[var(--color-ink-tertiary)]">
                      Billed monthly · Cancel anytime
                    </p>
                  )}
                </div>

                <ul className="space-y-3">
                  {plan.features.map((feature) => (
                    <li
                      key={feature}
                      className="flex items-start gap-2.5 text-sm text-[var(--color-ink)]"
                    >
                      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-brand-tint)] text-[var(--color-brand)]">
                        <Check className="h-3 w-3" />
                      </span>
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-8 pt-2">
                <Link
                  href={ctaHref}
                  className={`inline-flex h-12 w-full items-center justify-center gap-2 rounded-full px-6 text-sm font-semibold transition-all active:scale-[0.98] ${
                    plan.highlighted
                      ? "bg-[var(--color-brand)] text-white shadow-[var(--shadow-pill)] hover:bg-[var(--color-brand-hover)]"
                      : "border border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface)]"
                  }`}
                >
                  {signedIn
                    ? `Choose ${plan.name} in Studio`
                    : `Start ${trialDurationDays}-day free trial`}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </Card>
          );
        })}
      </div>

      {/* Lite mode continuity promise */}
      <Card className="bg-[var(--color-surface)] p-8">
        <div className="grid gap-6 md:grid-cols-3">
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold">No credit card to start</h3>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Every organic signup starts with a full {trialDurationDays}-day trial. UPI Autopay
              and international cards are supported when you are ready.
            </p>
          </div>
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold">Your link never breaks</h3>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              If a trial or subscription ever ends, your page switches cleanly to Lite mode with
              your avatar, bio, socials, top {liteMaxLinks} links, and a &ldquo;Made with{" "}
              {appName}&rdquo; badge.
            </p>
          </div>
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold">Instant reactivation</h3>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Nothing is ever deleted in Lite mode. Renewing restores your custom theme, folders,
              embeds, and full analytics immediately.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
