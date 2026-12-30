import sharp from "sharp";
import { getEnv } from "@/config/env";

export interface VariantSpec {
  name: string;
  width: number;
}

export interface GeneratedVariant {
  name: string;
  buffer: Buffer;
  width: number;
  height: number;
  size: number;
  mime: "image/webp";
}

export interface ImageVariantsResult {
  sourceWidth: number;
  sourceHeight: number;
  variants: GeneratedVariant[];
}

export async function generateWebpVariants(
  sourceBuffer: Buffer,
  specs: VariantSpec[],
  quality: number,
  limitInputPixels?: number
): Promise<ImageVariantsResult> {
  const maxPixels = limitInputPixels ?? getEnv().UPLOAD_MAX_INPUT_PIXELS;
  const baseImage = sharp(sourceBuffer, {
    failOn: "error",
    limitInputPixels: maxPixels,
  });
  const metadata = await baseImage.metadata();

  if (!metadata.width || !metadata.height) {
    throw new Error("Unable to read image dimensions from upload.");
  }

  // .rotate() normalizes EXIF orientation and strips metadata by default;
  // .clone() reuses the decoded pipeline instead of decoding sourceBuffer per variant.
  const orientedPipeline = baseImage.rotate();
  const variants: GeneratedVariant[] = [];

  for (const spec of specs) {
    const { data, info } = await orientedPipeline
      .clone()
      .resize({
        width: spec.width,
        withoutEnlargement: true,
        fit: "inside",
      })
      .webp({ quality })
      .toBuffer({ resolveWithObject: true });

    variants.push({
      name: spec.name,
      buffer: data,
      width: info.width,
      height: info.height,
      size: info.size,
      mime: "image/webp",
    });
  }

  return {
    sourceWidth: metadata.width,
    sourceHeight: metadata.height,
    variants,
  };
}
