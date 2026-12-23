"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Ticket,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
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
  const [builderMode, setBuilderMode] = useState<"import" | "template">("import");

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
  const [batchTag, setBatchTag] = useState("outbound-batch-1");
  const [grantPlan, setGrantPlan] = useState<"STARTER" | "PRO">("PRO");
  const [grantDays, setGrantDays] = useState(String(defaultGrantDays));
  const [actionError, setActionError] = useState<string | null>(null);
  const [createdLinks, setCreatedLinks] = useState<CreatedProspectLinks | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              {[
                { label: "Total seeded", value: funnel?.total ?? 0 },
                { label: "Preview viewed", value: funnel?.previewViewed ?? 0 },
                { label: "Claimed", value: funnel?.claimed ?? 0 },
                {
                  label: "Claim rate",
                  value: `${funnel?.claimRatePercent ?? 0}%`,
                },
                { label: "Opted out", value: funnel?.optedOut ?? 0 },
                { label: "Expired recycled", value: funnel?.expiredRecycled ?? 0 },
              ].map((metric) => (
                <Card key={metric.label} className="p-4">
                  <p className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    {metric.label}
                  </p>
                  <p className="mt-1 text-2xl font-bold tracking-[-0.03em]">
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
                </div>
              </div>

              {builderMode === "import" ? (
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
                    <label htmlFor="prospect-slug" className="text-xs font-medium text-[var(--color-ink-secondary)]">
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
                    <label htmlFor="prospect-name" className="text-xs font-medium text-[var(--color-ink-secondary)]">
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
                    <label htmlFor="prospect-batch" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                      Outreach batch tag
                    </label>
                    <Input
                      id="prospect-batch"
                      placeholder="batch-tag"
                      value={batchTag}
                      onChange={(e) => setBatchTag(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label htmlFor="prospect-theme" className="text-xs font-medium text-[var(--color-ink-secondary)]">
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
                    <label htmlFor="prospect-plan" className="text-xs font-medium text-[var(--color-ink-secondary)]">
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
                    <label htmlFor="prospect-days" className="text-xs font-medium text-[var(--color-ink-secondary)]">
                      Promo duration (days)
                    </label>
                    <Input
                      id="prospect-days"
                      type="number"
                      min={7}
                      max={365}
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

              {createdLinks ? (
                <div className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-brand-border)] bg-[var(--color-brand-tint)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-bold text-[var(--color-brand-active)]">
                      Prospect @{createdLinks.slug} created ({createdLinks.grantDays}d{" "}
                      {createdLinks.grantPlan}) — copy these links now (only hashes are stored)
                    </p>
                    <a
                      href={createdLinks.previewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-brand-active)] underline"
                    >
                      Open preview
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
                        <th className="py-2.5 font-semibold">Expires</th>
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
                                  : row.status === "OPTED_OUT"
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
                          <td className="py-3 text-xs text-[var(--color-ink-secondary)]">
                            {new Date(row.expiresAt).toLocaleDateString()}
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
