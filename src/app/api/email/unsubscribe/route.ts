import { eq } from "drizzle-orm";
import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEnv } from "@/config/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { verifyUnsubscribeToken } from "@/lib/billing/reminders";

async function processUnsubscribeToken(token: string | null): Promise<boolean> {
  const userId = verifyUnsubscribeToken(token);
  if (!userId) {
    return false;
  }

  const db = getDb();
  const now = new Date();
  await db
    .update(users)
    .set({ marketingUnsubscribedAt: now, updatedAt: now })
    .where(eq(users.id, userId));

  return true;
}

/**
 * RFC 8058 One-Click Unsubscribe POST endpoint for email clients.
 */
export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const ok = await processUnsubscribeToken(url.searchParams.get("token"));
  if (!ok) {
    return Response.json(
      { error: "Invalid unsubscribe token." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  return Response.json(
    { ok: true, unsubscribed: true },
    { status: 200, headers: { "Cache-Control": "private, no-store" } }
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Browser-friendly confirmation page for creators clicking the footer unsubscribe link.
 */
export async function GET(request: Request): Promise<Response> {
  const env = getEnv();
  const url = new URL(request.url);
  const ok = await processUnsubscribeToken(url.searchParams.get("token"));

  const title = ok ? "You are unsubscribed" : "Invalid unsubscribe link";
  const body = ok
    ? `You will no longer receive win-back or promotional emails from ${env.APP_NAME}. Essential billing and account security notices remain active.`
    : "This unsubscribe link is invalid or malformed. Please open the link directly from your email.";

  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body);
  const safeAppName = escapeHtml(env.APP_NAME);
  const safeAppUrl = escapeHtml(env.APP_URL);

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <title>${safeTitle} | ${safeAppName}</title>
  </head>
  <body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:${DESIGN_TOKENS.surface};font-family:${DESIGN_TOKENS.fontSans};color:${DESIGN_TOKENS.ink};">
    <main style="max-width:460px;width:100%;background:${DESIGN_TOKENS.canvas};border:1px solid ${DESIGN_TOKENS.border};border-radius:24px;padding:32px;text-align:center;">
      <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:700;">${safeTitle}</h1>
      <p style="margin:0 0 24px 0;font-size:15px;line-height:1.6;color:${DESIGN_TOKENS.inkSecondary};">${safeBody}</p>
      <a href="${safeAppUrl}" style="display:inline-block;padding:10px 22px;border-radius:9999px;background:${DESIGN_TOKENS.brand};color:${DESIGN_TOKENS.canvas};font-size:14px;font-weight:600;text-decoration:none;">Return to ${safeAppName}</a>
    </main>
  </body>
</html>`;

  return new Response(html, {
    status: ok ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
