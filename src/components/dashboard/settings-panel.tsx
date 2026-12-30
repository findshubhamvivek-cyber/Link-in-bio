"use client";

import { Copy, ImagePlus, Save, Ticket, Trash2 } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import type {
  ProfileSettings,
  SeoConfig,
  TrackingPixelsConfig,
  VcardConfig,
} from "@/lib/schemas/bio";
import { InstagramSyncCard } from "./instagram-sync-card";
import type { StudioProfile, StudioUploadConfig } from "./types";

interface SettingsPanelProps {
  profile: StudioProfile;
  appName: string;
  liteMaxLinks: number;
  couponPrefix: string;
  isLiteMode: boolean;
  isProPlan: boolean;
  canDuplicate: boolean;
  existingPromoGrant: {
    plan: "STARTER" | "PRO";
    durationDays: number;
    grantedUntil: Date | string;
    source: "CLAIM" | "COUPON";
  } | null;
  uploadConfig?: StudioUploadConfig;
  slugValue: string;
  displayNameValue: string;
  bioValue: string;
  seoTitleValue: string;
  seoDescriptionValue: string;
  seoOgImageUrlValue: string;
  metaPixelIdValue: string;
  gaMeasurementIdValue: string;
  showShareButtonValue: boolean;
  vcardValue: VcardConfig;
  liteLinkIdsValue: string[];
  isSaving: boolean;
  isDeleting: boolean;
  isDuplicating: boolean;
  isRedeemingCoupon: boolean;
  avatarUploading: boolean;
  message: string | null;
  onSlugChange: (value: string) => void;
  onDisplayNameChange: (value: string) => void;
  onBioChange: (value: string) => void;
  onSeoChange: (next: Partial<SeoConfig>) => void;
  onTrackingPixelsChange: (next: Partial<TrackingPixelsConfig>) => void;
  onSettingsChange: (next: Partial<ProfileSettings>) => void;
  onVcardChange: (next: Partial<VcardConfig>) => void;
  onToggleLiteLink: (blockId: string) => void;
  onSaveProfile: (event: FormEvent<HTMLFormElement>) => void;
  onAvatarChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemoveAvatar: () => void;
  onUploadImage?: (file: File) => Promise<string>;
  onDuplicateProfile: (newSlug: string) => Promise<void>;
  onRedeemCoupon: (code: string) => Promise<void>;
  onDeleteProfile: () => void;
}

export function SettingsPanel({
  profile,
  appName,
  liteMaxLinks,
  couponPrefix,
  isLiteMode,
  isProPlan,
  canDuplicate,
  existingPromoGrant,
  uploadConfig,
  slugValue,
  displayNameValue,
  bioValue,
  seoTitleValue,
  seoDescriptionValue,
  seoOgImageUrlValue,
  metaPixelIdValue,
  gaMeasurementIdValue,
  showShareButtonValue,
  vcardValue,
  liteLinkIdsValue,
  isSaving,
  isDeleting,
  isDuplicating,
  isRedeemingCoupon,
  avatarUploading,
  message,
  onSlugChange,
  onDisplayNameChange,
  onBioChange,
  onSeoChange,
  onTrackingPixelsChange,
  onSettingsChange,
  onVcardChange,
  onToggleLiteLink,
  onSaveProfile,
  onAvatarChange,
  onRemoveAvatar,
  onUploadImage,
  onDuplicateProfile,
  onRedeemCoupon,
  onDeleteProfile,
}: SettingsPanelProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dupSlug, setDupSlug] = useState("");
  const [dupFeedback, setDupFeedback] = useState<string | null>(null);
  const [couponCode, setCouponCode] = useState("");
  const [couponFeedback, setCouponFeedback] = useState<string | null>(null);
  const [ogUploading, setOgUploading] = useState(false);

  const linkBlocks = profile.blocks.filter((b) => b.type === "LINK" && !b.isHidden);

  async function handleOgImageUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadImage) return;
    setOgUploading(true);
    try {
      const publicUrl = await onUploadImage(file);
      onSeoChange({ ogImageUrl: publicUrl });
    } finally {
      setOgUploading(false);
    }
  }

  async function handleDuplicateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDupFeedback(null);
    try {
      await onDuplicateProfile(dupSlug.trim());
      setDupSlug("");
      setDupFeedback("Profile duplicated.");
    } catch (err) {
      setDupFeedback(err instanceof Error ? err.message : "Could not duplicate profile.");
    }
  }

  async function handleRedeemSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCouponFeedback(null);
    try {
      await onRedeemCoupon(couponCode.trim());
      setCouponCode("");
      setCouponFeedback("Promo code applied to your workspace.");
    } catch (err) {
      setCouponFeedback(err instanceof Error ? err.message : "Could not redeem promo code.");
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={onSaveProfile} className="space-y-6">
        <Card className={`space-y-5 p-6 ${isLiteMode ? "opacity-65" : ""}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold tracking-[-0.02em]">Profile identity</h2>
              <p className="text-sm text-[var(--color-ink-secondary)]">
                Renaming your handle automatically keeps a 90-day 301 redirect from your previous URL.
              </p>
            </div>

            <div className="flex items-center gap-2">
              {profile.avatarUrl ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onRemoveAvatar}
                  disabled={isSaving || isLiteMode}
                >
                  Remove photo
                </Button>
              ) : null}
              <label
                className={`inline-flex items-center gap-2 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3.5 py-2 text-xs font-semibold transition-colors ${
                  uploadConfig?.configured && !isLiteMode
                    ? "cursor-pointer hover:bg-[var(--color-surface)]"
                    : "cursor-not-allowed opacity-60"
                }`}
                title={
                  isLiteMode
                    ? "Reactivate your plan to upload media"
                    : uploadConfig?.configured
                      ? "Upload avatar image"
                      : "Configure Cloudflare R2 credentials in .env to enable direct image uploads"
                }
              >
                <ImagePlus className="h-3.5 w-3.5 text-[var(--color-brand)]" />
                <span>{avatarUploading ? "Uploading..." : "Upload avatar"}</span>
                <input
                  type="file"
                  className="sr-only"
                  accept={uploadConfig?.allowedMimeTypes.join(",") ?? "image/*"}
                  disabled={!uploadConfig?.configured || avatarUploading || isLiteMode}
                  onChange={onAvatarChange}
                />
              </label>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="settings-slug"
                className="block text-xs font-medium text-[var(--color-ink-secondary)]"
              >
                Handle
              </label>
              <Input
                id="settings-slug"
                value={slugValue}
                disabled={isLiteMode}
                onChange={(e) => onSlugChange(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="settings-display-name"
                className="block text-xs font-medium text-[var(--color-ink-secondary)]"
              >
                Display name
              </label>
              <Input
                id="settings-display-name"
                value={displayNameValue}
                disabled={isLiteMode}
                onChange={(e) => onDisplayNameChange(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="settings-bio"
              className="block text-xs font-medium text-[var(--color-ink-secondary)]"
            >
              Short bio
            </label>
            <TextArea
              id="settings-bio"
              rows={2}
              disabled={isLiteMode}
              placeholder="A short introduction shown beneath your name"
              value={bioValue}
              onChange={(e) => onBioChange(e.target.value)}
            />
          </div>
        </Card>

        <Card className={`space-y-4 p-6 ${isLiteMode ? "opacity-65" : ""}`}>
          <div>
            <h3 className="text-base font-bold tracking-[-0.02em]">SEO &amp; page controls</h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Customize how your page appears in search results and link previews.
            </p>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="settings-seo-title"
              className="block text-xs font-medium text-[var(--color-ink-secondary)]"
            >
              Meta title (optional)
            </label>
            <Input
              id="settings-seo-title"
              maxLength={120}
              disabled={isLiteMode}
              placeholder={`${displayNameValue || profile.displayName} | ${appName}`}
              value={seoTitleValue}
              onChange={(e) =>
                onSeoChange({ title: e.target.value.length > 0 ? e.target.value : undefined })
              }
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="settings-seo-desc"
              className="block text-xs font-medium text-[var(--color-ink-secondary)]"
            >
              Meta description (optional)
            </label>
            <TextArea
              id="settings-seo-desc"
              rows={2}
              maxLength={240}
              disabled={isLiteMode}
              placeholder="Brief description for search engines and social shares"
              value={seoDescriptionValue}
              onChange={(e) =>
                onSeoChange({
                  description: e.target.value.length > 0 ? e.target.value : undefined,
                })
              }
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="settings-seo-og"
                className="block text-xs font-medium text-[var(--color-ink-secondary)]"
              >
                Social share image URL (Open Graph, optional)
              </label>
              {onUploadImage && uploadConfig?.configured && !isLiteMode ? (
                <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[var(--color-brand)] hover:underline">
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>{ogUploading ? "Uploading..." : "Upload image"}</span>
                  <input
                    type="file"
                    className="sr-only"
                    accept={uploadConfig.allowedMimeTypes.join(",")}
                    disabled={ogUploading}
                    onChange={(e) => void handleOgImageUpload(e)}
                  />
                </label>
              ) : null}
            </div>
            <Input
              id="settings-seo-og"
              type="url"
              disabled={isLiteMode}
              placeholder="https://... (defaults to your profile avatar)"
              value={seoOgImageUrlValue}
              onChange={(e) =>
                onSeoChange({
                  ogImageUrl: e.target.value.trim().length > 0 ? e.target.value.trim() : undefined,
                })
              }
            />
          </div>

          <div className="space-y-2.5 border-t border-[var(--color-border)] pt-4">
            <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
              <span>Show Share button on public page</span>
              <input
                type="checkbox"
                disabled={isLiteMode}
                checked={showShareButtonValue}
                onChange={(e) => onSettingsChange({ showShareButton: e.target.checked })}
                className="h-4 w-4 accent-[var(--color-brand)]"
              />
            </label>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              A Trust &amp; Safety Report link is always shown in the public page footer.
            </p>
          </div>
        </Card>

        <Card className={`space-y-4 p-6 ${isLiteMode ? "opacity-65" : ""}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold tracking-[-0.02em]">
                Digital business card (vCard .vcf)
              </h3>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Add a 1-tap &ldquo;Save contact&rdquo; button on your page serving{" "}
                <span className="font-mono">/{profile.slug}/vcf</span>.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                disabled={isLiteMode}
                checked={Boolean(vcardValue.enabled)}
                onChange={(e) => onVcardChange({ enabled: e.target.checked })}
                className="h-4 w-4 accent-[var(--color-brand)]"
              />
              Enable vCard
            </label>
          </div>

          {vcardValue.enabled ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                disabled={isLiteMode}
                placeholder="Full name (defaults to Display name)"
                value={vcardValue.fullName ?? ""}
                onChange={(e) =>
                  onVcardChange({ fullName: e.target.value.trim() || undefined })
                }
              />
              <Input
                disabled={isLiteMode}
                placeholder="Company / Studio"
                value={vcardValue.organization ?? ""}
                onChange={(e) =>
                  onVcardChange({ organization: e.target.value.trim() || undefined })
                }
              />
              <Input
                disabled={isLiteMode}
                placeholder="Job title / Role"
                value={vcardValue.jobTitle ?? ""}
                onChange={(e) =>
                  onVcardChange({ jobTitle: e.target.value.trim() || undefined })
                }
              />
              <Input
                type="email"
                disabled={isLiteMode}
                placeholder="Contact email"
                value={vcardValue.email ?? ""}
                onChange={(e) =>
                  onVcardChange({ email: e.target.value.trim() || undefined })
                }
              />
              <Input
                disabled={isLiteMode}
                placeholder="Phone (e.g. +91 98765 43210)"
                value={vcardValue.phone ?? ""}
                onChange={(e) =>
                  onVcardChange({ phone: e.target.value.trim() || undefined })
                }
              />
              <Input
                type="url"
                disabled={isLiteMode}
                placeholder="Website https://..."
                value={vcardValue.website ?? ""}
                onChange={(e) =>
                  onVcardChange({ website: e.target.value.trim() || undefined })
                }
              />
              <Input
                disabled={isLiteMode}
                placeholder="City / Location"
                value={vcardValue.location ?? ""}
                onChange={(e) =>
                  onVcardChange({ location: e.target.value.trim() || undefined })
                }
              />
              <Input
                disabled={isLiteMode}
                placeholder="Short contact note"
                value={vcardValue.note ?? ""}
                onChange={(e) =>
                  onVcardChange({ note: e.target.value.trim() || undefined })
                }
              />
            </div>
          ) : null}
        </Card>

        <Card className={`space-y-4 p-6 ${isLiteMode || !isProPlan ? "opacity-65" : ""}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-bold tracking-[-0.02em]">
                Tracking pixels (consent-gated)
              </h3>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Optional Meta Pixel or Google Analytics 4 IDs. Visitors are shown an explicit opt-in
                consent bar before any third-party script loads.
                {!isProPlan
                  ? " Tracking pixels require the Pro plan."
                  : " Pixels are disabled in Lite mode."}
              </p>
            </div>
            {!isProPlan ? <PillBadge tone="brand">Pro plan</PillBadge> : null}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="settings-meta-pixel"
                className="block text-xs font-medium text-[var(--color-ink-secondary)]"
              >
                Meta Pixel ID (numeric)
              </label>
              <Input
                id="settings-meta-pixel"
                disabled={isLiteMode || !isProPlan}
                placeholder="123456789012345"
                value={metaPixelIdValue}
                onChange={(e) =>
                  onTrackingPixelsChange({
                    metaPixelId: e.target.value.trim() || undefined,
                  })
                }
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="settings-ga-id"
                className="block text-xs font-medium text-[var(--color-ink-secondary)]"
              >
                Google Analytics 4 ID
              </label>
              <Input
                id="settings-ga-id"
                disabled={isLiteMode || !isProPlan}
                placeholder="G-XXXXXXXXXX"
                value={gaMeasurementIdValue}
                onChange={(e) =>
                  onTrackingPixelsChange({
                    gaMeasurementId: e.target.value.trim().toUpperCase() || undefined,
                  })
                }
              />
            </div>
          </div>
        </Card>

        <Card className="space-y-4 p-6">
          <div>
            <h3 className="text-base font-bold tracking-[-0.02em]">
              Lite mode featured links ({liteLinkIdsValue.length}/{liteMaxLinks})
            </h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              If your plan ever lapses, your page stays online in Lite mode with a &ldquo;Made
              with {appName}&rdquo; badge and up to {liteMaxLinks} chosen links.
              {isLiteMode
                ? ` You can update these ${liteMaxLinks} links even while in Lite mode.`
                : ""}
            </p>
          </div>

          {linkBlocks.length === 0 ? (
            <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-3 text-xs text-[var(--color-ink-secondary)]">
              Add visible Link blocks in the Content tab to pick your Lite mode links.
            </p>
          ) : (
            <div className="space-y-2">
              {linkBlocks.map((link) => {
                const checked = liteLinkIdsValue.includes(link.id);
                const atCap = !checked && liteLinkIdsValue.length >= liteMaxLinks;
                return (
                  <label
                    key={link.id}
                    className={`flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] px-3.5 py-2.5 text-sm ${
                      atCap ? "opacity-50" : "cursor-pointer hover:bg-[var(--color-surface)]"
                    }`}
                  >
                    <span className="truncate font-medium">{link.title || link.url}</span>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={atCap}
                      onChange={() => onToggleLiteLink(link.id)}
                      className="h-4 w-4 accent-[var(--color-brand)]"
                    />
                  </label>
                );
              })}
            </div>
          )}
        </Card>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-4">
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" disabled={isSaving}>
              <Save className="h-4 w-4" />
              {isSaving
                ? "Saving..."
                : isLiteMode
                  ? "Save featured Lite links"
                  : "Save settings"}
            </Button>
            {message ? (
              <span className="text-xs font-medium text-[var(--color-ink-secondary)]">
                {message}
              </span>
            ) : null}
          </div>

          {!isLiteMode ? (
            confirmDelete ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={isDeleting}
                  onClick={onDeleteProfile}
                >
                  Confirm delete
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="h-4 w-4" />
                Delete profile
              </Button>
            )
          ) : null}
        </div>
      </form>

      {/* Instagram Business Auto-Sync Card */}
      <InstagramSyncCard profileId={profile.id} isLiteMode={isLiteMode} />

      {/* Duplicate Profile Card */}
      {canDuplicate && !isLiteMode ? (
        <Card className="p-6 space-y-3">
          <div>
            <h3 className="text-base font-bold tracking-[-0.02em]">Duplicate this page</h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Copy theme, settings, folders, and blocks from @{profile.slug} into a new handle.
            </p>
          </div>
          <form onSubmit={handleDuplicateSubmit} className="flex flex-wrap items-center gap-2.5">
            <Input
              className="max-w-xs"
              placeholder="New handle for copy"
              value={dupSlug}
              onChange={(e) => setDupSlug(e.target.value)}
              required
            />
            <Button type="submit" variant="secondary" size="sm" disabled={isDuplicating}>
              <Copy className="h-3.5 w-3.5" />
              {isDuplicating ? "Duplicating..." : "Duplicate profile"}
            </Button>
          </form>
          {dupFeedback ? (
            <p className="text-xs text-[var(--color-ink-secondary)]">{dupFeedback}</p>
          ) : null}
        </Card>
      ) : null}

      {/* Standalone Promo Code Redemption Card */}
      <Card className="p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold tracking-[-0.02em]">Promo code</h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              One promotional grant is allowed per workspace.
            </p>
          </div>
          {existingPromoGrant ? (
            <PillBadge tone="success">
              {existingPromoGrant.plan} ({existingPromoGrant.durationDays}d) active through{" "}
              {new Date(existingPromoGrant.grantedUntil).toLocaleDateString()}
            </PillBadge>
          ) : null}
        </div>

        {!existingPromoGrant ? (
          <form onSubmit={handleRedeemSubmit} className="flex flex-wrap items-center gap-2.5">
            <Input
              className="max-w-xs font-mono"
              placeholder={`${couponPrefix}-XXXX-XXXX`}
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
              required
            />
            <Button type="submit" variant="secondary" size="sm" disabled={isRedeemingCoupon}>
              <Ticket className="h-3.5 w-3.5" />
              {isRedeemingCoupon ? "Applying..." : "Redeem code"}
            </Button>
          </form>
        ) : null}

        {couponFeedback ? (
          <p className="text-xs text-[var(--color-ink-secondary)]">{couponFeedback}</p>
        ) : null}
      </Card>
    </div>
  );
}
