import { getEnv } from "@/config/env";
import type { Database } from "@/db";
import { logger } from "@/lib/logger";
import { isUnsafeVerdict, scanOutboundUrl, type ScanUrlResult } from "./web-risk";

/**
 * Weekly Safe Browsing / Web Risk self-check of our own primary public and app URLs
 * so domain reputation issues are caught before browsers show interstitial warnings.
 */
export async function runWeeklySafeBrowsingSelfCheck(
  options: {
    db?: Database;
    fetcher?: typeof fetch;
  } = {}
): Promise<{ checkedUrls: string[]; flagged: ScanUrlResult[] }> {
  const env = getEnv();
  const urls = Array.from(new Set([env.PUBLIC_URL, env.APP_URL]));
  const flagged: ScanUrlResult[] = [];

  for (const url of urls) {
    const result = await scanOutboundUrl(url, {
      db: options.db,
      fetcher: options.fetcher,
      forceRefresh: true,
    });
    if (isUnsafeVerdict(result.verdict)) {
      flagged.push(result);
      logger.error(
        { url, verdict: result.verdict, threatTypes: result.threatTypes },
        "CRITICAL ALERT: Own domain flagged by Safe Browsing / Web Risk self-check"
      );
    }
  }

  logger.info(
    { checkedCount: urls.length, flaggedCount: flagged.length },
    "Weekly Safe Browsing domain self-check complete"
  );

  return { checkedUrls: urls, flagged };
}
