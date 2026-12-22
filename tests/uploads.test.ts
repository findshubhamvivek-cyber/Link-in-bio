import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb } from "@/db";
import { uploads, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { closeRedis } from "@/lib/redis";
import {
  buildUploadObjectKey,
  validateUploadMetadata,
  type ObjectStorageAdapter,
} from "@/lib/storage/s3";
import { processUploadedImage } from "@/worker/processors/image-processor";
import { cleanupUsersByIds, ensureSeeded, uniqueTestId } from "./helpers";

describe("Phase 1: Upload Validation & Sharp WebP Variants", () => {
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await ensureSeeded();
  });

  afterAll(async () => {
    await cleanupUsersByIds(createdUserIds);
    await closeRedis();
    await closeDb();
  });

  it("validates allowed MIME types, byte size limits, and builds scoped object keys", () => {
    expect(() => validateUploadMetadata({ mime: "image/png", size: 1024 })).not.toThrow();
    expect(() => validateUploadMetadata({ mime: "application/pdf", size: 1024 })).toThrow(
      /Unsupported file type/i
    );
    expect(() => validateUploadMetadata({ mime: "image/jpeg", size: 99_999_999 })).toThrow(
      /File size must be/i
    );

    const key = buildUploadObjectKey("ws-123", "image/jpeg", "up-456");
    expect(key.key).toBe("uploads/ws-123/up-456/original.jpg");
  });

  it("generates sm/md/lg WebP variants without upscaling, strips EXIF, and marks upload READY", async () => {
    const db = getDb();
    const auth = getAuth();
    const email = `${uniqueTestId("upload")}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { name: "Uploader", email, password: "StrongPassword!2026" },
    });
    createdUserIds.push(signUp.user.id);

    const [ws] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, signUp.user.id));

    // Create a real 1000x500 PNG with EXIF metadata to verify non-upscaling on lg (1280) and EXIF strip
    const sourceBuffer = await sharp({
      create: {
        width: 1000,
        height: 500,
        channels: 3,
        background: { r: 224, g: 90, b: 71 },
      },
    })
      .withMetadata({ exif: { IFD0: { Copyright: "Private Camera EXIF" } } })
      .jpeg()
      .toBuffer();

    const { uploadId, key } = buildUploadObjectKey(ws.id, "image/jpeg");
    const store = new Map<string, Buffer>([[key, sourceBuffer]]);

    const mockStorage: ObjectStorageAdapter = {
      async getObjectBuffer(k) {
        const buf = store.get(k);
        if (!buf) throw new Error(`Missing key ${k}`);
        return buf;
      },
      async putObjectBuffer(k, body) {
        store.set(k, body);
        return `https://cdn.example.test/${k}`;
      },
      async deleteObject(k) {
        store.delete(k);
      },
      getPublicUrl(k) {
        return `https://cdn.example.test/${k}`;
      },
    };

    await db.insert(uploads).values({
      id: uploadId,
      workspaceId: ws.id,
      uploadedByUserId: signUp.user.id,
      r2Key: key,
      publicUrl: mockStorage.getPublicUrl(key),
      mime: "image/jpeg",
      size: sourceBuffer.length,
      status: "PENDING",
    });

    const variants = await processUploadedImage(uploadId, { db, storage: mockStorage });

    expect(variants.sm?.width).toBe(240);
    expect(variants.md?.width).toBe(640);
    expect(variants.lg?.width).toBe(1000); // Not upscaled beyond source width
    expect(variants.sm?.mime).toBe("image/webp");

    // Verify EXIF was stripped from generated WebP
    const smBuffer = store.get(variants.sm!.r2Key)!;
    const smMeta = await sharp(smBuffer).metadata();
    expect(smMeta.format).toBe("webp");
    expect(smMeta.exif).toBeUndefined();

    const [updated] = await db.select().from(uploads).where(eq(uploads.id, uploadId));
    expect(updated?.status).toBe("READY");
    expect(updated?.width).toBe(1000);
    expect(updated?.height).toBe(500);
  });
});
