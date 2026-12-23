import { eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { featureFlags } from "@/db/schema";
import { getCacheRedis } from "@/lib/redis";

export async function isFeatureEnabled(
  key: string,
  db: Database = getDb()
): Promise<boolean> {
  const cacheKey = `ff:${key}`;
  try {
    const cached = await getCacheRedis().get(cacheKey);
    if (cached === "1") return true;
    if (cached === "0") return false;
  } catch {
    // Fallback to Postgres if cache Redis is unavailable
  }

  const [flag] = await db
    .select({ enabled: featureFlags.enabled })
    .from(featureFlags)
    .where(eq(featureFlags.key, key))
    .limit(1);

  const enabled = Boolean(flag?.enabled);
  const ttlSeconds = getEnv().FEATURE_FLAG_CACHE_TTL_SECONDS;

  try {
    await getCacheRedis().set(cacheKey, enabled ? "1" : "0", "EX", ttlSeconds);
  } catch {
    // Ignore cache write errors
  }

  return enabled;
}

export async function invalidateFeatureFlagCache(key: string): Promise<void> {
  try {
    await getCacheRedis().del(`ff:${key}`);
  } catch {
    // Ignore cache errors
  }
}
