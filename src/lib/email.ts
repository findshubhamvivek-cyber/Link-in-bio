import { getEnv } from "@/config/env";
import { logger } from "@/lib/logger";

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
  headers?: Record<string, string>;
}

export interface SendEmailResult {
  sent: boolean;
  providerMessageId: string | null;
  skipped?: boolean;
}

type EmailObserver = (input: SendEmailInput) => void;
let emailObserver: EmailObserver | null = null;

export function setEmailObserverForTests(observer: EmailObserver | null): void {
  emailObserver = observer;
}

export async function sendEmail(
  input: SendEmailInput,
  fetcher: typeof fetch = fetch
): Promise<SendEmailResult> {
  if (emailObserver) {
    emailObserver(input);
  }

  const env = getEnv();
  if (!env.RESEND_API_KEY) {
    logger.warn(
      { to: input.to, subject: input.subject, idempotencyKey: input.idempotencyKey },
      "RESEND_API_KEY not configured; email delivery skipped"
    );
    return { sent: false, providerMessageId: null, skipped: true };
  }

  const requestHeaders: Record<string, string> = {
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (input.idempotencyKey) {
    requestHeaders["Idempotency-Key"] = input.idempotencyKey;
  }

  const payloadBody: Record<string, unknown> = {
    from: env.EMAIL_FROM,
    to: [input.to],
    subject: input.subject,
    html: input.html,
    text: input.text,
  };
  if (input.headers && Object.keys(input.headers).length > 0) {
    payloadBody.headers = input.headers;
  }

  const response = await fetcher(env.RESEND_API_URL, {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(payloadBody),
    signal: AbortSignal.timeout(env.RESEND_API_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorBody = await response.text().catch(() => "");
    logger.error(
      { status: response.status, errorBody, idempotencyKey: input.idempotencyKey },
      "Resend email delivery failed"
    );
    throw new Error(`Resend API returned HTTP ${response.status}`);
  }

  const payload = (await response.json()) as { id?: string };
  return {
    sent: true,
    providerMessageId: payload.id ?? null,
  };
}
