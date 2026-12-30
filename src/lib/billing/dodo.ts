import { createHmac, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/config/env";
import type { BillingCurrency, BillingInterval, PlanTier } from "./plans";

export type DodoSubscriptionStatus =
  | "pending"
  | "active"
  | "on_hold"
  | "paused"
  | "cancelled"
  | "failed"
  | "expired";

export interface DodoSubscriptionSnapshot {
  subscriptionId: string;
  customerId: string | null;
  productId: string | null;
  status: DodoSubscriptionStatus;
  nextBillingDate: Date | null;
  expiresAt: Date | null;
  cancelledAt: Date | null;
  currency: string | null;
  metadata: Record<string, string>;
}

export interface DodoApiClientOptions {
  fetcher?: typeof fetch;
  apiKey?: string;
  apiBaseUrl?: string;
}

export interface VerifyStandardWebhookInput {
  rawBody: string;
  webhookId: string | null;
  webhookTimestamp: string | null;
  webhookSignature: string | null;
  secret: string;
  now?: Date;
  toleranceSeconds?: number;
}

function decodeStandardWebhookSecret(secret: string): Buffer {
  const trimmed = secret.trim();
  if (trimmed.startsWith("whsec_")) {
    return Buffer.from(trimmed.slice("whsec_".length), "base64");
  }
  return Buffer.from(trimmed, "utf8");
}

export function signStandardWebhookPayload(input: {
  webhookId: string;
  webhookTimestamp: string;
  rawBody: string;
  secret: string;
}): string {
  const key = decodeStandardWebhookSecret(input.secret);
  const signedContent = `${input.webhookId}.${input.webhookTimestamp}.${input.rawBody}`;
  const digest = createHmac("sha256", key).update(signedContent).digest("base64");
  return `v1,${digest}`;
}

/**
 * Verifies Standard Webhooks signatures (used by both Dodo Payments and Resend).
 * Spec: HMAC-SHA256 over `${webhook-id}.${webhook-timestamp}.${rawBody}` with replay window.
 */
export function verifyStandardWebhookSignature(input: VerifyStandardWebhookInput): boolean {
  if (!input.webhookId || !input.webhookTimestamp || !input.webhookSignature || !input.secret) {
    return false;
  }

  const parsedTs = Number(input.webhookTimestamp);
  if (!Number.isFinite(parsedTs)) {
    return false;
  }

  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const tolerance = input.toleranceSeconds ?? getEnv().WEBHOOK_SIGNATURE_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - parsedTs) > tolerance) {
    return false;
  }

  const key = decodeStandardWebhookSecret(input.secret);
  const signedContent = `${input.webhookId}.${input.webhookTimestamp}.${input.rawBody}`;
  const expected = createHmac("sha256", key).update(signedContent).digest();

  const candidates = input.webhookSignature.trim().split(/\s+/);
  for (const candidate of candidates) {
    const [version, b64] = candidate.split(",", 2);
    if (version !== "v1" || !b64) {
      continue;
    }
    const received = Buffer.from(b64, "base64");
    if (received.length === expected.length && timingSafeEqual(received, expected)) {
      return true;
    }
  }

  return false;
}

function normalizeDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeStatus(value: unknown): DodoSubscriptionStatus {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  switch (raw) {
    case "active":
    case "pending":
    case "on_hold":
    case "paused":
    case "cancelled":
    case "failed":
    case "expired":
      return raw;
    case "canceled":
      return "cancelled";
    default:
      return "pending";
  }
}

function normalizeMetadata(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") {
      result[k] = v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      result[k] = String(v);
    }
  }
  return result;
}

export function parseDodoSubscriptionPayload(raw: Record<string, unknown>): DodoSubscriptionSnapshot {
  const customerObj =
    raw.customer && typeof raw.customer === "object"
      ? (raw.customer as Record<string, unknown>)
      : null;

  const subscriptionId =
    typeof raw.subscription_id === "string"
      ? raw.subscription_id
      : typeof raw.id === "string"
        ? raw.id
        : "";

  const customerId =
    typeof raw.customer_id === "string"
      ? raw.customer_id
      : typeof customerObj?.customer_id === "string"
        ? customerObj.customer_id
        : null;

  const productId = typeof raw.product_id === "string" ? raw.product_id : null;

  return {
    subscriptionId,
    customerId,
    productId,
    status: normalizeStatus(raw.status),
    nextBillingDate: normalizeDate(raw.next_billing_date ?? raw.current_period_end),
    expiresAt: normalizeDate(raw.expires_at ?? raw.next_billing_date ?? raw.current_period_end),
    cancelledAt: normalizeDate(raw.cancelled_at ?? raw.canceled_at),
    currency: typeof raw.currency === "string" ? raw.currency.toUpperCase() : null,
    metadata: normalizeMetadata(raw.metadata),
  };
}

export async function createDodoCheckoutSession(
  input: {
    workspaceId: string;
    productId: string;
    tier: PlanTier;
    interval: BillingInterval;
    currency: BillingCurrency;
    customerEmail: string;
    customerName: string;
    customerId?: string | null;
    trialPeriodDays: number;
    returnUrl: string;
  },
  options: DodoApiClientOptions = {}
): Promise<{ sessionId: string; checkoutUrl: string }> {
  const env = getEnv();
  const apiKey = options.apiKey ?? env.DODO_API_KEY;
  if (!apiKey) {
    throw new Error("DODO_API_KEY is not configured.");
  }

  const baseUrl = (options.apiBaseUrl ?? env.DODO_API_BASE_URL).replace(/\/$/, "");
  const fetcher = options.fetcher ?? fetch;
  const clampedTrialDays = Math.max(0, Math.min(env.DODO_MAX_TRIAL_DAYS, input.trialPeriodDays));

  const body: Record<string, unknown> = {
    product_cart: [{ product_id: input.productId, quantity: 1 }],
    customer: input.customerId
      ? { customer_id: input.customerId }
      : { email: input.customerEmail, name: input.customerName },
    billing_currency: input.currency,
    return_url: input.returnUrl,
    metadata: {
      workspace_id: input.workspaceId,
      plan: input.tier,
      interval: input.interval,
      currency: input.currency,
    },
  };

  if (clampedTrialDays > 0) {
    body.subscription_data = {
      trial_period_days: clampedTrialDays,
    };
  }

  const response = await fetcher(`${baseUrl}/checkouts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(env.DODO_API_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(`Dodo checkout creation failed (HTTP ${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as {
    session_id?: string;
    id?: string;
    checkout_url?: string;
  };
  if (!data.checkout_url) {
    throw new Error("Dodo checkout response did not include checkout_url.");
  }

  return {
    sessionId: data.session_id ?? data.id ?? "",
    checkoutUrl: data.checkout_url,
  };
}

export async function fetchDodoSubscription(
  subscriptionId: string,
  options: DodoApiClientOptions = {}
): Promise<DodoSubscriptionSnapshot> {
  const env = getEnv();
  const apiKey = options.apiKey ?? env.DODO_API_KEY;
  if (!apiKey) {
    throw new Error("DODO_API_KEY is not configured.");
  }

  const baseUrl = (options.apiBaseUrl ?? env.DODO_API_BASE_URL).replace(/\/$/, "");
  const fetcher = options.fetcher ?? fetch;

  const response = await fetcher(
    `${baseUrl}/subscriptions/${encodeURIComponent(subscriptionId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(env.DODO_API_TIMEOUT_MS),
    }
  );

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(`Dodo subscription fetch failed (HTTP ${response.status}): ${errorText}`);
  }

  const raw = (await response.json()) as Record<string, unknown>;
  return parseDodoSubscriptionPayload(raw);
}

export async function cancelDodoSubscription(
  subscriptionId: string,
  options: DodoApiClientOptions = {}
): Promise<{ cancelled: boolean }> {
  const env = getEnv();
  const apiKey = options.apiKey ?? env.DODO_API_KEY;
  if (!apiKey) {
    throw new Error("DODO_API_KEY is not configured.");
  }

  const baseUrl = (options.apiBaseUrl ?? env.DODO_API_BASE_URL).replace(/\/$/, "");
  const fetcher = options.fetcher ?? fetch;

  const response = await fetcher(
    `${baseUrl}/subscriptions/${encodeURIComponent(subscriptionId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ status: "cancelled" }),
      signal: AbortSignal.timeout(env.DODO_API_TIMEOUT_MS),
    }
  );

  if (response.status === 404) {
    return { cancelled: true };
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(`Dodo subscription cancel failed (HTTP ${response.status}): ${errorText}`);
  }

  return { cancelled: true };
}

export async function createDodoCustomerPortalSession(
  customerId: string,
  options: DodoApiClientOptions = {}
): Promise<{ portalUrl: string }> {
  const env = getEnv();
  const apiKey = options.apiKey ?? env.DODO_API_KEY;
  if (!apiKey) {
    throw new Error("DODO_API_KEY is not configured.");
  }

  const baseUrl = (options.apiBaseUrl ?? env.DODO_API_BASE_URL).replace(/\/$/, "");
  const fetcher = options.fetcher ?? fetch;

  const response = await fetcher(
    `${baseUrl}/customers/${encodeURIComponent(customerId)}/customer-portal/session`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(env.DODO_API_TIMEOUT_MS),
    }
  );

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(`Dodo portal session failed (HTTP ${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as { link?: string; url?: string };
  const portalUrl = data.link ?? data.url;
  if (!portalUrl) {
    throw new Error("Dodo customer portal response did not include a portal URL.");
  }

  return { portalUrl };
}
