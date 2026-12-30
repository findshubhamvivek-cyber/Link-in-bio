import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getEnv } from "@/config/env";

const ENVELOPE_VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;
const CANONICAL_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const EVEN_HEX_RE = /^(?:[0-9a-fA-F]{2})+$/;
const EVEN_OR_EMPTY_HEX_RE = /^(?:[0-9a-fA-F]{2})*$/;

export function parseEncryptionKey(rawKey?: string): Buffer {
  const candidate = (rawKey ?? getEnv().TOKEN_ENCRYPTION_KEY ?? "").trim();
  if (!candidate) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY is not configured. Set a 64-character hex (or 32-byte base64) key to encrypt OAuth tokens."
    );
  }
  let key: Buffer;
  if (HEX_KEY_RE.test(candidate)) {
    key = Buffer.from(candidate, "hex");
  } else if (CANONICAL_BASE64_RE.test(candidate)) {
    key = Buffer.from(candidate, "base64");
  } else {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be a canonical 64-character hex string or valid base64 key."
    );
  }
  if (key.length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes (256 bits).");
  }
  return key;
}

export function isTokenEncryptionConfigured(rawKey?: string): boolean {
  try {
    parseEncryptionKey(rawKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts a secret using AES-256-GCM with a random 96-bit IV and versioned envelope:
 * `v1:<ivHex>:<authTagHex>:<ciphertextHex>`
 */
export function encryptSecret(plaintext: string, rawKey?: string): string {
  const key = parseEncryptionKey(rawKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_VERSION}:${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts a versioned AES-256-GCM envelope and rejects tampered/malformed payloads.
 */
export function decryptSecret(envelope: string, rawKey?: string): string {
  const key = parseEncryptionKey(rawKey);
  const parts = envelope.split(":");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error("Unsupported or malformed encrypted secret envelope.");
  }

  if (
    !EVEN_HEX_RE.test(parts[1]) ||
    !EVEN_HEX_RE.test(parts[2]) ||
    !EVEN_OR_EMPTY_HEX_RE.test(parts[3])
  ) {
    throw new Error("Encrypted secret envelope contains non-hexadecimal segments.");
  }

  const iv = Buffer.from(parts[1], "hex");
  const authTag = Buffer.from(parts[2], "hex");
  const ciphertext = Buffer.from(parts[3], "hex");

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error("Invalid encrypted secret parameters.");
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}
