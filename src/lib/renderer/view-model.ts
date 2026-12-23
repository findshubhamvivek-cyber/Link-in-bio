import socialPlatformsData from "../../../data/social-platforms.json";
import type {
  BlockData,
  BlockType,
  CustomStyles,
  ThemeConfig,
} from "@/lib/schemas/bio";

export interface RenderableBlock {
  id: string;
  parentFolderId?: string | null;
  type: BlockType;
  layout: string;
  title: string;
  url: string | null;
  thumbnailUrl?: string | null;
  data: BlockData;
  customStyles: CustomStyles | null;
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
}

export interface ProfileRenderModelInput {
  profile: RenderableProfile;
  blocks: RenderableBlock[];
  mode: "FULL" | "LITE";
  appName: string;
  publicBaseUrl: string;
  liteMaxLinks: number;
  isPreview?: boolean;
}

export type RenderNode =
  | { kind: "block"; block: RenderableBlock }
  | { kind: "grid"; columns: 2 | 3; items: RenderableBlock[] }
  | { kind: "folder"; block: RenderableBlock; children: RenderNode[] };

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
  const visible = blocks.filter((b) => !b.isHidden);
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
  allowGrids: boolean
): RenderNode[] {
  const nodes: RenderNode[] = [];
  let idx = 0;

  while (idx < flatBlocks.length) {
    const block = flatBlocks[idx];

    if (
      allowGrids &&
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

    if (block.type === "FOLDER") {
      const rawChildren = childrenByFolderId.get(block.id) ?? [];
      const childNodes = groupBlocksIntoNodes(rawChildren, new Map(), allowGrids);
      nodes.push({ kind: "folder", block, children: childNodes });
      idx += 1;
      continue;
    }

    nodes.push({ kind: "block", block });
    idx += 1;
  }

  return nodes;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export function buildProfileViewModel(input: ProfileRenderModelInput) {
  const isLite = input.mode === "LITE";

  let visibleBlocks: RenderableBlock[];
  let renderNodes: RenderNode[];

  if (isLite) {
    visibleBlocks = selectLiteBlocks(
      input.blocks,
      input.profile.liteLinkIds,
      input.liteMaxLinks
    );
    renderNodes = visibleBlocks.map((block) => ({ kind: "block", block }));
  } else {
    visibleBlocks = input.blocks.filter((b) => !b.isHidden);
    const folderIds = new Set(
      visibleBlocks.filter((b) => b.type === "FOLDER").map((b) => b.id)
    );
    const childrenByFolder = new Map<string, RenderableBlock[]>();
    const topLevel: RenderableBlock[] = [];

    for (const block of visibleBlocks) {
      if (block.parentFolderId && folderIds.has(block.parentFolderId) && block.type !== "FOLDER") {
        const list = childrenByFolder.get(block.parentFolderId) ?? [];
        list.push(block);
        childrenByFolder.set(block.parentFolderId, list);
      } else if (!block.parentFolderId) {
        topLevel.push(block);
      }
    }

    renderNodes = groupBlocksIntoNodes(topLevel, childrenByFolder, true);
  }

  const hasMediaEmbeds = !isLite && visibleBlocks.some((b) => b.type === "MEDIA");

  const radiusClass =
    isLite || input.profile.theme.buttonRadius === "lg"
      ? "ll-radius-lg"
      : input.profile.theme.buttonRadius === "pill"
        ? "ll-radius-pill"
        : "ll-radius-md";

  const buttonVariantClass = isLite
    ? "ll-btn-shadow"
    : input.profile.theme.buttonStyle === "outline"
      ? "ll-btn-outline"
      : input.profile.theme.buttonStyle === "flat"
        ? "ll-btn-flat"
        : "ll-btn-shadow";

  const headerLayout = isLite ? "classic" : input.profile.theme.headerLayout;
  const base = input.publicBaseUrl.replace(/\/$/, "");
  const signupRefUrl = `${base}/signup?ref=${encodeURIComponent(input.profile.slug)}`;
  const reportUrl = `${base}/support?report=${encodeURIComponent(input.profile.slug)}`;

  return {
    isLite,
    headerLayout,
    visibleBlocks,
    renderNodes,
    hasMediaEmbeds,
    radiusClass,
    buttonVariantClass,
    signupRefUrl,
    reportUrl,
    initials: getInitials(input.profile.displayName),
  };
}
