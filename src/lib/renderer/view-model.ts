import socialPlatformsData from "../../../data/social-platforms.json";
import { sanitizeWordmarkSvg } from "@/lib/ai/svg-sanitizer";
import type {
  AnnounceBlockData,
  BlockData,
  BlockType,
  CustomStyles,
  ProfileAiChatConfig,
  PublicGateSummary,
  ThemeConfig,
} from "@/lib/schemas/bio";
import { isBlockWithinScheduleWindow } from "@/lib/scheduling/window";

export interface RenderableTab {
  id: string;
  slug: string;
  label: string;
  isDefault: boolean;
  isVisible: boolean;
}

export interface RenderableFileMeta {
  filename: string;
  size: number;
  mime: string;
}

export interface RenderableBlock {
  id: string;
  tabId?: string | null;
  parentFolderId?: string | null;
  type: BlockType;
  layout: string;
  title: string;
  url: string | null;
  thumbnailUrl?: string | null;
  fileUploadId?: string | null;
  fileMeta?: RenderableFileMeta | null;
  data: BlockData;
  customStyles: CustomStyles | null;
  gate?: PublicGateSummary | null;
  publishAt?: Date | string | null;
  unpublishAt?: Date | string | null;
  isHidden: boolean;
}

export interface RenderableProfile {
  id: string;
  slug: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  theme: ThemeConfig;
  liteLinkIds: string[];
  showShareButton: boolean;
  showReportLink: boolean;
  vcardEnabled?: boolean;
  wordmarkSvg?: string | null;
  aiChat?: Pick<ProfileAiChatConfig, "enabled" | "greeting" | "suggestedPrompts"> | null;
}

export interface ProfileRenderModelInput {
  profile: RenderableProfile;
  blocks: RenderableBlock[];
  tabs?: RenderableTab[];
  activeTabSlug?: string | null;
  allowDirectTabUrls?: boolean;
  isCustomDomain?: boolean;
  servingHost?: string;
  mode: "FULL" | "LITE";
  appName: string;
  publicBaseUrl: string;
  liteMaxLinks: number;
  isPreview?: boolean;
  now?: Date;
}

export type RenderNode =
  | { kind: "block"; block: RenderableBlock }
  | { kind: "grid"; columns: 2 | 3; items: RenderableBlock[] }
  | { kind: "carousel"; items: RenderableBlock[] }
  | { kind: "folder"; block: RenderableBlock; children: RenderNode[] };

export interface RenderableTabSection {
  tab: RenderableTab;
  isActive: boolean;
  href: string | null;
  nodes: RenderNode[];
}

export const SOCIAL_LABELS: Record<string, string> = Object.fromEntries(
  (socialPlatformsData as Array<{ id: string; label: string }>).map((item) => [
    item.id,
    item.label,
  ])
);

export function selectLiteBlocks(
  blocks: RenderableBlock[],
  liteLinkIds: string[],
  liteMaxLinks: number
): RenderableBlock[] {
  // Lite mode excludes scheduled blocks and gated blocks per v1.1 degradation rules
  const visible = blocks.filter(
    (b) => !b.isHidden && !b.gate && !b.publishAt && !b.unpublishAt
  );
  const socials = visible.filter((b) => b.type === "SOCIALS").slice(0, 1);
  const linkBlocks = visible.filter((b) => b.type === "LINK");

  let chosenLinks: RenderableBlock[];
  if (liteLinkIds.length > 0) {
    const byId = new Map(linkBlocks.map((b) => [b.id, b]));
    chosenLinks = liteLinkIds
      .map((id) => byId.get(id))
      .filter((b): b is RenderableBlock => Boolean(b))
      .slice(0, liteMaxLinks);
    if (chosenLinks.length < liteMaxLinks) {
      const chosenSet = new Set(chosenLinks.map((b) => b.id));
      for (const link of linkBlocks) {
        if (!chosenSet.has(link.id) && chosenLinks.length < liteMaxLinks) {
          chosenLinks.push(link);
        }
      }
    }
  } else {
    chosenLinks = linkBlocks.slice(0, liteMaxLinks);
  }

  return [...socials, ...chosenLinks];
}

function groupBlocksIntoNodes(
  flatBlocks: RenderableBlock[],
  childrenByFolderId: Map<string, RenderableBlock[]>,
  allowCollections: boolean
): RenderNode[] {
  const nodes: RenderNode[] = [];
  let idx = 0;

  while (idx < flatBlocks.length) {
    const block = flatBlocks[idx];

    if (
      allowCollections &&
      block.type === "LINK" &&
      (block.layout === "grid_2" || block.layout === "grid_3")
    ) {
      const gridLayout = block.layout;
      const columns: 2 | 3 = gridLayout === "grid_2" ? 2 : 3;
      const items: RenderableBlock[] = [block];
      let nextIdx = idx + 1;
      while (
        nextIdx < flatBlocks.length &&
        flatBlocks[nextIdx].type === "LINK" &&
        flatBlocks[nextIdx].layout === gridLayout
      ) {
        items.push(flatBlocks[nextIdx]);
        nextIdx += 1;
      }
      nodes.push({ kind: "grid", columns, items });
      idx = nextIdx;
      continue;
    }

    if (allowCollections && block.type === "LINK" && block.layout === "carousel") {
      const items: RenderableBlock[] = [block];
      let nextIdx = idx + 1;
      while (
        nextIdx < flatBlocks.length &&
        flatBlocks[nextIdx].type === "LINK" &&
        flatBlocks[nextIdx].layout === "carousel"
      ) {
        items.push(flatBlocks[nextIdx]);
        nextIdx += 1;
      }
      nodes.push({ kind: "carousel", items });
      idx = nextIdx;
      continue;
    }

    if (block.type === "FOLDER") {
      const rawChildren = childrenByFolderId.get(block.id) ?? [];
      const childNodes = groupBlocksIntoNodes(rawChildren, new Map(), allowCollections);
      nodes.push({ kind: "folder", block, children: childNodes });
      idx += 1;
      continue;
    }

    nodes.push({ kind: "block", block });
    idx += 1;
  }

  return nodes;
}

function buildNodesForSubset(subset: RenderableBlock[]): RenderNode[] {
  const folderIds = new Set(
    subset.filter((b) => b.type === "FOLDER").map((b) => b.id)
  );
  const childrenByFolder = new Map<string, RenderableBlock[]>();
  const topLevel: RenderableBlock[] = [];

  for (const block of subset) {
    if (
      block.parentFolderId &&
      folderIds.has(block.parentFolderId) &&
      block.type !== "FOLDER"
    ) {
      const list = childrenByFolder.get(block.parentFolderId) ?? [];
      list.push(block);
      childrenByFolder.set(block.parentFolderId, list);
    } else if (!block.parentFolderId) {
      topLevel.push(block);
    }
  }

  return groupBlocksIntoNodes(topLevel, childrenByFolder, true);
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function buildProfileViewModel(input: ProfileRenderModelInput) {
  const isLite = input.mode === "LITE";
  const theme = input.profile.theme;

  let visibleBlocks: RenderableBlock[];
  let renderNodes: RenderNode[];
  let tabSections: RenderableTabSection[] = [];
  let pinnedSocialsBlock: RenderableBlock | null = null;
  let popupBlock: RenderableBlock | null = null;

  const socialsPosition = isLite ? "inline" : (theme.socialIconsPosition ?? "inline");
  const hiddenTabIds = new Set(
    (input.tabs ?? []).filter((t) => !t.isVisible).map((t) => t.id)
  );
  const nonHiddenTabBlocks =
    hiddenTabIds.size > 0
      ? input.blocks.filter((b) => !b.tabId || !hiddenTabIds.has(b.tabId))
      : input.blocks;

  if (isLite) {
    visibleBlocks = selectLiteBlocks(
      nonHiddenTabBlocks,
      input.profile.liteLinkIds,
      input.liteMaxLinks
    );
    renderNodes = visibleBlocks.map((block) => ({ kind: "block", block }));
  } else {
    const evalNow = input.now ?? new Date();
    visibleBlocks = nonHiddenTabBlocks.filter(
      (b) => !b.isHidden && (input.isPreview || isBlockWithinScheduleWindow(b, evalNow))
    );

    let flowBlocks = visibleBlocks;
    if (socialsPosition === "top" || socialsPosition === "bottom") {
      const firstSocial = flowBlocks.find(
        (b) => b.type === "SOCIALS" && !b.parentFolderId
      );
      if (firstSocial) {
        pinnedSocialsBlock = firstSocial;
        flowBlocks = flowBlocks.filter((b) => b.id !== firstSocial.id);
      }
    }

    const firstPopup = flowBlocks.find(
      (b) =>
        b.type === "ANNOUNCE" &&
        !b.parentFolderId &&
        (b.data as AnnounceBlockData).style === "popup"
    );
    if (firstPopup) {
      popupBlock = firstPopup;
      flowBlocks = flowBlocks.filter((b) => b.id !== firstPopup.id);
    }

    const visibleTabs = (input.tabs ?? []).filter((t) => t.isVisible);
    if (visibleTabs.length >= 2) {
      const defaultTab = visibleTabs.find((t) => t.isDefault) ?? visibleTabs[0];
      const requestedSlug = input.activeTabSlug?.trim().toLowerCase() ?? null;
      const activeTab =
        (requestedSlug
          ? visibleTabs.find((t) => t.slug.toLowerCase() === requestedSlug)
          : null) ?? defaultTab;
      const validTabIds = new Set(visibleTabs.map((t) => t.id));

      tabSections = visibleTabs.map((tab) => {
        const tabBlocks = flowBlocks.filter((b) => {
          if (!b.tabId || !validTabIds.has(b.tabId)) {
            return tab.id === defaultTab.id;
          }
          return b.tabId === tab.id;
        });
        const href = input.allowDirectTabUrls
          ? input.isCustomDomain
            ? tab.id === defaultTab.id
              ? "/"
              : `/${encodeURIComponent(tab.slug)}`
            : tab.id === defaultTab.id
              ? `/${encodeURIComponent(input.profile.slug)}`
              : `/${encodeURIComponent(input.profile.slug)}/${encodeURIComponent(tab.slug)}`
          : null;
        return {
          tab,
          isActive: tab.id === activeTab.id,
          href,
          nodes: buildNodesForSubset(tabBlocks),
        };
      });

      const activeSection = tabSections.find((s) => s.isActive) ?? tabSections[0];
      renderNodes = activeSection?.nodes ?? [];
    } else {
      renderNodes = buildNodesForSubset(flowBlocks);
    }
  }

  const hasMediaEmbeds = !isLite && visibleBlocks.some((b) => b.type === "MEDIA");
  const hasCountdown = !isLite && visibleBlocks.some((b) => b.type === "COUNTDOWN");
  const hasForm = !isLite && visibleBlocks.some((b) => b.type === "FORM");
  const hasTabs = !isLite && tabSections.length >= 2;
  const hasPopup = !isLite && Boolean(popupBlock);
  const hasGates = !isLite && visibleBlocks.some((b) => Boolean(b.gate));

  const radiusClass =
    isLite || theme.buttonRadius === "lg"
      ? "ll-radius-lg"
      : theme.buttonRadius === "pill"
        ? "ll-radius-pill"
        : "ll-radius-md";

  const baseButtonStyle = isLite
    ? "ll-btn-shadow"
    : theme.buttonStyle === "outline"
      ? "ll-btn-outline"
      : theme.buttonStyle === "flat"
        ? "ll-btn-flat"
        : theme.buttonStyle === "concave"
          ? "ll-btn-concave"
          : theme.buttonStyle === "convex"
            ? "ll-btn-convex"
            : theme.buttonStyle === "frosted_glass"
              ? "ll-btn-glass"
              : "ll-btn-shadow";

  const hardShadowClass = !isLite && theme.buttonHardShadow ? " ll-btn-hard-shadow" : "";
  const effectClass =
    !isLite && theme.attentionEffect && theme.attentionEffect !== "none"
      ? ` ll-fx-${theme.attentionEffect}`
      : "";
  const buttonVariantClass = `${baseButtonStyle}${hardShadowClass}${effectClass}`;

  const headerLayout = isLite ? "classic" : theme.headerLayout;
  const enableSheet = !isLite && Boolean(theme.enableSheet);
  const vcardEnabled = !isLite && Boolean(input.profile.vcardEnabled);

  let activeWordmarkSvg: string | null = null;
  if (!isLite && input.profile.wordmarkSvg) {
    const sanitized = sanitizeWordmarkSvg(input.profile.wordmarkSvg, {
      fallbackLabel: input.profile.displayName,
    });
    if (sanitized.ok) {
      activeWordmarkSvg = sanitized.svg;
    }
  }

  const hasAiChat = !isLite && Boolean(input.profile.aiChat?.enabled);
  const aiChatGreeting =
    input.profile.aiChat?.greeting?.trim() ||
    `Hi! Ask me anything about ${input.profile.displayName}'s links, work, or resources.`;
  const aiChatSuggestedPrompts = (input.profile.aiChat?.suggestedPrompts ?? [])
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 3);

  const base = input.publicBaseUrl.replace(/\/$/, "");
  const signupRefUrl = `${base}/signup?ref=${encodeURIComponent(input.profile.slug)}`;
  const reportUrl = `${base}/support?report=${encodeURIComponent(input.profile.slug)}`;
  const vcardUrl = input.isCustomDomain
    ? "/vcf"
    : `/${encodeURIComponent(input.profile.slug)}/vcf`;

  return {
    isLite,
    headerLayout,
    enableSheet,
    vcardEnabled,
    vcardUrl,
    activeWordmarkSvg,
    hasAiChat,
    aiChatGreeting,
    aiChatSuggestedPrompts,
    socialsPosition,
    pinnedSocialsBlock,
    popupBlock,
    visibleBlocks,
    renderNodes,
    tabSections,
    hasMediaEmbeds,
    hasCountdown,
    hasForm,
    hasTabs,
    hasPopup,
    hasGates,
    radiusClass,
    buttonVariantClass,
    signupRefUrl,
    reportUrl,
    initials: getInitials(input.profile.displayName),
  };
}
