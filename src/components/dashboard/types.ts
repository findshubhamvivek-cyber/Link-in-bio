import type { DownloadFileTypeSpec } from "@/lib/renderer/presets";
import type {
  BlockData,
  BlockType,
  CustomStyles,
  ProfileSettings,
  PublicGateSummary,
  SeoConfig,
  ThemeConfig,
  TrackingPixelsConfig,
  VcardConfig,
} from "@/lib/schemas/bio";

export type StudioTab =
  | "content"
  | "appearance"
  | "ai"
  | "analytics"
  | "tools"
  | "settings"
  | "billing";

export interface StudioProfileTab {
  id: string;
  profileId: string;
  slug: string;
  label: string;
  orderKey: string;
  isDefault: boolean;
  isVisible: boolean;
}

export interface StudioFileMeta {
  filename: string;
  size: number;
  mime: string;
  status: string;
}

export interface StudioBlock {
  id: string;
  profileId: string;
  tabId: string | null;
  parentFolderId: string | null;
  type: BlockType;
  layout: string;
  title: string;
  url: string | null;
  thumbnailUploadId: string | null;
  thumbnailUrl: string | null;
  fileUploadId: string | null;
  fileMeta?: StudioFileMeta | null;
  data: BlockData;
  customStyles: CustomStyles | null;
  gate?: PublicGateSummary | null;
  publishAt?: Date | string | null;
  unpublishAt?: Date | string | null;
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
  vcardConfig: VcardConfig;
  trackingPixels: TrackingPixelsConfig;
  liteLinkIds: string[];
  tabs: StudioProfileTab[];
  trashCount: number;
  blocks: StudioBlock[];
}

export interface StudioUploadConfig {
  configured: boolean;
  maxBytes: number;
  allowedMimeTypes: string[];
  fileConfigured: boolean;
  fileMaxBytes: number;
  allowedFileTypes: DownloadFileTypeSpec[];
}
