import { z } from "zod";
import blockCatalogData from "../../../data/block-catalog.json";
import embedProvidersData from "../../../data/embed-providers.json";
import shaderPresetsData from "../../../data/shader-presets.json";
import socialPlatformsData from "../../../data/social-platforms.json";
import { DESIGN_TOKENS, THEME_DEFAULTS } from "@/config/design-tokens";
import { isAllowListedEmbedUrl, type MediaProviderId } from "@/lib/renderer/embeds";

const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Expected 6-digit hex color");

const safeGradientSchema = z
  .string()
  .regex(
    /^linear-gradient\(\d{1,3}deg,\s*#[0-9a-fA-F]{6}\s+0%,\s*#[0-9a-fA-F]{6}\s+100%\)$/,
    "Gradient must follow linear-gradient(<deg>deg, #RRGGBB 0%, #RRGGBB 100%)"
  );

export const safeHttpUrlSchema = z
  .string()
  .url()
  .refine(
    (url) =>
      (url.startsWith("https://") || url.startsWith("http://")) &&
      !/["'();<>\\\s]/.test(url),
    "URL must use http or https without unsafe characters"
  );

const SHADER_PRESET_IDS = (shaderPresetsData as Array<{ id: string }>).map(
  (item) => item.id
) as [string, ...string[]];

export const animatedPresetSchema = z.enum(SHADER_PRESET_IDS);
export type AnimatedPresetId = z.infer<typeof animatedPresetSchema>;

export const themeSchemaV1 = z
  .object({
    v: z.literal(1),
    headerLayout: z
      .enum(["classic", "banner", "business", "headshot"])
      .default("classic"),
    backgroundMode: z
      .enum(["solid", "gradient", "image", "split", "animated"])
      .default("solid"),
    backgroundValue: z.string().min(1).max(500).default(DESIGN_TOKENS.canvas),
    animatedPreset: animatedPresetSchema.optional(),
    splitSecondaryColor: hexColorSchema.optional(),
    imageScrimOpacity: z.number().min(0).max(0.9).default(THEME_DEFAULTS.imageScrimOpacity),
    desktopBackgroundColor: hexColorSchema.optional(),
    enableSheet: z.boolean().default(false),
    bannerColor: hexColorSchema.default(DESIGN_TOKENS.brand),
    bannerImageUrl: safeHttpUrlSchema.optional(),
    surfaceColor: hexColorSchema.default(DESIGN_TOKENS.canvas),
    textColor: hexColorSchema.default(DESIGN_TOKENS.ink),
    mutedTextColor: hexColorSchema.default(DESIGN_TOKENS.inkSecondary),
    accentColor: hexColorSchema.default(DESIGN_TOKENS.brand),
    borderColor: hexColorSchema.default(DESIGN_TOKENS.border),
    buttonStyle: z
      .enum(["flat", "outline", "shadow", "concave", "convex", "frosted_glass"])
      .default("shadow"),
    buttonHardShadow: z.boolean().default(false),
    attentionEffect: z.enum(["none", "lift", "pulse", "glow"]).default("none"),
    socialIconsPosition: z.enum(["inline", "top", "bottom"]).default("inline"),
    buttonRadius: z.enum(["md", "lg", "pill"]).default("lg"),
    fontPair: z.enum(["jakarta", "editorial", "mono"]).default("jakarta"),
  })
  .superRefine((val, ctx) => {
    if (
      (val.backgroundMode === "solid" || val.backgroundMode === "split") &&
      !hexColorSchema.safeParse(val.backgroundValue).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["backgroundValue"],
        message: "Solid or split background must be a 6-digit hex color.",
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
    if (
      val.backgroundMode === "animated" &&
      !animatedPresetSchema.safeParse(val.animatedPreset ?? val.backgroundValue).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["animatedPreset"],
        message: "Animated background must reference a supported shader preset.",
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

export const profileAiChatConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    greeting: z.string().trim().max(180).optional(),
    instructions: z.string().trim().max(600).optional(),
    suggestedPrompts: z.array(z.string().trim().min(1).max(80)).max(3).optional(),
  })
  .strict();

export type ProfileAiChatConfig = z.infer<typeof profileAiChatConfigSchema>;

export const profileSettingsSchema = z.object({
  showShareButton: z.boolean().default(true),
  showReportLink: z.boolean().default(true),
  wordmarkEnabled: z.boolean().optional(),
  wordmarkSvg: z.string().max(65536).nullable().optional(),
  aiChat: profileAiChatConfigSchema.optional(),
});

export type ProfileSettings = z.infer<typeof profileSettingsSchema>;

export function migrateProfileSettings(raw: unknown): ProfileSettings {
  const parsed = profileSettingsSchema.safeParse(raw ?? {});
  return parsed.success
    ? parsed.data
    : { showShareButton: true, showReportLink: true };
}

export const vcardConfigSchema = z.object({
  enabled: z.boolean().default(false),
  fullName: z.string().trim().max(120).optional(),
  organization: z.string().trim().max(120).optional(),
  jobTitle: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(160).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^[+0-9()\-\s.]{5,32}$/, "Phone must contain 5-32 digits or standard separators")
    .optional(),
  website: safeHttpUrlSchema.optional(),
  location: z.string().trim().max(160).optional(),
  note: z.string().trim().max(300).optional(),
});

export type VcardConfig = z.infer<typeof vcardConfigSchema>;

export function migrateVcardConfig(raw: unknown): VcardConfig {
  const parsed = vcardConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { enabled: false };
}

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

export const gateTypeSchema = z.enum(["password", "age", "confirmation", "lead"]);
export type GateType = z.infer<typeof gateTypeSchema>;

export const blockGateConfigSchema = z
  .object({
    v: z.literal(1),
    type: gateTypeSchema,
    passwordHash: z.string().min(16).max(512).optional(),
    hint: z.string().trim().max(120).optional(),
    minAge: z.number().int().min(13).max(25).optional(),
    confirmLabel: z.string().trim().max(120).optional(),
    leadPrompt: z.string().trim().max(160).optional(),
    requireName: z.boolean().optional(),
  })
  .strict();

export type BlockGateConfig = z.infer<typeof blockGateConfigSchema>;

export const gateInputSchema = z
  .object({
    type: z.enum(["none", "password", "age", "confirmation", "lead"]),
    password: z.string().max(256).optional(),
    hint: z.string().trim().max(120).optional(),
    minAge: z.number().int().min(13).max(25).optional(),
    confirmLabel: z.string().trim().max(120).optional(),
    leadPrompt: z.string().trim().max(160).optional(),
    requireName: z.boolean().optional(),
  })
  .strict();

export type BlockGateInput = z.infer<typeof gateInputSchema>;

export interface PublicGateSummary {
  type: GateType;
  hasPassword?: boolean;
  hint?: string;
  minAge?: number;
  confirmLabel?: string;
  leadPrompt?: string;
  requireName?: boolean;
}

/**
 * Strips passwordHash before exposing gate metadata to Studio, public HTML, or account exports.
 */
export function sanitizeGateForClient(
  raw: BlockGateConfig | null | undefined
): PublicGateSummary | null {
  if (!raw) return null;
  const parsed = blockGateConfigSchema.safeParse(raw);
  if (!parsed.success) return null;
  const g = parsed.data;
  return {
    type: g.type,
    ...(g.type === "password" ? { hasPassword: Boolean(g.passwordHash) } : {}),
    ...(g.hint ? { hint: g.hint } : {}),
    ...(g.type === "age" ? { minAge: g.minAge ?? 18 } : {}),
    ...(g.type === "confirmation"
      ? { confirmLabel: g.confirmLabel || "I confirm I want to view this content" }
      : {}),
    ...(g.type === "lead"
      ? {
          leadPrompt: g.leadPrompt || "Enter your email to unlock",
          requireName: Boolean(g.requireName),
        }
      : {}),
  };
}

const LINK_LAYOUT_IDS = (
  blockCatalogData as { linkLayouts: Array<{ id: string }> }
).linkLayouts.map((item) => item.id) as [string, ...string[]];

export const linkLayoutSchema = z.enum(LINK_LAYOUT_IDS);
export type LinkLayout = z.infer<typeof linkLayoutSchema>;

export const ALL_BLOCK_TYPES = [
  "LINK",
  "SOCIALS",
  "TEXT",
  "DIVIDER",
  "MEDIA",
  "FOLDER",
  "FORM",
  "COUNTDOWN",
  "FILE_DOWNLOAD",
  "ANNOUNCE",
  "FAQ",
  "TESTIMONIALS",
  "TIMELINE",
  "RESUME",
  "CALENDAR",
  "QUOTE",
  "MARQUEE",
  "INSTAGRAM",
] as const;

export const blockTypeSchema = z.enum(ALL_BLOCK_TYPES);
export type BlockType = z.infer<typeof blockTypeSchema>;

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
    .trim()
    .min(1)
    .max(500)
    .refine((url) => {
      if (url.startsWith("mailto:")) {
        return /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(url);
      }
      if (!url.startsWith("https://") && !url.startsWith("http://")) {
        return false;
      }
      if (/[\s"'<>\\]/.test(url)) {
        return false;
      }
      try {
        const parsed = new URL(url);
        return (
          (parsed.protocol === "https:" || parsed.protocol === "http:") &&
          Boolean(parsed.hostname)
        );
      } catch {
        return false;
      }
    }, "Social URL must be a valid https://, http://, or mailto: address"),
  label: z.string().max(40).optional(),
});

export const socialsBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z.array(socialItemSchema).max(30),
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

const EMBED_PROVIDER_IDS = (embedProvidersData as Array<{ id: MediaProviderId }>).map(
  (item) => item.id
) as [MediaProviderId, ...MediaProviderId[]];

export const mediaBlockDataV1Schema = z
  .object({
    v: z.literal(1),
    provider: z.enum(EMBED_PROVIDER_IDS),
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

export const BLOCK_ITEM_CAPS = {
  formFields: 8,
  formSelectOptions: 20,
  faqItems: 15,
  testimonialItems: 10,
  timelineItems: 15,
  resumeItems: 15,
  calendarItems: 15,
  marqueeItems: 12,
} as const;

export const formFieldSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,31}$/, "Field ID must be lowercase alphanumeric/underscore"),
    label: z.string().trim().min(1).max(80),
    type: z.enum(["email", "text", "textarea", "select", "checkbox"]),
    required: z.boolean().default(false),
    placeholder: z.string().max(120).optional(),
    options: z
      .array(z.string().trim().min(1).max(80))
      .max(BLOCK_ITEM_CAPS.formSelectOptions)
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === "select" && (!val.options || val.options.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Dropdown (select) fields require at least one option.",
      });
    }
  });

export type FormFieldDefinition = z.infer<typeof formFieldSchema>;

export const formBlockDataV1Schema = z.object({
  v: z.literal(1),
  description: z.string().max(240).optional(),
  submitLabel: z.string().trim().min(1).max(48).default("Submit"),
  successMessage: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .default("Thanks! Your response has been recorded."),
  consentText: z.string().max(240).optional(),
  notifyCreatorEmail: z.boolean().default(false),
  fields: z.array(formFieldSchema).min(1).max(BLOCK_ITEM_CAPS.formFields),
});

export const countdownBlockDataV1Schema = z.object({
  v: z.literal(1),
  targetIso: z.string().datetime({ offset: true }),
  subtitle: z.string().max(160).optional(),
  expiredLabel: z.string().trim().min(1).max(80).default("Live now"),
  ctaLabel: z.string().trim().max(48).optional(),
  ctaUrl: safeHttpUrlSchema.optional(),
});

export const fileDownloadBlockDataV1Schema = z.object({
  v: z.literal(1),
  description: z.string().max(200).optional(),
  buttonLabel: z.string().trim().min(1).max(48).default("Download file"),
  fileName: z.string().trim().max(180).optional(),
  fileSizeBytes: z.number().int().nonnegative().optional(),
  fileMime: z.string().max(120).optional(),
});

export const announceBlockDataV1Schema = z.object({
  v: z.literal(1),
  style: z.enum(["banner", "card", "popup"]).default("card"),
  body: z.string().trim().min(1).max(320),
  badge: z.string().trim().max(32).optional(),
  ctaLabel: z.string().trim().max(48).optional(),
  ctaUrl: safeHttpUrlSchema.optional(),
  dismissible: z.boolean().default(true),
});

export const faqBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(160),
        answer: z.string().trim().min(1).max(800),
      })
    )
    .min(1)
    .max(15),
});

export const testimonialsBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z
    .array(
      z.object({
        quote: z.string().trim().min(1).max(400),
        author: z.string().trim().min(1).max(80),
        role: z.string().trim().max(80).optional(),
        rating: z.number().int().min(1).max(5).optional(),
      })
    )
    .min(1)
    .max(10),
});

export const timelineBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z
    .array(
      z.object({
        dateLabel: z.string().trim().min(1).max(40),
        title: z.string().trim().min(1).max(120),
        description: z.string().trim().max(300).optional(),
      })
    )
    .min(1)
    .max(15),
});

export const resumeBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z
    .array(
      z.object({
        role: z.string().trim().min(1).max(100),
        organization: z.string().trim().min(1).max(100),
        period: z.string().trim().min(1).max(48),
        summary: z.string().trim().max(300).optional(),
      })
    )
    .min(1)
    .max(15),
});

export const calendarBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z
    .array(
      z.object({
        dateLabel: z.string().trim().min(1).max(48),
        title: z.string().trim().min(1).max(120),
        location: z.string().trim().max(100).optional(),
        url: safeHttpUrlSchema.optional(),
      })
    )
    .min(1)
    .max(15),
});

export const quoteBlockDataV1Schema = z.object({
  v: z.literal(1),
  text: z.string().trim().min(1).max(400),
  author: z.string().trim().max(80).optional(),
  source: z.string().trim().max(100).optional(),
});

export const marqueeBlockDataV1Schema = z.object({
  v: z.literal(1),
  items: z.array(z.string().trim().min(1).max(80)).min(1).max(12),
  speed: z.enum(["slow", "normal", "fast"]).default("normal"),
});

export const instagramBlockDataV1Schema = z.object({
  v: z.literal(1),
  columns: z.union([z.literal(2), z.literal(3)]).default(3),
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        caption: z.string().max(400).optional(),
        mediaUrl: safeHttpUrlSchema,
        permalink: safeHttpUrlSchema,
        extractedUrl: safeHttpUrlSchema.optional(),
      })
    )
    .max(24)
    .default([]),
});

export type LinkBlockData = z.infer<typeof linkBlockDataV1Schema>;
export type SocialsBlockData = z.infer<typeof socialsBlockDataV1Schema>;
export type TextBlockData = z.infer<typeof textBlockDataV1Schema>;
export type DividerBlockData = z.infer<typeof dividerBlockDataV1Schema>;
export type MediaBlockData = z.infer<typeof mediaBlockDataV1Schema>;
export type FolderBlockData = z.infer<typeof folderBlockDataV1Schema>;
export type FormBlockData = z.infer<typeof formBlockDataV1Schema>;
export type CountdownBlockData = z.infer<typeof countdownBlockDataV1Schema>;
export type FileDownloadBlockData = z.infer<typeof fileDownloadBlockDataV1Schema>;
export type AnnounceBlockData = z.infer<typeof announceBlockDataV1Schema>;
export type FaqBlockData = z.infer<typeof faqBlockDataV1Schema>;
export type TestimonialsBlockData = z.infer<typeof testimonialsBlockDataV1Schema>;
export type TimelineBlockData = z.infer<typeof timelineBlockDataV1Schema>;
export type ResumeBlockData = z.infer<typeof resumeBlockDataV1Schema>;
export type CalendarBlockData = z.infer<typeof calendarBlockDataV1Schema>;
export type QuoteBlockData = z.infer<typeof quoteBlockDataV1Schema>;
export type MarqueeBlockData = z.infer<typeof marqueeBlockDataV1Schema>;
export type InstagramBlockData = z.infer<typeof instagramBlockDataV1Schema>;

export type BlockData =
  | LinkBlockData
  | SocialsBlockData
  | TextBlockData
  | DividerBlockData
  | MediaBlockData
  | FolderBlockData
  | FormBlockData
  | CountdownBlockData
  | FileDownloadBlockData
  | AnnounceBlockData
  | FaqBlockData
  | TestimonialsBlockData
  | TimelineBlockData
  | ResumeBlockData
  | CalendarBlockData
  | QuoteBlockData
  | MarqueeBlockData
  | InstagramBlockData;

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
    case "FORM":
      return formBlockDataV1Schema.parse(raw);
    case "COUNTDOWN":
      return countdownBlockDataV1Schema.parse(raw);
    case "FILE_DOWNLOAD":
      return fileDownloadBlockDataV1Schema.parse(raw);
    case "ANNOUNCE":
      return announceBlockDataV1Schema.parse(raw);
    case "FAQ":
      return faqBlockDataV1Schema.parse(raw);
    case "TESTIMONIALS":
      return testimonialsBlockDataV1Schema.parse(raw);
    case "TIMELINE":
      return timelineBlockDataV1Schema.parse(raw);
    case "RESUME":
      return resumeBlockDataV1Schema.parse(raw);
    case "CALENDAR":
      return calendarBlockDataV1Schema.parse(raw);
    case "QUOTE":
      return quoteBlockDataV1Schema.parse(raw);
    case "MARQUEE":
      return marqueeBlockDataV1Schema.parse(raw);
    case "INSTAGRAM":
      return instagramBlockDataV1Schema.parse(raw);
  }
}

export function migrateBlockData(type: BlockType, raw: unknown): BlockData {
  const withVersion =
    raw && typeof raw === "object" ? { v: 1, ...(raw as Record<string, unknown>) } : { v: 1 };
  return validateBlockData(type, withVersion);
}
