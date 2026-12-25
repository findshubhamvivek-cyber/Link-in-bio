import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { getAuth } from "@/lib/auth";
import {
  consumeInstagramOAuthState,
  exchangeInstagramCodeForLongLivedToken,
  syncInstagramProfile,
  upsertInstagramConnection,
} from "@/lib/integrations/instagram";
import type { ObjectStorageAdapter } from "@/lib/storage/s3";
import { isFeatureEnabled } from "@/lib/trust/feature-flags";

function redirectToDashboard(paramKey: "ig" | "ig_error", value: string): Response {
  const env = getEnv();
  const target = new URL(`${env.APP_URL.replace(/\/$/, "")}/dashboard`);
  target.searchParams.set("tab", "settings");
  target.searchParams.set(paramKey, value);
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      "Cache-Control": "private, no-store",
    },
  });
}

export async function handleInstagramOAuthCallback(
  request: Request,
  options: {
    db?: Database;
    cacheRedis?: Redis;
    fetcher?: typeof fetch;
    storage?: ObjectStorageAdapter | null;
    sessionUserId?: string | null;
  } = {}
): Promise<Response> {
  const db = options.db ?? getDb();
  const featureEnabled = await isFeatureEnabled("instagram_sync_enabled", db);
  if (!featureEnabled) {
    return redirectToDashboard("ig_error", "feature_disabled");
  }

  let userId = options.sessionUserId;
  if (userId === undefined) {
    const session = await getAuth().api.getSession({ headers: request.headers });
    userId = session?.user?.id ?? null;
  }
  if (!userId) {
    return redirectToDashboard("ig_error", "unauthorized");
  }

  const url = new URL(request.url);
  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    return redirectToDashboard("ig_error", "access_denied");
  }

  const code = url.searchParams.get("code")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  if (!code || !state) {
    return redirectToDashboard("ig_error", "missing_params");
  }

  const statePayload = await consumeInstagramOAuthState(state, {
    cacheRedis: options.cacheRedis,
  });
  if (!statePayload || statePayload.userId !== userId) {
    return redirectToDashboard("ig_error", "invalid_state");
  }

  try {
    const tokenResult = await exchangeInstagramCodeForLongLivedToken(code, {
      fetcher: options.fetcher,
    });
    await upsertInstagramConnection({
      workspaceId: statePayload.workspaceId,
      profileId: statePayload.profileId,
      igUserId: tokenResult.igUserId,
      igUsername: tokenResult.igUsername,
      accessToken: tokenResult.accessToken,
      expiresInSeconds: tokenResult.expiresInSeconds,
      db,
    });

    // Best-effort initial sync so the creator immediately sees their mirrored Instagram grid
    await syncInstagramProfile(statePayload.profileId, {
      db,
      fetcher: options.fetcher,
      storage: options.storage,
    }).catch(() => undefined);

    return redirectToDashboard("ig", "connected");
  } catch {
    return redirectToDashboard("ig_error", "exchange_failed");
  }
}

export async function GET(request: Request) {
  return handleInstagramOAuthCallback(request);
}
