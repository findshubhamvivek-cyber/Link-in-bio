"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Layers,
  Lock,
  LogOut,
  Monitor,
  Palette,
  Plus,
  QrCode,
  Settings,
  Shield,
  Smartphone,
  Sparkles,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ProfileRenderer } from "@/components/bio/profile-renderer";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import { authClient } from "@/lib/auth-client";
import type { EmbedProviderSpec } from "@/lib/renderer/embeds";
import type {
  BlockCatalogEntry,
  LinkLayoutOption,
  ShaderPresetOption,
  SocialPlatformOption,
  ThemePreset,
} from "@/lib/renderer/presets";
import type {
  ProfileSettings,
  SeoConfig,
  ThemeConfig,
  TrackingPixelsConfig,
  VcardConfig,
} from "@/lib/schemas/bio";
import type { QrStyleCatalog } from "@/lib/schemas/growth-tools";
import { useTRPC } from "@/trpc/client";
import { AiStudioPanel } from "./ai-studio-panel";
import { AnalyticsPanel } from "./analytics-panel";
import { AppearancePanel } from "./appearance-panel";
import { BillingPanel } from "./billing-panel";
import {
  BlockEditorPanel,
  type CreateBlockPayload,
  type UpdateBlockPayload,
} from "./block-editor-panel";
import { FormSubmissionsDrawer } from "./form-submissions-drawer";
import { GrowthToolsPanel } from "./growth-tools-panel";
import { SettingsPanel } from "./settings-panel";
import { TabsAndTrashBar } from "./tabs-and-trash-bar";
import type { StudioBlock, StudioTab } from "./types";

const IG_ERROR_MESSAGES: Record<string, string> = {
  feature_disabled: "Instagram auto-sync is currently disabled.",
  unauthorized: "Please sign in before connecting Instagram.",
  access_denied: "Instagram connection was canceled before permissions were granted.",
  missing_params: "Instagram did not return a valid authorization code.",
  invalid_state: "Your Instagram authorization link expired or was already used. Please try again.",
  lite_mode: "Reactivate your plan before connecting Instagram auto-sync.",
  exchange_failed: "Could not complete Instagram token exchange. Verify your Meta app settings and try again.",
};

interface WorkspaceStudioProps {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    role: "USER" | "ADMIN";
    timezone: string;
    twoFactorEnabled: boolean;
  };
  initialTab?: StudioTab;
  initialProfileId?: string | null;
  igStatus?: string | null;
  igError?: string | null;
  appName: string;
  publicBaseUrl: string;
  liteMaxLinks: number;
  slugMinLength: number;
  couponPrefix: string;
  maxTabsPerProfile: number;
  blockTrashRetentionDays: number;
  themePresets: ThemePreset[];
  shaderPresets: ShaderPresetOption[];
  blockCatalog: BlockCatalogEntry[];
  linkLayouts: LinkLayoutOption[];
  socialPlatforms: SocialPlatformOption[];
  embedProviders: EmbedProviderSpec[];
  qrStyleCatalog: QrStyleCatalog;
}

export function WorkspaceStudio({
  user,
  initialTab = "content",
  initialProfileId = null,
  igStatus = null,
  igError = null,
  appName,
  publicBaseUrl,
  liteMaxLinks,
  slugMinLength,
  couponPrefix,
  maxTabsPerProfile,
  blockTrashRetentionDays,
  themePresets,
  shaderPresets,
  blockCatalog,
  linkLayouts,
  socialPlatforms,
  embedProviders,
  qrStyleCatalog,
}: WorkspaceStudioProps) {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const workspaceQuery = useQuery(trpc.workspace.current.queryOptions());
  const profilesQuery = useQuery(trpc.profile.list.queryOptions());
  const uploadConfigQuery = useQuery(trpc.upload.config.queryOptions());
  const templatesQuery = useQuery(trpc.profile.templates.queryOptions());
  const myGrantQuery = useQuery(trpc.coupon.myGrant.queryOptions());

  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    initialProfileId ?? null
  );
  const [igNoticeDismissed, setIgNoticeDismissed] = useState(false);
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const [selectedContentTabId, setSelectedContentTabId] = useState<string | null>(null);
  const [openFormSubmissionsBlockId, setOpenFormSubmissionsBlockId] = useState<string | null>(
    null
  );
  const [showCreateProfile, setShowCreateProfile] = useState(false);
  const [previewViewport, setPreviewViewport] = useState<"mobile" | "desktop">("mobile");
  const [previewModeOverride, setPreviewModeOverride] = useState<"FULL" | "LITE" | null>(
    null
  );

  const activeProfileId = selectedProfileId ?? profilesQuery.data?.[0]?.id ?? null;

  const activeProfileQuery = useQuery({
    ...trpc.profile.byId.queryOptions({ profileId: activeProfileId ?? "" }),
    enabled: Boolean(activeProfileId),
  });

  const formCountsQuery = useQuery({
    ...trpc.form.countsByProfile.queryOptions({ profileId: activeProfileId ?? "" }),
    enabled: Boolean(activeProfileId),
  });

  // Create profile form
  const [newSlug, setNewSlug] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newBio, setNewBio] = useState("");
  const [selectedTemplateSlug, setSelectedTemplateSlug] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);

  const slugCheckQuery = useQuery({
    ...trpc.profile.checkSlug.queryOptions({ slug: newSlug.trim() }),
    enabled: newSlug.trim().length >= slugMinLength,
  });

  // Derived draft overrides (no synchronous setState in useEffect)
  const [themeDraft, setThemeDraft] = useState<ThemeConfig | null>(null);
  const [themeMessage, setThemeMessage] = useState<string | null>(null);

  const [editSlugDraft, setEditSlugDraft] = useState<string | null>(null);
  const [editDisplayNameDraft, setEditDisplayNameDraft] = useState<string | null>(null);
  const [editBioDraft, setEditBioDraft] = useState<string | null>(null);
  const [seoDraft, setSeoDraft] = useState<SeoConfig | null>(null);
  const [trackingPixelsDraft, setTrackingPixelsDraft] =
    useState<TrackingPixelsConfig | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<ProfileSettings | null>(null);
  const [vcardDraft, setVcardDraft] = useState<VcardConfig | null>(null);
  const [liteLinkIdsDraft, setLiteLinkIdsDraft] = useState<string[] | null>(null);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [optimisticBlocks, setOptimisticBlocks] = useState<StudioBlock[] | null>(null);

  // Security / TOTP 2FA state
  const [showSecurity, setShowSecurity] = useState(false);
  const [totpPassword, setTotpPassword] = useState("");
  const [totpSetupUri, setTotpSetupUri] = useState<string | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState("");
  const [totpMessage, setTotpMessage] = useState<string | null>(null);

  const activeProfile = activeProfileQuery.data;

  function resetAllDrafts() {
    setThemeDraft(null);
    setThemeMessage(null);
    setEditSlugDraft(null);
    setEditDisplayNameDraft(null);
    setEditBioDraft(null);
    setSeoDraft(null);
    setTrackingPixelsDraft(null);
    setSettingsDraft(null);
    setVcardDraft(null);
    setLiteLinkIdsDraft(null);
    setSettingsMessage(null);
    setBlockError(null);
    setOptimisticBlocks(null);
    setSelectedContentTabId(null);
    setOpenFormSubmissionsBlockId(null);
  }

  const createProfileMutation = useMutation(
    trpc.profile.create.mutationOptions({
      onSuccess: async (created) => {
        setNewSlug("");
        setNewDisplayName("");
        setNewBio("");
        setSelectedTemplateSlug("");
        setProfileError(null);
        setShowCreateProfile(false);
        resetAllDrafts();
        await queryClient.invalidateQueries({ queryKey: trpc.profile.list.queryKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
        setSelectedProfileId(created.id);
      },
      onError: (err) => setProfileError(err.message),
    })
  );

  const createFromTemplateMutation = useMutation(
    trpc.profile.createFromTemplate.mutationOptions({
      onSuccess: async (created) => {
        setNewSlug("");
        setNewDisplayName("");
        setNewBio("");
        setSelectedTemplateSlug("");
        setProfileError(null);
        setShowCreateProfile(false);
        resetAllDrafts();
        await queryClient.invalidateQueries({ queryKey: trpc.profile.list.queryKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
        setSelectedProfileId(created.id);
      },
      onError: (err) => setProfileError(err.message),
    })
  );

  const duplicateProfileMutation = useMutation(
    trpc.profile.duplicate.mutationOptions({
      onSuccess: async (duplicated) => {
        resetAllDrafts();
        await queryClient.invalidateQueries({ queryKey: trpc.profile.list.queryKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
        setSelectedProfileId(duplicated.id);
      },
    })
  );

  const redeemCouponMutation = useMutation(
    trpc.coupon.redeem.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.coupon.myGrant.queryKey() });
      },
    })
  );

  const recordReferralMutation = useMutation(
    trpc.account.recordReferral.mutationOptions()
  );

  const oauthIntentHandledRef = useRef(false);
  const { mutate: recordReferralMutate } = recordReferralMutation;
  const { mutate: redeemCouponMutate } = redeemCouponMutation;

  useEffect(() => {
    if (oauthIntentHandledRef.current || typeof window === "undefined") return;
    oauthIntentHandledRef.current = true;
    try {
      const pendingRef = window.sessionStorage.getItem("ll_pending_ref");
      const pendingPromo = window.sessionStorage.getItem("ll_pending_promo");
      if (pendingRef) {
        window.sessionStorage.removeItem("ll_pending_ref");
        recordReferralMutate({ slug: pendingRef });
      }
      if (pendingPromo) {
        window.sessionStorage.removeItem("ll_pending_promo");
        redeemCouponMutate({ code: pendingPromo });
      }
    } catch {
      // Non-fatal if sessionStorage is unavailable
    }
  }, [recordReferralMutate, redeemCouponMutate]);

  const updateProfileMutation = useMutation(
    trpc.profile.update.mutationOptions({
      onSuccess: async (updated) => {
        await queryClient.invalidateQueries({ queryKey: trpc.profile.list.queryKey() });
        if (updated) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: updated.id }),
          });
        }
      },
    })
  );

  const deleteProfileMutation = useMutation(
    trpc.profile.delete.mutationOptions({
      onSuccess: async () => {
        resetAllDrafts();
        setSelectedProfileId(null);
        await queryClient.invalidateQueries({ queryKey: trpc.profile.list.queryKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
      },
      onError: (err) => setSettingsMessage(err.message),
    })
  );

  const requestPresignedMutation = useMutation(
    trpc.upload.requestPresignedUrl.mutationOptions()
  );
  const confirmUploadMutation = useMutation(trpc.upload.confirmUpload.mutationOptions());
  const requestFilePresignedMutation = useMutation(
    trpc.upload.requestFilePresignedUrl.mutationOptions()
  );
  const confirmFileUploadMutation = useMutation(
    trpc.upload.confirmFileUpload.mutationOptions()
  );

  const createBlockMutation = useMutation(
    trpc.block.create.mutationOptions({
      onSuccess: async () => {
        setBlockError(null);
        setOptimisticBlocks(null);
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
        }
      },
      onError: (err) => setBlockError(err.message),
    })
  );

  const updateBlockMutation = useMutation(
    trpc.block.update.mutationOptions({
      onSuccess: async () => {
        setBlockError(null);
        setOptimisticBlocks(null);
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
        }
      },
      onError: (err) => setBlockError(err.message),
    })
  );

  const reorderBlocksMutation = useMutation(
    trpc.block.reorder.mutationOptions({
      onSettled: async () => {
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
        }
        setOptimisticBlocks(null);
      },
      onError: (err) => setBlockError(err.message),
    })
  );

  const deleteBlockMutation = useMutation(
    trpc.block.delete.mutationOptions({
      onSuccess: async () => {
        setOptimisticBlocks(null);
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
          await queryClient.invalidateQueries({
            queryKey: trpc.block.listTrash.queryKey({ profileId: activeProfileId }),
          });
        }
      },
    })
  );

  async function uploadImageAsset(file: File): Promise<{ uploadId: string; publicUrl: string }> {
    const presigned = await requestPresignedMutation.mutateAsync({
      mime: file.type,
      size: file.size,
    });
    const putResponse = await fetch(presigned.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
    });
    if (!putResponse.ok) {
      throw new Error(`Upload failed with status ${putResponse.status}`);
    }
    await confirmUploadMutation.mutateAsync({
      uploadId: presigned.uploadId,
    });
    return { uploadId: presigned.uploadId, publicUrl: presigned.publicUrl };
  }

  async function uploadPrivateFileAsset(
    file: File
  ): Promise<{ uploadId: string; filename: string; size: number; mime: string }> {
    const presigned = await requestFilePresignedMutation.mutateAsync({
      filename: file.name,
      mime: file.type || "application/octet-stream",
      size: file.size,
    });
    const putResponse = await fetch(presigned.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!putResponse.ok) {
      throw new Error(`File upload failed with status ${putResponse.status}`);
    }
    const confirmed = await confirmFileUploadMutation.mutateAsync({
      uploadId: presigned.uploadId,
    });
    return {
      uploadId: confirmed.uploadId,
      filename: confirmed.filename,
      size: confirmed.size,
      mime: confirmed.mime,
    };
  }

  async function handleSignOut() {
    await authClient.signOut();
    router.push("/");
    router.refresh();
  }

  function handleCreateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProfileError(null);
    if (selectedTemplateSlug) {
      createFromTemplateMutation.mutate({
        templateSlug: selectedTemplateSlug,
        slug: newSlug.trim(),
        displayName: newDisplayName.trim(),
        bio: newBio.trim() || undefined,
      });
      return;
    }
    createProfileMutation.mutate({
      slug: newSlug.trim(),
      displayName: newDisplayName.trim(),
      bio: newBio.trim(),
    });
  }

  async function handleSaveTheme() {
    if (!activeProfile || !themeDraft) return;
    setThemeMessage(null);
    try {
      await updateProfileMutation.mutateAsync({
        profileId: activeProfile.id,
        theme: themeDraft,
      });
      setThemeDraft(null);
      setThemeMessage("Appearance saved and queued for live cache refresh.");
    } catch (error) {
      setThemeMessage(error instanceof Error ? error.message : "Could not save theme.");
    }
  }

  async function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeProfile) return;
    setSettingsMessage(null);
    const liteModeActive = workspaceQuery.data?.accessMode === "LITE";
    const proPlanActive = workspaceQuery.data?.workspace.plan === "PRO";
    try {
      if (liteModeActive) {
        await updateProfileMutation.mutateAsync({
          profileId: activeProfile.id,
          liteLinkIds: liteLinkIdsDraft ?? activeProfile.liteLinkIds,
        });
        setLiteLinkIdsDraft(null);
        setSettingsMessage("Featured Lite links saved.");
        return;
      }

      await updateProfileMutation.mutateAsync({
        profileId: activeProfile.id,
        slug: (editSlugDraft ?? activeProfile.slug).trim(),
        displayName: (editDisplayNameDraft ?? activeProfile.displayName).trim(),
        bio: (editBioDraft ?? activeProfile.bio).trim(),
        seo: seoDraft ?? activeProfile.seo,
        ...(proPlanActive
          ? { trackingPixels: trackingPixelsDraft ?? activeProfile.trackingPixels }
          : {}),
        settings: settingsDraft ?? activeProfile.settings,
        vcardConfig: vcardDraft ?? activeProfile.vcardConfig,
        liteLinkIds: liteLinkIdsDraft ?? activeProfile.liteLinkIds,
      });
      setEditSlugDraft(null);
      setEditDisplayNameDraft(null);
      setEditBioDraft(null);
      setSeoDraft(null);
      setTrackingPixelsDraft(null);
      setSettingsDraft(null);
      setVcardDraft(null);
      setLiteLinkIdsDraft(null);
      setSettingsMessage("Settings saved.");
    } catch (error) {
      setSettingsMessage(error instanceof Error ? error.message : "Could not save settings.");
    }
  }

  async function handleAvatarFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !activeProfile) return;

    setAvatarUploading(true);
    setSettingsMessage(null);
    try {
      const { uploadId } = await uploadImageAsset(file);
      await updateProfileMutation.mutateAsync({
        profileId: activeProfile.id,
        avatarUploadId: uploadId,
      });
      setSettingsMessage("Avatar updated.");
    } catch (err) {
      setSettingsMessage(err instanceof Error ? err.message : "Could not upload avatar image.");
    } finally {
      setAvatarUploading(false);
    }
  }

  async function handleRemoveAvatar() {
    if (!activeProfile) return;
    setSettingsMessage(null);
    await updateProfileMutation.mutateAsync({
      profileId: activeProfile.id,
      avatarUploadId: null,
    });
    setSettingsMessage("Avatar removed.");
  }

  async function handleCreateBlock(payload: CreateBlockPayload) {
    if (!activeProfileId) return;
    await createBlockMutation.mutateAsync({
      profileId: activeProfileId,
      ...payload,
    });
  }

  async function handleUpdateBlock(payload: UpdateBlockPayload) {
    await updateBlockMutation.mutateAsync(payload);
  }

  async function handleReorderBlocks(
    parentFolderId: string | null,
    orderedBlockIds: string[]
  ) {
    if (!activeProfile) return;
    const currentList = (optimisticBlocks ?? activeProfile.blocks) as StudioBlock[];
    const reorderedSubset = orderedBlockIds
      .map((id) => currentList.find((b) => b.id === id))
      .filter((b): b is StudioBlock => Boolean(b))
      .map((b, idx) => ({
        ...b,
        parentFolderId,
        orderKey: String(idx + 1).padStart(6, "0"),
      }));
    const reorderedSet = new Set(reorderedSubset.map((b) => b.id));
    const untouched = currentList.filter((b) => !reorderedSet.has(b.id));
    setOptimisticBlocks([...reorderedSubset, ...untouched]);

    await reorderBlocksMutation.mutateAsync({
      profileId: activeProfile.id,
      parentFolderId,
      orderedBlockIds,
    });
  }

  async function handleEnableTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpMessage(null);
    const result = await authClient.twoFactor.enable({ password: totpPassword });
    if (result.error) {
      setTotpMessage(result.error.message ?? "Unable to enable TOTP.");
      return;
    }
    setTotpSetupUri(
      result.data && "totpURI" in result.data ? result.data.totpURI : null
    );
    setTotpPassword("");
  }

  async function handleVerifyTotpSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpMessage(null);
    const result = await authClient.twoFactor.verifyTotp({ code: totpVerifyCode.trim() });
    if (result.error) {
      setTotpMessage(result.error.message ?? "Code did not match.");
      return;
    }
    setTotpSetupUri(null);
    setTotpVerifyCode("");
    setTotpMessage("Two-factor authentication is active.");
    router.refresh();
  }

  const workspaceData = workspaceQuery.data;
  const isLiteMode = workspaceData?.accessMode === "LITE";
  const entitlementBanner = workspaceData?.banner ?? null;
  const effectiveUserTimezone = workspaceData?.userTimezone ?? user.timezone;
  const uploadConfig = uploadConfigQuery.data;
  const profilesList = profilesQuery.data ?? [];
  const canCreateMoreProfiles =
    !isLiteMode &&
    (!workspaceData || workspaceData.profileCount < workspaceData.workspace.profileLimit);

  const effectiveTheme = themeDraft ?? activeProfile?.theme ?? null;
  const effectiveSlug = editSlugDraft ?? activeProfile?.slug ?? "";
  const effectiveDisplayName = editDisplayNameDraft ?? activeProfile?.displayName ?? "";
  const effectiveBio = editBioDraft ?? activeProfile?.bio ?? "";
  const effectiveSeo = seoDraft ?? activeProfile?.seo ?? {};
  const effectiveTrackingPixels =
    trackingPixelsDraft ?? activeProfile?.trackingPixels ?? {};
  const effectiveSettings = settingsDraft ??
    activeProfile?.settings ?? { showShareButton: true, showReportLink: true };
  const effectiveVcard: VcardConfig = vcardDraft ??
    activeProfile?.vcardConfig ?? { enabled: false };
  const effectiveLiteLinkIds = liteLinkIdsDraft ?? activeProfile?.liteLinkIds ?? [];
  const effectiveBlocks = (optimisticBlocks ?? activeProfile?.blocks ?? []) as StudioBlock[];
  const effectiveTabs = activeProfile?.tabs ?? [];
  const isProPlan = workspaceData?.workspace.plan === "PRO";
  const previewMode =
    previewModeOverride ?? (workspaceData?.accessMode === "LITE" ? "LITE" : "FULL");

  const liveProfilePath = activeProfile ? `/${activeProfile.slug}` : null;

  return (
    <div className="min-h-screen bg-[var(--color-surface)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-canvas)]">
        <div className="mx-auto flex h-18 max-w-7xl items-center justify-between gap-4 px-6">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-2.5 text-base font-bold tracking-[-0.025em]"
            >
              <span
                className="h-2.5 w-2.5 rounded-full bg-[var(--color-brand)]"
                aria-hidden="true"
              />
              <span>{appName}</span>
            </Link>

            {workspaceData ? (
              <PillBadge tone={workspaceData.accessMode === "FULL" ? "brand" : "warning"}>
                {workspaceData.workspace.subscriptionStatus} &middot;{" "}
                {workspaceData.profileCount}/{workspaceData.workspace.profileLimit} profiles
              </PillBadge>
            ) : null}

            {!user.emailVerified ? (
              <PillBadge tone="warning">Verify email for indexing</PillBadge>
            ) : (
              <PillBadge tone="success">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Verified
              </PillBadge>
            )}
          </div>

          <div className="flex items-center gap-2">
            {user.role === "ADMIN" ? (
              <Link href="/admin/prospects">
                <Button type="button" variant="secondary" size="sm">
                  Admin
                </Button>
              </Link>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowSecurity((open) => !open)}
            >
              <Shield className="h-4 w-4" />
              {user.twoFactorEnabled ? "2FA on" : "2FA setup"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-7">
        {!igNoticeDismissed && (igStatus === "connected" || igError) ? (
          <Card
            className={`mb-6 flex flex-wrap items-center justify-between gap-4 p-4 ${
              igError
                ? "border-[var(--color-danger)]/40 bg-[var(--color-danger-tint)]/50"
                : "border-[var(--color-success)]/40 bg-[var(--color-success-tint)]/50"
            }`}
          >
            <div className="flex items-start gap-3">
              {igError ? (
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-danger)]" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-success)]" />
              )}
              <div>
                <p className="text-sm font-bold">
                  {igError ? "Instagram connection could not be completed" : "Instagram connected"}
                </p>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  {igError
                    ? IG_ERROR_MESSAGES[igError] ?? "Instagram authorization failed. Please try again."
                    : "Your Instagram account is linked and your latest posts have been queued for auto-sync."}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Dismiss Instagram status"
              onClick={() => setIgNoticeDismissed(true)}
            >
              <X className="h-4 w-4" />
            </Button>
          </Card>
        ) : null}

        {entitlementBanner ? (
          <Card
            className={`mb-6 flex flex-wrap items-center justify-between gap-4 p-4 ${
              entitlementBanner.tone === "urgent"
                ? "border-[var(--color-danger)]/40 bg-[var(--color-danger-tint)]/50"
                : entitlementBanner.tone === "warning"
                  ? "border-[var(--color-brand)]/40 bg-[var(--color-brand-tint)]"
                  : "border-[var(--color-border-strong)] bg-[var(--color-canvas)]"
            }`}
          >
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-brand)]" />
              <div>
                <p className="text-sm font-bold">{entitlementBanner.title}</p>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  {entitlementBanner.message}
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setActiveTab(entitlementBanner.ctaTab)}
            >
              {entitlementBanner.ctaLabel}
            </Button>
          </Card>
        ) : null}

        {showSecurity ? (
          <Card className="mb-6 p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-lg font-bold tracking-[-0.02em]">
                  Authenticator app security (TOTP)
                </h2>
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Required for admin accounts and recommended for every creator workspace.
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowSecurity(false)}>
                Close
              </Button>
            </div>

            {user.twoFactorEnabled ? (
              <p className="mt-4 text-sm font-medium text-[var(--color-success)]">
                Two-factor authentication is enabled on {user.email}.
              </p>
            ) : totpSetupUri ? (
              <form onSubmit={handleVerifyTotpSetup} className="mt-4 space-y-4">
                <div className="rounded-[var(--radius-md)] bg-[var(--color-surface)] p-4 text-xs font-mono break-all text-[var(--color-ink-secondary)]">
                  {totpSetupUri}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Input
                    className="max-w-xs"
                    placeholder="Enter 6-digit code to confirm"
                    value={totpVerifyCode}
                    onChange={(e) => setTotpVerifyCode(e.target.value)}
                    required
                  />
                  <Button type="submit" size="sm">
                    Verify TOTP
                  </Button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleEnableTotp} className="mt-4 flex flex-wrap items-center gap-3">
                <Input
                  type="password"
                  className="max-w-xs"
                  placeholder="Confirm your password"
                  value={totpPassword}
                  onChange={(e) => setTotpPassword(e.target.value)}
                  required
                />
                <Button type="submit" size="sm">
                  Generate authenticator secret
                </Button>
              </form>
            )}

            {totpMessage ? (
              <p className="mt-3 text-sm text-[var(--color-ink-secondary)]">{totpMessage}</p>
            ) : null}
          </Card>
        ) : null}

        {/* Profile Switcher & Tab Strip */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {profilesList.map((profile) => {
              const isSelected = profile.id === activeProfileId;
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => {
                    resetAllDrafts();
                    setSelectedProfileId(profile.id);
                  }}
                  className={`rounded-full border px-4 py-2 text-sm font-semibold transition-all cursor-pointer ${
                    isSelected
                      ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                      : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]"
                  }`}
                >
                  @{profile.slug}
                </button>
              );
            })}

            {canCreateMoreProfiles && profilesList.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowCreateProfile((open) => !open)}
                className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-4 py-2 text-sm font-semibold text-[var(--color-ink-secondary)] transition-colors hover:border-[var(--color-ink)] hover:text-[var(--color-ink)] cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                New profile
              </button>
            ) : null}
          </div>

          <div className="inline-flex flex-wrap rounded-full border border-[var(--color-border)] bg-[var(--color-canvas)] p-1 shadow-2xs">
            {(
              [
                ...(activeProfile
                  ? ([
                      { id: "content", label: "Content", icon: Layers },
                      { id: "appearance", label: "Appearance", icon: Palette },
                      { id: "ai", label: "AI Studio", icon: Sparkles },
                      { id: "analytics", label: "Analytics", icon: BarChart3 },
                    ] as const)
                  : []),
                { id: "tools", label: "Tools", icon: QrCode },
                ...(activeProfile
                  ? ([{ id: "settings", label: "Settings", icon: Settings }] as const)
                  : []),
                { id: "billing", label: "Billing", icon: CreditCard },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold transition-all cursor-pointer ${
                  activeTab === id
                    ? "bg-[var(--color-ink)] text-white shadow-xs"
                    : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {profilesQuery.isLoading &&
        !activeProfile &&
        activeTab !== "billing" &&
        activeTab !== "tools" ? (
          <Card className="mb-8 p-8 text-center text-sm text-[var(--color-ink-secondary)]">
            Loading your workspace...
          </Card>
        ) : null}

        {((!profilesQuery.isLoading && profilesList.length === 0) || showCreateProfile) &&
        canCreateMoreProfiles &&
        activeTab !== "billing" &&
        activeTab !== "tools" ? (
          <Card className="mb-8 max-w-2xl p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h1 className="text-xl font-bold tracking-[-0.025em]">
                  {profilesList.length === 0
                    ? "Claim your first handle"
                    : "Create another profile"}
                </h1>
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Pick a unique handle to launch your live public page.
                </p>
              </div>
              {profilesList.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowCreateProfile(false)}
                >
                  Close
                </Button>
              ) : null}
            </div>

            <form onSubmit={handleCreateProfile} className="mt-5 space-y-4">
              {templatesQuery.data && templatesQuery.data.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Start from a niche template (optional)
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedTemplateSlug("")}
                      className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
                        selectedTemplateSlug === ""
                          ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                          : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                      }`}
                    >
                      Blank page
                    </button>
                    {templatesQuery.data.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          setSelectedTemplateSlug(tpl.slug);
                          if (!newBio) setNewBio(tpl.snapshot.bio);
                        }}
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
                          selectedTemplateSlug === tpl.slug
                            ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)] text-[var(--color-brand-active)]"
                            : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                        }`}
                      >
                        {tpl.name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="new-slug"
                    className="block text-xs font-medium text-[var(--color-ink-secondary)]"
                  >
                    Handle
                  </label>
                  <Input
                    id="new-slug"
                    placeholder="Desired handle"
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    required
                  />
                  {newSlug.trim().length >= slugMinLength && slugCheckQuery.data ? (
                    <p
                      className={`text-xs ${
                        slugCheckQuery.data.valid
                          ? "text-[var(--color-success)]"
                          : "text-[var(--color-danger)]"
                      }`}
                    >
                      {slugCheckQuery.data.valid
                        ? `@${slugCheckQuery.data.normalized} is available`
                        : slugCheckQuery.data.message}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="new-name"
                    className="block text-xs font-medium text-[var(--color-ink-secondary)]"
                  >
                    Display name
                  </label>
                  <Input
                    id="new-name"
                    placeholder="Display name"
                    value={newDisplayName}
                    onChange={(e) => setNewDisplayName(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="new-bio"
                  className="block text-xs font-medium text-[var(--color-ink-secondary)]"
                >
                  Short bio
                </label>
                <TextArea
                  id="new-bio"
                  rows={2}
                  placeholder="Short bio or tagline"
                  value={newBio}
                  onChange={(e) => setNewBio(e.target.value)}
                />
              </div>

              {profileError ? (
                <p className="text-sm text-[var(--color-danger)]">{profileError}</p>
              ) : null}

              <Button
                type="submit"
                disabled={
                  createProfileMutation.isPending || createFromTemplateMutation.isPending
                }
              >
                <Plus className="h-4 w-4" />
                {createProfileMutation.isPending || createFromTemplateMutation.isPending
                  ? "Creating..."
                  : selectedTemplateSlug
                    ? "Create from template"
                    : "Create profile"}
              </Button>
            </form>
          </Card>
        ) : null}

        {activeTab === "tools" ? (
          <GrowthToolsPanel
            profiles={profilesList.map((p) => ({
              id: p.id,
              slug: p.slug,
              displayName: p.displayName,
            }))}
            activeProfileId={activeProfileId}
            blocks={effectiveBlocks}
            uploadConfig={uploadConfig}
            isProPlan={isProPlan}
            isLiteMode={isLiteMode}
            publicBaseUrl={publicBaseUrl}
            qrStyleCatalog={qrStyleCatalog}
            onUploadLogo={uploadImageAsset}
            onOpenBilling={() => setActiveTab("billing")}
          />
        ) : null}

        {!activeProfile && activeTab === "billing" ? (
          <div className="max-w-3xl">
            <BillingPanel
              userTimezone={effectiveUserTimezone}
              userRole={user.role}
            />
          </div>
        ) : null}

        {activeProfile && effectiveTheme && activeTab !== "tools" ? (
          <div className="grid items-start gap-8 lg:grid-cols-12">
            {/* Left Editor Pane */}
            <div className="lg:col-span-7">
              {activeTab === "content" ? (
                isLiteMode ? (
                  <Card className="space-y-4 p-7 text-center">
                    <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-brand-tint)] text-[var(--color-brand)]">
                      <Lock className="h-5 w-5" />
                    </div>
                    <h2 className="text-lg font-bold tracking-[-0.02em]">
                      Block editing is paused in Lite mode
                    </h2>
                    <p className="mx-auto max-w-md text-sm text-[var(--color-ink-secondary)]">
                      All {effectiveBlocks.length} of your saved blocks are safely preserved. You
                      can still choose which {liteMaxLinks} links appear on your Lite page in
                      Settings, or reactivate to edit everything.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2.5 pt-1">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setActiveTab("settings")}
                      >
                        Choose {liteMaxLinks} Lite links
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setActiveTab("billing")}
                      >
                        Reactivate full page
                      </Button>
                    </div>
                  </Card>
                ) : (
                  <>
                    <TabsAndTrashBar
                      profileId={activeProfile.id}
                      profileSlug={activeProfile.slug}
                      tabs={effectiveTabs}
                      trashCount={activeProfile.trashCount ?? 0}
                      maxTabs={maxTabsPerProfile}
                      retentionDays={blockTrashRetentionDays}
                      isProPlan={isProPlan}
                      selectedTabId={selectedContentTabId}
                      onSelectTabId={setSelectedContentTabId}
                    />
                    {openFormSubmissionsBlockId ? (
                      <FormSubmissionsDrawer
                        blockId={openFormSubmissionsBlockId}
                        profileId={activeProfile.id}
                        onClose={() => setOpenFormSubmissionsBlockId(null)}
                      />
                    ) : null}
                    <BlockEditorPanel
                      slug={activeProfile.slug}
                      blocks={effectiveBlocks}
                      tabs={effectiveTabs}
                      selectedTabId={selectedContentTabId}
                      activeTheme={effectiveTheme}
                      blockCatalog={blockCatalog}
                      linkLayouts={linkLayouts}
                      socialPlatforms={socialPlatforms}
                      embedProviders={embedProviders}
                      formSubmissionCounts={formCountsQuery.data ?? {}}
                      uploadConfig={uploadConfig}
                      isCreating={createBlockMutation.isPending}
                      isUpdating={updateBlockMutation.isPending}
                      isDeleting={deleteBlockMutation.isPending}
                      blockError={blockError}
                      onCreateBlock={handleCreateBlock}
                      onUpdateBlock={handleUpdateBlock}
                      onReorderBlocks={handleReorderBlocks}
                      onDeleteBlock={(blockId) => deleteBlockMutation.mutate({ blockId })}
                      onOpenFormSubmissions={(blockId) =>
                        setOpenFormSubmissionsBlockId(blockId)
                      }
                      onUploadThumbnail={uploadImageAsset}
                      onUploadPrivateFile={uploadPrivateFileAsset}
                    />
                  </>
                )
              ) : null}

              {activeTab === "appearance" ? (
                isLiteMode ? (
                  <Card className="space-y-4 p-7 text-center">
                    <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-brand-tint)] text-[var(--color-brand)]">
                      <Lock className="h-5 w-5" />
                    </div>
                    <h2 className="text-lg font-bold tracking-[-0.02em]">
                      Custom theme is safely saved
                    </h2>
                    <p className="mx-auto max-w-md text-sm text-[var(--color-ink-secondary)]">
                      Your public page currently uses the neutral Lite theme. Reactivate your plan
                      to restore your custom palette, fonts, and button styles instantly.
                    </p>
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setActiveTab("billing")}
                      >
                        Reactivate full page
                      </Button>
                    </div>
                  </Card>
                ) : (
                  <AppearancePanel
                    theme={effectiveTheme}
                    presets={themePresets}
                    shaderPresets={shaderPresets}
                    isDirty={themeDraft !== null}
                    isSaving={updateProfileMutation.isPending}
                    message={themeMessage}
                    uploadConfig={uploadConfig}
                    onChange={(next) => {
                      setThemeMessage(null);
                      setThemeDraft(next);
                    }}
                    onSave={() => void handleSaveTheme()}
                    onReset={() => {
                      setThemeDraft(null);
                      setThemeMessage(null);
                    }}
                    onUploadImage={async (file) => {
                      const uploaded = await uploadImageAsset(file);
                      return uploaded.publicUrl;
                    }}
                  />
                )
              ) : null}

              {activeTab === "ai" ? (
                <AiStudioPanel
                  profileId={activeProfile.id}
                  profileSlug={activeProfile.slug}
                  profileDisplayName={effectiveDisplayName || activeProfile.displayName}
                  profileTextColor={effectiveTheme.textColor}
                  profileAccentColor={effectiveTheme.accentColor}
                  isLiteMode={isLiteMode}
                  onProfileMutated={async () => {
                    resetAllDrafts();
                    await Promise.all([
                      queryClient.invalidateQueries({
                        queryKey: trpc.profile.byId.queryKey({ profileId: activeProfile.id }),
                      }),
                      queryClient.invalidateQueries({
                        queryKey: trpc.profile.list.queryKey(),
                      }),
                    ]);
                  }}
                  onOpenBilling={() => setActiveTab("billing")}
                />
              ) : null}

              {activeTab === "analytics" ? (
                <AnalyticsPanel
                  profileId={activeProfile.id}
                  slug={activeProfile.slug}
                  onOpenBilling={() => setActiveTab("billing")}
                />
              ) : null}

              {activeTab === "settings" ? (
                <SettingsPanel
                  profile={{
                    ...activeProfile,
                    blocks: effectiveBlocks,
                  }}
                  appName={appName}
                  liteMaxLinks={liteMaxLinks}
                  couponPrefix={couponPrefix}
                  isLiteMode={isLiteMode}
                  isProPlan={isProPlan}
                  canDuplicate={canCreateMoreProfiles}
                  existingPromoGrant={myGrantQuery.data ?? null}
                  uploadConfig={uploadConfig}
                  slugValue={effectiveSlug}
                  displayNameValue={effectiveDisplayName}
                  bioValue={effectiveBio}
                  seoTitleValue={effectiveSeo.title ?? ""}
                  seoDescriptionValue={effectiveSeo.description ?? ""}
                  seoOgImageUrlValue={effectiveSeo.ogImageUrl ?? ""}
                  metaPixelIdValue={effectiveTrackingPixels.metaPixelId ?? ""}
                  gaMeasurementIdValue={effectiveTrackingPixels.gaMeasurementId ?? ""}
                  showShareButtonValue={effectiveSettings.showShareButton}
                  vcardValue={effectiveVcard}
                  liteLinkIdsValue={effectiveLiteLinkIds}
                  isSaving={updateProfileMutation.isPending}
                  isDeleting={deleteProfileMutation.isPending}
                  isDuplicating={duplicateProfileMutation.isPending}
                  isRedeemingCoupon={redeemCouponMutation.isPending}
                  avatarUploading={avatarUploading}
                  message={settingsMessage}
                  onSlugChange={setEditSlugDraft}
                  onDisplayNameChange={setEditDisplayNameDraft}
                  onBioChange={setEditBioDraft}
                  onSeoChange={(patch) => setSeoDraft({ ...effectiveSeo, ...patch })}
                  onTrackingPixelsChange={(patch) =>
                    setTrackingPixelsDraft({ ...effectiveTrackingPixels, ...patch })
                  }
                  onSettingsChange={(patch) =>
                    setSettingsDraft({ ...effectiveSettings, ...patch })
                  }
                  onVcardChange={(patch) => setVcardDraft({ ...effectiveVcard, ...patch })}
                  onToggleLiteLink={(blockId) => {
                    const current = effectiveLiteLinkIds;
                    const next = current.includes(blockId)
                      ? current.filter((id) => id !== blockId)
                      : current.length < liteMaxLinks
                        ? [...current, blockId]
                        : current;
                    setLiteLinkIdsDraft(next);
                  }}
                  onSaveProfile={(e) => void handleSaveSettings(e)}
                  onAvatarChange={(e) => void handleAvatarFileChange(e)}
                  onRemoveAvatar={() => void handleRemoveAvatar()}
                  onUploadImage={async (file) => {
                    const { publicUrl } = await uploadImageAsset(file);
                    return publicUrl;
                  }}
                  onDuplicateProfile={async (targetSlug) => {
                    await duplicateProfileMutation.mutateAsync({
                      sourceProfileId: activeProfile.id,
                      newSlug: targetSlug,
                    });
                  }}
                  onRedeemCoupon={async (code) => {
                    await redeemCouponMutation.mutateAsync({ code });
                  }}
                  onDeleteProfile={() =>
                    deleteProfileMutation.mutate({ profileId: activeProfile.id })
                  }
                />
              ) : null}

              {activeTab === "billing" ? (
                <BillingPanel
                  userTimezone={effectiveUserTimezone}
                  userRole={user.role}
                />
              ) : null}
            </div>

            {/* Right Sticky Live Preview Pane */}
            <div className="lg:sticky lg:top-24 lg:col-span-5">
              <Card className="overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-4 py-3">
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5">
                      <button
                        type="button"
                        aria-label="Mobile preview"
                        onClick={() => setPreviewViewport("mobile")}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                          previewViewport === "mobile"
                            ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-2xs"
                            : "text-[var(--color-ink-secondary)]"
                        }`}
                      >
                        <Smartphone className="h-3.5 w-3.5" />
                        Mobile
                      </button>
                      <button
                        type="button"
                        aria-label="Desktop preview"
                        onClick={() => setPreviewViewport("desktop")}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                          previewViewport === "desktop"
                            ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-2xs"
                            : "text-[var(--color-ink-secondary)]"
                        }`}
                      >
                        <Monitor className="h-3.5 w-3.5" />
                        Desktop
                      </button>
                    </div>

                    <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5">
                      {(["FULL", "LITE"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPreviewModeOverride(m)}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                            previewMode === m
                              ? "bg-[var(--color-canvas)] text-[var(--color-ink)] shadow-2xs"
                              : "text-[var(--color-ink-secondary)]"
                          }`}
                        >
                          {m === "FULL" ? "Full" : "Lite"}
                        </button>
                      ))}
                    </div>
                  </div>

                  {liveProfilePath ? (
                    <a
                      href={liveProfilePath}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-brand)] hover:underline"
                    >
                      Open /{activeProfile.slug}
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : null}
                </div>

                <div className="bg-[var(--color-surface)] p-4">
                  <div
                    className={`ll-bio-preview-frame max-h-[680px] overflow-y-auto transition-all duration-200 ${
                      previewViewport === "mobile"
                        ? "mx-auto max-w-[390px] rounded-[28px] border-[6px] border-[var(--color-ink)] shadow-[var(--shadow-elevated)]"
                        : "w-full rounded-[var(--radius-lg)] border border-[var(--color-border)] shadow-[var(--shadow-card)]"
                    }`}
                  >
                    <ProfileRenderer
                      profile={{
                        id: activeProfile.id,
                        slug: effectiveSlug || activeProfile.slug,
                        displayName: effectiveDisplayName || activeProfile.displayName,
                        bio: effectiveBio,
                        avatarUrl: activeProfile.avatarUrl,
                        theme: effectiveTheme,
                        liteLinkIds: effectiveLiteLinkIds,
                        showShareButton: effectiveSettings.showShareButton,
                        showReportLink: true,
                        vcardEnabled: effectiveVcard.enabled,
                        wordmarkSvg: effectiveSettings.wordmarkEnabled
                          ? (effectiveSettings.wordmarkSvg ?? null)
                          : null,
                        aiChat: effectiveSettings.aiChat ?? null,
                      }}
                      tabs={effectiveTabs}
                      allowDirectTabUrls={isProPlan}
                      blocks={effectiveBlocks}
                      mode={previewMode}
                      appName={appName}
                      publicBaseUrl={publicBaseUrl}
                      liteMaxLinks={liteMaxLinks}
                      isPreview
                    />
                  </div>
                </div>
              </Card>
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
