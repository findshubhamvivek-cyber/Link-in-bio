import { inArray } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { disposableEmailDomains } from "@/db/schema";
import { getCacheRedis } from "@/lib/redis";

export function extractEmailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return null;
  }
  const domain = trimmed.slice(atIndex + 1).replace(/\.+$/, "");
  return domain.length > 0 ? domain : null;
}

/**
 * Expands a domain into itself plus all parent domains (min 2 labels)
 * so subdomains like `sub.mailinator.com` match `mailinator.com`.
 */
export function buildDomainSuffixCandidates(domain: string): string[] {
  const labels = domain.split(".").filter(Boolean);
  if (labels.length <= 1) return labels;
  const candidates: string[] = [];
  for (let i = 0; i <= labels.length - 2; i++) {
    candidates.push(labels.slice(i).join("."));
  }
  return candidates;
}

export async function isDisposableEmail(
  email: string,
  db: Database = getDb()
): Promise<boolean> {
  const domain = extractEmailDomain(email);
  if (!domain) {
    return false;
  }

  const cacheKey = `disposable_domain:${domain}`;
  try {
    const cached = await getCacheRedis().get(cacheKey);
    if (cached === "1") return true;
    if (cached === "0") return false;
  } catch {
    // Cache Redis is disposable; fall through to Postgres
  }

  const candidates = buildDomainSuffixCandidates(domain);
  const [match] = await db
    .select({ domain: disposableEmailDomains.domain })
    .from(disposableEmailDomains)
    .where(inArray(disposableEmailDomains.domain, candidates))
    .limit(1);

  const blocked = Boolean(match);
  const ttlSeconds = getEnv().DISPOSABLE_DOMAIN_CACHE_TTL_SECONDS;

  try {
    await getCacheRedis().set(cacheKey, blocked ? "1" : "0", "EX", ttlSeconds);
  } catch {
    // Ignore cache write errors
  }

  return blocked;
}
