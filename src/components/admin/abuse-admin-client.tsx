"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  ExternalLink,
  Flag,
  RotateCcw,
  ShieldAlert,
  Ticket,
  Users,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Card, PillBadge } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

interface AbuseAdminClientProps {
  appName: string;
  publicBaseUrl: string;
  adminEmail: string;
  twoFactorEnabled: boolean;
}

type ReportStatusFilter = "ALL" | "OPEN" | "REVIEWED" | "ACTIONED" | "DISMISSED";

export function AbuseAdminClient({
  appName,
  publicBaseUrl,
  adminEmail,
  twoFactorEnabled,
}: AbuseAdminClientProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<ReportStatusFilter>("OPEN");
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );

  const reportsQuery = useQuery({
    ...trpc.admin.listAbuseReports.queryOptions({
      status: statusFilter === "ALL" ? undefined : statusFilter,
    }),
    enabled: twoFactorEnabled,
  });

  const auditQuery = useQuery({
    ...trpc.admin.listAuditLog.queryOptions({ limit: 30 }),
    enabled: twoFactorEnabled,
  });

  const updateReportMutation = useMutation(
    trpc.admin.updateAbuseReportStatus.mutationOptions({
      onSuccess: async (res) => {
        setFeedback({
          tone: "success",
          text: res.suspendedProfile
            ? `Report marked ${res.status} and @${res.slug} suspended (edge purge queued).`
            : `Report marked ${res.status}.`,
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.admin.listAbuseReports.queryKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.admin.listAuditLog.queryKey() }),
        ]);
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const suspendMutation = useMutation(
    trpc.admin.setProfileSuspended.mutationOptions({
      onSuccess: async (updated) => {
        setFeedback({
          tone: "success",
          text: updated.isSuspended
            ? `Suspended @${updated.slug} and queued CDN purge.`
            : `Unsuspended @${updated.slug} and queued CDN purge.`,
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.admin.listAbuseReports.queryKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.admin.listAuditLog.queryKey() }),
        ]);
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const reports = reportsQuery.data?.items ?? [];
  const counts = reportsQuery.data?.counts;
  const auditItems = auditQuery.data ?? [];
  const cleanPublicBase = publicBaseUrl.replace(/\/$/, "");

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
            <span className="text-base font-bold tracking-[-0.025em]">{appName} Admin</span>
          </div>

          <div className="flex items-center gap-2">
            <Link href="/admin/prospects">
              <Button size="sm" variant="secondary">
                <Users className="h-4 w-4" />
                Prospects Funnel
              </Button>
            </Link>
            <Link href="/admin/coupons">
              <Button size="sm" variant="secondary">
                <Ticket className="h-4 w-4" />
                Coupon Studio
              </Button>
            </Link>
            <Link href="/admin/abuse">
              <Button size="sm" variant="primary">
                <Flag className="h-4 w-4" />
                Trust &amp; Safety
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
        {!twoFactorEnabled ? (
          <Card className="mx-auto max-w-lg space-y-4 p-8 text-center">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-warning-tint)] text-[var(--color-warning)]">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold tracking-[-0.02em]">
              Enable TOTP 2FA to unlock Trust &amp; Safety
            </h1>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Signed in as {adminEmail}. Enable authenticator 2FA in Studio before reviewing
              abuse reports or suspending profiles.
            </p>
            <Link href="/dashboard" className="inline-block">
              <Button size="md">Set up 2FA in Studio</Button>
            </Link>
          </Card>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: "Open queue", value: counts?.open ?? 0 },
                { label: "Reviewed", value: counts?.reviewed ?? 0 },
                { label: "Actioned", value: counts?.actioned ?? 0 },
                { label: "Dismissed", value: counts?.dismissed ?? 0 },
              ].map((stat) => (
                <Card key={stat.label} className="p-4">
                  <p className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    {stat.label}
                  </p>
                  <p className="mt-1 text-2xl font-bold tracking-[-0.03em]">{stat.value}</p>
                </Card>
              ))}
            </div>

            {feedback ? (
              <Card
                className={`p-4 text-sm font-medium ${
                  feedback.tone === "error"
                    ? "border-[var(--color-danger)]/40 bg-[var(--color-danger-tint)] text-[var(--color-danger)]"
                    : "border-[var(--color-success)]/40 bg-[var(--color-success-tint)] text-[var(--color-success)]"
                }`}
              >
                {feedback.text}
              </Card>
            ) : null}

            <Card className="space-y-4 p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-bold tracking-[-0.025em]">
                    Abuse &amp; Safety Review Queue ({reports.length})
                  </h1>
                  <p className="text-sm text-[var(--color-ink-secondary)]">
                    Public abuse reports, automated Web Risk detections, content-rule holds, and
                    brand watch-list alerts.
                  </p>
                </div>

                <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-1">
                  {(["OPEN", "REVIEWED", "ACTIONED", "DISMISSED", "ALL"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold ${
                        statusFilter === st
                          ? "bg-[var(--color-ink)] text-white"
                          : "text-[var(--color-ink-secondary)]"
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>

              {reports.length === 0 ? (
                <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-8 text-center text-sm text-[var(--color-ink-secondary)]">
                  No reports in this queue.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[var(--color-border)] text-xs text-[var(--color-ink-secondary)]">
                      <tr>
                        <th className="py-2.5 pr-4 font-semibold">Profile</th>
                        <th className="py-2.5 pr-4 font-semibold">Reason</th>
                        <th className="py-2.5 pr-4 font-semibold">Details</th>
                        <th className="py-2.5 pr-4 font-semibold">Status</th>
                        <th className="py-2.5 text-right font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {reports.map((report) => (
                        <tr key={report.id}>
                          <td className="py-3 pr-4 align-top">
                            <div className="flex items-center gap-1.5 font-semibold">
                              <a
                                href={`${cleanPublicBase}/${encodeURIComponent(report.profileSlug)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 hover:underline"
                              >
                                @{report.profileSlug}
                                <ExternalLink className="h-3 w-3 text-[var(--color-ink-tertiary)]" />
                              </a>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              <span className="text-xs text-[var(--color-ink-secondary)]">
                                {report.profileDisplayName}
                              </span>
                              {report.profileIsSuspended ? (
                                <PillBadge tone="danger">SUSPENDED</PillBadge>
                              ) : null}
                            </div>
                          </td>
                          <td className="py-3 pr-4 align-top">
                            <PillBadge tone="warning">{report.reason}</PillBadge>
                            <p className="mt-1 text-[11px] text-[var(--color-ink-tertiary)]">
                              {new Date(report.createdAt).toLocaleString()}
                            </p>
                          </td>
                          <td className="max-w-sm py-3 pr-4 align-top text-xs text-[var(--color-ink-secondary)]">
                            {report.details || "—"}
                          </td>
                          <td className="py-3 pr-4 align-top">
                            <PillBadge
                              tone={
                                report.status === "OPEN"
                                  ? "brand"
                                  : report.status === "ACTIONED"
                                    ? "danger"
                                    : report.status === "DISMISSED"
                                      ? "neutral"
                                      : "success"
                              }
                            >
                              {report.status}
                            </PillBadge>
                          </td>
                          <td className="py-3 text-right align-top">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              {!report.profileIsSuspended ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="danger"
                                  disabled={updateReportMutation.isPending}
                                  onClick={() =>
                                    updateReportMutation.mutate({
                                      reportId: report.id,
                                      status: "ACTIONED",
                                      suspendProfile: true,
                                      note: `Suspended from abuse report (${report.reason})`,
                                    })
                                  }
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  Suspend
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  disabled={suspendMutation.isPending}
                                  onClick={() =>
                                    suspendMutation.mutate({
                                      profileId: report.profileId,
                                      suspended: false,
                                      reason: "Restored after admin review",
                                    })
                                  }
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  Unsuspend
                                </Button>
                              )}

                              {report.status === "OPEN" ? (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    disabled={updateReportMutation.isPending}
                                    onClick={() =>
                                      updateReportMutation.mutate({
                                        reportId: report.id,
                                        status: "REVIEWED",
                                        suspendProfile: false,
                                      })
                                    }
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    Mark reviewed
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={updateReportMutation.isPending}
                                    onClick={() =>
                                      updateReportMutation.mutate({
                                        reportId: report.id,
                                        status: "DISMISSED",
                                        suspendProfile: false,
                                      })
                                    }
                                  >
                                    <XCircle className="h-3.5 w-3.5" />
                                    Dismiss
                                  </Button>
                                </>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card className="space-y-4 p-6">
              <div>
                <h2 className="text-lg font-bold tracking-[-0.02em]">
                  Recent Admin Audit Log ({auditItems.length})
                </h2>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  Immutable log of suspensions, claim notifications, reversals, feature flags,
                  and emergency purges.
                </p>
              </div>
              {auditItems.length === 0 ? (
                <p className="text-sm text-[var(--color-ink-secondary)]">No audit events yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--color-border)] text-[var(--color-ink-secondary)]">
                      <tr>
                        <th className="py-2 pr-4 font-semibold">Time</th>
                        <th className="py-2 pr-4 font-semibold">Action</th>
                        <th className="py-2 pr-4 font-semibold">Target</th>
                        <th className="py-2 font-semibold">Metadata</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {auditItems.map((entry) => (
                        <tr key={entry.id}>
                          <td className="py-2 pr-4 whitespace-nowrap text-[var(--color-ink-secondary)]">
                            {new Date(entry.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2 pr-4 font-mono font-semibold">{entry.action}</td>
                          <td className="py-2 pr-4 font-mono">
                            {entry.targetType}:{entry.targetId}
                          </td>
                          <td className="py-2 font-mono text-[var(--color-ink-secondary)]">
                            {JSON.stringify(entry.metadata)}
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
