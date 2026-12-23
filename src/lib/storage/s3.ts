import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { getEnv } from "@/config/env";

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

export interface ObjectStorageAdapter {
  getObjectBuffer(key: string): Promise<Buffer>;
  putObjectBuffer(key: string, body: Buffer, contentType: string): Promise<string>;
  deleteObject(key: string): Promise<void>;
  getPublicUrl(key: string): string;
}

let s3ClientInstance: S3Client | null = null;

export function isStorageConfigured(): boolean {
  const env = getEnv();
  return Boolean(
    env.S3_ENDPOINT &&
      env.S3_BUCKET &&
      env.S3_ACCESS_KEY_ID &&
      env.S3_SECRET_ACCESS_KEY &&
      env.S3_PUBLIC_BASE_URL
  );
}

export function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    const env = getEnv();
    if (!env.S3_ENDPOINT || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
      throw new Error("Cloudflare R2 storage credentials are not configured.");
    }
    s3ClientInstance = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
  }
  return s3ClientInstance;
}

export function buildPublicObjectUrl(key: string): string {
  const env = getEnv();
  const base = (env.S3_PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
  return `${base}/${key.replace(/^\//, "")}`;
}

export function buildUploadObjectKey(
  workspaceId: string,
  mime: string,
  uploadId: string = randomUUID()
): { uploadId: string; key: string } {
  const ext = MIME_TO_EXT[mime] ?? "bin";
  return {
    uploadId,
    key: `uploads/${workspaceId}/${uploadId}/original.${ext}`,
  };
}

export function validateUploadMetadata(input: { mime: string; size: number }): void {
  const env = getEnv();
  if (!env.UPLOAD_ALLOWED_MIME_TYPES.includes(input.mime)) {
    throw new Error(
      `Unsupported file type "${input.mime}". Allowed: ${env.UPLOAD_ALLOWED_MIME_TYPES.join(", ")}`
    );
  }
  if (!Number.isInteger(input.size) || input.size <= 0 || input.size > env.UPLOAD_MAX_BYTES) {
    throw new Error(`File size must be between 1 byte and ${env.UPLOAD_MAX_BYTES} bytes.`);
  }
}

export async function createPresignedPutUpload(input: {
  workspaceId: string;
  mime: string;
  size: number;
  uploadId?: string;
  client?: S3Client;
}): Promise<{
  uploadId: string;
  r2Key: string;
  publicUrl: string;
  uploadUrl: string;
  expiresInSeconds: number;
}> {
  validateUploadMetadata({ mime: input.mime, size: input.size });

  const env = getEnv();
  if (!env.S3_BUCKET) {
    throw new Error("S3_BUCKET is not configured.");
  }

  const { uploadId, key } = buildUploadObjectKey(input.workspaceId, input.mime, input.uploadId);
  const client = input.client ?? getS3Client();

  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: key,
    ContentType: input.mime,
    ContentLength: input.size,
  });

  const uploadUrl = await getSignedUrl(client, command, {
    expiresIn: env.UPLOAD_PRESIGN_TTL_SECONDS,
  });

  return {
    uploadId,
    r2Key: key,
    publicUrl: buildPublicObjectUrl(key),
    uploadUrl,
    expiresInSeconds: env.UPLOAD_PRESIGN_TTL_SECONDS,
  };
}

export function createR2StorageAdapter(client?: S3Client): ObjectStorageAdapter {
  const env = getEnv();
  const bucket = env.S3_BUCKET;
  if (!bucket) {
    throw new Error("S3_BUCKET is not configured.");
  }
  const s3 = client ?? getS3Client();

  return {
    async getObjectBuffer(key: string): Promise<Buffer> {
      const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!response.Body) {
        throw new Error(`Storage object body missing for key: ${key}`);
      }
      const bytes = await response.Body.transformToByteArray();
      return Buffer.from(bytes);
    },
    async putObjectBuffer(key: string, body: Buffer, contentType: string): Promise<string> {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: `public, max-age=${env.UPLOAD_IMMUTABLE_MAX_AGE_SECONDS}, immutable`,
        })
      );
      return buildPublicObjectUrl(key);
    },
    async deleteObject(key: string): Promise<void> {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
    getPublicUrl(key: string): string {
      return buildPublicObjectUrl(key);
    },
  };
}
