import contentRulesData from "../../../data/content-rules.json";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { abuseReports } from "@/db/schema";
import { sendEmail } from "@/lib/email";
import { logger } from "@/lib/logger";

interface ContentRulesConfig {
  blockedPhrases: string[];
  shortenerDomains: string[];
  suspiciousPathKeywords: string[];
  shortenerChainQueryParams: string[];
}

const RULES: ContentRulesConfig = {
  blockedPhrases: (contentRulesData.blockedPhrases as string[]).map((p) => p.toLowerCase()),
  shortenerDomains: (contentRulesData.shortenerDomains as string[]).map((d) => d.toLowerCase()),
  suspiciousPathKeywords: (contentRulesData.suspiciousPathKeywords as string[]).map((k) =>
    k.toLowerCase()
  ),
  shortenerChainQueryParams: (contentRulesData.shortenerChainQueryParams as string[]).map((p) =>
    p.toLowerCase()
  ),
};

const SHORTENER_SET = new Set(RULES.shortenerDomains);

function isShortenerHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, "");
  if (SHORTENER_SET.has(lower)) return true;
  for (const domain of SHORTENER_SET) {
    if (lower.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export interface ContentRuleEvaluation {
  flagged: boolean;
  reasons: string[];
}

/**
 * Evaluates outbound URLs and profile/block text against data/content-rules.json
 * (Plan v1.0 §4: crypto-doubling, credential phishing phrases, and shortener chains).
 */
export function evaluateContentRules(input: {
  urls?: Array<string | null | undefined>;
  texts?: Array<string | null | undefined>;
}): ContentRuleEvaluation {
  const reasons = new Set<string>();

  const combinedText = (input.texts ?? [])
    .filter((t): t is string => Boolean(t && t.trim()))
    .join(" ")
    .toLowerCase();

  if (combinedText) {
    for (const phrase of RULES.blockedPhrases) {
      if (combinedText.includes(phrase)) {
        reasons.add(`Matched restricted content rule: "${phrase}"`);
      }
    }
  }

  for (const rawUrl of input.urls ?? []) {
    if (!rawUrl || !rawUrl.trim()) continue;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      continue;
    }

    const host = parsed.hostname.toLowerCase();
    const pathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();

    for (const keyword of RULES.suspiciousPathKeywords) {
      if (pathAndQuery.includes(keyword) || host.includes(keyword)) {
        reasons.add(`Suspicious phishing path/host pattern: "${keyword}"`);
      }
    }

    // Detect shortener chains (a URL shortener wrapping another URL or shortener in query/path)
    if (isShortenerHost(host)) {
      let nestedUrlFound = false;
      for (const paramName of RULES.shortenerChainQueryParams) {
        const paramVal = parsed.searchParams.get(paramName);
        if (paramVal && /https?:\/\//i.test(paramVal)) {
          nestedUrlFound = true;
          break;
        }
      }
      if (!nestedUrlFound && /https?%3a%2f%2f|https?:\/\//i.test(parsed.pathname + parsed.search)) {
        nestedUrlFound = true;
      }
      if (nestedUrlFound) {
        reasons.add(`URL shortener redirect chain detected on ${host}`);
      }
    } else {
      // Non-shortener URL containing a shortener inside redirect query params
      for (const paramName of RULES.shortenerChainQueryParams) {
        const paramVal = parsed.searchParams.get(paramName);
        if (!paramVal) continue;
        try {
          const inner = new URL(paramVal);
          if (isShortenerHost(inner.hostname)) {
            reasons.add(`Nested shortener redirect parameter detected (${inner.hostname})`);
            break;
          }
        } catch {
          // Not a nested URL
        }
      }
    }
  }

  return {
    flagged: reasons.size > 0,
    reasons: Array.from(reasons),
  };
}

/**
 * Enqueues an automated Trust & Safety review record into abuse_reports
 * and optionally alerts ADMIN_ALERT_EMAIL (non-blocking).
 */
export async function queueProfileForSafetyReview(input: {
  profileId: string;
  slug: string;
  reason: string;
  details: string;
  db?: Database;
  notifyAdmin?: boolean;
}): Promise<string> {
  const db = input.db ?? getDb();
  const [created] = await db
    .insert(abuseReports)
    .values({
      profileId: input.profileId,
      reason: input.reason,
      details: input.details.slice(0, 1000),
      reporterIpHash: "system",
      status: "OPEN",
    })
    .returning({ id: abuseReports.id });

  logger.warn(
    { profileId: input.profileId, slug: input.slug, reason: input.reason, reportId: created.id },
    "Profile queued for Trust & Safety admin review"
  );

  if (input.notifyAdmin) {
    const env = getEnv();
    const alertTo = env.ADMIN_ALERT_EMAIL;
    if (alertTo) {
      await sendEmail({
        to: alertTo,
        subject: `[${env.APP_NAME} T&S] Review queued for @${input.slug} (${input.reason})`,
        text: `Profile @${input.slug} (${input.profileId}) was automatically queued for review.\n\nReason: ${input.reason}\nDetails: ${input.details}\n\nInspect at ${env.APP_URL.replace(/\/$/, "")}/admin/abuse`,
        html: `<p>Profile <strong>@${input.slug}</strong> (<code>${input.profileId}</code>) was automatically queued for Trust &amp; Safety review.</p><p><strong>Reason:</strong> ${input.reason}<br/><strong>Details:</strong> ${input.details}</p><p><a href="${env.APP_URL.replace(/\/$/, "")}/admin/abuse">Open Trust &amp; Safety Queue</a></p>`,
        idempotencyKey: `ts-review:${created.id}`,
      }).catch((err) => {
        logger.warn({ err, reportId: created.id }, "Failed to send T&S admin alert email");
      });
    }
  }

  return created.id;
}
