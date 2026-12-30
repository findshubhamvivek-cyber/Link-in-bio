import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { getEnv } from "@/config/env";
import { getDownloadFileTypes } from "@/lib/renderer/presets";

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

export function isPrivateFileStorageConfigured(): boolean {
  const env = getEnv();
  return Boolean(
    env.S3_ENDPOINT &&
      env.S3_PRIVATE_BUCKET &&
      env.S3_PRIVATE_BUCKET !== env.S3_BUCKET &&
      env.S3_ACCESS_KEY_ID &&
      env.S3_SECRET_ACCESS_KEY
  );
}

export function getPrivateFileBucket(): string {
  const env = getEnv();
  if (!env.S3_PRIVATE_BUCKET) {
    throw new Error(
      "S3_PRIVATE_BUCKET is not configured. Configure a dedicated private R2 bucket separate from public S3_BUCKET."
    );
  }
  if (env.S3_BUCKET && env.S3_PRIVATE_BUCKET === env.S3_BUCKET) {
    throw new Error(
      "S3_PRIVATE_BUCKET must be a separate private bucket and cannot match public S3_BUCKET."
    );
  }
  return env.S3_PRIVATE_BUCKET;
}

export async function verifyPrivateFileObjectHead(input: {
  r2Key: string;
  expectedMime: string;
  maxBytes?: number;
  client?: S3Client;
}): Promise<{ size: number; mime: string }> {
  const env = getEnv();
  const bucket = getPrivateFileBucket();
  const client = input.client ?? getS3Client();
  const maxBytes = input.maxBytes ?? env.UPLOAD_FILE_MAX_BYTES;

  const head = await client.send(
    new HeadObjectCommand({
      Bucket: bucket,
      Key: input.r2Key,
    })
  );

  const actualSize = Number(head.ContentLength ?? 0);
  if (!Number.isFinite(actualSize) || actualSize <= 0 || actualSize > maxBytes) {
    throw new Error(`Uploaded private file size (${actualSize} bytes) is outside allowed bounds.`);
  }

  const actualMime = (head.ContentType ?? "").split(";")[0]?.trim().toLowerCase() || "";
  const expectedLower = input.expectedMime.trim().toLowerCase();
  if (actualMime && actualMime !== expectedLower) {
    throw new Error(
      `Uploaded file Content-Type "${actualMime}" does not match expected "${expectedLower}".`
    );
  }

  return {
    size: actualSize,
    mime: expectedLower,
  };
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

export function sanitizeDownloadFilename(rawName: string, fallbackExt: string): string {
  const stripped = rawName
    .replaceAll("\\", "/")
    .split("/")
    .pop()
    ?.replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);

  if (!stripped || stripped.length === 0) {
    return `download.${fallbackExt}`;
  }
  return stripped.includes(".") ? stripped : `${stripped}.${fallbackExt}`;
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

export function validatePrivateFileMetadata(input: {
  mime: string;
  size: number;
  filename: string;
}): { ext: string; safeFilename: string } {
  const env = getEnv();
  const allowed = getDownloadFileTypes();
  const matched = allowed.find((item) => item.mime === input.mime);
  if (!matched) {
    throw new Error(
      `Unsupported downloadable file type "${input.mime}". Allowed: ${allowed.map((t) => t.ext.toUpperCase()).join(", ")}`
    );
  }
  if (
    !Number.isInteger(input.size) ||
    input.size <= 0 ||
    input.size > env.UPLOAD_FILE_MAX_BYTES
  ) {
    throw new Error(
      `File size must be between 1 byte and ${env.UPLOAD_FILE_MAX_BYTES} bytes.`
    );
  }
  return {
    ext: matched.ext,
    safeFilename: sanitizeDownloadFilename(input.filename, matched.ext),
  };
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

export async function createPresignedPrivateFilePutUpload(input: {
  workspaceId: string;
  mime: string;
  size: number;
  filename: string;
  uploadId?: string;
  client?: S3Client;
}): Promise<{
  uploadId: string;
  r2Key: string;
  safeFilename: string;
  uploadUrl: string;
  expiresInSeconds: number;
}> {
  const { safeFilename } = validatePrivateFileMetadata({
    mime: input.mime,
    size: input.size,
    filename: input.filename,
  });

  const env = getEnv();
  const bucket = getPrivateFileBucket();
  const uploadId = input.uploadId ?? randomUUID();
  const key = `files/${input.workspaceId}/${uploadId}/${safeFilename}`;
  const client = input.client ?? getS3Client();

  const command = new PutObjectCommand({
    Bucket: bucket,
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
    safeFilename,
    uploadUrl,
    expiresInSeconds: env.UPLOAD_PRESIGN_TTL_SECONDS,
  };
}

export async function createPresignedPrivateFileGetUrl(input: {
  r2Key: string;
  filename: string;
  mime?: string;
  client?: S3Client;
  expiresInSeconds?: number;
}): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
  const env = getEnv();
  const bucket = getPrivateFileBucket();
  const client = input.client ?? getS3Client();
  const ttl = input.expiresInSeconds ?? env.UPLOAD_FILE_PRESIGN_GET_TTL_SECONDS;
  const safeName = sanitizeDownloadFilename(input.filename, "bin").replaceAll('"', "");

  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: input.r2Key,
    ResponseContentDisposition: `attachment; filename="${safeName}"`,
    ResponseContentType: input.mime || "application/octet-stream",
  });

  const downloadUrl = await getSignedUrl(client, command, { expiresIn: ttl });
  return { downloadUrl, expiresInSeconds: ttl };
}

export function createR2StorageAdapter(
  client?: S3Client,
  bucketOverride?: string
): ObjectStorageAdapter {
  const env = getEnv();
  const bucket = bucketOverride ?? env.S3_BUCKET;
  if (!bucket) {
    throw new Error("S3_BUCKET is not configured.");
  }
  const s3 = client ?? getS3Client();

  return {
    async getObjectBuffer(key: string): Promise<Buffer> {
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      if (head.ContentLength && head.ContentLength > env.UPLOAD_MAX_BYTES) {
        throw new Error(
          `Uploaded object exceeds maximum allowed byte size (${env.UPLOAD_MAX_BYTES} bytes).`
        );
      }
      const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!response.Body) {
        throw new Error(`Storage object body missing for key: ${key}`);
      }
      const bytes = await response.Body.transformToByteArray();
      if (bytes.byteLength > env.UPLOAD_MAX_BYTES) {
        throw new Error(
          `Uploaded object exceeds maximum allowed byte size (${env.UPLOAD_MAX_BYTES} bytes).`
        );
      }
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
