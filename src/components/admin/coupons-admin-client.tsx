"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ban,
  Check,
  Copy,
  Download,
  Flag,
  Plus,
  ShieldAlert,
  Ticket,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

interface CouponsAdminClientProps {
  appName: string;
  adminEmail: string;
  twoFactorEnabled: boolean;
  defaultDurationDays: number;
  minDurationDays: number;
  maxDurationDays: number;
  defaultPrefix: string;
}

export function CouponsAdminClient({
  appName,
  adminEmail,
  twoFactorEnabled,
  defaultDurationDays,
  minDurationDays,
  maxDurationDays,
  defaultPrefix,
}: CouponsAdminClientProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [batchFilter, setBatchFilter] = useState("");
  const [count, setCount] = useState("10");
  const [batchTag, setBatchTag] = useState("");
  const [planGranted, setPlanGranted] = useState<"STARTER" | "PRO">("PRO");
  const [durationDays, setDurationDays] = useState(String(defaultDurationDays));
  const [maxRedemptions, setMaxRedemptions] = useState("1");
  const [redeemByDate, setRedeemByDate] = useState("");
  const [prefix, setPrefix] = useState(defaultPrefix);
  const [error, setError] = useState<string | null>(null);
  const [lastCsv, setLastCsv] = useState<{ filename: string; csv: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const couponsQuery = useQuery({
    ...trpc.admin.listCoupons.queryOptions({
      batchTag: batchFilter || undefined,
    }),
    enabled: twoFactorEnabled,
  });

  const generateMutation = useMutation(
    trpc.admin.generateCouponBatch.mutationOptions({
      onSuccess: async (res) => {
        setError(null);
        setLastCsv({ filename: `${res.batchTag}.csv`, csv: res.csv });
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listCoupons.queryKey(),
        });
      },
      onError: (err) => setError(err.message),
    })
  );

  const revokeMutation = useMutation(
    trpc.admin.revokeCoupon.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listCoupons.queryKey(),
        });
      },
      onError: (err) => setError(err.message),
    })
  );

  function triggerCsvDownload(filename: string, csv: string) {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function handleExportFilteredCsv() {
    const result = await queryClient.fetchQuery(
      trpc.admin.exportCouponBatchCsv.queryOptions({
        batchTag: batchFilter || undefined,
      })
    );
    triggerCsvDownload(result.filename, result.csv);
  }

  function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const redeemByIso = redeemByDate
      ? new Date(`${redeemByDate}T23:59:59.999Z`).toISOString()
      : null;
    generateMutation.mutate({
      count: Number.parseInt(count, 10) || 1,
      batchTag: batchTag.trim(),
      planGranted,
      durationDays: Number.parseInt(durationDays, 10) || defaultDurationDays,
      maxRedemptions: Number.parseInt(maxRedemptions, 10) || 1,
      redeemBy: redeemByIso,
      prefix: prefix.trim().toUpperCase() || undefined,
    });
  }

  const items = couponsQuery.data?.items ?? [];
  const batchTags = couponsQuery.data?.batchTags ?? [];

  return (
    <div className="min-h-screen bg-[var(--color-surface)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-canvas)]">
        <div className="mx-auto flex h-18 max-w-7xl items-center justify-between gap-4 px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Studio
            </Link>
            <span className="h-4 w-px bg-[var(--color-border-strong)]" aria-hidden="true" />
            <span className="text-base font-bold tracking-[-0.025em]">
              {appName} Admin
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Link href="/admin/prospects">
              <Button size="sm" variant="secondary">
                <Users className="h-4 w-4" />
                Prospects Funnel
              </Button>
            </Link>
            <Link href="/admin/coupons">
              <Button size="sm" variant="primary">
                <Ticket className="h-4 w-4" />
                Coupon Studio
              </Button>
            </Link>
            <Link href="/admin/abuse">
              <Button size="sm" variant="secondary">
                <Flag className="h-4 w-4" />
                Trust &amp; Safety
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
        {!twoFactorEnabled ? (
          <Card className="mx-auto max-w-lg p-8 text-center space-y-4">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-warning-tint)] text-[var(--color-warning)]">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold tracking-[-0.02em]">
              Enable TOTP 2FA to unlock Coupon Studio
            </h1>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Signed in as {adminEmail}. Enable authenticator 2FA in Studio first.
            </p>
            <Link href="/dashboard" className="inline-block">
              <Button size="md">Set up 2FA in Studio</Button>
            </Link>
          </Card>
        ) : (
          <>
            <Card className="p-6 space-y-5">
              <div>
                <h1 className="text-xl font-bold tracking-[-0.025em]">
                  Generate Crockford Base32 coupon batch
                </h1>
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Codes exclude ambiguous characters (I, L, O, U) and enforce one promo grant per
                  workspace.
                </p>
              </div>

              <form onSubmit={handleGenerate} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
                <div className="space-y-1">
                  <label htmlFor="coupon-batch" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Batch tag
                  </label>
                  <Input
                    id="coupon-batch"
                    placeholder="e.g. launch-wave-1"
                    value={batchTag}
                    onChange={(e) => setBatchTag(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="coupon-count" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Quantity
                  </label>
                  <Input
                    id="coupon-count"
                    type="number"
                    min={1}
                    max={500}
                    value={count}
                    onChange={(e) => setCount(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="coupon-prefix" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Prefix
                  </label>
                  <Input
                    id="coupon-prefix"
                    maxLength={8}
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="coupon-plan" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Plan
                  </label>
                  <select
                    id="coupon-plan"
                    value={planGranted}
                    onChange={(e) => setPlanGranted(e.target.value as "STARTER" | "PRO")}
                    className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
                  >
                    <option value="PRO">Pro</option>
                    <option value="STARTER">Starter</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="coupon-days" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Days
                  </label>
                  <Input
                    id="coupon-days"
                    type="number"
                    min={minDurationDays}
                    max={maxDurationDays}
                    value={durationDays}
                    onChange={(e) => setDurationDays(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="coupon-max" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Max uses/code
                  </label>
                  <Input
                    id="coupon-max"
                    type="number"
                    min={1}
                    max={1000}
                    value={maxRedemptions}
                    onChange={(e) => setMaxRedemptions(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="coupon-redeem-by" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Redeem by (optional)
                  </label>
                  <Input
                    id="coupon-redeem-by"
                    type="date"
                    value={redeemByDate}
                    onChange={(e) => setRedeemByDate(e.target.value)}
                  />
                </div>

                <div className="sm:col-span-3 lg:col-span-7 flex flex-wrap items-center gap-3 pt-1">
                  <Button type="submit" disabled={generateMutation.isPending}>
                    <Plus className="h-4 w-4" />
                    {generateMutation.isPending ? "Generating..." : "Generate batch"}
                  </Button>
                  {lastCsv ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => triggerCsvDownload(lastCsv.filename, lastCsv.csv)}
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download {lastCsv.filename}
                    </Button>
                  ) : null}
                  {error ? <p className="text-sm text-[var(--color-danger)]">{error}</p> : null}
                </div>
              </form>
            </Card>

            <Card className="p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold tracking-[-0.02em]">
                  Issued coupons ({items.length})
                </h2>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter coupons by batch"
                    value={batchFilter}
                    onChange={(e) => setBatchFilter(e.target.value)}
                    className="h-9 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3.5 text-xs font-semibold"
                  >
                    <option value="">All batches</option>
                    {batchTags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleExportFilteredCsv()}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </Button>
                </div>
              </div>

              {items.length === 0 ? (
                <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-6 text-center text-sm text-[var(--color-ink-secondary)]">
                  No coupons generated yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[var(--color-border)] text-xs text-[var(--color-ink-secondary)]">
                      <tr>
                        <th className="py-2.5 pr-4 font-semibold">Code</th>
                        <th className="py-2.5 pr-4 font-semibold">Batch</th>
                        <th className="py-2.5 pr-4 font-semibold">Grant</th>
                        <th className="py-2.5 pr-4 font-semibold">Redemptions</th>
                        <th className="py-2.5 pr-4 font-semibold">Redeem by</th>
                        <th className="py-2.5 pr-4 font-semibold">Status</th>
                        <th className="py-2.5 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {items.map((row) => (
                        <tr key={row.id}>
                          <td className="py-3 pr-4">
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard?.writeText(row.code);
                                setCopiedCode(row.code);
                                setTimeout(() => setCopiedCode(null), 1400);
                              }}
                              className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold hover:text-[var(--color-brand)] cursor-pointer"
                            >
                              <span>{row.code}</span>
                              {copiedCode === row.code ? (
                                <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                              ) : (
                                <Copy className="h-3.5 w-3.5 text-[var(--color-ink-tertiary)]" />
                              )}
                            </button>
                          </td>
                          <td className="py-3 pr-4 text-xs text-[var(--color-ink-secondary)]">
                            {row.batchTag}
                          </td>
                          <td className="py-3 pr-4 text-xs">
                            {row.durationDays}d {row.planGranted}
                          </td>
                          <td className="py-3 pr-4 font-mono text-xs">
                            {row.redeemedCount}/{row.maxRedemptions}
                          </td>
                          <td className="py-3 pr-4 text-xs text-[var(--color-ink-secondary)]">
                            {row.redeemBy ? new Date(row.redeemBy).toLocaleDateString() : "No expiry"}
                          </td>
                          <td className="py-3 pr-4">
                            <PillBadge
                              tone={
                                row.status === "AVAILABLE"
                                  ? "success"
                                  : row.status === "REVOKED"
                                    ? "danger"
                                    : "neutral"
                              }
                            >
                              {row.status}
                            </PillBadge>
                          </td>
                          <td className="py-3 text-right">
                            {row.status === "AVAILABLE" ? (
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                disabled={revokeMutation.isPending}
                                onClick={() => revokeMutation.mutate({ couponId: row.id })}
                              >
                                <Ban className="h-3.5 w-3.5" />
                                Revoke
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
