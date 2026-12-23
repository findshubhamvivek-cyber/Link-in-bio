import { z } from "zod";
import socialPlatformsData from "../../../data/social-platforms.json";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { isAllowListedEmbedUrl } from "@/lib/renderer/embeds";

const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Expected 6-digit hex color");

const safeGradientSchema = z
  .string()
  .regex(
    /^linear-gradient\(\d{1,3}deg,\s*#[0-9a-fA-F]{6}\s+0%,\s*#[0-9a-fA-F]{6}\s+100%\)$/,
    "Gradient must follow linear-gradient(<deg>deg, #RRGGBB 0%, #RRGGBB 100%)"
  );

const safeHttpUrlSchema = z
  .string()
  .url()
  .refine(
    (url) =>
      (url.startsWith("https://") || url.startsWith("http://")) &&
      !/["'();<>\\\s]/.test(url),
    "URL must use http or https without unsafe characters"
  );

export const themeSchemaV1 = z
  .object({
    v: z.literal(1),
    headerLayout: z.enum(["classic", "banner"]).default("classic"),
    backgroundMode: z.enum(["solid", "gradient", "image"]).default("solid"),
    backgroundValue: z.string().min(1).max(500).default(DESIGN_TOKENS.canvas),
    bannerColor: hexColorSchema.default(DESIGN_TOKENS.brand),
    bannerImageUrl: safeHttpUrlSchema.optional(),
    surfaceColor: hexColorSchema.default(DESIGN_TOKENS.canvas),
    textColor: hexColorSchema.default(DESIGN_TOKENS.ink),
    mutedTextColor: hexColorSchema.default(DESIGN_TOKENS.inkSecondary),
    accentColor: hexColorSchema.default(DESIGN_TOKENS.brand),
    borderColor: hexColorSchema.default(DESIGN_TOKENS.border),
    buttonStyle: z.enum(["flat", "outline", "shadow"]).default("shadow"),
    buttonRadius: z.enum(["md", "lg", "pill"]).default("lg"),
    fontPair: z.enum(["jakarta", "editorial", "mono"]).default("jakarta"),
  })
  .superRefine((val, ctx) => {
    if (val.backgroundMode === "solid" && !hexColorSchema.safeParse(val.backgroundValue).success) {
      ctx.addIssue({
        code: "custom",
        path: ["backgroundValue"],
        message: "Solid background must be a 6-digit hex color.",
      });
    }
    if (
      val.backgroundMode === "gradient" &&
      !safeGradientSchema.safeParse(val.backgroundValue).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["backgroundValue"],
        message: "Gradient background must use safe two-stop linear-gradient token format.",
      });
    }
    if (
      val.backgroundMode === "image" &&
      !safeHttpUrlSchema.safeParse(val.backgroundValue).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["backgroundValue"],
        message: "Image background must be a valid https:// image URL.",
      });
    }
  });

export type ThemeConfig = z.infer<typeof themeSchemaV1>;

export function createDefaultTheme(): ThemeConfig {
  return themeSchemaV1.parse({ v: 1 });
}

export function migrateTheme(raw: unknown): ThemeConfig {
  if (raw && typeof raw === "object") {
    const candidate = raw as Record<string, unknown>;
    if (candidate.v === 1) {
      const parsed = themeSchemaV1.safeParse(candidate);
      if (parsed.success) {
        return parsed.data;
      }
    }
    // Best-effort migration for unversioned legacy objects
    const migrated = themeSchemaV1.safeParse({ ...candidate, v: 1 });
    if (migrated.success) {
      return migrated.data;
    }
  }
  return createDefaultTheme();
}

export const seoConfigSchema = z.object({
  title: z.string().max(120).optional(),
  description: z.string().max(240).optional(),
  ogImageUrl: safeHttpUrlSchema.optional(),
});

export type SeoConfig = z.infer<typeof seoConfigSchema>;

export const profileSettingsSchema = z.object({
  showShareButton: z.boolean().default(true),
  showReportLink: z.boolean().default(true),
});

export type ProfileSettings = z.infer<typeof profileSettingsSchema>;

export const trackingPixelsSchema = z
  .object({
    metaPixelId: z
      .string()
      .regex(/^\d{5,20}$/, "Meta Pixel ID must be 5–20 digits")
      .optional(),
    gaMeasurementId: z
      .string()
      .regex(/^G-[A-Z0-9]{6,16}$/, "GA4 Measurement ID must look like G-XXXXXXXXXX")
      .optional(),
  })
  .strict();

export type TrackingPixelsConfig = z.infer<typeof trackingPixelsSchema>;

export const customStylesSchema = z
  .object({
    backgroundColor: hexColorSchema.optional(),
    textColor: hexColorSchema.optional(),
    borderColor: hexColorSchema.optional(),
    radius: z.enum(["md", "lg", "pill"]).optional(),
  })
  .strict();

export type CustomStyles = z.infer<typeof customStylesSchema>;

export const linkLayoutSchema = z.enum([
  "button",
  "button_caption",
  "thumbnail_basic",
  "thumbnail_highlight",
  "grid_2",
  "grid_3",
]);

export type LinkLayout = z.infer<typeof linkLayoutSchema>;

export const linkBlockDataV1Schema = z.object({
  v: z.literal(1),
  subtitle: z.string().max(160).optional(),
  badge: z.string().max(32).optional(),
  openInNewTab: z.boolean().default(true),
});

const SOCIAL_PLATFORM_IDS = (socialPlatformsData as Array<{ id: string }>).map(
  (item) => item.id
) as [string, ...string[]];

export const socialPlatformSchema = z.enum(SOCIAL_PLATFORM_IDS);
export type SocialPlatform = z.infer<typeof socialPlatformSchema>;

export const socialItemSchema = z.object({
  platform: socialPlatformSchema,
  url: z
    .string()
    .min(1)
    .max(500)
    .refine(
      (url) =>
        url.startsWith("https://") ||
        url.startsWith("http://") ||
        url.startsWith("mailto:"),
      "Social URL must use https, http, or mailto"
    ),
  label: z.string().max(40).optional(),
});

export const socialsBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z.array(socialItemSchema).max(20),
});

export const textBlockDataV1Schema = z.object({
  v: z.literal(1),
  body: z.string().min(1).max(1200),
  align: z.enum(["left", "center"]).default("left"),
});

export const dividerBlockDataV1Schema = z.object({
  v: z.literal(1),
  style: z.enum(["line", "space"]).default("line"),
  label: z.string().max(48).optional(),
});

export const mediaBlockDataV1Schema = z
  .object({
    v: z.literal(1),
    provider: z.enum(["youtube", "spotify", "vimeo"]),
    embedUrl: safeHttpUrlSchema,
    sourceUrl: safeHttpUrlSchema.optional(),
    aspectRatio: z.enum(["16:9", "compact", "tall"]).default("16:9"),
  })
  .superRefine((val, ctx) => {
    if (!isAllowListedEmbedUrl(val.provider, val.embedUrl)) {
      ctx.addIssue({
        code: "custom",
        path: ["embedUrl"],
        message: "Embed URL must match the allow-listed iframe origin and format.",
      });
    }
  });

export const folderBlockDataV1Schema = z.object({
  v: z.literal(1),
  defaultOpen: z.boolean().default(false),
  description: z.string().max(160).optional(),
});

export type BlockType = "LINK" | "SOCIALS" | "TEXT" | "DIVIDER" | "MEDIA" | "FOLDER";

export type LinkBlockData = z.infer<typeof linkBlockDataV1Schema>;
export type SocialsBlockData = z.infer<typeof socialsBlockDataV1Schema>;
export type TextBlockData = z.infer<typeof textBlockDataV1Schema>;
export type DividerBlockData = z.infer<typeof dividerBlockDataV1Schema>;
export type MediaBlockData = z.infer<typeof mediaBlockDataV1Schema>;
export type FolderBlockData = z.infer<typeof folderBlockDataV1Schema>;

export type BlockData =
  | LinkBlockData
  | SocialsBlockData
  | TextBlockData
  | DividerBlockData
  | MediaBlockData
  | FolderBlockData;

export function validateBlockData(type: BlockType, raw: unknown): BlockData {
  switch (type) {
    case "LINK":
      return linkBlockDataV1Schema.parse(raw);
    case "SOCIALS":
      return socialsBlockDataV1Schema.parse(raw);
    case "TEXT":
      return textBlockDataV1Schema.parse(raw);
    case "DIVIDER":
      return dividerBlockDataV1Schema.parse(raw);
    case "MEDIA":
      return mediaBlockDataV1Schema.parse(raw);
    case "FOLDER":
      return folderBlockDataV1Schema.parse(raw);
  }
}

export function migrateBlockData(type: BlockType, raw: unknown): BlockData {
  const withVersion =
    raw && typeof raw === "object" ? { v: 1, ...(raw as Record<string, unknown>) } : { v: 1 };
  return validateBlockData(type, withVersion);
}
