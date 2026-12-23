import { z } from "zod";
import type { TrackingPixelsConfig } from "@/lib/schemas/bio";
import rawPixelProviders from "../../../data/tracking-pixel-providers.json";

const pixelProvidersSchema = z.object({
  meta: z.object({
    label: z.string().min(1),
    scriptOrigin: z.string().url(),
    connectOrigin: z.string().url(),
    scriptUrl: z.string().url(),
  }),
  ga4: z.object({
    label: z.string().min(1),
    scriptOrigin: z.string().url(),
    connectOrigin: z.string().url(),
    scriptUrlPrefix: z.string().url(),
  }),
});

export type PixelProvidersConfig = z.infer<typeof pixelProvidersSchema>;

const PROVIDERS: PixelProvidersConfig = pixelProvidersSchema.parse(rawPixelProviders);

export function getTrackingPixelProviders(): PixelProvidersConfig {
  return PROVIDERS;
}

export function hasActiveTrackingPixels(
  pixels: TrackingPixelsConfig | undefined,
  mode: "FULL" | "LITE"
): boolean {
  if (mode === "LITE" || !pixels) return false;
  return Boolean(pixels.metaPixelId || pixels.gaMeasurementId);
}

export function getPixelCspOrigins(
  pixels: TrackingPixelsConfig | undefined,
  mode: "FULL" | "LITE"
): { scriptOrigins: string[]; connectOrigins: string[] } {
  if (!hasActiveTrackingPixels(pixels, mode)) {
    return { scriptOrigins: [], connectOrigins: [] };
  }

  const providers = getTrackingPixelProviders();
  const scriptOrigins: string[] = [];
  const connectOrigins: string[] = [];

  if (pixels?.metaPixelId) {
    scriptOrigins.push(providers.meta.scriptOrigin);
    connectOrigins.push(providers.meta.connectOrigin);
  }
  if (pixels?.gaMeasurementId) {
    scriptOrigins.push(providers.ga4.scriptOrigin);
    connectOrigins.push(providers.ga4.connectOrigin);
  }

  return { scriptOrigins, connectOrigins };
}
