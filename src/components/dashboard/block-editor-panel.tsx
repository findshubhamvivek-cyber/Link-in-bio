"use client";

import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Folder,
  GripVertical,
  ImagePlus,
  Link2,
  Minus,
  Pencil,
  Play,
  Plus,
  Save,
  Share2,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import type { EmbedProviderSpec } from "@/lib/renderer/embeds";
import type { SocialPlatformOption } from "@/lib/renderer/presets";
import type {
  BlockType,
  CustomStyles,
  DividerBlockData,
  FolderBlockData,
  LinkBlockData,
  LinkLayout,
  MediaBlockData,
  SocialsBlockData,
  TextBlockData,
  ThemeConfig,
} from "@/lib/schemas/bio";
import type { StudioBlock, StudioUploadConfig } from "./types";

const LINK_LAYOUT_OPTIONS: Array<{ id: LinkLayout; label: string }> = [
  { id: "button", label: "Button" },
  { id: "button_caption", label: "Button + Caption" },
  { id: "thumbnail_basic", label: "Thumbnail Row" },
  { id: "thumbnail_highlight", label: "Highlight Card" },
  { id: "grid_2", label: "2-Col Grid" },
  { id: "grid_3", label: "3-Col Grid" },
];

const BLOCK_TYPE_TABS: Array<{ id: BlockType; label: string; icon: typeof Link2 }> = [
  { id: "LINK", label: "Link", icon: Link2 },
  { id: "SOCIALS", label: "Socials", icon: Share2 },
  { id: "TEXT", label: "Text", icon: Type },
  { id: "DIVIDER", label: "Divider", icon: Minus },
  { id: "MEDIA", label: "Media", icon: Play },
  { id: "FOLDER", label: "Folder", icon: Folder },
];

export interface CreateBlockPayload {
  parentFolderId?: string | null;
  type: BlockType;
  layout?: string;
  title: string;
  url?: string | null;
  thumbnailUploadId?: string | null;
  data: unknown;
}

export interface UpdateBlockPayload {
  blockId: string;
  title?: string;
  url?: string | null;
  layout?: string;
  thumbnailUploadId?: string | null;
  parentFolderId?: string | null;
  data?: unknown;
  customStyles?: CustomStyles | null;
  isHidden?: boolean;
}

interface BlockEditorPanelProps {
  slug: string;
  blocks: StudioBlock[];
  activeTheme: ThemeConfig;
  socialPlatforms: SocialPlatformOption[];
  embedProviders: EmbedProviderSpec[];
  uploadConfig?: StudioUploadConfig;
  isCreating: boolean;
  isUpdating: boolean;
  isDeleting: boolean;
  blockError: string | null;
  onCreateBlock: (payload: CreateBlockPayload) => Promise<void>;
  onUpdateBlock: (payload: UpdateBlockPayload) => Promise<void>;
  onReorderBlocks: (parentFolderId: string | null, orderedBlockIds: string[]) => Promise<void>;
  onDeleteBlock: (blockId: string) => void;
  onUploadThumbnail?: (file: File) => Promise<{ uploadId: string; publicUrl: string }>;
}

interface BlockEditFormProps {
  block: StudioBlock;
  folders: StudioBlock[];
  activeTheme: ThemeConfig;
  socialPlatforms: SocialPlatformOption[];
  providerHint: string;
  uploadConfig?: StudioUploadConfig;
  isSaving: boolean;
  onCancel: () => void;
  onSave: (payload: UpdateBlockPayload) => Promise<void>;
  onUploadThumbnail?: (file: File) => Promise<{ uploadId: string; publicUrl: string }>;
}

function BlockEditForm({
  block,
  folders,
  activeTheme,
  socialPlatforms,
  providerHint,
  uploadConfig,
  isSaving,
  onCancel,
  onSave,
  onUploadThumbnail,
}: BlockEditFormProps) {
  const [title, setTitle] = useState(block.title);
  const [url, setUrl] = useState(block.url ?? "");
  const [layout, setLayout] = useState(block.layout);
  const [parentFolderId, setParentFolderId] = useState<string>(block.parentFolderId ?? "");
  const [thumbnailUploadId, setThumbnailUploadId] = useState<string | null>(
    block.thumbnailUploadId
  );
  const [thumbUploading, setThumbUploading] = useState(false);

  // Type-specific fields
  const linkData = block.type === "LINK" ? (block.data as LinkBlockData) : null;
  const [subtitle, setSubtitle] = useState(linkData?.subtitle ?? "");
  const [badge, setBadge] = useState(linkData?.badge ?? "");

  const socialsData = block.type === "SOCIALS" ? (block.data as SocialsBlockData) : null;
  const [socialItems, setSocialItems] = useState<SocialsBlockData["items"]>(
    socialsData?.items ?? []
  );

  const textData = block.type === "TEXT" ? (block.data as TextBlockData) : null;
  const [textBody, setTextBody] = useState(textData?.body ?? "");
  const [textAlign, setTextAlign] = useState<"left" | "center">(textData?.align ?? "left");

  const dividerData = block.type === "DIVIDER" ? (block.data as DividerBlockData) : null;
  const [dividerStyle, setDividerStyle] = useState<"line" | "space">(
    dividerData?.style ?? "line"
  );
  const [dividerLabel, setDividerLabel] = useState(dividerData?.label ?? "");

  const mediaData = block.type === "MEDIA" ? (block.data as MediaBlockData) : null;
  const [mediaUrl, setMediaUrl] = useState(mediaData?.sourceUrl ?? mediaData?.embedUrl ?? "");

  const folderData = block.type === "FOLDER" ? (block.data as FolderBlockData) : null;
  const [folderDesc, setFolderDesc] = useState(folderData?.description ?? "");
  const [folderOpen, setFolderOpen] = useState(folderData?.defaultOpen ?? false);

  // Optional per-block token overrides (strictly schema-bounded tokens, never raw CSS)
  const [enableCustomStyles, setEnableCustomStyles] = useState(Boolean(block.customStyles));
  const [customBg, setCustomBg] = useState(
    block.customStyles?.backgroundColor ?? activeTheme.surfaceColor
  );
  const [customText, setCustomText] = useState(
    block.customStyles?.textColor ?? activeTheme.textColor
  );
  const [customBorder, setCustomBorder] = useState(
    block.customStyles?.borderColor ?? activeTheme.borderColor
  );
  const [customRadius, setCustomRadius] = useState<"md" | "lg" | "pill" | "">(
    block.customStyles?.radius ?? ""
  );
  const [localError, setLocalError] = useState<string | null>(null);

  async function handleThumbUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadThumbnail) return;
    setThumbUploading(true);
    setLocalError(null);
    try {
      const uploaded = await onUploadThumbnail(file);
      setThumbnailUploadId(uploaded.uploadId);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Thumbnail upload failed.");
    } finally {
      setThumbUploading(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    let data: unknown = block.data;
    if (block.type === "LINK") {
      data = {
        v: 1,
        subtitle: subtitle.trim() || undefined,
        badge: badge.trim() || undefined,
        openInNewTab: linkData?.openInNewTab ?? true,
      };
    } else if (block.type === "SOCIALS") {
      const cleaned = socialItems
        .map((item) => ({ ...item, url: item.url.trim() }))
        .filter((item) => item.url.length > 0);
      if (cleaned.length === 0) {
        setLocalError("Add at least one social URL.");
        return;
      }
      data = { v: 1, items: cleaned };
    } else if (block.type === "TEXT") {
      data = { v: 1, body: textBody.trim(), align: textAlign };
    } else if (block.type === "DIVIDER") {
      data = {
        v: 1,
        style: dividerStyle,
        label: dividerStyle === "line" && dividerLabel.trim() ? dividerLabel.trim() : undefined,
      };
    } else if (block.type === "MEDIA") {
      data = { v: 1, sourceUrl: mediaUrl.trim() };
    } else if (block.type === "FOLDER") {
      data = {
        v: 1,
        defaultOpen: folderOpen,
        description: folderDesc.trim() || undefined,
      };
    }

    const customStyles: CustomStyles | null =
      enableCustomStyles && (block.type === "LINK" || block.type === "TEXT")
        ? {
            backgroundColor: customBg,
            textColor: customText,
            borderColor: customBorder,
            radius: customRadius || undefined,
          }
        : null;

    try {
      await onSave({
        blockId: block.id,
        title: title.trim(),
        url: block.type === "LINK" ? url.trim() : block.url,
        layout: block.type === "LINK" ? layout : block.layout,
        thumbnailUploadId: block.type === "LINK" ? thumbnailUploadId : undefined,
        parentFolderId: block.type === "FOLDER" ? null : parentFolderId || null,
        data,
        customStyles,
      });
      onCancel();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Could not update block.");
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-3 space-y-3 border-t border-[var(--color-border)] pt-3"
    >
      {block.type === "LINK" ? (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <Input
              placeholder="Link title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
            <Input
              type="url"
              placeholder="Destination URL"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <Input
              placeholder="Caption (optional)"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
            />
            <Input
              placeholder="Badge (e.g. New)"
              maxLength={32}
              value={badge}
              onChange={(e) => setBadge(e.target.value)}
            />
            <select
              aria-label="Link layout"
              value={layout}
              onChange={(e) => setLayout(e.target.value)}
              className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
            >
              {LINK_LAYOUT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          {uploadConfig?.configured && onUploadThumbnail ? (
            <div className="flex items-center gap-3 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-border-strong)] px-3 py-1.5 font-semibold hover:bg-[var(--color-surface)]">
                <ImagePlus className="h-3.5 w-3.5 text-[var(--color-brand)]" />
                <span>{thumbUploading ? "Uploading..." : "Upload thumbnail"}</span>
                <input
                  type="file"
                  className="sr-only"
                  accept={uploadConfig.allowedMimeTypes.join(",")}
                  disabled={thumbUploading}
                  onChange={handleThumbUpload}
                />
              </label>
              {thumbnailUploadId ? (
                <button
                  type="button"
                  onClick={() => setThumbnailUploadId(null)}
                  className="text-[var(--color-danger)] hover:underline cursor-pointer"
                >
                  Clear thumbnail
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {block.type === "SOCIALS" ? (
        <div className="space-y-2">
          {socialItems.map((item, idx) => (
            <div key={idx} className="flex flex-wrap items-center gap-2">
              <select
                value={item.platform}
                onChange={(e) =>
                  setSocialItems((prev) =>
                    prev.map((row, i) =>
                      i === idx ? { ...row, platform: e.target.value } : row
                    )
                  )
                }
                className="h-10 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs"
              >
                {socialPlatforms.map((platform) => (
                  <option key={platform.id} value={platform.id}>
                    {platform.label}
                  </option>
                ))}
              </select>
              <Input
                className="h-10 flex-1"
                placeholder="Profile URL or mailto:"
                value={item.url}
                onChange={(e) =>
                  setSocialItems((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, url: e.target.value } : row))
                  )
                }
                required
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setSocialItems((prev) => prev.filter((_, i) => i !== idx))
                }
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              setSocialItems((prev) => [
                ...prev,
                { platform: socialPlatforms[0]?.id ?? "website", url: "" },
              ])
            }
          >
            <Plus className="h-3.5 w-3.5" />
            Add social link
          </Button>
        </div>
      ) : null}

      {block.type === "TEXT" ? (
        <>
          <Input
            placeholder="Heading (optional)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <TextArea
            rows={3}
            value={textBody}
            onChange={(e) => setTextBody(e.target.value)}
            required
          />
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium text-[var(--color-ink-secondary)]">Alignment:</span>
            {(["left", "center"] as const).map((align) => (
              <button
                key={align}
                type="button"
                onClick={() => setTextAlign(align)}
                className={`rounded-full border px-3 py-1 font-semibold capitalize cursor-pointer ${
                  textAlign === align
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)]"
                }`}
              >
                {align}
              </button>
            ))}
          </div>
        </>
      ) : null}

      {block.type === "DIVIDER" ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <select
            value={dividerStyle}
            onChange={(e) => setDividerStyle(e.target.value as "line" | "space")}
            className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
          >
            <option value="line">Hairline separator</option>
            <option value="space">Vertical spacer</option>
          </select>
          {dividerStyle === "line" ? (
            <Input
              placeholder="Optional section label"
              maxLength={48}
              value={dividerLabel}
              onChange={(e) => setDividerLabel(e.target.value)}
            />
          ) : null}
        </div>
      ) : null}

      {block.type === "MEDIA" ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <Input
            placeholder="Title (optional)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Input
            type="url"
            placeholder={`Paste ${providerHint} URL`}
            value={mediaUrl}
            onChange={(e) => setMediaUrl(e.target.value)}
            required
          />
        </div>
      ) : null}

      {block.type === "FOLDER" ? (
        <div className="space-y-2.5">
          <Input
            placeholder="Folder title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          <Input
            placeholder="Short description (optional)"
            maxLength={160}
            value={folderDesc}
            onChange={(e) => setFolderDesc(e.target.value)}
          />
          <label className="flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={folderOpen}
              onChange={(e) => setFolderOpen(e.target.checked)}
              className="h-4 w-4 accent-[var(--color-brand)]"
            />
            Expanded by default on public page
          </label>
        </div>
      ) : null}

      {block.type !== "FOLDER" && folders.length > 0 ? (
        <div className="flex items-center gap-2 text-xs">
          <span className="font-medium text-[var(--color-ink-secondary)]">Folder:</span>
          <select
            value={parentFolderId}
            onChange={(e) => setParentFolderId(e.target.value)}
            className="h-9 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs"
          >
            <option value="">Top-level (not in a folder)</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.title || "Collection"}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {block.type === "LINK" || block.type === "TEXT" ? (
        <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
          <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-semibold">
            <span>Custom block color &amp; corner override</span>
            <input
              type="checkbox"
              checked={enableCustomStyles}
              onChange={(e) => setEnableCustomStyles(e.target.checked)}
              className="h-4 w-4 accent-[var(--color-brand)]"
            />
          </label>
          {enableCustomStyles ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-4">
              <label className="flex items-center justify-between gap-1 text-[11px]">
                <span>Fill</span>
                <input
                  type="color"
                  value={customBg}
                  onChange={(e) => setCustomBg(e.target.value)}
                  className="h-7 w-8 cursor-pointer rounded border border-[var(--color-border-strong)]"
                />
              </label>
              <label className="flex items-center justify-between gap-1 text-[11px]">
                <span>Text</span>
                <input
                  type="color"
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  className="h-7 w-8 cursor-pointer rounded border border-[var(--color-border-strong)]"
                />
              </label>
              <label className="flex items-center justify-between gap-1 text-[11px]">
                <span>Border</span>
                <input
                  type="color"
                  value={customBorder}
                  onChange={(e) => setCustomBorder(e.target.value)}
                  className="h-7 w-8 cursor-pointer rounded border border-[var(--color-border-strong)]"
                />
              </label>
              <select
                aria-label="Custom radius"
                value={customRadius}
                onChange={(e) =>
                  setCustomRadius(e.target.value as "md" | "lg" | "pill" | "")
                }
                className="h-8 rounded border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2 text-xs"
              >
                <option value="">Theme radius</option>
                <option value="md">Crisp</option>
                <option value="lg">Soft</option>
                <option value="pill">Pill</option>
              </select>
            </div>
          ) : null}
        </div>
      ) : null}

      {localError ? <p className="text-xs text-[var(--color-danger)]">{localError}</p> : null}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={isSaving}>
          <Save className="h-3.5 w-3.5" />
          {isSaving ? "Saving..." : "Save block"}
        </Button>
      </div>
    </form>
  );
}

interface SortableBlockRowProps {
  block: StudioBlock;
  index: number;
  total: number;
  childBlocks: StudioBlock[];
  allFolders: StudioBlock[];
  isEditing: boolean;
  editingBlockId: string | null;
  activeTheme: ThemeConfig;
  socialPlatforms: SocialPlatformOption[];
  providerHint: string;
  uploadConfig?: StudioUploadConfig;
  isUpdating: boolean;
  isDeleting: boolean;
  onStartEdit: (blockId: string | null) => void;
  onMoveStep: (index: number, direction: -1 | 1) => void;
  onToggleHidden: (block: StudioBlock) => void;
  onSaveEdit: (payload: UpdateBlockPayload) => Promise<void>;
  onDelete: (blockId: string) => void;
  onReorderChildren: (folderId: string, orderedIds: string[]) => Promise<void>;
  onQuickAddChild: (folderId: string) => void;
  onUploadThumbnail?: (file: File) => Promise<{ uploadId: string; publicUrl: string }>;
}

function SortableBlockRow({
  block,
  index,
  total,
  childBlocks,
  allFolders,
  isEditing,
  editingBlockId,
  activeTheme,
  socialPlatforms,
  providerHint,
  uploadConfig,
  isUpdating,
  isDeleting,
  onStartEdit,
  onMoveStep,
  onToggleHidden,
  onSaveEdit,
  onDelete,
  onReorderChildren,
  onQuickAddChild,
  onUploadThumbnail,
}: SortableBlockRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: block.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.65 : 1,
  };

  const subtitlePreview =
    block.type === "LINK"
      ? block.url
      : block.type === "MEDIA"
        ? (block.data as MediaBlockData).provider
        : block.type === "DIVIDER"
          ? (block.data as DividerBlockData).label || (block.data as DividerBlockData).style
          : block.type === "FOLDER"
            ? `${childBlocks.length} item${childBlocks.length === 1 ? "" : "s"}`
            : block.type === "SOCIALS"
              ? `${(block.data as SocialsBlockData).items.length} links`
              : (block.data as TextBlockData).body.slice(0, 64);

  const layoutLabel =
    block.type === "LINK"
      ? LINK_LAYOUT_OPTIONS.find((opt) => opt.id === block.layout)?.label ?? block.layout
      : null;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-3.5 shadow-2xs"
    >
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            aria-label="Drag to reorder"
            className="flex h-8 w-7 shrink-0 cursor-grab items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-ink-tertiary)] hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-4 w-4" />
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <PillBadge tone={block.type === "FOLDER" ? "brand" : "neutral"}>
                {block.type}
              </PillBadge>
              {layoutLabel ? (
                <span className="text-[11px] font-medium text-[var(--color-ink-secondary)]">
                  {layoutLabel}
                </span>
              ) : null}
              {block.isHidden ? <PillBadge tone="warning">Hidden</PillBadge> : null}
            </div>
            <p className="mt-1 truncate text-sm font-semibold">
              {block.title || (block.type === "DIVIDER" ? "Divider" : block.type)}
            </p>
            {subtitlePreview ? (
              <p className="truncate text-xs text-[var(--color-ink-secondary)]">
                {subtitlePreview}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="Move block up"
            disabled={index === 0}
            onClick={() => onMoveStep(index, -1)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] disabled:opacity-30 cursor-pointer"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Move block down"
            disabled={index === total - 1}
            onClick={() => onMoveStep(index, 1)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] disabled:opacity-30 cursor-pointer"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={isEditing ? "Close editor" : "Edit block"}
            onClick={() => onStartEdit(isEditing ? null : block.id)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={block.isHidden ? "Show block" : "Hide block"}
            onClick={() => onToggleHidden(block)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] cursor-pointer"
          >
            {block.isHidden ? (
              <Eye className="h-3.5 w-3.5" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            aria-label="Delete block"
            disabled={isDeleting}
            onClick={() => onDelete(block.id)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-danger)] hover:bg-[var(--color-danger-tint)] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {isEditing ? (
        <BlockEditForm
          key={block.id}
          block={block}
          folders={allFolders}
          activeTheme={activeTheme}
          socialPlatforms={socialPlatforms}
          providerHint={providerHint}
          uploadConfig={uploadConfig}
          isSaving={isUpdating}
          onCancel={() => onStartEdit(null)}
          onSave={onSaveEdit}
          onUploadThumbnail={onUploadThumbnail}
        />
      ) : null}

      {block.type === "FOLDER" ? (
        <div className="mt-3 space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--color-ink-secondary)]">
              Items inside {block.title || "folder"}
            </span>
            <button
              type="button"
              onClick={() => onQuickAddChild(block.id)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add item here
            </button>
          </div>

          {childBlocks.length === 0 ? (
            <p className="text-xs text-[var(--color-ink-secondary)]">
              No items in this folder yet.
            </p>
          ) : (
            <div className="space-y-2">
              {childBlocks.map((child, childIdx) => {
                const isEditingChild = editingBlockId === child.id;
                return (
                  <div
                    key={child.id}
                    className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <PillBadge tone="neutral">{child.type}</PillBadge>
                          <span className="truncate text-xs font-semibold">
                            {child.title || child.url || child.type}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          aria-label="Move folder item up"
                          disabled={childIdx === 0}
                          onClick={() => {
                            const next = arrayMove(childBlocks, childIdx, childIdx - 1);
                            void onReorderChildren(
                              block.id,
                              next.map((item) => item.id)
                            );
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Move folder item down"
                          disabled={childIdx === childBlocks.length - 1}
                          onClick={() => {
                            const next = arrayMove(childBlocks, childIdx, childIdx + 1);
                            void onReorderChildren(
                              block.id,
                              next.map((item) => item.id)
                            );
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Edit folder item"
                          onClick={() => onStartEdit(isEditingChild ? null : child.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Delete folder item"
                          onClick={() => onDelete(child.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--color-danger)] hover:bg-[var(--color-danger-tint)] cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {isEditingChild ? (
                      <BlockEditForm
                        key={child.id}
                        block={child}
                        folders={allFolders}
                        activeTheme={activeTheme}
                        socialPlatforms={socialPlatforms}
                        providerHint={providerHint}
                        uploadConfig={uploadConfig}
                        isSaving={isUpdating}
                        onCancel={() => onStartEdit(null)}
                        onSave={onSaveEdit}
                        onUploadThumbnail={onUploadThumbnail}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function BlockEditorPanel({
  slug,
  blocks,
  activeTheme,
  socialPlatforms,
  embedProviders,
  uploadConfig,
  isCreating,
  isUpdating,
  isDeleting,
  blockError,
  onCreateBlock,
  onUpdateBlock,
  onReorderBlocks,
  onDeleteBlock,
  onUploadThumbnail,
}: BlockEditorPanelProps) {
  const [blockType, setBlockType] = useState<BlockType>("LINK");
  const [targetFolderId, setTargetFolderId] = useState<string>("");
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);

  // Composer inputs
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [badge, setBadge] = useState("");
  const [linkLayout, setLinkLayout] = useState<LinkLayout>("button");
  const [composerThumbId, setComposerThumbId] = useState<string | null>(null);
  const [thumbUploading, setThumbUploading] = useState(false);

  const [socialDrafts, setSocialDrafts] = useState<Array<{ platform: string; url: string }>>([
    { platform: socialPlatforms[0]?.id ?? "instagram", url: "" },
  ]);
  const [textBody, setTextBody] = useState("");
  const [textAlign, setTextAlign] = useState<"left" | "center">("left");
  const [dividerStyle, setDividerStyle] = useState<"line" | "space">("line");
  const [dividerLabel, setDividerLabel] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [folderDesc, setFolderDesc] = useState("");
  const [folderDefaultOpen, setFolderDefaultOpen] = useState(false);
  const [composerLocalError, setComposerLocalError] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const folders = blocks.filter((b) => b.type === "FOLDER");
  const folderIdSet = new Set(folders.map((f) => f.id));
  const topLevelBlocks = blocks.filter(
    (b) => !b.parentFolderId || !folderIdSet.has(b.parentFolderId) || b.type === "FOLDER"
  );
  const childrenByFolder = new Map<string, StudioBlock[]>();
  for (const block of blocks) {
    if (block.parentFolderId && folderIdSet.has(block.parentFolderId) && block.type !== "FOLDER") {
      const list = childrenByFolder.get(block.parentFolderId) ?? [];
      list.push(block);
      childrenByFolder.set(block.parentFolderId, list);
    }
  }

  async function handleComposerThumb(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadThumbnail) return;
    setThumbUploading(true);
    setComposerLocalError(null);
    try {
      const uploaded = await onUploadThumbnail(file);
      setComposerThumbId(uploaded.uploadId);
    } catch (error) {
      setComposerLocalError(
        error instanceof Error ? error.message : "Could not upload thumbnail."
      );
    } finally {
      setThumbUploading(false);
    }
  }

  async function handleAddBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setComposerLocalError(null);

    const parentFolderId = blockType === "FOLDER" ? null : targetFolderId || null;

    let payload: CreateBlockPayload;
    if (blockType === "LINK") {
      payload = {
        parentFolderId,
        type: "LINK",
        layout: linkLayout,
        title: title.trim(),
        url: url.trim(),
        thumbnailUploadId: composerThumbId,
        data: {
          v: 1,
          subtitle: subtitle.trim() || undefined,
          badge: badge.trim() || undefined,
          openInNewTab: true,
        },
      };
    } else if (blockType === "SOCIALS") {
      const validItems = socialDrafts
        .map((item) => ({ platform: item.platform, url: item.url.trim() }))
        .filter((item) => item.url.length > 0);
      if (validItems.length === 0) {
        setComposerLocalError("Add at least one social URL.");
        return;
      }
      payload = {
        parentFolderId,
        type: "SOCIALS",
        title: title.trim() || "Socials",
        data: { v: 1, items: validItems },
      };
    } else if (blockType === "TEXT") {
      payload = {
        parentFolderId,
        type: "TEXT",
        title: title.trim(),
        data: { v: 1, body: textBody.trim(), align: textAlign },
      };
    } else if (blockType === "DIVIDER") {
      payload = {
        parentFolderId,
        type: "DIVIDER",
        title: dividerLabel.trim() || (dividerStyle === "space" ? "Spacer" : "Divider"),
        data: {
          v: 1,
          style: dividerStyle,
          label: dividerStyle === "line" && dividerLabel.trim() ? dividerLabel.trim() : undefined,
        },
      };
    } else if (blockType === "MEDIA") {
      payload = {
        parentFolderId,
        type: "MEDIA",
        title: title.trim(),
        data: { v: 1, sourceUrl: mediaUrl.trim() },
      };
    } else {
      payload = {
        parentFolderId: null,
        type: "FOLDER",
        title: title.trim() || "Collection",
        data: {
          v: 1,
          defaultOpen: folderDefaultOpen,
          description: folderDesc.trim() || undefined,
        },
      };
    }

    try {
      await onCreateBlock(payload);
      setTitle("");
      setUrl("");
      setSubtitle("");
      setBadge("");
      setComposerThumbId(null);
      setSocialDrafts([{ platform: socialPlatforms[0]?.id ?? "instagram", url: "" }]);
      setTextBody("");
      setDividerLabel("");
      setMediaUrl("");
      setFolderDesc("");
      setFolderDefaultOpen(false);
    } catch {
      // Error surfaced via blockError prop
    }
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = topLevelBlocks.findIndex((b) => b.id === active.id);
    const newIndex = topLevelBlocks.findIndex((b) => b.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(topLevelBlocks, oldIndex, newIndex);
    void onReorderBlocks(
      null,
      reordered.map((b) => b.id)
    );
  }

  function handleMoveTopLevel(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= topLevelBlocks.length) return;
    const reordered = arrayMove(topLevelBlocks, index, targetIndex);
    void onReorderBlocks(
      null,
      reordered.map((b) => b.id)
    );
  }

  const providerHint = embedProviders.map((p) => p.label).join(", ");

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div>
          <h2 className="text-lg font-bold tracking-[-0.02em]">Add block to @{slug}</h2>
          <p className="text-sm text-[var(--color-ink-secondary)]">
            Choose from 6 block types. Outbound links and media embeds are validated automatically.
          </p>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {BLOCK_TYPE_TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setBlockType(id);
                setComposerLocalError(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                blockType === id
                  ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)] text-[var(--color-brand-active)]"
                  : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        <form onSubmit={handleAddBlock} className="mt-4 space-y-3">
          {blockType === "LINK" ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  placeholder="Link title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
                <Input
                  type="url"
                  placeholder="Destination URL"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  required
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Input
                  placeholder="Optional caption"
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                />
                <Input
                  placeholder="Optional badge (e.g. New)"
                  maxLength={32}
                  value={badge}
                  onChange={(e) => setBadge(e.target.value)}
                />
                <select
                  aria-label="Link card layout"
                  value={linkLayout}
                  onChange={(e) => setLinkLayout(e.target.value as LinkLayout)}
                  className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
                >
                  {LINK_LAYOUT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      Layout: {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              {uploadConfig?.configured && onUploadThumbnail ? (
                <div className="flex items-center gap-3 text-xs">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-border-strong)] px-3 py-1.5 font-semibold hover:bg-[var(--color-surface)]">
                    <ImagePlus className="h-3.5 w-3.5 text-[var(--color-brand)]" />
                    <span>
                      {thumbUploading
                        ? "Uploading..."
                        : composerThumbId
                          ? "Thumbnail attached"
                          : "Attach thumbnail"}
                    </span>
                    <input
                      type="file"
                      className="sr-only"
                      accept={uploadConfig.allowedMimeTypes.join(",")}
                      disabled={thumbUploading}
                      onChange={handleComposerThumb}
                    />
                  </label>
                  {composerThumbId ? (
                    <button
                      type="button"
                      onClick={() => setComposerThumbId(null)}
                      className="text-[var(--color-danger)] hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          {blockType === "SOCIALS" ? (
            <div className="space-y-2">
              {socialDrafts.map((row, idx) => (
                <div key={idx} className="grid gap-2 sm:grid-cols-12">
                  <select
                    aria-label={`Social platform ${idx + 1}`}
                    value={row.platform}
                    onChange={(e) =>
                      setSocialDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, platform: e.target.value } : item
                        )
                      )
                    }
                    className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm sm:col-span-4"
                  >
                    {socialPlatforms.map((platform) => (
                      <option key={platform.id} value={platform.id}>
                        {platform.label}
                      </option>
                    ))}
                  </select>
                  <Input
                    className="sm:col-span-7"
                    placeholder="Profile URL or mailto:"
                    value={row.url}
                    onChange={(e) =>
                      setSocialDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, url: e.target.value } : item
                        )
                      )
                    }
                    required
                  />
                  {socialDrafts.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="sm:col-span-1"
                      onClick={() =>
                        setSocialDrafts((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  ) : null}
                </div>
              ))}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setSocialDrafts((prev) => [
                    ...prev,
                    { platform: socialPlatforms[prev.length % socialPlatforms.length]?.id ?? "website", url: "" },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add another social
              </Button>
            </div>
          ) : null}

          {blockType === "TEXT" ? (
            <>
              <Input
                placeholder="Optional heading"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <TextArea
                rows={3}
                placeholder="Write a short note or announcement..."
                value={textBody}
                onChange={(e) => setTextBody(e.target.value)}
                required
              />
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium text-[var(--color-ink-secondary)]">Alignment:</span>
                {(["left", "center"] as const).map((align) => (
                  <button
                    key={align}
                    type="button"
                    onClick={() => setTextAlign(align)}
                    className={`rounded-full border px-3 py-1 font-semibold capitalize cursor-pointer ${
                      textAlign === align
                        ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                        : "border-[var(--color-border-strong)] bg-[var(--color-canvas)]"
                    }`}
                  >
                    {align}
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {blockType === "DIVIDER" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <select
                aria-label="Divider style"
                value={dividerStyle}
                onChange={(e) => setDividerStyle(e.target.value as "line" | "space")}
                className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
              >
                <option value="line">Hairline separator</option>
                <option value="space">Vertical spacer</option>
              </select>
              {dividerStyle === "line" ? (
                <Input
                  placeholder="Optional section label (e.g. Featured)"
                  maxLength={48}
                  value={dividerLabel}
                  onChange={(e) => setDividerLabel(e.target.value)}
                />
              ) : null}
            </div>
          ) : null}

          {blockType === "MEDIA" ? (
            <>
              <Input
                placeholder="Media title (optional)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <Input
                type="url"
                placeholder={`Paste ${providerHint} share link`}
                value={mediaUrl}
                onChange={(e) => setMediaUrl(e.target.value)}
                required
              />
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Supported providers: {providerHint}. Rendered inside a sandboxed iframe.
              </p>
            </>
          ) : null}

          {blockType === "FOLDER" ? (
            <>
              <Input
                placeholder="Folder title (e.g. Portfolio & Resources)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
              <Input
                placeholder="Optional short description"
                maxLength={160}
                value={folderDesc}
                onChange={(e) => setFolderDesc(e.target.value)}
              />
              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={folderDefaultOpen}
                  onChange={(e) => setFolderDefaultOpen(e.target.checked)}
                  className="h-4 w-4 accent-[var(--color-brand)]"
                />
                Open accordion by default
              </label>
            </>
          ) : null}

          {blockType !== "FOLDER" && folders.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <span className="font-medium text-[var(--color-ink-secondary)]">
                Place inside:
              </span>
              <select
                aria-label="Target folder"
                value={targetFolderId}
                onChange={(e) => setTargetFolderId(e.target.value)}
                className="h-9 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs"
              >
                <option value="">Top of page</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    Folder: {folder.title || "Collection"}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {composerLocalError || blockError ? (
            <p className="text-sm text-[var(--color-danger)]">
              {composerLocalError ?? blockError}
            </p>
          ) : null}

          <Button type="submit" size="sm" disabled={isCreating}>
            <Plus className="h-4 w-4" />
            {isCreating ? "Adding..." : `Add ${blockType.toLowerCase()} block`}
          </Button>
        </form>
      </Card>

      <Card className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold tracking-[-0.02em]">
              Published order ({blocks.length})
            </h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Drag the grip handle or use arrows to reorder. Consecutive 2-col or 3-col grid links
              group automatically.
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          {topLevelBlocks.length === 0 ? (
            <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border-strong)] p-5 text-center text-sm text-[var(--color-ink-secondary)]">
              No blocks yet. Add your first link, folder, or media embed above.
            </p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={topLevelBlocks.map((b) => b.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="space-y-2.5">
                  {topLevelBlocks.map((block, index) => (
                    <SortableBlockRow
                      key={block.id}
                      block={block}
                      index={index}
                      total={topLevelBlocks.length}
                      childBlocks={childrenByFolder.get(block.id) ?? []}
                      allFolders={folders}
                      isEditing={editingBlockId === block.id}
                      editingBlockId={editingBlockId}
                      activeTheme={activeTheme}
                      socialPlatforms={socialPlatforms}
                      providerHint={providerHint}
                      uploadConfig={uploadConfig}
                      isUpdating={isUpdating}
                      isDeleting={isDeleting}
                      onStartEdit={setEditingBlockId}
                      onMoveStep={handleMoveTopLevel}
                      onToggleHidden={(b) =>
                        void onUpdateBlock({ blockId: b.id, isHidden: !b.isHidden })
                      }
                      onSaveEdit={onUpdateBlock}
                      onDelete={onDeleteBlock}
                      onReorderChildren={(folderId, orderedIds) =>
                        onReorderBlocks(folderId, orderedIds)
                      }
                      onQuickAddChild={(folderId) => {
                        setTargetFolderId(folderId);
                        setBlockType("LINK");
                      }}
                      onUploadThumbnail={onUploadThumbnail}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          )}
        </div>
      </Card>
    </div>
  );
}
