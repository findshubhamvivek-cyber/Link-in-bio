import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, formSubmissions, profiles, uploads, users, workspaces } from "@/db/schema";
import { isBlockContainerPubliclyVisible, readBoundedTextBody } from "@/lib/blocks/public-access";
import { logger } from "@/lib/logger";
import {
  blockGateConfigSchema,
  type BlockGateConfig,
  type BlockGateInput,
} from "@/lib/schemas/bio";
import {
  createPresignedPrivateFileGetUrl,
  isPrivateFileStorageConfigured,
} from "@/lib/storage/s3";
import { extractClientIp, hashIpDaily } from "@/lib/trust/crypto";
import { isDisposableEmail } from "@/lib/trust/disposable-email";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import { enqueueEspLeadSync } from "@/worker/queues";

const SCRYPT_KEYLEN = 64;
const MAX_PLAUSIBLE_AGE = 120;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOB_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function deriveScryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashGatePassword(plainPassword: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await deriveScryptAsync(plainPassword, salt, SCRYPT_KEYLEN)).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export async function verifyGatePassword(
  plainPassword: string,
  storedHash: string | undefined | null
): Promise<boolean> {
  if (!storedHash || !plainPassword) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(expectedHex)) {
    return false;
  }

  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (expectedBuf.length === 0) return false;
    const derivedBuf = await deriveScryptAsync(plainPassword, salt, expectedBuf.length);
    if (derivedBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

export async function buildStoredGateConfig(
  input: BlockGateInput | null | undefined,
  existing?: BlockGateConfig | null
): Promise<BlockGateConfig | null> {
  if (!input || input.type === "none") {
    return null;
  }

  const env = getEnv();

  if (input.type === "password") {
    const trimmedPassword = input.password ?? "";
    let passwordHash: string | undefined;
    if (trimmedPassword.length > 0) {
      if (trimmedPassword.length > env.GATE_MAX_PASSWORD_LENGTH) {
        throw new Error(
          `Gate password must be at most ${env.GATE_MAX_PASSWORD_LENGTH} characters.`
        );
      }
      passwordHash = await hashGatePassword(trimmedPassword);
    } else if (existing?.type === "password" && existing.passwordHash) {
      passwordHash = existing.passwordHash;
    } else {
      throw new Error("Enter a password to enable a password gate.");
    }

    return blockGateConfigSchema.parse({
      v: 1,
      type: "password",
      passwordHash,
      hint: input.hint?.trim() || undefined,
    });
  }

  if (input.type === "age") {
    return blockGateConfigSchema.parse({
      v: 1,
      type: "age",
      minAge: input.minAge ?? 18,
    });
  }

  if (input.type === "confirmation") {
    return blockGateConfigSchema.parse({
      v: 1,
      type: "confirmation",
      confirmLabel:
        input.confirmLabel?.trim() || "I confirm I want to view this content",
    });
  }

  return blockGateConfigSchema.parse({
    v: 1,
    type: "lead",
    leadPrompt: input.leadPrompt?.trim() || "Enter your email to unlock",
    requireName: Boolean(input.requireName),
  });
}

export function calculateAgeFromDob(dobIso: string, now: Date = new Date()): number | null {
  const match = DOB_REGEX.exec(dobIso.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  let age = now.getUTCFullYear() - year;
  const currentMonth = now.getUTCMonth() + 1;
  const currentDay = now.getUTCDate();
  if (currentMonth < month || (currentMonth === month && currentDay < day)) {
    age -= 1;
  }
  if (age < 0 || age > MAX_PLAUSIBLE_AGE) {
    return null;
  }
  return age;
}

const unlockBodySchema = z.object({
  blockId: z.string().regex(UUID_REGEX, "Invalid block ID"),
  password: z.string().optional(),
  dob: z.string().max(20).optional(),
  age: z.number().int().min(1).max(MAX_PLAUSIBLE_AGE).optional(),
  confirmed: z.boolean().optional(),
  email: z.string().trim().max(160).optional(),
  name: z.string().trim().max(120).optional(),
  _hp: z.string().max(200).optional(),
});

export type GateFileSigner = (input: {
  r2Key: string;
  filename: string;
  mime?: string;
}) => Promise<{ downloadUrl: string; expiresInSeconds: number }>;

export async function handlePublicGateUnlock(
  request: Request,
  options: {
    db?: Database;
    now?: Date;
    skipRateLimit?: boolean;
    signer?: GateFileSigner;
    enqueueEspSync?: (submissionId: string) => Promise<void>;
  } = {}
): Promise<Response> {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };
  const env = getEnv();

  const bodyRead = await readBoundedTextBody(request, env.ANALYTICS_BEACON_MAX_BYTES * 4);
  if (!bodyRead.ok) {
    return NextResponse.json(
      {
        error:
          bodyRead.reason === "too_large"
            ? "Request payload too large."
            : "Failed to read request payload.",
      },
      { status: bodyRead.reason === "too_large" ? 413 : 400, headers: noStoreHeaders }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bodyRead.text);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: noStoreHeaders }
    );
  }

  const parsed = unlockBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid unlock request." },
      { status: 400, headers: noStoreHeaders }
    );
  }

  if (parsed.data._hp && parsed.data._hp.trim().length > 0) {
    return NextResponse.json(
      { error: "Access denied." },
      { status: 403, headers: noStoreHeaders }
    );
  }

  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const clientIp = extractClientIp(request.headers);
  const ipHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET, now);

  if (!options.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "gate_unlock",
      identifier: `${parsed.data.blockId}:${ipHash}`,
      limit: env.RATE_LIMIT_GATE_MAX,
      windowSeconds: env.RATE_LIMIT_GATE_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many unlock attempts. Please wait a few minutes." },
        { status: 429, headers: noStoreHeaders }
      );
    }
  }

  const [record] = await db
    .select({
      block: blocks,
      profile: profiles,
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(blocks)
    .innerJoin(profiles, eq(profiles.id, blocks.profileId))
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        eq(blocks.id, parsed.data.blockId),
        eq(blocks.isHidden, false),
        isNull(blocks.deletedAt)
      )
    )
    .limit(1);

  if (
    !record ||
    record.ownerDeletedAt !== null ||
    record.profile.isSuspended ||
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now) ||
    !(await isBlockContainerPubliclyVisible(db, record.block, now))
  ) {
    return NextResponse.json(
      { error: "This content is currently unavailable." },
      { status: 404, headers: noStoreHeaders }
    );
  }

  const gateParsed = blockGateConfigSchema.safeParse(record.block.gateConfig);
  if (!gateParsed.success) {
    return NextResponse.json(
      { error: "This block is not gated." },
      { status: 400, headers: noStoreHeaders }
    );
  }

  const gate = gateParsed.data;

  if (gate.type === "password") {
    const candidate = parsed.data.password ?? "";
    if (
      candidate.length === 0 ||
      candidate.length > env.GATE_MAX_PASSWORD_LENGTH ||
      !(await verifyGatePassword(candidate, gate.passwordHash))
    ) {
      return NextResponse.json(
        { error: "Incorrect password. Please try again." },
        { status: 403, headers: noStoreHeaders }
      );
    }
  } else if (gate.type === "age") {
    const minAge = gate.minAge ?? 18;
    const computedAge =
      parsed.data.dob !== undefined
        ? calculateAgeFromDob(parsed.data.dob, now)
        : (parsed.data.age ?? null);

    if (computedAge === null || computedAge < minAge) {
      return NextResponse.json(
        { error: `You must be at least ${minAge} years old to access this content.` },
        { status: 403, headers: noStoreHeaders }
      );
    }
  } else if (gate.type === "confirmation") {
    if (parsed.data.confirmed !== true) {
      return NextResponse.json(
        { error: "Please confirm before continuing." },
        { status: 403, headers: noStoreHeaders }
      );
    }
  } else if (gate.type === "lead") {
    const email = (parsed.data.email ?? "").trim().toLowerCase();
    const name = (parsed.data.name ?? "").trim();
    if (!EMAIL_REGEX.test(email)) {
      return NextResponse.json(
        { error: "Please enter a valid email address to unlock." },
        { status: 400, headers: noStoreHeaders }
      );
    }
    if (await isDisposableEmail(email, db)) {
      return NextResponse.json(
        { error: "Disposable email addresses are not accepted." },
        { status: 400, headers: noStoreHeaders }
      );
    }
    if (gate.requireName && name.length === 0) {
      return NextResponse.json(
        { error: "Please enter your name to unlock." },
        { status: 400, headers: noStoreHeaders }
      );
    }

    const [insertedLead] = await db
      .insert(formSubmissions)
      .values({
        profileId: record.profile.id,
        blockId: record.block.id,
        workspaceId: record.workspace.id,
        email,
        answers: name ? { email, name } : { email },
        sourceType: "LEAD_GATE",
        submitterIpHash: ipHash,
      })
      .returning({ id: formSubmissions.id });

    if (insertedLead) {
      const enqueueEsp = options.enqueueEspSync ?? enqueueEspLeadSync;
      enqueueEsp(insertedLead.id).catch((err) => {
        logger.warn(
          { err, submissionId: insertedLead.id },
          "Failed to enqueue ESP sync for lead gate submission"
        );
      });
    }
  }

  // Resolve unlocked destination (LINK URL or 60s signed R2 URL for FILE_DOWNLOAD)
  if (record.block.type === "FILE_DOWNLOAD") {
    if (!record.block.fileUploadId) {
      return NextResponse.json(
        { error: "No file is attached to this block." },
        { status: 404, headers: noStoreHeaders }
      );
    }
    const [upload] = await db
      .select()
      .from(uploads)
      .where(
        and(
          eq(uploads.id, record.block.fileUploadId),
          eq(uploads.isPrivate, true),
          eq(uploads.status, "READY")
        )
      )
      .limit(1);

    if (!upload) {
      return NextResponse.json(
        { error: "Download file is unavailable." },
        { status: 404, headers: noStoreHeaders }
      );
    }

    if (!options.signer && !isPrivateFileStorageConfigured()) {
      return NextResponse.json(
        { error: "File storage is not configured." },
        { status: 503, headers: noStoreHeaders }
      );
    }

    const signed = options.signer
      ? await options.signer({
          r2Key: upload.r2Key,
          filename: upload.originalFilename ?? "download",
          mime: upload.mime,
        })
      : await createPresignedPrivateFileGetUrl({
          r2Key: upload.r2Key,
          filename: upload.originalFilename ?? "download",
          mime: upload.mime,
        });

    return NextResponse.json(
      {
        unlocked: true,
        destinationUrl: signed.downloadUrl,
        isDownload: true,
      },
      { status: 200, headers: noStoreHeaders }
    );
  }

  if (!record.block.url) {
    return NextResponse.json(
      { error: "Destination URL is unavailable." },
      { status: 404, headers: noStoreHeaders }
    );
  }

  return NextResponse.json(
    {
      unlocked: true,
      destinationUrl: record.block.url,
      isDownload: false,
    },
    { status: 200, headers: noStoreHeaders }
  );
}
