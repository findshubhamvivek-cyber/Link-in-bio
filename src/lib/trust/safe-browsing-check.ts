import { asc, eq } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { customDomains } from "@/db/schema";
import { sendEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import { isUnsafeVerdict, scanOutboundUrl, type ScanUrlResult } from "./web-risk";

/**
 * Weekly Safe Browsing / Web Risk self-check of our primary public/app/CDN URLs
 * plus active tenant custom domains so domain reputation issues are caught proactively.
 */
export async function runWeeklySafeBrowsingSelfCheck(
  options: {
    db?: Database;
    fetcher?: typeof fetch;
  } = {}
): Promise<{ checkedUrls: string[]; flagged: ScanUrlResult[] }> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const candidateUrls: string[] = [env.PUBLIC_URL, env.APP_URL];
  if (env.S3_PUBLIC_BASE_URL) {
    candidateUrls.push(env.S3_PUBLIC_BASE_URL);
  }

  const activeDomains = await db
    .select({ hostname: customDomains.hostname })
    .from(customDomains)
    .where(eq(customDomains.status, "ACTIVE"))
    .orderBy(asc(customDomains.updatedAt))
    .limit(env.DOMAIN_VERIFY_BATCH_SIZE)
    .catch(() => []);

  for (const row of activeDomains) {
    if (row.hostname) {
      candidateUrls.push(`https://${row.hostname}`);
    }
  }

  const urls = Array.from(new Set(candidateUrls));
  const flagged: ScanUrlResult[] = [];

  for (const url of urls) {
    const result = await scanOutboundUrl(url, {
      db,
      fetcher: options.fetcher,
      forceRefresh: true,
    });
    if (isUnsafeVerdict(result.verdict)) {
      flagged.push(result);
      logger.error(
        { url, verdict: result.verdict, threatTypes: result.threatTypes },
        "CRITICAL ALERT: Domain flagged by Safe Browsing / Web Risk self-check"
      );
    }
  }

  if (flagged.length > 0 && env.ADMIN_ALERT_EMAIL) {
    const summaryLines = flagged
      .map((f) => `- ${f.normalizedUrl} (${f.verdict}: ${f.threatTypes.join(", ")})`)
      .join("\n");
    void sendEmail({
      to: env.ADMIN_ALERT_EMAIL,
      subject: `[${env.APP_NAME} CRITICAL] ${flagged.length} domain(s) flagged by Safe Browsing self-check`,
      text: `The weekly Safe Browsing / Web Risk domain check flagged:\n${summaryLines}`,
      html: `<p>The weekly Safe Browsing / Web Risk domain check flagged <strong>${flagged.length}</strong> domain(s):</p><pre>${summaryLines.replaceAll("<", "&lt;")}</pre>`,
      idempotencyKey: `safe-browsing-alert:${new Date().toISOString().slice(0, 10)}`,
    }).catch((err) => logger.warn({ err }, "Failed sending Safe Browsing self-check alert email"));
  }

  logger.info(
    { checkedCount: urls.length, flaggedCount: flagged.length },
    "Weekly Safe Browsing domain self-check complete"
  );

  return { checkedUrls: urls, flagged };
}
