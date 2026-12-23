import type {
  BlockData,
  BlockType,
  CustomStyles,
  ProfileSettings,
  SeoConfig,
  ThemeConfig,
  TrackingPixelsConfig,
} from "@/lib/schemas/bio";

export type StudioTab = "content" | "appearance" | "analytics" | "settings" | "billing";

export interface StudioBlock {
  id: string;
  profileId: string;
  parentFolderId: string | null;
  type: BlockType;
  layout: string;
  title: string;
  url: string | null;
  thumbnailUploadId: string | null;
  thumbnailUrl: string | null;
  data: BlockData;
  customStyles: CustomStyles | null;
  orderKey: string;
  isHidden: boolean;
}

export interface StudioProfile {
  id: string;
  slug: string;
  displayName: string;
  bio: string;
  avatarUploadId: string | null;
  avatarUrl: string | null;
  theme: ThemeConfig;
  seo: SeoConfig;
  settings: ProfileSettings;
  trackingPixels: TrackingPixelsConfig;
  liteLinkIds: string[];
  blocks: StudioBlock[];
}

export interface StudioUploadConfig {
  configured: boolean;
  maxBytes: number;
  allowedMimeTypes: string[];
}
