import { z } from "zod";
import blockCatalogData from "../../../data/block-catalog.json";
import downloadFileTypesData from "../../../data/download-file-types.json";
import shaderPresetsData from "../../../data/shader-presets.json";
import socialPlatformsData from "../../../data/social-platforms.json";
import themePresetsData from "../../../data/theme-presets.json";
import { themeSchemaV1, type BlockType, type LinkLayout, type ThemeConfig } from "@/lib/schemas/bio";

const themePresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  theme: themeSchemaV1,
});

export type ThemePreset = z.infer<typeof themePresetSchema>;

export interface SocialPlatformOption {
  id: string;
  label: string;
}

export interface ShaderPresetOption {
  id: string;
  label: string;
  description: string;
  fallbackColor: string;
  stops: [string, string, string, string];
}

export interface BlockCatalogEntry {
  type: BlockType;
  label: string;
  category: "essentials" | "interactive" | "showcase" | "structure";
  description: string;
  defaultLayout: string;
  liteSupported: boolean;
  available: boolean;
}

export interface LinkLayoutOption {
  id: LinkLayout;
  label: string;
  group: "button" | "media" | "collection" | "card" | "announce";
}

export interface DownloadFileTypeSpec {
  mime: string;
  ext: string;
  label: string;
}

let cachedPresets: ThemePreset[] | null = null;

export function getThemePresets(): ThemePreset[] {
  if (!cachedPresets) {
    cachedPresets = z.array(themePresetSchema).parse(themePresetsData);
  }
  return cachedPresets;
}

export function getThemePresetById(id: string): ThemeConfig | null {
  const preset = getThemePresets().find((item) => item.id === id);
  return preset ? preset.theme : null;
}

export function getSocialPlatformOptions(): SocialPlatformOption[] {
  return socialPlatformsData as SocialPlatformOption[];
}

export function getShaderPresets(): ShaderPresetOption[] {
  return shaderPresetsData as ShaderPresetOption[];
}

export function getShaderPresetById(id: string | undefined): ShaderPresetOption | null {
  if (!id) return null;
  return getShaderPresets().find((item) => item.id === id) ?? null;
}

export function getBlockCatalog(): {
  blocks: BlockCatalogEntry[];
  linkLayouts: LinkLayoutOption[];
} {
  return blockCatalogData as {
    blocks: BlockCatalogEntry[];
    linkLayouts: LinkLayoutOption[];
  };
}

export function getDownloadFileTypes(): DownloadFileTypeSpec[] {
  return downloadFileTypesData as DownloadFileTypeSpec[];
}
