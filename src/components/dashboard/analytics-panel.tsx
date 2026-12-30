"use client";

import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  BarChart3,
  Eye,
  Globe,
  Link2,
  Lock,
  MousePointerClick,
  QrCode,
} from "lucide-react";
import { useState } from "react";
import { Button, Card, PillBadge } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

interface AnalyticsPanelProps {
  profileId: string;
  slug: string;
  onOpenBilling: () => void;
}

export function AnalyticsPanel({
  profileId,
  slug,
  onOpenBilling,
}: AnalyticsPanelProps) {
  const trpc = useTRPC();
  const [days, setDays] = useState<7 | 30 | 90>(30);

  const analyticsQuery = useQuery(
    trpc.analytics.overview.queryOptions({ profileId, days })
  );

  const data = analyticsQuery.data;

  if (analyticsQuery.isLoading) {
    return (
      <Card className="p-8 text-center text-sm text-[var(--color-ink-secondary)]">
        Loading analytics for @{slug}...
      </Card>
    );
  }

  if (analyticsQuery.error || !data) {
    return (
      <Card className="p-6 text-sm text-[var(--color-danger)]">
        {analyticsQuery.error?.message ?? "Unable to load analytics right now."}
      </Card>
    );
  }

  const maxDailyValue = Math.max(
    1,
    ...data.dailySeries.map((pt) =>
      Math.max(pt.views, pt.clicks + pt.shortlinkClicks + pt.qrScans)
    )
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-[-0.02em]">Page analytics</h2>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            Privacy-first counts with zero visitor cookies · Grouped in{" "}
            <span className="font-semibold text-[var(--color-ink)]">{data.timezone}</span>
          </p>
        </div>

        <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-canvas)] p-1">
          {([7, 30, 90] as const).map((range) => (
            <button
              key={range}
              type="button"
              onClick={() => setDays(range)}
              className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
                days === range
                  ? "bg-[var(--color-ink)] text-white"
                  : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              }`}
            >
              {range}d
            </button>
          ))}
        </div>
      </div>

      {/* KPI Row */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--color-ink-secondary)]">
            <span>Page views</span>
            <Eye className="h-4 w-4 text-[var(--color-brand)]" />
          </div>
          <p className="mt-2 text-3xl font-bold tracking-[-0.03em]">
            {data.totals.views.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-tertiary)]">Last {days} days</p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--color-ink-secondary)]">
            <span>Link clicks</span>
            <MousePointerClick className="h-4 w-4 text-[var(--color-brand)]" />
          </div>
          <p className="mt-2 text-3xl font-bold tracking-[-0.03em]">
            {data.totals.clicks.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-tertiary)]">
            Direct outbound clicks
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--color-ink-secondary)]">
            <span>Click-through rate</span>
            <BarChart3 className="h-4 w-4 text-[var(--color-brand)]" />
          </div>
          <p className="mt-2 text-3xl font-bold tracking-[-0.03em]">{data.totals.ctr}%</p>
          <p className="mt-1 text-xs text-[var(--color-ink-tertiary)]">
            {data.totals.liteReferrals > 0
              ? `${data.totals.liteReferrals} badge referrals`
              : "Clicks per unique view"}
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--color-ink-secondary)]">
            <span>Shortlink clicks</span>
            <Link2 className="h-4 w-4 text-[var(--color-brand)]" />
          </div>
          <p className="mt-2 text-3xl font-bold tracking-[-0.03em]">
            {data.totals.shortlinkClicks.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-tertiary)]">
            Verified redirect hits
          </p>
        </Card>

        <Card className="p-5 sm:col-span-2">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--color-ink-secondary)]">
            <span>Dynamic QR scans</span>
            <QrCode className="h-4 w-4 text-[var(--color-brand)]" />
          </div>
          <p className="mt-2 text-3xl font-bold tracking-[-0.03em]">
            {data.totals.qrScans.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-tertiary)]">
            Deduplicated scans from printed &amp; shared QR codes
          </p>
        </Card>
      </div>

      {data.locked ? (
        <Card className="space-y-4 border-[var(--color-brand)] bg-[var(--color-brand-tint)]/40 p-7 text-center">
          <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-canvas)] text-[var(--color-brand)] shadow-xs">
            <Lock className="h-5 w-5" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-bold tracking-[-0.02em]">
              {data.totals.views > 0
                ? `${data.totals.views.toLocaleString("en-US")} people visited @${slug} in the last ${days} days`
                : "Detailed analytics are paused in Lite mode"}
            </h3>
            <p className="mx-auto max-w-md text-sm text-[var(--color-ink-secondary)]">
              Your traffic is still being collected safely. Reactivate your plan to unlock daily
              trends, top clicked links, and referrer breakdowns immediately.
            </p>
          </div>
          <div>
            <Button type="button" size="md" onClick={onOpenBilling}>
              Unlock full analytics
              <ArrowUpRight className="h-4 w-4" />
            </Button>
          </div>
        </Card>
      ) : (
        <>
          {/* Daily Trend Bar Chart */}
          <Card className="space-y-4 p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold tracking-[-0.02em]">Daily activity</h3>
              <div className="flex items-center gap-4 text-xs text-[var(--color-ink-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-brand)]" />
                  Views
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-ink)]" />
                  Clicks &amp; Scans
                </span>
              </div>
            </div>

            {data.dailySeries.length === 0 ? (
              <p className="py-8 text-center text-sm text-[var(--color-ink-secondary)]">
                No visits recorded yet. Share your page link to see daily trends here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <svg
                  viewBox={`0 0 ${Math.max(320, data.dailySeries.length * 22)} 148`}
                  className="h-40 w-full min-w-[320px]"
                  role="img"
                  aria-label="Daily views, clicks, and QR scans chart"
                >
                  {data.dailySeries.map((point, index) => {
                    const x = index * 22 + 4;
                    const engagement = point.clicks + point.shortlinkClicks + point.qrScans;
                    const viewH = Math.round((point.views / maxDailyValue) * 108);
                    const clickH = Math.round((engagement / maxDailyValue) * 108);
                    const showLabel =
                      index === 0 ||
                      index === data.dailySeries.length - 1 ||
                      index % Math.max(1, Math.floor(data.dailySeries.length / 5)) === 0;

                    return (
                      <g key={point.date}>
                        <rect
                          x={x}
                          y={116 - Math.max(2, viewH)}
                          width={7}
                          height={Math.max(2, viewH)}
                          rx={3}
                          fill="var(--color-brand)"
                          opacity={point.views > 0 ? 0.9 : 0.16}
                        >
                          <title>{`${point.date}: ${point.views} views`}</title>
                        </rect>
                        <rect
                          x={x + 8}
                          y={116 - Math.max(2, clickH)}
                          width={7}
                          height={Math.max(2, clickH)}
                          rx={3}
                          fill="var(--color-ink)"
                          opacity={engagement > 0 ? 0.85 : 0.12}
                        >
                          <title>{`${point.date}: ${point.clicks} link clicks, ${point.shortlinkClicks} shortlink clicks, ${point.qrScans} QR scans`}</title>
                        </rect>
                        {showLabel ? (
                          <text
                            x={x + 7}
                            y={136}
                            textAnchor="middle"
                            fontSize="9"
                            fill="var(--color-ink-tertiary)"
                          >
                            {point.date.slice(5)}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </Card>

          {/* Breakdown Grid */}
          <div className="grid gap-6 md:grid-cols-2">
            <Card className="space-y-3 p-6">
              <h3 className="text-base font-bold tracking-[-0.02em]">Top links</h3>
              {data.topLinks.length === 0 ? (
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Link click counts will appear here once visitors tap your links.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--color-border)]">
                  {data.topLinks.map((link) => (
                    <li
                      key={link.blockId}
                      className="flex items-center justify-between gap-3 py-2.5 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{link.title}</p>
                        {link.url ? (
                          <p className="truncate text-xs text-[var(--color-ink-tertiary)]">
                            {link.url}
                          </p>
                        ) : null}
                      </div>
                      <PillBadge tone="neutral">
                        {link.clicks.toLocaleString("en-US")}
                      </PillBadge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="space-y-3 p-6">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold tracking-[-0.02em]">Top referrers</h3>
                <Globe className="h-4 w-4 text-[var(--color-ink-tertiary)]" />
              </div>
              {data.topReferrers.length === 0 ? (
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Referrer domains will appear here as visits come in.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--color-border)]">
                  {data.topReferrers.map((ref) => (
                    <li
                      key={ref.referrerHost}
                      className="flex items-center justify-between gap-3 py-2.5 text-sm"
                    >
                      <span className="truncate font-medium">
                        {ref.referrerHost === "direct" ? "Direct / App Bio" : ref.referrerHost}
                      </span>
                      <PillBadge tone="neutral">
                        {ref.views.toLocaleString("en-US")}
                      </PillBadge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
