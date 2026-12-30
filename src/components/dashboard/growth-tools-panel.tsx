"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  ImagePlus,
  KeyRound,
  Link2,
  Lock,
  PauseCircle,
  Pencil,
  PlayCircle,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Webhook,
} from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type {
  QrDesignConfig,
  QrEyeFrameShape,
  QrEyePupilShape,
  QrFrameStyle,
  QrModuleShape,
  QrStyleCatalog,
} from "@/lib/schemas/growth-tools";
import { useTRPC } from "@/trpc/client";
import { ApiKeysSection } from "./api-keys-section";
import { EspIntegrationsSection } from "./esp-integrations-section";
import type { StudioBlock, StudioUploadConfig } from "./types";

type ToolsSubTab = "qr" | "shortlinks" | "domains" | "integrations" | "api";

export interface GrowthToolsProfileSummary {
  id: string;
  slug: string;
  displayName: string;
}

interface GrowthToolsPanelProps {
  profiles: GrowthToolsProfileSummary[];
  activeProfileId: string | null;
  blocks: StudioBlock[];
  uploadConfig?: StudioUploadConfig;
  isProPlan: boolean;
  isLiteMode: boolean;
  publicBaseUrl: string;
  qrStyleCatalog: QrStyleCatalog;
  onUploadLogo?: (file: File) => Promise<{ uploadId: string; publicUrl: string }>;
  onOpenBilling: () => void;
}

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function SavedQrThumbnail({ qrCodeId, name }: { qrCodeId: string; name: string }) {
  const trpc = useTRPC();
  const svgQuery = useQuery({
    ...trpc.qr.getSvg.queryOptions({ qrCodeId }),
    staleTime: 60_000,
  });

  if (svgQuery.data?.svg) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={svgToDataUri(svgQuery.data.svg)}
        alt={`${name} QR code`}
        className="h-full w-full object-contain"
      />
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center text-[11px] text-[var(--color-ink-tertiary)]">
      {svgQuery.isError ? "Preview unavailable" : "Loading..."}
    </div>
  );
}

function buildDefaultDesign(catalog: QrStyleCatalog): QrDesignConfig {
  return {
    v: 1,
    moduleShape: catalog.defaults.moduleShape,
    eyeFrameShape: catalog.defaults.eyeFrameShape,
    eyePupilShape: catalog.defaults.eyePupilShape,
    fgColor: catalog.defaults.fgColor,
    fgGradientEnd: null,
    bgColor: catalog.defaults.bgColor,
    logoUploadId: null,
    frameStyle: catalog.defaults.frameStyle,
    frameLabel: catalog.defaults.frameLabel,
  };
}

function isLikelyHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function triggerFileDownload(filename: string, mime: string, encoding: "utf-8" | "base64", content: string) {
  let blob: Blob;
  if (encoding === "base64") {
    const binary = atob(content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    blob = new Blob([bytes], { type: mime });
  } else {
    blob = new Blob([content], { type: `${mime};charset=utf-8` });
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

function domainStatusMeta(status: string): {
  label: string;
  tone: "success" | "brand" | "warning" | "danger" | "neutral";
} {
  switch (status) {
    case "ACTIVE":
      return { label: "Active", tone: "success" };
    case "PENDING_SSL":
      return { label: "Issuing SSL", tone: "brand" };
    case "PENDING_DNS":
      return { label: "Pending DNS", tone: "warning" };
    case "FAILED":
      return { label: "Verification failed", tone: "danger" };
    default:
      return { label: status, tone: "neutral" };
  }
}

export function GrowthToolsPanel({
  profiles,
  activeProfileId,
  blocks,
  uploadConfig,
  isProPlan,
  isLiteMode,
  publicBaseUrl,
  qrStyleCatalog,
  onUploadLogo,
  onOpenBilling,
}: GrowthToolsPanelProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [subTab, setSubTab] = useState<ToolsSubTab>("qr");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // ── QR Studio State ───────────────────────────────────────────
  const defaultProfileId = activeProfileId ?? profiles[0]?.id ?? "";
  const [editingQrId, setEditingQrId] = useState<string | null>(null);
  const [editingQrIsDynamic, setEditingQrIsDynamic] = useState<boolean>(true);
  const [editingQrEncodedUrl, setEditingQrEncodedUrl] = useState<string | null>(null);
  const [qrName, setQrName] = useState("");
  const [qrIsDynamic, setQrIsDynamic] = useState(true);
  const [qrTargetType, setQrTargetType] = useState<
    "PROFILE" | "BLOCK" | "SHORTLINK" | "CUSTOM_URL"
  >(profiles.length > 0 ? "PROFILE" : "CUSTOM_URL");
  const [qrProfileId, setQrProfileId] = useState<string>(defaultProfileId);
  const [qrBlockId, setQrBlockId] = useState<string>("");
  const [qrShortLinkId, setQrShortLinkId] = useState<string>("");
  const [qrCustomUrl, setQrCustomUrl] = useState("");
  const [qrDesign, setQrDesign] = useState<QrDesignConfig>(() =>
    buildDefaultDesign(qrStyleCatalog)
  );
  const [qrLogoUploading, setQrLogoUploading] = useState(false);
  const [qrFeedback, setQrFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );
  const [exportingQrKey, setExportingQrKey] = useState<string | null>(null);

  const domainsQuery = useQuery({
    ...trpc.domain.list.queryOptions(),
    enabled: subTab === "domains" || subTab === "shortlinks",
  });
  const shortlinksQuery = useQuery({
    ...trpc.shortlink.list.queryOptions(),
    enabled: subTab === "shortlinks" || (subTab === "qr" && qrTargetType === "SHORTLINK"),
  });
  const qrListQuery = useQuery({
    ...trpc.qr.list.queryOptions(),
    enabled: subTab === "qr",
  });

  // ── Shortlinks State ──────────────────────────────────────────
  const [slTitle, setSlTitle] = useState("");
  const [slDestinationUrl, setSlDestinationUrl] = useState("");
  const [slCustomCode, setSlCustomCode] = useState("");
  const [slProfileId, setSlProfileId] = useState<string>(defaultProfileId);
  const [slDomainId, setSlDomainId] = useState<string>("");
  const [slFeedback, setSlFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );
  const [editingShortLinkId, setEditingShortLinkId] = useState<string | null>(null);
  const [editSlTitle, setEditSlTitle] = useState("");
  const [editSlDestinationUrl, setEditSlDestinationUrl] = useState("");

  // ── Custom Domains State ──────────────────────────────────────
  const [domainHostname, setDomainHostname] = useState("");
  const [domainTargetType, setDomainTargetType] = useState<"PROFILE" | "SHORTLINK">("PROFILE");
  const [domainProfileId, setDomainProfileId] = useState<string>(defaultProfileId);
  const [domainFeedback, setDomainFeedback] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);

  const savedShortLinks = shortlinksQuery.data?.shortLinks ?? [];
  const savedQrCodes = qrListQuery.data?.qrCodes ?? [];
  const savedDomains = domainsQuery.data?.domains ?? [];
  const activeShortlinkDomains = savedDomains.filter(
    (d) => d.targetType === "SHORTLINK" && d.status === "ACTIVE"
  );
  const pendingShortlinkDomainsCount = savedDomains.filter(
    (d) => d.targetType === "SHORTLINK" && d.status !== "ACTIVE"
  ).length;
  const linkableBlocks = blocks.filter(
    (b) => !b.isHidden && b.type !== "DIVIDER" && b.type !== "FOLDER"
  );

  const effectiveQrProfileId = qrProfileId || defaultProfileId;
  const effectiveSlProfileId = slProfileId || defaultProfileId;
  const effectiveDomainProfileId = domainProfileId || defaultProfileId;

  const normalizedPublicBase = publicBaseUrl.replace(/\/$/, "");
  const selectedQrProfile = profiles.find((p) => p.id === effectiveQrProfileId) ?? profiles[0];
  const selectedQrBlock = linkableBlocks.find((b) => b.id === qrBlockId);
  const selectedQrShortLink = savedShortLinks.find((s) => s.id === qrShortLinkId);

  const previewTargetUrl = (() => {
    if (editingQrId && editingQrIsDynamic && editingQrEncodedUrl) {
      return editingQrEncodedUrl;
    }
    if (qrTargetType === "PROFILE" && selectedQrProfile) {
      return `${normalizedPublicBase}/${encodeURIComponent(selectedQrProfile.slug)}`;
    }
    if (qrTargetType === "BLOCK" && selectedQrBlock) {
      if (selectedQrBlock.type === "LINK" && !selectedQrBlock.gate && selectedQrBlock.url) {
        return selectedQrBlock.url;
      }
      const ownerProfile =
        profiles.find((p) => p.id === selectedQrBlock.profileId) ?? selectedQrProfile;
      if (ownerProfile) {
        return `${normalizedPublicBase}/${encodeURIComponent(ownerProfile.slug)}`;
      }
    }
    if (qrTargetType === "SHORTLINK" && selectedQrShortLink) {
      return selectedQrShortLink.publicUrl;
    }
    if (qrTargetType === "CUSTOM_URL" && isLikelyHttpUrl(qrCustomUrl)) {
      return qrCustomUrl.trim();
    }
    return selectedQrProfile
      ? `${normalizedPublicBase}/${encodeURIComponent(selectedQrProfile.slug)}`
      : normalizedPublicBase;
  })();

  const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const isDesignPreviewValid =
    HEX_COLOR_RE.test(qrDesign.fgColor) &&
    HEX_COLOR_RE.test(qrDesign.bgColor) &&
    (!qrDesign.fgGradientEnd || HEX_COLOR_RE.test(qrDesign.fgGradientEnd));

  const qrPreviewQuery = useQuery({
    ...trpc.qr.preview.queryOptions({
      contentUrl: previewTargetUrl,
      design: qrDesign,
    }),
    enabled: subTab === "qr" && isDesignPreviewValid && isLikelyHttpUrl(previewTargetUrl),
    placeholderData: keepPreviousData,
  });

  // ── Mutations ─────────────────────────────────────────────────
  const createQrMutation = useMutation(
    trpc.qr.create.mutationOptions({
      onSuccess: async (created) => {
        setQrFeedback({
          tone: "success",
          text: `Saved "${created.name}" (${created.isDynamic ? "Dynamic" : "Static"}).`,
        });
        resetQrDesigner();
        await queryClient.invalidateQueries({ queryKey: trpc.qr.list.queryKey() });
      },
      onError: (err) => setQrFeedback({ tone: "error", text: err.message }),
    })
  );

  const updateQrMutation = useMutation(
    trpc.qr.update.mutationOptions({
      onSuccess: async (updated) => {
        setQrFeedback({
          tone: "success",
          text: `Updated "${updated.name}".`,
        });
        resetQrDesigner();
        await queryClient.invalidateQueries({ queryKey: trpc.qr.list.queryKey() });
        await queryClient.invalidateQueries({
          queryKey: trpc.qr.getSvg.queryKey({ qrCodeId: updated.id }),
        });
      },
      onError: (err) => setQrFeedback({ tone: "error", text: err.message }),
    })
  );

  const deleteQrMutation = useMutation(
    trpc.qr.delete.mutationOptions({
      onSuccess: async (deleted) => {
        if (editingQrId === deleted.deletedId) {
          resetQrDesigner();
        }
        await queryClient.invalidateQueries({ queryKey: trpc.qr.list.queryKey() });
      },
      onError: (err) => setQrFeedback({ tone: "error", text: err.message }),
    })
  );

  const createShortLinkMutation = useMutation(
    trpc.shortlink.create.mutationOptions({
      onSuccess: async (created) => {
        setSlTitle("");
        setSlDestinationUrl("");
        setSlCustomCode("");
        setSlFeedback({
          tone: "success",
          text: `Created shortlink ${created.publicUrl}`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.shortlink.list.queryKey() });
      },
      onError: (err) => setSlFeedback({ tone: "error", text: err.message }),
    })
  );

  const updateShortLinkMutation = useMutation(
    trpc.shortlink.update.mutationOptions({
      onSuccess: async () => {
        setEditingShortLinkId(null);
        setSlFeedback({ tone: "success", text: "Shortlink updated." });
        await queryClient.invalidateQueries({ queryKey: trpc.shortlink.list.queryKey() });
      },
      onError: (err) => setSlFeedback({ tone: "error", text: err.message }),
    })
  );

  const deleteShortLinkMutation = useMutation(
    trpc.shortlink.delete.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.shortlink.list.queryKey() });
      },
      onError: (err) => setSlFeedback({ tone: "error", text: err.message }),
    })
  );

  const createDomainMutation = useMutation(
    trpc.domain.create.mutationOptions({
      onSuccess: async (created) => {
        setDomainHostname("");
        setDomainFeedback({
          tone: "success",
          text: `Added ${created.hostname}. Point your DNS records below and click Verify DNS.`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.domain.list.queryKey() });
      },
      onError: (err) => setDomainFeedback({ tone: "error", text: err.message }),
    })
  );

  const verifyDomainMutation = useMutation(
    trpc.domain.verify.mutationOptions({
      onSuccess: async (updated) => {
        setDomainFeedback({
          tone: "success",
          text: `${updated.hostname}: ${domainStatusMeta(updated.status).label}.`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.domain.list.queryKey() });
      },
      onError: (err) => setDomainFeedback({ tone: "error", text: err.message }),
    })
  );

  const attachDomainTargetMutation = useMutation(
    trpc.domain.attachTarget.mutationOptions({
      onSuccess: async () => {
        setDomainFeedback({ tone: "success", text: "Domain target updated." });
        await queryClient.invalidateQueries({ queryKey: trpc.domain.list.queryKey() });
      },
      onError: (err) => setDomainFeedback({ tone: "error", text: err.message }),
    })
  );

  const deleteDomainMutation = useMutation(
    trpc.domain.delete.mutationOptions({
      onSuccess: async () => {
        setDomainFeedback({ tone: "success", text: "Custom domain removed." });
        await queryClient.invalidateQueries({ queryKey: trpc.domain.list.queryKey() });
      },
      onError: (err) => setDomainFeedback({ tone: "error", text: err.message }),
    })
  );

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  }

  async function handleQrLogoPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadLogo) return;
    setQrLogoUploading(true);
    setQrFeedback(null);
    try {
      const uploaded = await onUploadLogo(file);
      setQrDesign((prev) => ({ ...prev, logoUploadId: uploaded.uploadId }));
    } catch (error) {
      setQrFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not upload center logo.",
      });
    } finally {
      setQrLogoUploading(false);
    }
  }

  function resetQrDesigner() {
    setEditingQrId(null);
    setEditingQrIsDynamic(true);
    setEditingQrEncodedUrl(null);
    setQrName("");
    setQrIsDynamic(true);
    setQrTargetType(profiles.length > 0 ? "PROFILE" : "CUSTOM_URL");
    setQrProfileId(defaultProfileId);
    setQrBlockId("");
    setQrShortLinkId("");
    setQrCustomUrl("");
    setQrDesign(buildDefaultDesign(qrStyleCatalog));
  }

  function startEditingQr(item: (typeof savedQrCodes)[number]) {
    setEditingQrId(item.id);
    setEditingQrIsDynamic(item.isDynamic);
    setEditingQrEncodedUrl(item.encodedUrl);
    setQrName(item.name);
    setQrIsDynamic(item.isDynamic);
    setQrTargetType(
      item.targetType === "SHORTLINK"
        ? "SHORTLINK"
        : item.targetType === "BLOCK"
          ? "BLOCK"
          : item.targetType === "PROFILE"
            ? "PROFILE"
            : "CUSTOM_URL"
    );
    setQrProfileId(item.profileId ?? defaultProfileId);
    setQrBlockId(item.blockId ?? "");
    setQrShortLinkId(item.shortLinkId ?? "");
    setQrCustomUrl(item.destinationUrl);
    setQrDesign(item.design);
    setQrFeedback(null);
  }

  function handleSaveQr(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQrFeedback(null);

    const trimmedName = qrName.trim();
    if (!trimmedName) {
      setQrFeedback({ tone: "error", text: "Enter a name for this QR code." });
      return;
    }

    if (editingQrId) {
      const payload: Parameters<typeof updateQrMutation.mutate>[0] = {
        qrCodeId: editingQrId,
        name: trimmedName,
        design: qrDesign,
      };
      if (editingQrIsDynamic) {
        payload.targetType = qrTargetType;
        if (qrTargetType === "PROFILE") {
          payload.profileId = effectiveQrProfileId || null;
          payload.blockId = null;
          payload.shortLinkId = null;
        } else if (qrTargetType === "BLOCK") {
          payload.blockId = qrBlockId || null;
          payload.shortLinkId = null;
        } else if (qrTargetType === "SHORTLINK") {
          payload.shortLinkId = qrShortLinkId || null;
          payload.blockId = null;
        } else {
          payload.destinationUrl = qrCustomUrl.trim();
          payload.blockId = null;
          payload.shortLinkId = null;
        }
      }
      updateQrMutation.mutate(payload);
      return;
    }

    createQrMutation.mutate({
      name: trimmedName,
      isDynamic: qrIsDynamic,
      targetType: qrTargetType,
      profileId: qrTargetType === "PROFILE" ? effectiveQrProfileId || null : null,
      blockId: qrTargetType === "BLOCK" ? qrBlockId || null : null,
      shortLinkId: qrTargetType === "SHORTLINK" ? qrShortLinkId || null : null,
      destinationUrl: qrTargetType === "CUSTOM_URL" ? qrCustomUrl.trim() : undefined,
      design: qrDesign,
    });
  }

  async function handleExportQr(qrCodeId: string, format: "svg" | "png") {
    const key = `${qrCodeId}:${format}`;
    setExportingQrKey(key);
    setQrFeedback(null);
    try {
      const asset = await queryClient.fetchQuery(
        trpc.qr.exportAsset.queryOptions({
          qrCodeId,
          format,
          width: qrStyleCatalog.pngExport.defaultWidth,
        })
      );
      triggerFileDownload(asset.filename, asset.mime, asset.encoding, asset.content);
    } catch (error) {
      setQrFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not export QR asset.",
      });
    } finally {
      setExportingQrKey(null);
    }
  }

  function handleCreateShortLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSlFeedback(null);
    createShortLinkMutation.mutate({
      title: slTitle.trim(),
      destinationUrl: slDestinationUrl.trim(),
      code: slCustomCode.trim() || undefined,
      profileId: effectiveSlProfileId || null,
      domainId: slDomainId || null,
    });
  }

  function handleCreateDomain(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDomainFeedback(null);
    createDomainMutation.mutate({
      hostname: domainHostname.trim(),
      targetType: domainTargetType,
      profileId: effectiveDomainProfileId || null,
    });
  }

  const previewData = qrPreviewQuery.data;

  return (
    <div className="space-y-6">
      {/* Header & Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.025em]">Growth tools</h1>
          <p className="text-sm text-[var(--color-ink-secondary)]">
            Design scannable QR codes, create Web-Risk verified shortlinks, connect custom domains,
            sync captured leads to ESPs &amp; webhooks, and manage scoped REST API keys.
          </p>
        </div>

        <div className="inline-flex flex-wrap rounded-full border border-[var(--color-border)] bg-[var(--color-canvas)] p-1 shadow-2xs">
          {(
            [
              {
                id: "qr",
                label: "QR Studio",
                icon: QrCode,
                count: qrListQuery.data ? savedQrCodes.length : null,
              },
              {
                id: "shortlinks",
                label: "Shortlinks",
                icon: Link2,
                count: shortlinksQuery.data ? savedShortLinks.length : null,
              },
              {
                id: "domains",
                label: "Custom Domains",
                icon: Globe,
                count: domainsQuery.data ? savedDomains.length : null,
              },
              {
                id: "integrations",
                label: "Integrations",
                icon: Webhook,
                count: null,
              },
              {
                id: "api",
                label: "API Keys",
                icon: KeyRound,
                count: null,
              },
            ] as const
          ).map(({ id, label, icon: Icon, count }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold transition-all cursor-pointer ${
                subTab === id
                  ? "bg-[var(--color-ink)] text-white shadow-xs"
                  : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
              {count !== null ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] leading-none ${
                    subTab === id
                      ? "bg-white/20 text-white"
                      : "bg-[var(--color-surface)] text-[var(--color-ink-secondary)]"
                  }`}
                >
                  {count}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      {isLiteMode ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-[var(--color-brand)]/30 bg-[var(--color-brand-tint)] p-4">
          <div className="flex items-start gap-3">
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-brand)]" />
            <div>
              <p className="text-sm font-bold">
                Existing shortlinks &amp; dynamic QR codes stay live in Lite mode
              </p>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Printed QR codes and shared shortlinks continue redirecting without interruption.
                Reactivate your plan to create, edit, or delete growth tools.
              </p>
            </div>
          </div>
          <Button type="button" size="sm" onClick={onOpenBilling}>
            Reactivate plan
          </Button>
        </Card>
      ) : null}

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 1: QR STUDIO
      ═══════════════════════════════════════════════════════════ */}
      {subTab === "qr" ? (
        <div className="space-y-6">
          <div className="grid items-start gap-6 lg:grid-cols-12">
            {/* Designer Form */}
            <Card className="p-6 lg:col-span-7">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold tracking-[-0.02em]">
                    {editingQrId ? "Edit QR code" : "Create custom QR code"}
                  </h2>
                  <p className="text-xs text-[var(--color-ink-secondary)]">
                    Customize shapes, brand colors, center logo, and frames with real-time WCAG
                    contrast checks.
                  </p>
                </div>
                {editingQrId ? (
                  <Button type="button" variant="ghost" size="sm" onClick={resetQrDesigner}>
                    Cancel edit
                  </Button>
                ) : null}
              </div>

              <form onSubmit={handleSaveQr} className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="qr-name"
                      className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                    >
                      QR label
                    </label>
                    <Input
                      id="qr-name"
                      placeholder="Business card, menu tent, event badge..."
                      value={qrName}
                      onChange={(e) => setQrName(e.target.value)}
                      disabled={isLiteMode}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-[var(--color-ink-secondary)]">
                      Tracking mode
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-1">
                      {(
                        [
                          { value: true, label: "Dynamic" },
                          { value: false, label: "Static" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={String(opt.value)}
                          type="button"
                          disabled={Boolean(editingQrId) || isLiteMode}
                          onClick={() => setQrIsDynamic(opt.value)}
                          className={`rounded-[var(--radius-sm)] px-3 py-2 text-xs font-semibold transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                            qrIsDynamic === opt.value
                              ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-2xs"
                              : "text-[var(--color-ink-secondary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Destination Selector */}
                <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--color-ink-secondary)]">
                      Destination target
                    </span>
                    {editingQrId && !editingQrIsDynamic ? (
                      <PillBadge tone="neutral">Static destination locked</PillBadge>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        { id: "PROFILE", label: "Bio profile" },
                        { id: "BLOCK", label: "Bio block" },
                        { id: "SHORTLINK", label: "Shortlink" },
                        { id: "CUSTOM_URL", label: "Custom URL" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={isLiteMode || (Boolean(editingQrId) && !editingQrIsDynamic)}
                        onClick={() => setQrTargetType(opt.id)}
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                          qrTargetType === opt.id
                            ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                            : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {qrTargetType === "PROFILE" ? (
                    <select
                      aria-label="Target bio profile"
                      value={effectiveQrProfileId}
                      onChange={(e) => setQrProfileId(e.target.value)}
                      disabled={isLiteMode || (Boolean(editingQrId) && !editingQrIsDynamic)}
                      className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                    >
                      {profiles.length === 0 ? (
                        <option value="">Create a profile first</option>
                      ) : (
                        profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            @{p.slug} — {p.displayName}
                          </option>
                        ))
                      )}
                    </select>
                  ) : null}

                  {qrTargetType === "BLOCK" ? (
                    <select
                      aria-label="Target bio block"
                      value={qrBlockId}
                      onChange={(e) => setQrBlockId(e.target.value)}
                      disabled={isLiteMode || (Boolean(editingQrId) && !editingQrIsDynamic)}
                      className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                    >
                      <option value="">
                        {linkableBlocks.length === 0
                          ? "Add a visible block to your active profile first"
                          : "Select a block from the active profile..."}
                      </option>
                      {linkableBlocks.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.type} — {b.title || b.url || b.id.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {qrTargetType === "SHORTLINK" ? (
                    <select
                      aria-label="Target shortlink"
                      value={qrShortLinkId}
                      onChange={(e) => setQrShortLinkId(e.target.value)}
                      disabled={isLiteMode || (Boolean(editingQrId) && !editingQrIsDynamic)}
                      className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                    >
                      <option value="">Select a saved shortlink...</option>
                      {savedShortLinks.map((sl) => (
                        <option key={sl.id} value={sl.id}>
                          {sl.title} ({sl.publicUrl})
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {qrTargetType === "CUSTOM_URL" ? (
                    <Input
                      type="url"
                      aria-label="QR destination URL"
                      placeholder="Destination web address (starts with https)"
                      value={qrCustomUrl}
                      onChange={(e) => setQrCustomUrl(e.target.value)}
                      disabled={isLiteMode || (Boolean(editingQrId) && !editingQrIsDynamic)}
                      required
                    />
                  ) : null}
                </div>

                {/* Color Presets */}
                <div className="space-y-2.5">
                  <span className="block text-xs font-semibold text-[var(--color-ink-secondary)]">
                    Color presets
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {qrStyleCatalog.colorPresets.map((preset) => {
                      const isActive =
                        qrDesign.fgColor.toLowerCase() === preset.fgColor.toLowerCase() &&
                        (qrDesign.fgGradientEnd ?? null)?.toLowerCase() ===
                          (preset.fgGradientEnd ?? null)?.toLowerCase() &&
                        qrDesign.bgColor.toLowerCase() === preset.bgColor.toLowerCase();
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={isLiteMode}
                          onClick={() =>
                            setQrDesign((prev) => ({
                              ...prev,
                              fgColor: preset.fgColor,
                              fgGradientEnd: preset.fgGradientEnd,
                              bgColor: preset.bgColor,
                            }))
                          }
                          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                            isActive
                              ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                              : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface)]"
                          }`}
                        >
                          <span
                            className="h-3.5 w-3.5 rounded-full border border-black/15"
                            style={{
                              background: preset.fgGradientEnd
                                ? `linear-gradient(135deg, ${preset.fgColor}, ${preset.fgGradientEnd})`
                                : preset.fgColor,
                            }}
                          />
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Custom color inputs */}
                  <div className="grid gap-3 pt-1 sm:grid-cols-3">
                    <label className="space-y-1 text-xs font-medium text-[var(--color-ink-secondary)]">
                      <span>Foreground</span>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          aria-label="QR foreground color picker"
                          value={qrDesign.fgColor}
                          onChange={(e) =>
                            setQrDesign((prev) => ({ ...prev, fgColor: e.target.value }))
                          }
                          disabled={isLiteMode}
                          className="h-10 w-10 shrink-0 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-transparent p-0.5"
                        />
                        <Input
                          aria-label="QR foreground hex"
                          value={qrDesign.fgColor}
                          onChange={(e) =>
                            setQrDesign((prev) => ({ ...prev, fgColor: e.target.value }))
                          }
                          disabled={isLiteMode}
                          className="h-10 font-mono text-xs"
                        />
                      </div>
                    </label>

                    <label className="space-y-1 text-xs font-medium text-[var(--color-ink-secondary)]">
                      <span>Background</span>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          aria-label="QR background color picker"
                          value={qrDesign.bgColor}
                          onChange={(e) =>
                            setQrDesign((prev) => ({ ...prev, bgColor: e.target.value }))
                          }
                          disabled={isLiteMode}
                          className="h-10 w-10 shrink-0 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-transparent p-0.5"
                        />
                        <Input
                          aria-label="QR background hex"
                          value={qrDesign.bgColor}
                          onChange={(e) =>
                            setQrDesign((prev) => ({ ...prev, bgColor: e.target.value }))
                          }
                          disabled={isLiteMode}
                          className="h-10 font-mono text-xs"
                        />
                      </div>
                    </label>

                    <div className="space-y-1 text-xs font-medium text-[var(--color-ink-secondary)]">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(qrDesign.fgGradientEnd)}
                          onChange={(e) =>
                            setQrDesign((prev) => ({
                              ...prev,
                              fgGradientEnd: e.target.checked
                                ? (qrStyleCatalog.colorPresets.find((p) => p.fgGradientEnd)
                                    ?.fgGradientEnd ?? prev.fgColor)
                                : null,
                            }))
                          }
                          disabled={isLiteMode}
                        />
                        <span>Gradient end</span>
                      </label>
                      {qrDesign.fgGradientEnd ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            aria-label="QR gradient end color picker"
                            value={qrDesign.fgGradientEnd}
                            onChange={(e) =>
                              setQrDesign((prev) => ({
                                ...prev,
                                fgGradientEnd: e.target.value,
                              }))
                            }
                            disabled={isLiteMode}
                            className="h-10 w-10 shrink-0 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-transparent p-0.5"
                          />
                          <Input
                            aria-label="QR gradient end hex"
                            value={qrDesign.fgGradientEnd}
                            onChange={(e) =>
                              setQrDesign((prev) => ({
                                ...prev,
                                fgGradientEnd: e.target.value,
                              }))
                            }
                            disabled={isLiteMode}
                            className="h-10 font-mono text-xs"
                          />
                        </div>
                      ) : (
                        <p className="pt-2 text-[11px] text-[var(--color-ink-tertiary)]">
                          Solid foreground fill
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Geometry & Frame */}
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-[var(--color-ink-secondary)]">
                      Module style
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {qrStyleCatalog.moduleShapes.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isLiteMode}
                          onClick={() =>
                            setQrDesign((prev) => ({
                              ...prev,
                              moduleShape: opt.id as QrModuleShape,
                            }))
                          }
                          className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                            qrDesign.moduleShape === opt.id
                              ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                              : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-[var(--color-ink-secondary)]">
                      Eye frame
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {qrStyleCatalog.eyeFrameShapes.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isLiteMode}
                          onClick={() =>
                            setQrDesign((prev) => ({
                              ...prev,
                              eyeFrameShape: opt.id as QrEyeFrameShape,
                            }))
                          }
                          className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                            qrDesign.eyeFrameShape === opt.id
                              ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                              : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-[var(--color-ink-secondary)]">
                      Eye pupil
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {qrStyleCatalog.eyePupilShapes.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isLiteMode}
                          onClick={() =>
                            setQrDesign((prev) => ({
                              ...prev,
                              eyePupilShape: opt.id as QrEyePupilShape,
                            }))
                          }
                          className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                            qrDesign.eyePupilShape === opt.id
                              ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                              : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-[var(--color-ink-secondary)]">
                      Frame style
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {qrStyleCatalog.frameStyles.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isLiteMode}
                          onClick={() =>
                            setQrDesign((prev) => ({
                              ...prev,
                              frameStyle: opt.id as QrFrameStyle,
                            }))
                          }
                          className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                            qrDesign.frameStyle === opt.id
                              ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                              : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {qrDesign.frameStyle !== "none" ? (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="qr-frame-label"
                        className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                      >
                        Frame caption
                      </label>
                      <Input
                        id="qr-frame-label"
                        maxLength={40}
                        placeholder={qrStyleCatalog.defaults.frameLabel}
                        value={qrDesign.frameLabel ?? ""}
                        onChange={(e) =>
                          setQrDesign((prev) => ({ ...prev, frameLabel: e.target.value }))
                        }
                        disabled={isLiteMode}
                      />
                    </div>
                  ) : null}
                </div>

                {/* Center Logo Overlay */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs">
                  <div>
                    <p className="font-semibold text-[var(--color-ink)]">Center logo (optional)</p>
                    <p className="text-[11px] text-[var(--color-ink-secondary)]">
                      {qrDesign.logoUploadId
                        ? "Custom center logo attached and embedded in SVG/PNG exports."
                        : uploadConfig?.configured
                          ? "Upload a square PNG, WebP, or JPG logo for the center of your QR code."
                          : "Configure R2 object storage in .env to embed center logos."}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {uploadConfig?.configured && onUploadLogo ? (
                      <label
                        className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 py-1.5 font-semibold transition-colors ${
                          isLiteMode || qrLogoUploading
                            ? "cursor-not-allowed opacity-60"
                            : "cursor-pointer hover:bg-[var(--color-surface-hover)]"
                        }`}
                      >
                        <ImagePlus className="h-3.5 w-3.5 text-[var(--color-brand)]" />
                        <span>
                          {qrLogoUploading
                            ? "Uploading..."
                            : qrDesign.logoUploadId
                              ? "Replace logo"
                              : "Upload logo"}
                        </span>
                        <input
                          type="file"
                          className="sr-only"
                          accept={uploadConfig.allowedMimeTypes.join(",")}
                          disabled={isLiteMode || qrLogoUploading}
                          onChange={(e) => void handleQrLogoPick(e)}
                        />
                      </label>
                    ) : null}
                    {qrDesign.logoUploadId ? (
                      <button
                        type="button"
                        disabled={isLiteMode}
                        onClick={() =>
                          setQrDesign((prev) => ({ ...prev, logoUploadId: null }))
                        }
                        className="font-semibold text-[var(--color-danger)] hover:underline cursor-pointer disabled:opacity-50"
                      >
                        Clear
                      </button>
                    ) : null}
                  </div>
                </div>

                {qrFeedback ? (
                  <p
                    className={`text-sm font-medium ${
                      qrFeedback.tone === "error"
                        ? "text-[var(--color-danger)]"
                        : "text-[var(--color-success)]"
                    }`}
                  >
                    {qrFeedback.text}
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button
                    type="submit"
                    disabled={
                      isLiteMode ||
                      qrLogoUploading ||
                      createQrMutation.isPending ||
                      updateQrMutation.isPending ||
                      Boolean(previewData && !previewData.contrast.scannable)
                    }
                  >
                    <QrCode className="h-4 w-4" />
                    {editingQrId
                      ? updateQrMutation.isPending
                        ? "Saving..."
                        : "Save changes"
                      : createQrMutation.isPending
                        ? "Creating..."
                        : "Save QR code"}
                  </Button>
                  {editingQrId ? (
                    <Button type="button" variant="secondary" onClick={resetQrDesigner}>
                      Create new instead
                    </Button>
                  ) : null}
                </div>
              </form>
            </Card>

            {/* Sticky Live QR Preview */}
            <div className="lg:sticky lg:top-24 lg:col-span-5">
              <Card className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold tracking-[-0.015em]">Live preview</h3>
                  {previewData ? (
                    previewData.contrast.scannable ? (
                      <PillBadge tone="success">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Scannable &middot; {previewData.contrast.ratio.toFixed(1)}:1
                      </PillBadge>
                    ) : (
                      <PillBadge tone="warning">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Low contrast &middot; {previewData.contrast.ratio.toFixed(1)}:1
                      </PillBadge>
                    )
                  ) : null}
                </div>

                <div className="mt-4 flex items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
                  {previewData?.svg ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={svgToDataUri(previewData.svg)}
                      alt="Live QR code preview"
                      className="h-60 w-60 object-contain"
                    />
                  ) : (
                    <div className="flex h-60 w-60 items-center justify-center text-xs text-[var(--color-ink-tertiary)]">
                      Generating preview...
                    </div>
                  )}
                </div>

                {previewData?.contrast.warning ? (
                  <div className="mt-3 rounded-[var(--radius-md)] bg-[var(--color-warning-tint)] p-3 text-xs font-medium text-[var(--color-warning)]">
                    {previewData.contrast.warning}
                  </div>
                ) : null}

                <div className="mt-4 space-y-1 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink-tertiary)]">
                    {qrIsDynamic ? "Dynamic tracking target" : "Direct encoded URL"}
                  </p>
                  <p className="truncate font-mono text-xs text-[var(--color-ink)]">
                    {previewTargetUrl}
                  </p>
                </div>
              </Card>
            </div>
          </div>

          {/* Saved QR Codes Library */}
          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold tracking-[-0.02em]">Saved QR codes</h2>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  Download print-ready vector SVG or high-resolution{" "}
                  {qrStyleCatalog.pngExport.defaultWidth}px PNG files anytime.
                </p>
              </div>
              <PillBadge tone="neutral">
                {savedQrCodes.length}
                {qrListQuery.data ? ` / ${qrListQuery.data.maxQrCodes}` : ""}
              </PillBadge>
            </div>

            {savedQrCodes.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-8 text-center text-sm text-[var(--color-ink-secondary)]">
                No saved QR codes yet. Customize one above and click Save QR code.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {savedQrCodes.map((qr) => (
                  <div
                    key={qr.id}
                    className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 sm:flex-row"
                  >
                    <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-2">
                      <SavedQrThumbnail qrCodeId={qr.id} name={qr.name} />
                    </div>

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-bold">{qr.name}</h3>
                        <PillBadge tone={qr.isDynamic ? "brand" : "neutral"}>
                          {qr.isDynamic ? "Dynamic" : "Static"}
                        </PillBadge>
                        {qr.isDynamic ? (
                          qr.scanCount === null ? (
                            <PillBadge tone="warning">Stats locked in Lite</PillBadge>
                          ) : (
                            <PillBadge tone="success">{qr.scanCount} scans</PillBadge>
                          )
                        ) : null}
                      </div>

                      <p className="truncate font-mono text-xs text-[var(--color-ink-secondary)]">
                        {qr.encodedUrl}
                      </p>
                      {qr.isDynamic ? (
                        <p className="truncate text-xs text-[var(--color-ink-tertiary)]">
                          Redirects to: {qr.destinationUrl}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isLiteMode}
                          onClick={() => startEditingQr(qr)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {qr.isDynamic ? "Edit / Retarget" : "Edit style"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleCopy(`qr-${qr.id}`, qr.encodedUrl)}
                        >
                          {copiedKey === `qr-${qr.id}` ? (
                            <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedKey === `qr-${qr.id}` ? "Copied" : "Copy"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={exportingQrKey === `${qr.id}:svg`}
                          onClick={() => void handleExportQr(qr.id, "svg")}
                        >
                          <Download className="h-3.5 w-3.5" />
                          SVG
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={exportingQrKey === `${qr.id}:png`}
                          onClick={() => void handleExportQr(qr.id, "png")}
                        >
                          <Download className="h-3.5 w-3.5" />
                          PNG
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          disabled={isLiteMode || deleteQrMutation.isPending}
                          onClick={() => deleteQrMutation.mutate({ qrCodeId: qr.id })}
                          aria-label={`Delete ${qr.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 2: BRANDED SHORTLINKS
      ═══════════════════════════════════════════════════════════ */}
      {subTab === "shortlinks" ? (
        <div className="space-y-6">
          <Card className="p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold tracking-[-0.02em]">Create shortlink</h2>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  Every destination is screened with Google Web Risk before creation and rescanned
                  nightly.
                </p>
              </div>
              <PillBadge tone="success">
                <ShieldCheck className="h-3.5 w-3.5" />
                Web Risk protected
              </PillBadge>
            </div>

            <form onSubmit={handleCreateShortLink} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="sl-title"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Title
                  </label>
                  <Input
                    id="sl-title"
                    placeholder="Spring launch, Podcast episode 12..."
                    value={slTitle}
                    onChange={(e) => setSlTitle(e.target.value)}
                    disabled={isLiteMode}
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sl-destination"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Destination URL
                  </label>
                  <Input
                    id="sl-destination"
                    type="url"
                    placeholder="Full destination web address"
                    value={slDestinationUrl}
                    onChange={(e) => setSlDestinationUrl(e.target.value)}
                    disabled={isLiteMode}
                    required
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="sl-code"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Custom slug (optional)
                  </label>
                  <Input
                    id="sl-code"
                    placeholder="Leave blank to auto-generate"
                    value={slCustomCode}
                    onChange={(e) => setSlCustomCode(e.target.value)}
                    disabled={isLiteMode}
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sl-profile"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Attribute analytics to profile
                  </label>
                  <select
                    id="sl-profile"
                    value={effectiveSlProfileId}
                    onChange={(e) => setSlProfileId(e.target.value)}
                    disabled={isLiteMode}
                    className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                  >
                    <option value="">Workspace-wide (no profile)</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        @{p.slug} — {p.displayName}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sl-domain"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Shortlink domain
                  </label>
                  <select
                    id="sl-domain"
                    value={slDomainId}
                    onChange={(e) => setSlDomainId(e.target.value)}
                    disabled={isLiteMode || !isProPlan || activeShortlinkDomains.length === 0}
                    className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)] disabled:opacity-60"
                  >
                    <option value="">Default ({normalizedPublicBase}/s/...)</option>
                    {activeShortlinkDomains.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.hostname} (Active)
                      </option>
                    ))}
                  </select>
                  {pendingShortlinkDomainsCount > 0 ? (
                    <p className="text-[11px] text-[var(--color-ink-tertiary)]">
                      {pendingShortlinkDomainsCount} custom shortlink domain
                      {pendingShortlinkDomainsCount === 1 ? " is" : "s are"} pending DNS/SSL
                      verification.
                    </p>
                  ) : null}
                </div>
              </div>

              {slFeedback ? (
                <p
                  className={`text-sm font-medium ${
                    slFeedback.tone === "error"
                      ? "text-[var(--color-danger)]"
                      : "text-[var(--color-success)]"
                  }`}
                >
                  {slFeedback.text}
                </p>
              ) : null}

              <Button
                type="submit"
                disabled={isLiteMode || createShortLinkMutation.isPending}
              >
                <Link2 className="h-4 w-4" />
                {createShortLinkMutation.isPending ? "Creating..." : "Create shortlink"}
              </Button>
            </form>
          </Card>

          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold tracking-[-0.02em]">Your shortlinks</h2>
              <PillBadge tone="neutral">
                {savedShortLinks.length}
                {shortlinksQuery.data ? ` / ${shortlinksQuery.data.maxShortLinks}` : ""}
              </PillBadge>
            </div>

            {savedShortLinks.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-8 text-center text-sm text-[var(--color-ink-secondary)]">
                No shortlinks yet. Create your first shortlink above.
              </div>
            ) : (
              <div className="divide-y divide-[var(--color-border)]">
                {savedShortLinks.map((sl) => {
                  const isEditingThis = editingShortLinkId === sl.id;
                  return (
                    <div
                      key={sl.id}
                      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        {isEditingThis ? (
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Input
                              value={editSlTitle}
                              onChange={(e) => setEditSlTitle(e.target.value)}
                              placeholder="Title"
                            />
                            <Input
                              type="url"
                              value={editSlDestinationUrl}
                              onChange={(e) => setEditSlDestinationUrl(e.target.value)}
                              placeholder="Destination URL"
                            />
                          </div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold">{sl.title}</span>
                              <PillBadge tone={sl.isActive ? "success" : "warning"}>
                                {sl.isActive ? "Active" : "Paused"}
                              </PillBadge>
                              {sl.clickCount === null ? (
                                <PillBadge tone="warning">Stats locked in Lite</PillBadge>
                              ) : (
                                <PillBadge tone="neutral">{sl.clickCount} clicks</PillBadge>
                              )}
                              {sl.lastVerdict !== "SAFE" && sl.lastVerdict !== "UNKNOWN" ? (
                                <PillBadge tone="danger">{sl.lastVerdict}</PillBadge>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                href={sl.publicUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[var(--color-brand)] hover:underline"
                              >
                                {sl.publicUrl}
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </div>
                            <p className="truncate text-xs text-[var(--color-ink-secondary)]">
                              &rarr; {sl.destinationUrl}
                            </p>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {isEditingThis ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              disabled={updateShortLinkMutation.isPending}
                              onClick={() =>
                                updateShortLinkMutation.mutate({
                                  shortLinkId: sl.id,
                                  title: editSlTitle.trim(),
                                  destinationUrl: editSlDestinationUrl.trim(),
                                })
                              }
                            >
                              Save
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditingShortLinkId(null)}
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleCopy(`sl-${sl.id}`, sl.publicUrl)}
                            >
                              {copiedKey === `sl-${sl.id}` ? (
                                <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                              {copiedKey === `sl-${sl.id}` ? "Copied" : "Copy"}
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isLiteMode}
                              onClick={() => {
                                setEditingShortLinkId(sl.id);
                                setEditSlTitle(sl.title);
                                setEditSlDestinationUrl(sl.destinationUrl);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isLiteMode || updateShortLinkMutation.isPending}
                              onClick={() =>
                                updateShortLinkMutation.mutate({
                                  shortLinkId: sl.id,
                                  isActive: !sl.isActive,
                                })
                              }
                            >
                              {sl.isActive ? (
                                <>
                                  <PauseCircle className="h-3.5 w-3.5" />
                                  Pause
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="h-3.5 w-3.5" />
                                  Resume
                                </>
                              )}
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              size="sm"
                              disabled={isLiteMode || deleteShortLinkMutation.isPending}
                              onClick={() =>
                                deleteShortLinkMutation.mutate({ shortLinkId: sl.id })
                              }
                              aria-label={`Delete ${sl.title}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 3: CUSTOM DOMAINS (PRO)
      ═══════════════════════════════════════════════════════════ */}
      {subTab === "domains" ? (
        !isProPlan ? (
          <Card className="mx-auto max-w-2xl space-y-4 p-8 text-center">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-brand-tint)] text-[var(--color-brand)]">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="text-xl font-bold tracking-[-0.025em]">
              Connect your own custom domains with Pro
            </h2>
            <p className="mx-auto max-w-lg text-sm text-[var(--color-ink-secondary)]">
              Serve your bio page on your own domain or launch a branded shortlink domain with
              automated SSL certificates provisioned via Cloudflare for SaaS.
            </p>
            <div className="pt-2">
              <Button type="button" onClick={onOpenBilling}>
                Upgrade to Pro
              </Button>
            </div>
          </Card>
        ) : (
          <div className="space-y-6">
            <Card className="p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold tracking-[-0.02em]">Connect custom domain</h2>
                  <p className="text-xs text-[var(--color-ink-secondary)]">
                    Point a CNAME record to{" "}
                    <code className="rounded bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[var(--color-ink)]">
                      {domainsQuery.data?.cnameTarget ?? "edge"}
                    </code>{" "}
                    for automated HTTPS issuance.
                  </p>
                </div>
                <PillBadge tone="brand">
                  {savedDomains.length}
                  {domainsQuery.data ? ` / ${domainsQuery.data.maxDomains}` : ""} domains
                </PillBadge>
              </div>

              <form onSubmit={handleCreateDomain} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="domain-host"
                      className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                    >
                      Domain or subdomain
                    </label>
                    <Input
                      id="domain-host"
                      placeholder="links.yourdomain.com"
                      value={domainHostname}
                      onChange={(e) => setDomainHostname(e.target.value)}
                      disabled={isLiteMode}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="domain-type"
                      className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                    >
                      Domain role
                    </label>
                    <select
                      id="domain-type"
                      value={domainTargetType}
                      onChange={(e) =>
                        setDomainTargetType(e.target.value as "PROFILE" | "SHORTLINK")
                      }
                      disabled={isLiteMode}
                      className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                    >
                      <option value="PROFILE">Bio profile page</option>
                      <option value="SHORTLINK">Branded shortlinks</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="domain-profile"
                      className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                    >
                      {domainTargetType === "PROFILE" ? "Target profile" : "Root fallback profile"}
                    </label>
                    <select
                      id="domain-profile"
                      value={effectiveDomainProfileId}
                      onChange={(e) => setDomainProfileId(e.target.value)}
                      disabled={isLiteMode}
                      className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                    >
                      <option value="">None</option>
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          @{p.slug} — {p.displayName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {domainFeedback ? (
                  <p
                    className={`text-sm font-medium ${
                      domainFeedback.tone === "error"
                        ? "text-[var(--color-danger)]"
                        : "text-[var(--color-success)]"
                    }`}
                  >
                    {domainFeedback.text}
                  </p>
                ) : null}

                <Button
                  type="submit"
                  disabled={isLiteMode || createDomainMutation.isPending}
                >
                  <Globe className="h-4 w-4" />
                  {createDomainMutation.isPending ? "Connecting..." : "Connect domain"}
                </Button>
              </form>
            </Card>

            <div className="space-y-4">
              {savedDomains.length === 0 ? (
                <Card className="p-8 text-center text-sm text-[var(--color-ink-secondary)]">
                  No custom domains connected yet.
                </Card>
              ) : (
                savedDomains.map((dom) => {
                  const statusMeta = domainStatusMeta(dom.status);
                  return (
                    <Card key={dom.id} className="space-y-4 p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold">{dom.hostname}</h3>
                            <PillBadge tone={statusMeta.tone}>{statusMeta.label}</PillBadge>
                            <PillBadge tone="neutral">
                              {dom.targetType === "PROFILE" ? "Bio profile" : "Shortlinks"}
                            </PillBadge>
                          </div>
                          {dom.lastError ? (
                            <p className="text-xs text-[var(--color-danger)]">{dom.lastError}</p>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isLiteMode || verifyDomainMutation.isPending}
                            onClick={() => verifyDomainMutation.mutate({ domainId: dom.id })}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Verify DNS
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            disabled={isLiteMode || deleteDomainMutation.isPending}
                            onClick={() => deleteDomainMutation.mutate({ domainId: dom.id })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </Button>
                        </div>
                      </div>

                      {/* DNS Setup Instructions */}
                      <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 text-xs">
                        <p className="font-semibold text-[var(--color-ink-secondary)]">
                          DNS records
                        </p>
                        <div className="grid items-center gap-2 sm:grid-cols-12">
                          <span className="font-mono font-bold sm:col-span-2">CNAME</span>
                          <span className="truncate font-mono sm:col-span-4">{dom.hostname}</span>
                          <span className="truncate font-mono text-[var(--color-ink-secondary)] sm:col-span-4">
                            {dom.cnameTarget}
                          </span>
                          <div className="sm:col-span-2 sm:text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleCopy(`cname-${dom.id}`, dom.cnameTarget)}
                            >
                              {copiedKey === `cname-${dom.id}` ? "Copied" : "Copy"}
                            </Button>
                          </div>
                        </div>

                        {dom.txtName && dom.txtValue ? (
                          <div className="grid items-center gap-2 border-t border-[var(--color-border)] pt-2 sm:grid-cols-12">
                            <span className="font-mono font-bold sm:col-span-2">TXT</span>
                            <span className="truncate font-mono sm:col-span-4">{dom.txtName}</span>
                            <span className="truncate font-mono text-[var(--color-ink-secondary)] sm:col-span-4">
                              {dom.txtValue}
                            </span>
                            <div className="sm:col-span-2 sm:text-right">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  void handleCopy(`txt-${dom.id}`, dom.txtValue ?? "")
                                }
                              >
                                {copiedKey === `txt-${dom.id}` ? "Copied" : "Copy"}
                              </Button>
                            </div>
                          </div>
                        ) : null}
                      </div>

                      {/* Target profile assignment */}
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="text-xs font-semibold text-[var(--color-ink-secondary)]">
                          {dom.targetType === "PROFILE"
                            ? "Assigned profile:"
                            : "Root redirect profile:"}
                        </label>
                        <select
                          aria-label={`Profile target for ${dom.hostname}`}
                          value={dom.profileId ?? ""}
                          disabled={isLiteMode || attachDomainTargetMutation.isPending}
                          onChange={(e) =>
                            attachDomainTargetMutation.mutate({
                              domainId: dom.id,
                              profileId: e.target.value || null,
                            })
                          }
                          className="h-9 rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-xs text-[var(--color-ink)]"
                        >
                          <option value="">None</option>
                          {profiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              @{p.slug} — {p.displayName}
                            </option>
                          ))}
                        </select>
                      </div>
                    </Card>
                  );
                })
              )}
            </div>
          </div>
        )
      ) : null}

      {subTab === "integrations" ? (
        <EspIntegrationsSection
          profiles={profiles}
          isLiteMode={isLiteMode}
          enabled={subTab === "integrations"}
          onOpenBilling={onOpenBilling}
        />
      ) : null}

      {subTab === "api" ? (
        <ApiKeysSection
          isProPlan={isProPlan}
          isLiteMode={isLiteMode}
          enabled={subTab === "api"}
          onOpenBilling={onOpenBilling}
        />
      ) : null}
    </div>
  );
}
