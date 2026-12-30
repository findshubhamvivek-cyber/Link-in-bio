import { z } from "zod";
import rawQrStyles from "../../../data/qr-styles.json";

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a 6-digit hex color");

export const qrModuleShapeSchema = z.enum(["square", "rounded", "dots", "diamond"]);
export type QrModuleShape = z.infer<typeof qrModuleShapeSchema>;

export const qrEyeFrameShapeSchema = z.enum(["square", "rounded", "circle"]);
export type QrEyeFrameShape = z.infer<typeof qrEyeFrameShapeSchema>;

export const qrEyePupilShapeSchema = z.enum(["square", "rounded", "dot"]);
export type QrEyePupilShape = z.infer<typeof qrEyePupilShapeSchema>;

export const qrFrameStyleSchema = z.enum(["none", "pill_bottom", "card_badge"]);
export type QrFrameStyle = z.infer<typeof qrFrameStyleSchema>;

export const qrDesignSchema = z.object({
  v: z.literal(1).default(1),
  moduleShape: qrModuleShapeSchema.default("rounded"),
  eyeFrameShape: qrEyeFrameShapeSchema.default("rounded"),
  eyePupilShape: qrEyePupilShapeSchema.default("dot"),
  fgColor: hexColorSchema.default(rawQrStyles.defaults.fgColor),
  fgGradientEnd: hexColorSchema.nullable().optional(),
  bgColor: hexColorSchema.default(rawQrStyles.defaults.bgColor),
  logoUploadId: z.string().uuid().nullable().optional(),
  frameStyle: qrFrameStyleSchema.default("none"),
  frameLabel: z.string().trim().max(40).optional(),
});

export type QrDesignConfig = z.infer<typeof qrDesignSchema>;

export interface QrStyleOption {
  id: string;
  label: string;
}

export interface QrColorPreset {
  id: string;
  label: string;
  fgColor: string;
  fgGradientEnd: string | null;
  bgColor: string;
}

export interface QrStyleCatalog {
  moduleShapes: QrStyleOption[];
  eyeFrameShapes: QrStyleOption[];
  eyePupilShapes: QrStyleOption[];
  frameStyles: QrStyleOption[];
  colorPresets: QrColorPreset[];
  defaults: {
    moduleShape: QrModuleShape;
    eyeFrameShape: QrEyeFrameShape;
    eyePupilShape: QrEyePupilShape;
    fgColor: string;
    bgColor: string;
    frameStyle: QrFrameStyle;
    frameLabel: string;
  };
  pngExport: {
    minWidth: number;
    maxWidth: number;
    defaultWidth: number;
  };
}

export function getQrStyleCatalog(): QrStyleCatalog {
  return rawQrStyles as QrStyleCatalog;
}

export function createDefaultQrDesign(): QrDesignConfig {
  const d = getQrStyleCatalog().defaults;
  return qrDesignSchema.parse({
    v: 1,
    moduleShape: d.moduleShape,
    eyeFrameShape: d.eyeFrameShape,
    eyePupilShape: d.eyePupilShape,
    fgColor: d.fgColor,
    fgGradientEnd: null,
    bgColor: d.bgColor,
    logoUploadId: null,
    frameStyle: d.frameStyle,
    frameLabel: d.frameLabel,
  });
}

export function migrateQrDesign(raw: unknown): QrDesignConfig {
  const withVersion =
    raw && typeof raw === "object"
      ? { v: 1, ...(raw as Record<string, unknown>) }
      : { v: 1 };
  const parsed = qrDesignSchema.safeParse(withVersion);
  return parsed.success ? parsed.data : createDefaultQrDesign();
}
