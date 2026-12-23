import { z } from "zod";
import socialPlatformsData from "../../../data/social-platforms.json";
import themePresetsData from "../../../data/theme-presets.json";
import { themeSchemaV1, type ThemeConfig } from "@/lib/schemas/bio";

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
