import { createHmac, timingSafeEqual } from "node:crypto";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { computeBillingEligibility } from "./plans";

export type ReminderMilestone =
  | "PROMO_T30"
  | "PROMO_T14"
  | "PROMO_T7"
  | "PROMO_T3"
  | "PROMO_T1"
  | "TRIAL_T7"
  | "TRIAL_T3"
  | "TRIAL_T1"
  | "ACTIVE_ANNUAL_T7"
  | "ON_HOLD_D0"
  | "ON_HOLD_D2"
  | "ON_HOLD_D3"
  | "LITE_T0"
  | "LITE_WINBACK_T7"
  | "LITE_WINBACK_T30";

export function isMarketingMilestone(milestone: ReminderMilestone): boolean {
  return milestone === "LITE_WINBACK_T7" || milestone === "LITE_WINBACK_T30";
}

export function bypassesSendHourWindow(milestone: ReminderMilestone): boolean {
  return milestone === "ON_HOLD_D0" || milestone === "LITE_T0";
}

function signUnsubscribeUserId(userId: string): string {
  const env = getEnv();
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`email-unsubscribe:${userId}`)
    .digest("base64url");
}

export function createUnsubscribeToken(userId: string): string {
  const encodedUser = Buffer.from(userId, "utf8").toString("base64url");
  const signature = signUnsubscribeUserId(userId);
  return `${encodedUser}.${signature}`;
}

export function verifyUnsubscribeToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encodedUser, providedSig] = parts;
  if (!encodedUser || !providedSig) return null;

  let userId: string;
  try {
    userId = Buffer.from(encodedUser, "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!userId) return null;

  const expectedSig = signUnsubscribeUserId(userId);
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  return userId;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatReadableDate(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export interface RenderedReminderEmail {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export function renderReminderEmail(input: {
  milestone: ReminderMilestone;
  userId: string;
  userName: string;
  timezone: string;
  accessExpiresAt: Date;
  graceEndsAt: Date | null;
  monthlyViews: number;
}): RenderedReminderEmail {
  const env = getEnv();
  const appName = env.APP_NAME;
  const billingUrl = `${env.APP_URL.replace(/\/$/, "")}/dashboard?tab=billing`;
  const expiresLabel = formatReadableDate(input.accessExpiresAt, input.timezone);
  const graceLabel = formatReadableDate(
    input.graceEndsAt ?? input.accessExpiresAt,
    input.timezone
  );
  const firstName = input.userName.trim().split(/\s+/)[0] || "there";

  let subject = `${appName}: Account update`;
  let headline = `Keep your full ${appName} page`;
  let bodyLines: string[] = [];
  let ctaLabel = "Review billing options";

  switch (input.milestone) {
    case "PROMO_T30":
      subject = `30 days left on your ${appName} promo — keep your full page`;
      headline = `30 days left on your free promo`;
      bodyLines = [
        `Hi ${firstName}, your promotional access stays active until ${expiresLabel}.`,
        input.monthlyViews > 0
          ? `Over the last 30 days, ${input.monthlyViews.toLocaleString("en-US")} people visited your page.`
          : `Your page is live and ready whenever you want to lock in a plan.`,
        `Keep your full page — or it switches to Lite mode on ${expiresLabel}. You can subscribe now and your billing starts only after your promo ends.`,
      ];
      ctaLabel = "Keep my full page";
      break;

    case "PROMO_T14":
    case "PROMO_T7":
    case "PROMO_T3":
    case "PROMO_T1": {
      const daysText =
        input.milestone === "PROMO_T14"
          ? "14 days"
          : input.milestone === "PROMO_T7"
            ? "7 days"
            : input.milestone === "PROMO_T3"
              ? "3 days"
              : "1 day";
      subject = `${daysText} left on your ${appName} promo`;
      headline = `Keep your full page — ${daysText} remaining`;
      bodyLines = [
        `Hi ${firstName}, your promo access ends on ${expiresLabel}.`,
        `Keep your full page — or it switches to Lite on ${expiresLabel}. Nothing gets deleted, and subscribing early preserves every remaining free day.`,
      ];
      ctaLabel = "Continue with full access";
      break;
    }

    case "TRIAL_T7":
      subject = `7 days left in your ${appName} trial — quick tips`;
      headline = `Halfway through your free trial`;
      bodyLines = [
        `Hi ${firstName}, your trial stays active until ${expiresLabel}.`,
        `Tip: try a Featured Link layout or organize extra URLs into a Folder block to boost click-throughs.`,
        `Ready to lock in Starter or Pro? Subscribe anytime before ${expiresLabel} — you will not be charged until your trial finishes.`,
      ];
      ctaLabel = "Choose a plan";
      break;

    case "TRIAL_T3":
    case "TRIAL_T1": {
      const daysText = input.milestone === "TRIAL_T3" ? "3 days" : "1 day";
      subject = `${daysText} left in your ${appName} trial`;
      headline = `Your trial ends in ${daysText}`;
      bodyLines = [
        `Hi ${firstName}, your free trial ends on ${expiresLabel}.`,
        `Subscribe now to keep your custom theme, embeds, and full analytics — otherwise your page gently switches to Lite mode on ${expiresLabel}.`,
      ];
      ctaLabel = "Keep my full page";
      break;
    }

    case "ACTIVE_ANNUAL_T7":
      subject = `Your annual ${appName} plan renews on ${expiresLabel}`;
      headline = `Upcoming annual renewal`;
      bodyLines = [
        `Hi ${firstName}, this is a quick heads-up that your annual ${appName} subscription renews on ${expiresLabel}.`,
        `You can update your payment method or review invoices anytime in your billing portal.`,
      ];
      ctaLabel = "Manage billing";
      break;

    case "ON_HOLD_D0":
    case "ON_HOLD_D2":
    case "ON_HOLD_D3": {
      const urgency =
        input.milestone === "ON_HOLD_D0"
          ? "Your recent payment could not be processed"
          : input.milestone === "ON_HOLD_D2"
            ? "Action needed: 1 day left in your grace period"
            : "Final notice: update payment to avoid Lite mode";
      subject = `${appName}: ${urgency}`;
      headline = urgency;
      bodyLines = [
        `Hi ${firstName}, your page stays in Full mode during your grace period through ${graceLabel}.`,
        `Please update your payment method in billing so there is zero interruption to your theme, embeds, and analytics.`,
      ];
      ctaLabel = "Update payment method";
      break;
    }

    case "LITE_T0":
      subject = `Your ${appName} page is now in Lite mode`;
      headline = `Your page is live in Lite mode`;
      bodyLines = [
        `Hi ${firstName}, your page is still online at the same link with your top ${env.LITE_MAX_LINKS} links, avatar, bio, and socials.`,
        `Nothing has been deleted. Reactivate anytime to restore your custom theme, blocks, embeds, and detailed analytics immediately.`,
      ];
      ctaLabel = "Reactivate full page";
      break;

    case "LITE_WINBACK_T7":
    case "LITE_WINBACK_T30": {
      const trafficLine =
        input.monthlyViews > 0
          ? `${input.monthlyViews.toLocaleString("en-US")} people visited your page this month — unlock your full page.`
          : `Your page is still live and waiting whenever you are ready to unlock your full layout.`;
      subject =
        input.monthlyViews > 0
          ? `${input.monthlyViews.toLocaleString("en-US")} visits this month — unlock your full ${appName} page`
          : `Unlock your full ${appName} page anytime`;
      headline = `Your saved design is ready to restore`;
      bodyLines = [
        `Hi ${firstName}, ${trafficLine}`,
        `All of your blocks, theme settings, and analytics history are safely preserved and come back instantly on reactivation.`,
      ];
      ctaLabel = "Unlock full page";
      break;
    }
  }

  const marketing = isMarketingMilestone(input.milestone);
  const headers: Record<string, string> = {};
  let unsubscribeUrl: string | null = null;

  if (marketing) {
    const token = createUnsubscribeToken(input.userId);
    unsubscribeUrl = `${env.APP_URL.replace(/\/$/, "")}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
    headers["List-Unsubscribe"] = `<${unsubscribeUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }

  const paragraphsHtml = bodyLines
    .map(
      (line) =>
        `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:${DESIGN_TOKENS.inkSecondary};">${escapeHtml(line)}</p>`
    )
    .join("");

  const footerUnsubHtml = unsubscribeUrl
    ? `<p style="margin:16px 0 0 0;font-size:12px;color:${DESIGN_TOKENS.inkTertiary};">Don't want win-back reminders? <a href="${escapeHtml(unsubscribeUrl)}" style="color:${DESIGN_TOKENS.ink};text-decoration:underline;">Unsubscribe in one click</a>.</p>`
    : "";

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:${DESIGN_TOKENS.surface};font-family:${DESIGN_TOKENS.fontSans};color:${DESIGN_TOKENS.ink};">
    <div style="max-width:520px;margin:0 auto;background:${DESIGN_TOKENS.canvas};border:1px solid ${DESIGN_TOKENS.border};border-radius:20px;padding:32px;">
      <p style="margin:0 0 16px 0;font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:${DESIGN_TOKENS.brand};">${escapeHtml(appName)}</p>
      <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;font-weight:700;color:${DESIGN_TOKENS.ink};">${escapeHtml(headline)}</h1>
      ${paragraphsHtml}
      <div style="margin:24px 0 8px 0;">
        <a href="${escapeHtml(billingUrl)}" style="display:inline-block;padding:12px 24px;border-radius:9999px;background:${DESIGN_TOKENS.brand};color:${DESIGN_TOKENS.canvas};font-size:14px;font-weight:600;text-decoration:none;">${escapeHtml(ctaLabel)}</a>
      </div>
      ${footerUnsubHtml}
    </div>
  </body>
</html>`;

  const textParts = [
    `${appName} — ${headline}`,
    "",
    ...bodyLines,
    "",
    `${ctaLabel}: ${billingUrl}`,
  ];
  if (unsubscribeUrl) {
    textParts.push("", `Unsubscribe from win-back emails: ${unsubscribeUrl}`);
  }

  return {
    subject,
    html,
    text: textParts.join("\n"),
    headers,
  };
}

export interface InAppEntitlementBanner {
  tone: "info" | "warning" | "urgent";
  title: string;
  message: string;
  ctaLabel: string;
  ctaTab: "billing";
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function buildInAppEntitlementBanner(
  workspace: {
    subscriptionStatus: "PROSPECT" | "TRIALING" | "PROMO" | "ACTIVE" | "ON_HOLD" | "LITE";
    accessExpiresAt: Date;
    graceEndsAt: Date | null;
    disputeFlaggedAt?: Date | null;
    dodoSubscriptionId?: string | null;
  },
  now: Date = new Date(),
  timezone = "UTC"
): InAppEntitlementBanner | null {
  const env = getEnv();
  const eligibility = computeBillingEligibility(workspace, now);

  if (workspace.subscriptionStatus === "LITE") {
    return {
      tone: "urgent",
      title: workspace.disputeFlaggedAt
        ? "Account paused in Lite mode due to a billing dispute"
        : "Your page is in Lite mode",
      message: `Your link stays live with your top ${env.LITE_MAX_LINKS} links, avatar, bio, and socials. Reactivate to edit blocks, restore your custom theme, and unlock full analytics.`,
      ctaLabel: workspace.disputeFlaggedAt ? "View billing status" : "Reactivate full page",
      ctaTab: "billing",
    };
  }

  if (workspace.subscriptionStatus === "ON_HOLD") {
    const graceDaysLeft = workspace.graceEndsAt
      ? Math.max(0, Math.ceil((workspace.graceEndsAt.getTime() - now.getTime()) / DAY_MS))
      : 0;
    return {
      tone: "urgent",
      title: "Payment retry in progress",
      message:
        graceDaysLeft > 0
          ? `Your page stays in Full mode for ${graceDaysLeft} more day${graceDaysLeft === 1 ? "" : "s"}. Update your payment method to avoid switching to Lite mode.`
          : "Update your payment method right away to keep your page in Full mode.",
      ctaLabel: "Update billing",
      ctaTab: "billing",
    };
  }

  if (
    (workspace.subscriptionStatus === "PROMO" ||
      workspace.subscriptionStatus === "TRIALING") &&
    eligibility.canCheckout
  ) {
    const days = eligibility.remainingFreeDays;
    const label = workspace.subscriptionStatus === "PROMO" ? "promo" : "trial";
    const formattedDate = formatReadableDate(workspace.accessExpiresAt, timezone);
    return {
      tone: days <= 3 ? "warning" : "info",
      title:
        days <= 1
          ? `Less than 1 day left in your ${label}`
          : `${days} days left in your ${label}`,
      message: `Keep your full page — or it switches to Lite on ${formattedDate}. Subscribing early preserves every remaining free day.`,
      ctaLabel: "Keep my full page",
      ctaTab: "billing",
    };
  }

  return null;
}
