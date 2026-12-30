import { inArray } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { readBoundedTextBody } from "@/lib/blocks/public-access";
import { verifyStandardWebhookSignature } from "@/lib/billing/dodo";
import { logger } from "@/lib/logger";
import { getCacheRedis } from "@/lib/redis";

export async function POST(request: Request): Promise<Response> {
  const env = getEnv();
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json(
      { error: "Resend webhook secret is not configured." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const bodyRead = await readBoundedTextBody(request, env.WEBHOOK_MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return Response.json(
      {
        error:
          bodyRead.reason === "too_large"
            ? "Webhook payload too large."
            : "Failed to read webhook body.",
      },
      {
        status: bodyRead.reason === "too_large" ? 413 : 400,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  }

  const rawBody = bodyRead.text;
  const webhookId = request.headers.get("svix-id") ?? request.headers.get("webhook-id");
  const webhookTimestamp =
    request.headers.get("svix-timestamp") ?? request.headers.get("webhook-timestamp");
  const webhookSignature =
    request.headers.get("svix-signature") ?? request.headers.get("webhook-signature");

  const valid = verifyStandardWebhookSignature({
    rawBody,
    webhookId,
    webhookTimestamp,
    webhookSignature,
    secret,
  });

  if (!valid || !webhookId) {
    return Response.json(
      { error: "Invalid webhook signature." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  // Deduplicate replay within signature tolerance window + buffer
  const dedupTtl = Math.max(3600, env.WEBHOOK_SIGNATURE_TOLERANCE_SECONDS * 4);
  const acquired = await getCacheRedis()
    .set(`resend:wh:${webhookId}`, "1", "EX", dedupTtl, "NX")
    .catch(() => "OK");

  if (acquired !== "OK") {
    return Response.json(
      { ok: true, duplicate: true },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  let payload: {
    type?: string;
    data?: {
      to?: string[] | string;
      email?: string;
      bounce?: { type?: string; subType?: string };
    };
  };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    return Response.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const eventType = (payload.type ?? "").toLowerCase();
  if (eventType !== "email.bounced" && eventType !== "email.complained") {
    return Response.json(
      { ok: true, ignored: true },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  // Do not permanently suppress transient / soft bounces (e.g. mailbox temporarily full)
  const bounceType = payload.data?.bounce?.type?.trim().toLowerCase();
  if (eventType === "email.bounced" && (bounceType === "transient" || bounceType === "soft")) {
    logger.warn(
      { webhookId, bounceType },
      "Ignoring transient email bounce without permanent suppression"
    );
    return Response.json(
      { ok: true, transient: true, suppressed: 0 },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const rawRecipients = payload.data?.to ?? payload.data?.email;
  const recipients = (Array.isArray(rawRecipients) ? rawRecipients : rawRecipients ? [rawRecipients] : [])
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

  if (recipients.length > 0) {
    const db = getDb();
    await db
      .update(users)
      .set({ emailBouncedAt: new Date(), updatedAt: new Date() })
      .where(inArray(users.email, recipients));

    logger.warn(
      { eventType, recipientCount: recipients.length },
      "Marked bounced/complained recipient emails for suppression"
    );
  }

  return Response.json(
    { ok: true, suppressed: recipients.length },
    { status: 200, headers: { "Cache-Control": "private, no-store" } }
  );
}
