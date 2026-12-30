"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Flag,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Ticket,
  Upload,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import type { ImportedProfileDraft } from "@/lib/growth/importer";
import type { ThemePreset } from "@/lib/renderer/presets";
import { useTRPC } from "@/trpc/client";

interface ProspectsAdminClientProps {
  appName: string;
  adminEmail: string;
  twoFactorEnabled: boolean;
  defaultGrantDays: number;
  themePresets: ThemePreset[];
}

interface CreatedProspectLinks {
  slug: string;
  previewUrl: string;
  claimUrl: string;
  removeUrl: string;
  grantPlan: string;
  grantDays: number;
}

function downloadTextAsCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function ProspectsAdminClient({
  appName,
  adminEmail,
  twoFactorEnabled,
  defaultGrantDays,
  themePresets,
}: ProspectsAdminClientProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [batchFilter, setBatchFilter] = useState("");
  const [builderMode, setBuilderMode] = useState<"import" | "template" | "bulk">("import");

  // Importer & Prospect creator form state
  const [importUrl, setImportUrl] = useState("");
  const [importedDraft, setImportedDraft] = useState<ImportedProfileDraft | null>(null);
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [selectedTemplateSlug, setSelectedTemplateSlug] = useState("");
  const [selectedThemePresetId, setSelectedThemePresetId] = useState(
    themePresets[0]?.id ?? ""
  );
  const [batchTag, setBatchTag] = useState("");
  const [grantPlan, setGrantPlan] = useState<"STARTER" | "PRO">("PRO");
  const [grantDays, setGrantDays] = useState(String(defaultGrantDays));
  const [actionError, setActionError] = useState<string | null>(null);
  const [createdLinks, setCreatedLinks] = useState<CreatedProspectLinks | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Bulk CSV Seeder state
  const [bulkCsvText, setBulkCsvText] = useState("");
  const [bulkBatchTag, setBulkBatchTag] = useState("");
  const [bulkGrantPlan, setBulkGrantPlan] = useState<"STARTER" | "PRO">("PRO");
  const [bulkGrantDays, setBulkGrantDays] = useState(String(defaultGrantDays));
  const [bulkFeedback, setBulkFeedback] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);

  // Claim Reversal state
  const [reversingTarget, setReversingTarget] = useState<{
    id: string;
    slug: string;
    workspaceStatus: string | null;
    hasDodoSubscription: boolean;
    grantPlan: string;
    grantDays: number;
  } | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [reversalOverridePaid, setReversalOverridePaid] = useState(false);
  const [reversalIssueReplacement, setReversalIssueReplacement] = useState(true);
  const [reversalFeedback, setReversalFeedback] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);

  const templatesQuery = useQuery({
    ...trpc.profile.templates.queryOptions(),
    enabled: twoFactorEnabled,
  });

  const prospectsQuery = useQuery({
    ...trpc.admin.listProspects.queryOptions({
      batchTag: batchFilter || undefined,
    }),
    enabled: twoFactorEnabled,
  });

  const bulkBatchesQuery = useQuery({
    ...trpc.admin.listBulkImportBatches.queryOptions({ limit: 15 }),
    enabled: twoFactorEnabled,
    refetchInterval: (query) => {
      const list = query.state.data?.batches ?? [];
      return list.some((b) => b.status === "QUEUED" || b.status === "PROCESSING")
        ? 3000
        : false;
    },
  });

  const importUrlMutation = useMutation(
    trpc.admin.importProspectUrl.mutationOptions({
      onSuccess: (draft) => {
        setImportedDraft(draft);
        setSlug(draft.suggestedSlug);
        setDisplayName(draft.displayName);
        setBio(draft.bio);
        setActionError(null);
      },
      onError: (err) => setActionError(err.message),
    })
  );

  const createProspectMutation = useMutation(
    trpc.admin.createProspect.mutationOptions({
      onSuccess: async (created) => {
        setCreatedLinks({
          slug: created.slug,
          previewUrl: created.previewUrl,
          claimUrl: created.claimUrl,
          removeUrl: created.removeUrl,
          grantPlan: created.grantPlan,
          grantDays: created.grantDays,
        });
        setSlug("");
        setDisplayName("");
        setBio("");
        setImportUrl("");
        setImportedDraft(null);
        setActionError(null);
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listProspects.queryKey(),
        });
      },
      onError: (err) => setActionError(err.message),
    })
  );

  const startBulkImportMutation = useMutation(
    trpc.admin.startBulkProspectImport.mutationOptions({
      onSuccess: async (batch) => {
        setBulkCsvText("");
        setExpandedBatchId(batch.id);
        setBulkFeedback({
          tone: "success",
          text: `Queued batch "${batch.batchTag}" (${batch.totalRows} rows). Status will update automatically.`,
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listBulkImportBatches.queryKey(),
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listProspects.queryKey(),
        });
      },
      onError: (err) => setBulkFeedback({ tone: "error", text: err.message }),
    })
  );

  const downloadBulkCsvMutation = useMutation(
    trpc.admin.downloadBulkImportCsv.mutationOptions({
      onSuccess: (res) => {
        downloadTextAsCsv(res.filename, res.csv);
        setBulkFeedback({
          tone: "success",
          text: `Downloaded ${res.filename}. Raw claim URLs expire automatically from temporary storage.`,
        });
      },
      onError: (err) => setBulkFeedback({ tone: "error", text: err.message }),
    })
  );

  const reverseClaimMutation = useMutation(
    trpc.admin.reverseClaim.mutationOptions({
      onSuccess: async (res) => {
        const targetInfo = reversingTarget;
        setReversingTarget(null);
        setReversalReason("");
        setReversalOverridePaid(false);
        setReversalFeedback({
          tone: "success",
          text: `Reversed claim for @${res.slug} and returned profile to prospect pool.`,
        });
        if (res.replacement && targetInfo) {
          setCreatedLinks({
            slug: res.slug,
            previewUrl: res.replacement.previewUrl,
            claimUrl: res.replacement.claimUrl,
            removeUrl: res.replacement.removeUrl,
            grantPlan: targetInfo.grantPlan,
            grantDays: targetInfo.grantDays,
          });
        }
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listProspects.queryKey(),
        });
      },
      onError: (err) => setReversalFeedback({ tone: "error", text: err.message }),
    })
  );

  const recycleMutation = useMutation(
    trpc.admin.recycleExpiredProspects.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: trpc.admin.listProspects.queryKey(),
        });
      },
      onError: (err) => setActionError(err.message),
    })
  );

  function copyValue(key: string, value: string) {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  function handleImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActionError(null);
    importUrlMutation.mutate({ url: importUrl.trim() });
  }

  async function handleBulkCsvFilePick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const text = await file.text();
    setBulkCsvText(text);
    setBulkFeedback(null);
  }

  function handleStartBulkImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBulkFeedback(null);
    const parsedGrantDays = Number.parseInt(bulkGrantDays, 10) || defaultGrantDays;
    startBulkImportMutation.mutate({
      csvText: bulkCsvText,
      batchTag: bulkBatchTag.trim() || "bulk",
      grantPlan: bulkGrantPlan,
      grantDays: parsedGrantDays,
    });
  }

  function handleReverseClaimSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reversingTarget) return;
    setReversalFeedback(null);
    reverseClaimMutation.mutate({
      claimId: reversingTarget.id,
      reason: reversalReason.trim(),
      overridePaidCheck: reversalOverridePaid,
      issueReplacementLink: reversalIssueReplacement,
    });
  }

  function handleCreateProspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActionError(null);

    const parsedGrantDays = Number.parseInt(grantDays, 10) || defaultGrantDays;
    const importedBlocks = importedDraft
      ? [
          ...(importedDraft.socials.length > 0
            ? [
                {
                  type: "SOCIALS" as const,
                  layout: "pills",
                  title: "Socials",
                  data: { v: 1, items: importedDraft.socials },
                },
              ]
            : []),
          ...importedDraft.links.map((link) => ({
            type: "LINK" as const,
            layout: "button",
            title: link.title,
            url: link.url,
            data: { v: 1, openInNewTab: true },
          })),
        ]
      : undefined;

    createProspectMutation.mutate({
      slug: slug.trim(),
      displayName: displayName.trim(),
      bio: bio.trim(),
      themePresetId: selectedThemePresetId || undefined,
      templateSlug:
        builderMode === "template" && selectedTemplateSlug
          ? selectedTemplateSlug
          : undefined,
      sourceUrl: importedDraft?.sourceUrl ?? (importUrl.trim() || null),
      batchTag: batchTag.trim() || "default",
      grantPlan,
      grantDays: parsedGrantDays,
      blocks: builderMode === "import" ? importedBlocks : undefined,
    });
  }

  const funnel = prospectsQuery.data?.funnel;
  const items = prospectsQuery.data?.items ?? [];
  const batchTags = prospectsQuery.data?.batchTags ?? [];
  const availableTemplates = templatesQuery.data ?? [];
  const bulkBatches = bulkBatchesQuery.data?.batches ?? [];
  const bulkMaxRows = bulkBatchesQuery.data?.maxRows;
  const bulkMaxCsvKb = bulkBatchesQuery.data
    ? Math.max(1, Math.round(bulkBatchesQuery.data.maxCsvBytes / 1024))
    : undefined;
  const grantMinDays =
    prospectsQuery.data?.grantBounds.minDays ?? bulkBatchesQuery.data?.minGrantDays;
  const grantMaxDays =
    prospectsQuery.data?.grantBounds.maxDays ?? bulkBatchesQuery.data?.maxGrantDays;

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
              <Button size="sm" variant="primary">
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
              Enable TOTP 2FA to unlock Admin tools
            </h1>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Signed in as {adminEmail}. All admin prospect seeding, coupon generation, and
              moderation endpoints require authenticator 2FA.
            </p>
            <Link href="/dashboard" className="inline-block">
              <Button size="md">Set up 2FA in Studio</Button>
            </Link>
          </Card>
        ) : (
          <>
            {/* §3.7 Outreach Funnel KPI Strip */}
            <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-5 lg:grid-cols-10">
              {[
                { label: "Total seeded", value: funnel?.total ?? 0 },
                { label: "Preview viewed", value: funnel?.previewViewed ?? 0 },
                { label: "Claimed", value: funnel?.claimed ?? 0 },
                {
                  label: "Claim rate",
                  value: `${funnel?.claimRatePercent ?? 0}%`,
                },
                {
                  label: funnel ? `Active (>${funnel.activeThreshold})` : "Active",
                  value: funnel?.active ?? 0,
                },
                { label: "Paid", value: funnel?.convertedToPaid ?? 0 },
                { label: "Lite", value: funnel?.lite ?? 0 },
                { label: "Opted out", value: funnel?.optedOut ?? 0 },
                { label: "Recycled", value: funnel?.expiredRecycled ?? 0 },
                { label: "Reversed", value: funnel?.reversed ?? 0 },
              ].map((metric) => (
                <Card key={metric.label} className="p-3.5">
                  <p className="text-[11px] font-medium text-[var(--color-ink-secondary)]">
                    {metric.label}
                  </p>
                  <p className="mt-1 text-xl font-bold tracking-[-0.03em]">
                    {metric.value}
                  </p>
                </Card>
              ))}
            </div>

            {/* 60-Second Prospect Seeding Studio */}
            <Card className="p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-bold tracking-[-0.025em]">
                    Create private prospect page
                  </h1>
                  <p className="text-sm text-[var(--color-ink-secondary)]">
                    Unclaimed pages are only accessible via their private preview token. The
                    public slug returns 404 until claimed.
                  </p>
                </div>

                <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-1">
                  <button
                    type="button"
                    onClick={() => setBuilderMode("import")}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
                      builderMode === "import"
                        ? "bg-[var(--color-ink)] text-white"
                        : "text-[var(--color-ink-secondary)]"
                    }`}
                  >
                    Import from URL
                  </button>
                  <button
                    type="button"
                    onClick={() => setBuilderMode("template")}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
                      builderMode === "template"
                        ? "bg-[var(--color-ink)] text-white"
                        : "text-[var(--color-ink-secondary)]"
                    }`}
                  >
                    Niche Template
                  </button>
                  <button
                    type="button"
                    onClick={() => setBuilderMode("bulk")}
                    className={`inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
                      builderMode === "bulk"
                        ? "bg-[var(--color-ink)] text-white"
                        : "text-[var(--color-ink-secondary)]"
                    }`}
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    Bulk CSV
                  </button>
                </div>
              </div>

              {builderMode === "bulk" ? (
                <div className="space-y-5">
                  <form onSubmit={handleStartBulkImport} className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
                      <div className="space-y-0.5">
                        <p className="text-xs font-semibold">
                          {bulkMaxRows !== undefined
                            ? `Upload or paste CSV (up to ${bulkMaxRows} rows${bulkMaxCsvKb ? `, ${bulkMaxCsvKb} KB` : ""} per batch)`
                            : "Upload or paste CSV"}
                        </p>
                        <p className="text-xs text-[var(--color-ink-secondary)]">
                          Columns:{" "}
                          <code className="font-mono">slug,source_url,display_name,bio</code>{" "}
                          (opted-out &amp; taken slugs are skipped automatically; DM-ready CSV
                          tokens live temporarily in Redis and are never stored in Postgres).
                        </p>
                      </div>
                      <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-4 text-xs font-semibold hover:bg-[var(--color-surface)]">
                        <Upload className="h-3.5 w-3.5" />
                        Choose .csv file
                        <input
                          type="file"
                          accept=".csv,text/csv"
                          onChange={(e) => void handleBulkCsvFilePick(e)}
                          className="sr-only"
                        />
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label
                          htmlFor="bulk-batch-tag"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Batch tag
                        </label>
                        <Input
                          id="bulk-batch-tag"
                          placeholder="e.g. creators-wave-1"
                          value={bulkBatchTag}
                          onChange={(e) => setBulkBatchTag(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="bulk-plan"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Promo grant plan
                        </label>
                        <select
                          id="bulk-plan"
                          value={bulkGrantPlan}
                          onChange={(e) =>
                            setBulkGrantPlan(e.target.value as "STARTER" | "PRO")
                          }
                          className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
                        >
                          <option value="PRO">Pro</option>
                          <option value="STARTER">Starter</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="bulk-days"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Promo duration (days)
                        </label>
                        <Input
                          id="bulk-days"
                          type="number"
                          min={grantMinDays}
                          max={grantMaxDays}
                          value={bulkGrantDays}
                          onChange={(e) => setBulkGrantDays(e.target.value)}
                          required
                        />
                      </div>
                    </div>

                    <TextArea
                      rows={6}
                      className="font-mono text-xs"
                      placeholder={"slug,source_url,display_name,bio\nstudio-one,,Studio One,Design studio\ncreator-two,,Creator Two,Podcast host"}
                      value={bulkCsvText}
                      onChange={(e) => setBulkCsvText(e.target.value)}
                      required
                    />

                    {bulkFeedback ? (
                      <p
                        className={`text-sm font-medium ${
                          bulkFeedback.tone === "error"
                            ? "text-[var(--color-danger)]"
                            : "text-[var(--color-success)]"
                        }`}
                      >
                        {bulkFeedback.text}
                      </p>
                    ) : null}

                    <Button type="submit" disabled={startBulkImportMutation.isPending}>
                      <FileSpreadsheet className="h-4 w-4" />
                      {startBulkImportMutation.isPending
                        ? "Queueing batch..."
                        : "Start bulk CSV import"}
                    </Button>
                  </form>

                  {/* Recent Bulk Import Batches */}
                  {bulkBatches.length > 0 ? (
                    <div className="space-y-3 border-t border-[var(--color-border)] pt-5">
                      <h2 className="text-sm font-bold">Recent bulk CSV batches</h2>
                      <div className="space-y-2.5">
                        {bulkBatches.map((batch) => {
                          const isExpanded = expandedBatchId === batch.id;
                          return (
                            <div
                              key={batch.id}
                              className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-bold text-sm">{batch.batchTag}</span>
                                  <PillBadge
                                    tone={
                                      batch.status === "COMPLETED"
                                        ? "success"
                                        : batch.status === "FAILED"
                                          ? "danger"
                                          : "brand"
                                    }
                                  >
                                    {batch.status}
                                  </PillBadge>
                                  <span className="text-[var(--color-ink-secondary)]">
                                    {batch.createdCount} created &middot; {batch.skippedCount}{" "}
                                    skipped &middot; {batch.failedCount} failed (of{" "}
                                    {batch.totalRows})
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  {batch.status === "COMPLETED" && batch.createdCount > 0 ? (
                                    batch.csvAvailable ? (
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        disabled={downloadBulkCsvMutation.isPending}
                                        onClick={() =>
                                          downloadBulkCsvMutation.mutate({ batchId: batch.id })
                                        }
                                      >
                                        <Download className="h-3.5 w-3.5" />
                                        Download DM CSV
                                      </Button>
                                    ) : (
                                      <PillBadge tone="neutral">CSV expired</PillBadge>
                                    )
                                  ) : null}
                                  {batch.rowsReport.length > 0 ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() =>
                                        setExpandedBatchId(isExpanded ? null : batch.id)
                                      }
                                    >
                                      {isExpanded ? "Hide rows" : "Inspect rows"}
                                    </Button>
                                  ) : null}
                                </div>
                              </div>

                              {isExpanded && batch.rowsReport.length > 0 ? (
                                <div className="mt-3 max-h-56 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-canvas)]">
                                  <table className="w-full text-left text-xs">
                                    <thead className="border-b border-[var(--color-border)] text-[var(--color-ink-secondary)]">
                                      <tr>
                                        <th className="px-3 py-2">Row</th>
                                        <th className="px-3 py-2">Handle</th>
                                        <th className="px-3 py-2">Outcome</th>
                                        <th className="px-3 py-2">Note</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--color-border)]">
                                      {batch.rowsReport.map((r) => (
                                        <tr key={`${batch.id}-${r.rowNumber}`}>
                                          <td className="px-3 py-1.5 font-mono">
                                            #{r.rowNumber}
                                          </td>
                                          <td className="px-3 py-1.5 font-semibold">
                                            {r.slug ? `@${r.slug}` : "—"}
                                          </td>
                                          <td className="px-3 py-1.5">
                                            <PillBadge
                                              tone={
                                                r.status === "CREATED"
                                                  ? "success"
                                                  : r.status === "SKIPPED"
                                                    ? "warning"
                                                    : "danger"
                                              }
                                            >
                                              {r.status}
                                            </PillBadge>
                                          </td>
                                          <td className="px-3 py-1.5 text-[var(--color-ink-secondary)]">
                                            {r.reason ?? "Created cleanly"}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  {builderMode === "import" ? (
                    <div className="space-y-3">
                      <form
                        onSubmit={handleImport}
                        className="flex flex-wrap items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
                      >
                        <Input
                          type="url"
                          className="min-w-[260px] flex-1"
                          placeholder="Paste public Linktree or website URL (Instagram blocked)"
                          value={importUrl}
                          onChange={(e) => setImportUrl(e.target.value)}
                          required
                        />
                        <Button
                          type="submit"
                          variant="secondary"
                          size="md"
                          disabled={importUrlMutation.isPending}
                        >
                          <Download className="h-4 w-4" />
                          {importUrlMutation.isPending ? "Importing..." : "Import URL"}
                        </Button>
                        {importedDraft ? (
                          <PillBadge tone="success">
                            Imported {importedDraft.links.length} links &middot;{" "}
                            {importedDraft.socials.length} socials ({importedDraft.sourceType})
                          </PillBadge>
                        ) : null}
                      </form>

                      {importedDraft &&
                      (importedDraft.links.length > 0 || importedDraft.socials.length > 0) ? (
                        <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-semibold">
                              Review scraped items before creating prospect
                            </p>
                            <button
                              type="button"
                              onClick={() => setImportedDraft(null)}
                              className="text-[var(--color-ink-secondary)] hover:underline cursor-pointer"
                            >
                              Clear draft
                            </button>
                          </div>

                          {importedDraft.socials.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {importedDraft.socials.map((soc, idx) => (
                                <span
                                  key={`${soc.platform}-${soc.url}`}
                                  className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-2.5 py-1"
                                >
                                  <span className="font-semibold">{soc.platform}</span>
                                  <button
                                    type="button"
                                    aria-label={`Remove ${soc.platform} social`}
                                    onClick={() =>
                                      setImportedDraft({
                                        ...importedDraft,
                                        socials: importedDraft.socials.filter((_, i) => i !== idx),
                                      })
                                    }
                                    className="text-[var(--color-ink-tertiary)] hover:text-[var(--color-danger)] cursor-pointer"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {importedDraft.links.length > 0 ? (
                            <div className="max-h-40 space-y-1 overflow-y-auto">
                              {importedDraft.links.map((link, idx) => (
                                <div
                                  key={`${link.url}-${idx}`}
                                  className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] px-2.5 py-1.5"
                                >
                                  <div className="min-w-0 flex-1">
                                    <span className="font-medium">{link.title}</span>{" "}
                                    <span className="truncate font-mono text-[11px] text-[var(--color-ink-tertiary)]">
                                      {link.url}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    aria-label={`Remove ${link.title}`}
                                    onClick={() =>
                                      setImportedDraft({
                                        ...importedDraft,
                                        links: importedDraft.links.filter((_, i) => i !== idx),
                                      })
                                    }
                                    className="text-[var(--color-ink-tertiary)] hover:text-[var(--color-danger)] cursor-pointer"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                      {availableTemplates.map((tpl) => {
                        const active = selectedTemplateSlug === tpl.slug;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => {
                              setSelectedTemplateSlug(tpl.slug);
                              setSelectedThemePresetId(tpl.snapshot.themePresetId);
                              if (!bio) setBio(tpl.snapshot.bio);
                            }}
                            className={`rounded-[var(--radius-md)] border p-3 text-left transition-all cursor-pointer ${
                              active
                                ? "border-[var(--color-ink)] bg-[var(--color-canvas)] ring-1 ring-[var(--color-ink)]"
                                : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:border-[var(--color-border-strong)]"
                            }`}
                          >
                            <PillBadge tone="neutral">{tpl.niche}</PillBadge>
                            <p className="mt-2 text-sm font-semibold">{tpl.name}</p>
                            <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                              {tpl.snapshot.blocks.length} starter blocks
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <form onSubmit={handleCreateProspect} className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label
                          htmlFor="prospect-slug"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Reserved handle
                        </label>
                        <Input
                          id="prospect-slug"
                          placeholder="creator-handle"
                          value={slug}
                          onChange={(e) => setSlug(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="prospect-name"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Display name
                        </label>
                        <Input
                          id="prospect-name"
                          placeholder="Creator Name"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="prospect-batch"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Outreach batch tag
                        </label>
                        <Input
                          id="prospect-batch"
                          placeholder="e.g. creators-wave-1"
                          value={batchTag}
                          onChange={(e) => setBatchTag(e.target.value)}
                          required
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label
                          htmlFor="prospect-theme"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Theme preset
                        </label>
                        <select
                          id="prospect-theme"
                          value={selectedThemePresetId}
                          onChange={(e) => setSelectedThemePresetId(e.target.value)}
                          className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
                        >
                          {themePresets.map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="prospect-plan"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Promo grant plan
                        </label>
                        <select
                          id="prospect-plan"
                          value={grantPlan}
                          onChange={(e) => setGrantPlan(e.target.value as "STARTER" | "PRO")}
                          className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
                        >
                          <option value="PRO">Pro</option>
                          <option value="STARTER">Starter</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="prospect-days"
                          className="text-xs font-medium text-[var(--color-ink-secondary)]"
                        >
                          Promo duration (days)
                        </label>
                        <Input
                          id="prospect-days"
                          type="number"
                          min={grantMinDays}
                          max={grantMaxDays}
                          value={grantDays}
                          onChange={(e) => setGrantDays(e.target.value)}
                          required
                        />
                      </div>
                    </div>

                    <TextArea
                      rows={2}
                      placeholder="Short bio (optional)"
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                    />

                    {actionError ? (
                      <p className="text-sm text-[var(--color-danger)]">{actionError}</p>
                    ) : null}

                    <Button type="submit" disabled={createProspectMutation.isPending}>
                      <Sparkles className="h-4 w-4" />
                      {createProspectMutation.isPending
                        ? "Creating prospect..."
                        : "Generate private preview & claim links"}
                    </Button>
                  </form>
                </>
              )}

              {createdLinks ? (
                <div className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-brand-border)] bg-[var(--color-brand-tint)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-bold text-[var(--color-brand-active)]">
                      Prospect @{createdLinks.slug} links ({createdLinks.grantDays}d{" "}
                      {createdLinks.grantPlan}) — copy these links now (only hashes are stored)
                    </p>
                    <a
                      href={`${createdLinks.previewUrl}?adminPreview=1`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-brand-active)] underline"
                    >
                      Open preview (QA)
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                  {(
                    [
                      { key: "preview", label: "Private Preview URL", value: createdLinks.previewUrl },
                      { key: "claim", label: "Claim URL", value: createdLinks.claimUrl },
                      { key: "remove", label: "1-Click Remove URL", value: createdLinks.removeUrl },
                    ] as const
                  ).map((entry) => (
                    <div
                      key={entry.key}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-canvas)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-semibold text-[var(--color-ink-secondary)]">
                          {entry.label}:{" "}
                        </span>
                        <code className="break-all font-mono">{entry.value}</code>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => copyValue(entry.key, entry.value)}
                      >
                        {copiedKey === entry.key ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedKey === entry.key ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}
            </Card>

            {/* Outreach Funnel Table */}
            <Card className="p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold tracking-[-0.02em]">
                  Outreach pipeline ({items.length})
                </h2>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter by batch"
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
                    disabled={recycleMutation.isPending}
                    onClick={() => recycleMutation.mutate()}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {recycleMutation.isPending ? "Recycling..." : "Recycle expired"}
                  </Button>
                </div>
              </div>

              {reversalFeedback ? (
                <p
                  className={`text-sm font-medium ${
                    reversalFeedback.tone === "error"
                      ? "text-[var(--color-danger)]"
                      : "text-[var(--color-success)]"
                  }`}
                >
                  {reversalFeedback.text}
                </p>
              ) : null}

              {/* Inline Claim Reversal Confirmation Panel */}
              {reversingTarget ? (
                <form
                  onSubmit={handleReverseClaimSubmit}
                  className="space-y-3 rounded-[var(--radius-md)] border border-[var(--color-danger)]/35 bg-[var(--color-danger-tint)]/40 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-bold text-[var(--color-danger)]">
                      Reverse claim for @{reversingTarget.slug}
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setReversingTarget(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                  <p className="text-xs text-[var(--color-ink-secondary)]">
                    Atomically moves @{reversingTarget.slug} back to the private prospect pool,
                    revokes the claim promo grant, detaches bound custom domains, and logs an
                    audit record.
                  </p>
                  <Input
                    aria-label="Claim reversal audit reason"
                    placeholder="Audit reason (e.g. Wrong creator claimed handle via typo)"
                    value={reversalReason}
                    onChange={(e) => setReversalReason(e.target.value)}
                    minLength={5}
                    required
                  />
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={reversalIssueReplacement}
                        onChange={(e) => setReversalIssueReplacement(e.target.checked)}
                      />
                      <span>Issue fresh replacement preview &amp; claim link</span>
                    </label>
                    {reversingTarget.workspaceStatus === "ACTIVE" ||
                    reversingTarget.workspaceStatus === "ON_HOLD" ||
                    reversingTarget.hasDodoSubscription ? (
                      <label className="inline-flex items-center gap-2 font-semibold text-[var(--color-danger)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reversalOverridePaid}
                          onChange={(e) => setReversalOverridePaid(e.target.checked)}
                        />
                        <span>Override active paid subscription safeguard</span>
                      </label>
                    ) : null}
                  </div>
                  <Button
                    type="submit"
                    variant="danger"
                    size="sm"
                    disabled={reverseClaimMutation.isPending}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {reverseClaimMutation.isPending ? "Reversing..." : "Confirm claim reversal"}
                  </Button>
                </form>
              ) : null}

              {items.length === 0 ? (
                <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-6 text-center text-sm text-[var(--color-ink-secondary)]">
                  No prospects seeded yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[var(--color-border)] text-xs text-[var(--color-ink-secondary)]">
                      <tr>
                        <th className="py-2.5 pr-4 font-semibold">Handle</th>
                        <th className="py-2.5 pr-4 font-semibold">Batch</th>
                        <th className="py-2.5 pr-4 font-semibold">Stage</th>
                        <th className="py-2.5 pr-4 font-semibold">Preview views</th>
                        <th className="py-2.5 pr-4 font-semibold">Grant</th>
                        <th className="py-2.5 pr-4 font-semibold">Expires</th>
                        <th className="py-2.5 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {items.map((row) => (
                        <tr key={row.id}>
                          <td className="py-3 pr-4 font-semibold">@{row.prospectSlug}</td>
                          <td className="py-3 pr-4 text-xs text-[var(--color-ink-secondary)]">
                            {row.batchTag}
                          </td>
                          <td className="py-3 pr-4">
                            <PillBadge
                              tone={
                                row.status === "CLAIMED"
                                  ? "success"
                                  : row.status === "OPTED_OUT" || row.status === "REVERSED"
                                    ? "danger"
                                    : row.status === "PREVIEW_VIEWED"
                                      ? "brand"
                                      : "neutral"
                              }
                            >
                              {row.status}
                              {row.workspaceStatus ? ` · ${row.workspaceStatus}` : ""}
                            </PillBadge>
                          </td>
                          <td className="py-3 pr-4 font-mono text-xs">{row.previewViews}</td>
                          <td className="py-3 pr-4 text-xs">
                            {row.grantDays}d {row.grantPlan}
                          </td>
                          <td className="py-3 pr-4 text-xs text-[var(--color-ink-secondary)]">
                            {new Date(row.expiresAt).toLocaleDateString()}
                          </td>
                          <td className="py-3 text-right">
                            {row.status === "CLAIMED" ? (
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                onClick={() => {
                                  setReversalFeedback(null);
                                  setReversalReason("");
                                  setReversalOverridePaid(false);
                                  setReversingTarget({
                                    id: row.id,
                                    slug: row.prospectSlug,
                                    workspaceStatus: row.workspaceStatus,
                                    hasDodoSubscription: row.hasDodoSubscription,
                                    grantPlan: row.grantPlan,
                                    grantDays: row.grantDays,
                                  });
                                }}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Reverse
                              </Button>
                            ) : (
                              <span className="text-xs text-[var(--color-ink-tertiary)]">—</span>
                            )}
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
