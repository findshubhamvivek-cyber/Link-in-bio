import { inArray } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { verifyStandardWebhookSignature } from "@/lib/billing/dodo";
import { logger } from "@/lib/logger";

export async function POST(request: Request): Promise<Response> {
  const env = getEnv();
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json(
      { error: "Resend webhook secret is not configured." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const rawBody = await request.text();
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

  if (!valid) {
    return Response.json(
      { error: "Invalid webhook signature." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  let payload: { type?: string; data?: { to?: string[] | string; email?: string } };
  try {
    payload = JSON.parse(rawBody) as {
      type?: string;
      data?: { to?: string[] | string; email?: string };
    };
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
