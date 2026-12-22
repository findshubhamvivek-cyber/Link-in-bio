import { getEnv } from "@/config/env";
import { logger } from "@/lib/logger";

export interface TurnstileVerifyInput {
  token: string | null | undefined;
  remoteIp?: string;
  secretKey?: string;
  verifyUrl?: string;
  fetcher?: typeof fetch;
}

export interface TurnstileVerifyResult {
  success: boolean;
  skipped?: boolean;
  errorCodes: string[];
}

export async function verifyTurnstileToken(
  input: TurnstileVerifyInput
): Promise<TurnstileVerifyResult> {
  const env = getEnv();
  const secretKey = input.secretKey ?? env.TURNSTILE_SECRET_KEY;
  const verifyUrl = input.verifyUrl ?? env.TURNSTILE_VERIFY_URL;
  const fetcher = input.fetcher ?? fetch;

  if (!secretKey) {
    logger.debug("Turnstile secret key not configured; skipping verification");
    return { success: true, skipped: true, errorCodes: [] };
  }

  if (!input.token || input.token.trim().length === 0) {
    return { success: false, errorCodes: ["missing-input-response"] };
  }

  const form = new URLSearchParams();
  form.set("secret", secretKey);
  form.set("response", input.token.trim());
  if (input.remoteIp && input.remoteIp !== "unknown") {
    form.set("remoteip", input.remoteIp);
  }

  const response = await fetcher(verifyUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });

  if (!response.ok) {
    logger.warn({ status: response.status }, "Turnstile verification HTTP failure");
    return { success: false, errorCodes: [`http-${response.status}`] };
  }

  const payload = (await response.json()) as {
    success?: boolean;
    "error-codes"?: string[];
  };

  return {
    success: Boolean(payload.success),
    errorCodes: Array.isArray(payload["error-codes"]) ? payload["error-codes"] : [],
  };
}
