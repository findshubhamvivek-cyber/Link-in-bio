import { getEnv } from "@/config/env";
import { logger } from "@/lib/logger";

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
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

  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (input.idempotencyKey) {
    headers["Idempotency-Key"] = input.idempotencyKey;
  }

  const response = await fetcher(env.RESEND_API_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [input.to],
      subject: input.subject,
      html: input.html,
      text: input.text,
    }),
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
