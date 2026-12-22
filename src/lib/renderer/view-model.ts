import type {
  BlockData,
  BlockType,
  CustomStyles,
  ThemeConfig,
} from "@/lib/schemas/bio";

export interface RenderableBlock {
  id: string;
  type: BlockType;
  layout: string;
  title: string;
  url: string | null;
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

export const SOCIAL_LABELS: Record<string, string> = {
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  x: "X",
  linkedin: "LinkedIn",
  github: "GitHub",
  spotify: "Spotify",
  email: "Email",
  website: "Website",
};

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

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export function buildProfileViewModel(input: ProfileRenderModelInput) {
  const isLite = input.mode === "LITE";
  const visibleBlocks = isLite
    ? selectLiteBlocks(input.blocks, input.profile.liteLinkIds, input.liteMaxLinks)
    : input.blocks.filter(
        (b) => !b.isHidden && (b.type === "LINK" || b.type === "SOCIALS" || b.type === "TEXT")
      );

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

  const base = input.publicBaseUrl.replace(/\/$/, "");
  const signupRefUrl = `${base}/signup?ref=${encodeURIComponent(input.profile.slug)}`;
  const reportUrl = `${base}/support?report=${encodeURIComponent(input.profile.slug)}`;

  return {
    isLite,
    visibleBlocks,
    radiusClass,
    buttonVariantClass,
    signupRefUrl,
    reportUrl,
    initials: getInitials(input.profile.displayName),
  };
}
