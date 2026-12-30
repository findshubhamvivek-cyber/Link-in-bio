import { z } from "zod";
import rawWordmarkStyles from "../../../data/ai-wordmark-styles.json";
import shaderPresetsData from "../../../data/shader-presets.json";

const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Expected 6-digit hex color");

const safeGradientSchema = z
  .string()
  .regex(
    /^linear-gradient\(\d{1,3}deg,\s*#[0-9a-fA-F]{6}\s+0%,\s*#[0-9a-fA-F]{6}\s+100%\)$/,
    "Gradient must use linear-gradient(<deg>deg, #RRGGBB 0%, #RRGGBB 100%)"
  );

const SHADER_PRESET_IDS = (shaderPresetsData as Array<{ id: string }>).map(
  (item) => item.id
) as [string, ...string[]];

export const aiWordmarkStyleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  promptDirective: z.string().min(1),
});

export type AiWordmarkStyle = z.infer<typeof aiWordmarkStyleSchema>;

const AI_WORDMARK_STYLES: readonly AiWordmarkStyle[] = z
  .array(aiWordmarkStyleSchema)
  .min(1)
  .parse(rawWordmarkStyles);

const AI_WORDMARK_STYLE_BY_ID = new Map<string, AiWordmarkStyle>(
  AI_WORDMARK_STYLES.map((style) => [style.id, style])
);

export function getAiWordmarkStyles(): readonly AiWordmarkStyle[] {
  return AI_WORDMARK_STYLES;
}

export function getAiWordmarkStyleById(id: string): AiWordmarkStyle | null {
  return AI_WORDMARK_STYLE_BY_ID.get(id) ?? null;
}

export const AI_FEATURE_IDS = ["PAGE_EDITOR", "WORDMARK", "VISITOR_CHAT"] as const;
export type AiFeatureId = (typeof AI_FEATURE_IDS)[number];

export const AI_EDIT_SESSION_STATUSES = [
  "PREVIEW",
  "APPLIED",
  "UNDONE",
  "DISCARDED",
] as const;
export type AiEditSessionStatus = (typeof AI_EDIT_SESSION_STATUSES)[number];

/**
 * Restricted subset of ThemeConfig fields that the AI Page Editor is permitted
 * to suggest (excludes arbitrary external image URLs to prevent untrusted asset injection).
 */
export const aiThemePatchSchema = z
  .object({
    headerLayout: z.enum(["classic", "banner", "business", "headshot"]).optional(),
    backgroundMode: z.enum(["solid", "gradient", "split", "animated"]).optional(),
    backgroundValue: z.string().trim().min(1).max(200).optional(),
    animatedPreset: z.enum(SHADER_PRESET_IDS).optional(),
    splitSecondaryColor: hexColorSchema.optional(),
    desktopBackgroundColor: hexColorSchema.optional(),
    enableSheet: z.boolean().optional(),
    bannerColor: hexColorSchema.optional(),
    surfaceColor: hexColorSchema.optional(),
    textColor: hexColorSchema.optional(),
    mutedTextColor: hexColorSchema.optional(),
    accentColor: hexColorSchema.optional(),
    borderColor: hexColorSchema.optional(),
    buttonStyle: z
      .enum(["flat", "outline", "shadow", "concave", "convex", "frosted_glass"])
      .optional(),
    buttonHardShadow: z.boolean().optional(),
    attentionEffect: z.enum(["none", "lift", "pulse", "glow"]).optional(),
    socialIconsPosition: z.enum(["inline", "top", "bottom"]).optional(),
    buttonRadius: z.enum(["md", "lg", "pill"]).optional(),
    fontPair: z.enum(["jakarta", "editorial", "mono"]).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.backgroundMode &&
      (val.backgroundMode === "solid" || val.backgroundMode === "split") &&
      val.backgroundValue !== undefined &&
      !hexColorSchema.safeParse(val.backgroundValue).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["backgroundValue"],
        message: "Solid or split backgroundValue must be a 6-digit hex color.",
      });
    }
    if (
      val.backgroundMode === "gradient" &&
      val.backgroundValue !== undefined &&
      !safeGradientSchema.safeParse(val.backgroundValue).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["backgroundValue"],
        message: "Gradient backgroundValue must be a safe two-stop linear-gradient.",
      });
    }
  });

export const aiBlockEditSchema = z
  .object({
    blockId: z.string().uuid(),
    title: z.string().trim().min(1).max(120).optional(),
    subtitle: z.string().trim().max(160).optional(),
    badge: z.string().trim().max(24).optional(),
    isHidden: z.boolean().optional(),
  })
  .strict();

export const aiProfilePatchSchema = z
  .object({
    summary: z.string().trim().min(1).max(240),
    displayName: z.string().trim().min(1).max(80).optional(),
    bio: z.string().trim().max(300).optional(),
    seo: z
      .object({
        title: z.string().trim().max(120).optional(),
        description: z.string().trim().max(240).optional(),
      })
      .strict()
      .optional(),
    theme: aiThemePatchSchema.optional(),
    blockEdits: z.array(aiBlockEditSchema).max(12).optional(),
    blockOrder: z.array(z.string().uuid()).max(60).optional(),
  })
  .strict();

export type AiProfilePatch = z.infer<typeof aiProfilePatchSchema>;

export interface AiDiffEntry {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface AiProfileBlockSnapshot {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  isHidden: boolean;
  orderKey: string;
}

export interface AiProfileSnapshot {
  displayName: string;
  bio: string;
  seo: {
    title?: string;
    description?: string;
    ogImageUrl?: string;
  };
  theme: Record<string, unknown>;
  blocks: AiProfileBlockSnapshot[];
}
