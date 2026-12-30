import { getEnv } from "@/config/env";
import { readBoundedTextBody } from "@/lib/blocks/public-access";
import { verifyStandardWebhookSignature } from "@/lib/billing/dodo";
import { processDodoWebhookEvent } from "@/lib/billing/webhooks";
import { logger } from "@/lib/logger";

export async function POST(request: Request): Promise<Response> {
  const env = getEnv();
  const secret = env.DODO_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json(
      { error: "Dodo webhook secret is not configured." },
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
  const webhookId = request.headers.get("webhook-id");
  const webhookTimestamp = request.headers.get("webhook-timestamp");
  const webhookSignature = request.headers.get("webhook-signature");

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

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Malformed JSON webhook body." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  try {
    const result = await processDodoWebhookEvent({
      webhookId,
      payload,
    });
    return Response.json(
      {
        ok: true,
        duplicate: result.duplicate,
        handled: result.handled,
      },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    logger.error({ err: error, webhookId }, "Failed processing Dodo webhook");
    return Response.json(
      { error: "Webhook processing failed." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
