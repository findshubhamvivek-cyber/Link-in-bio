import { NextResponse } from "next/server";
import type Redis from "ioredis";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { readBoundedTextBody } from "@/lib/blocks/public-access";
import {
  buildQrSvg,
  evaluateQrContrast,
  renderQrPngBuffer,
} from "@/lib/qr/generator";
import {
  getQrStyleCatalog,
  migrateQrDesign,
  qrDesignSchema,
} from "@/lib/schemas/growth-tools";
import { extractClientIp, hashIpDaily } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";

const UNSAFE_QR_SCHEME_REGEX = /^\s*(?:javascript|data|vbscript|file):/i;

const publicQrRequestSchema = z.object({
  content: z.string().trim().min(1, "Enter a URL or text to encode.").max(2048),
  format: z.enum(["svg", "png"]).default("svg"),
  width: z.number().int().min(128).max(4096).optional(),
  design: qrDesignSchema.partial().optional(),
});

export async function handlePublicQrToolRequest(
  request: Request,
  options: { skipRateLimit?: boolean; cacheRedis?: Redis } = {}
): Promise<Response> {
  const env = getEnv();
  const headers = { "Cache-Control": "private, no-store" };

  const bodyResult = await readBoundedTextBody(request, env.TOOLS_API_MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return NextResponse.json(
      {
        error:
          bodyResult.reason === "too_large"
            ? "Request body is too large."
            : "Could not read request body.",
      },
      { status: bodyResult.reason === "too_large" ? 413 : 400, headers }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyResult.text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers });
  }

  const parsed = publicQrRequestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid QR request." },
      { status: 400, headers }
    );
  }

  const content = parsed.data.content.trim();
  if (content.length > env.TOOLS_QR_MAX_CONTENT_CHARS) {
    return NextResponse.json(
      { error: `QR content must be at most ${env.TOOLS_QR_MAX_CONTENT_CHARS} characters.` },
      { status: 400, headers }
    );
  }

  if (UNSAFE_QR_SCHEME_REGEX.test(content)) {
    return NextResponse.json(
      { error: "Unsafe URL schemes (javascript:, data:, vbscript:, file:) are not permitted." },
      { status: 400, headers }
    );
  }

  if (!options.skipRateLimit) {
    const clientIp = extractClientIp(request.headers);
    const ipHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET);
    const rl = await checkRateLimit({
      namespace: "tools:qr",
      identifier: ipHash,
      limit: env.RATE_LIMIT_TOOLS_QR_MAX,
      windowSeconds: env.RATE_LIMIT_TOOLS_QR_WINDOW_SECONDS,
      redis: options.cacheRedis,
    });
    if (!rl.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((rl.resetAt.getTime() - Date.now()) / 1000)
      );
      return NextResponse.json(
        { error: "Too many QR requests. Please wait a minute before trying again." },
        {
          status: 429,
          headers: {
            ...headers,
            "Retry-After": String(retryAfterSeconds),
          },
        }
      );
    }
  }

  // Strip workspace-private logoUploadId from public unauthenticated QR payloads
  const safeDesign = migrateQrDesign({
    ...(parsed.data.design ?? {}),
    logoUploadId: null,
  });
  const contrast = evaluateQrContrast(safeDesign);

  if (parsed.data.format === "png") {
    const { pngExport } = getQrStyleCatalog();
    const clampedWidth = Math.min(
      pngExport.maxWidth,
      Math.max(pngExport.minWidth, parsed.data.width ?? pngExport.defaultWidth)
    );
    const pngBuffer = await renderQrPngBuffer(content, safeDesign, {
      width: clampedWidth,
    });
    return new Response(new Uint8Array(pngBuffer), {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "image/png",
        "Content-Disposition": 'attachment; filename="qr-code.png"',
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const svg = buildQrSvg(content, safeDesign);
  return NextResponse.json({ svg, contrast, design: safeDesign }, { status: 200, headers });
}
