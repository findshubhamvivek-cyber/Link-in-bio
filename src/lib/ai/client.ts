import { and, eq, sql } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { aiUsageLedger, workspaces } from "@/db/schema";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import type { AiFeatureId } from "./schemas";

export type AiServiceErrorCode =
  | "BAD_REQUEST"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "PRECONDITION_FAILED"
  | "TOO_MANY_REQUESTS"
  | "SERVICE_UNAVAILABLE";

export class AiServiceError extends Error {
  readonly code: AiServiceErrorCode;
  constructor(code: AiServiceErrorCode, message: string) {
    super(message);
    this.name = "AiServiceError";
    this.code = code;
  }
}

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiCompletionResult {
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiQuotaSnapshot {
  usedTokens: number;
  monthlyLimit: number;
  remainingTokens: number;
  periodKey: string;
}

export type AiFetcher = typeof fetch;

export function isAiConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL);
}

export function getAiPeriodKey(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function getWorkspaceMonthlyAiQuota(plan: "STARTER" | "PRO"): number {
  const env = getEnv();
  return plan === "PRO"
    ? env.AI_QUOTA_PRO_MONTHLY_TOKENS
    : env.AI_QUOTA_STARTER_MONTHLY_TOKENS;
}

export async function getWorkspaceAiQuotaSnapshot(
  workspaceId: string,
  plan: "STARTER" | "PRO",
  options: { db?: Database; now?: Date } = {}
): Promise<AiQuotaSnapshot> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const periodKey = getAiPeriodKey(now);
  const monthlyLimit = getWorkspaceMonthlyAiQuota(plan);

  const [sumRow] = await db
    .select({
      used: sql<number>`coalesce(sum(${aiUsageLedger.totalTokens}), 0)::int`,
    })
    .from(aiUsageLedger)
    .where(
      and(
        eq(aiUsageLedger.workspaceId, workspaceId),
        eq(aiUsageLedger.periodKey, periodKey)
      )
    );

  const usedTokens = Number(sumRow?.used ?? 0);
  return {
    usedTokens,
    monthlyLimit,
    remainingTokens: Math.max(0, monthlyLimit - usedTokens),
    periodKey,
  };
}

function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

async function callOpenAiCompatibleProvider(input: {
  messages: AiChatMessage[];
  maxTokens: number;
  temperature?: number;
  jsonMode?: boolean;
  fetcher?: AiFetcher;
}): Promise<AiCompletionResult> {
  const env = getEnv();
  if (!env.AI_API_BASE_URL || !env.AI_API_KEY || !env.AI_MODEL) {
    throw new AiServiceError(
      "SERVICE_UNAVAILABLE",
      "AI provider is not configured on this server. Set AI_API_BASE_URL, AI_API_KEY, and AI_MODEL."
    );
  }

  const baseUrl = env.AI_API_BASE_URL.replace(/\/$/, "");
  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;
  const fetcher = input.fetcher ?? fetch;

  const requestBody: Record<string, unknown> = {
    model: env.AI_MODEL,
    messages: input.messages,
    max_tokens: input.maxTokens,
    temperature: input.temperature ?? 0.3,
  };
  if (input.jsonMode) {
    requestBody.response_format = { type: "json_object" };
  }

  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.AI_API_KEY}`,
        "Content-Type": "application/json",
        "User-Agent": `${env.APP_NAME}-AI/1.0`,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(env.AI_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI upstream request failed.";
    throw new AiServiceError("SERVICE_UNAVAILABLE", `AI provider request failed: ${message}`);
  }

  if (!response.ok) {
    const snippet = (await response.text().catch(() => "")).trim().slice(0, 300);
    if (response.status === 429) {
      throw new AiServiceError(
        "TOO_MANY_REQUESTS",
        "AI provider is currently rate-limited. Please retry in a moment."
      );
    }
    throw new AiServiceError(
      "SERVICE_UNAVAILABLE",
      `AI provider returned HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`
    );
  }

  let parsed: {
    model?: string;
    choices?: Array<{ message?: { content?: string | null } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  try {
    parsed = (await response.json()) as typeof parsed;
  } catch {
    throw new AiServiceError("SERVICE_UNAVAILABLE", "AI provider returned invalid JSON.");
  }

  const content = parsed.choices?.[0]?.message?.content?.trim() ?? "";
  if (!content) {
    throw new AiServiceError("SERVICE_UNAVAILABLE", "AI provider returned an empty response.");
  }

  const fallbackPromptTokens = input.messages.reduce(
    (sum, msg) => sum + estimateTokenCount(msg.content),
    0
  );
  const fallbackCompletionTokens = estimateTokenCount(content);

  const promptTokens =
    typeof parsed.usage?.prompt_tokens === "number" && parsed.usage.prompt_tokens >= 0
      ? Math.round(parsed.usage.prompt_tokens)
      : fallbackPromptTokens;
  const completionTokens =
    typeof parsed.usage?.completion_tokens === "number" && parsed.usage.completion_tokens >= 0
      ? Math.round(parsed.usage.completion_tokens)
      : fallbackCompletionTokens;
  const totalTokens =
    typeof parsed.usage?.total_tokens === "number" && parsed.usage.total_tokens > 0
      ? Math.round(parsed.usage.total_tokens)
      : Math.max(1, promptTokens + completionTokens);

  return {
    content,
    model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : env.AI_MODEL,
    promptTokens,
    completionTokens,
    totalTokens,
  };
}

/**
 * Concurrency-safe AI execution:
 * 1. Locks workspace row (`FOR UPDATE`) and verifies Full Access + monthly token quota.
 * 2. Inserts a provisional reservation row in `ai_usage_ledger` for `reservedTokens` before releasing the DB lock.
 * 3. Calls the configured OpenAI-compatible provider outside any DB transaction.
 * 4. Reconciles actual token counts on success or deletes the reservation row on error.
 */
export async function reserveAndRunAiCompletion(input: {
  workspaceId: string;
  profileId: string | null;
  feature: AiFeatureId;
  messages: AiChatMessage[];
  maxTokens: number;
  temperature?: number;
  jsonMode?: boolean;
  db?: Database;
  now?: Date;
  fetcher?: AiFetcher;
}): Promise<AiCompletionResult> {
  const env = getEnv();
  if (!isAiConfigured() || !env.AI_MODEL) {
    throw new AiServiceError(
      "SERVICE_UNAVAILABLE",
      "AI features are not configured on this server. Set AI_API_BASE_URL, AI_API_KEY, and AI_MODEL."
    );
  }

  const db = input.db ?? getDb();
  const now = input.now ?? new Date();
  const periodKey = getAiPeriodKey(now);
  const promptEstimate = input.messages.reduce(
    (sum, msg) => sum + estimateTokenCount(msg.content),
    0
  );
  const reservedTokens = Math.max(1, promptEstimate + input.maxTokens);

  const reservation = await db.transaction(async (tx) => {
    const [lockedWorkspace] = await tx
      .select({
        id: workspaces.id,
        plan: workspaces.plan,
        subscriptionStatus: workspaces.subscriptionStatus,
        accessExpiresAt: workspaces.accessExpiresAt,
        graceEndsAt: workspaces.graceEndsAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update")
      .limit(1);

    if (!lockedWorkspace) {
      throw new AiServiceError("NOT_FOUND", "Workspace not found.");
    }

    if (
      lockedWorkspace.subscriptionStatus === "PROSPECT" ||
      !isWorkspaceFullAccess(lockedWorkspace, now)
    ) {
      throw new AiServiceError(
        "FORBIDDEN",
        "AI features are paused in Lite or Prospect mode. Reactivate your plan to use AI Studio."
      );
    }

    const monthlyLimit = getWorkspaceMonthlyAiQuota(lockedWorkspace.plan);
    const [sumRow] = await tx
      .select({
        used: sql<number>`coalesce(sum(${aiUsageLedger.totalTokens}), 0)::int`,
      })
      .from(aiUsageLedger)
      .where(
        and(
          eq(aiUsageLedger.workspaceId, input.workspaceId),
          eq(aiUsageLedger.periodKey, periodKey)
        )
      );

    const usedTokens = Number(sumRow?.used ?? 0);
    if (usedTokens + reservedTokens > monthlyLimit) {
      throw new AiServiceError(
        "TOO_MANY_REQUESTS",
        `Monthly AI token quota reached (${usedTokens.toLocaleString()} / ${monthlyLimit.toLocaleString()} tokens used for ${periodKey}).`
      );
    }

    const [inserted] = await tx
      .insert(aiUsageLedger)
      .values({
        workspaceId: input.workspaceId,
        profileId: input.profileId,
        feature: input.feature,
        model: env.AI_MODEL!,
        promptTokens: promptEstimate,
        completionTokens: input.maxTokens,
        totalTokens: reservedTokens,
        periodKey,
        createdAt: now,
      })
      .returning({ id: aiUsageLedger.id });

    return inserted;
  });

  try {
    const result = await callOpenAiCompatibleProvider({
      messages: input.messages,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
      jsonMode: input.jsonMode,
      fetcher: input.fetcher,
    });

    await db
      .update(aiUsageLedger)
      .set({
        model: result.model,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        totalTokens: result.totalTokens,
      })
      .where(eq(aiUsageLedger.id, reservation.id));

    return result;
  } catch (err) {
    await db
      .delete(aiUsageLedger)
      .where(eq(aiUsageLedger.id, reservation.id))
      .catch(() => undefined);
    throw err;
  }
}

export function extractJsonObjectFromLlmText(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new AiServiceError(
      "BAD_REQUEST",
      "AI response did not contain a valid JSON patch object."
    );
  }
}
