import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { blocks, formSubmissions, profiles, users, workspaces } from "@/db/schema";
import {
  isBlockContainerPubliclyVisible,
  readBoundedTextBody,
} from "@/lib/blocks/public-access";
import { sendEmail } from "@/lib/email";
import { validateFormSubmissionAgainstSchema } from "@/lib/forms/csv";
import { logger } from "@/lib/logger";
import { migrateBlockData, type FormBlockData } from "@/lib/schemas/bio";
import { extractClientIp, hashIpDaily } from "@/lib/trust/crypto";
import { isDisposableEmail } from "@/lib/trust/disposable-email";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import { enqueueEspLeadSync } from "@/worker/queues";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const submitBodySchema = z.object({
  answers: z.record(z.string().max(64), z.union([z.string(), z.boolean(), z.number()])),
  _hp: z.string().max(200).optional(),
  turnstileToken: z.string().max(2048).optional(),
});

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handlePublicFormSubmit(
  request: Request,
  blockId: string,
  options: {
    db?: Database;
    skipRateLimit?: boolean;
    now?: Date;
    enqueueEspSync?: (submissionId: string) => Promise<void>;
  } = {}
): Promise<Response> {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };

  if (!UUID_REGEX.test(blockId)) {
    return NextResponse.json(
      { error: "Form not found." },
      { status: 404, headers: noStoreHeaders }
    );
  }

  const env = getEnv();
  const bounded = await readBoundedTextBody(request, env.WEBHOOK_MAX_BODY_BYTES);
  if (!bounded.ok) {
    return NextResponse.json(
      { error: "Form submission payload is too large." },
      { status: 413, headers: noStoreHeaders }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(bounded.text);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: noStoreHeaders }
    );
  }

  const parsedBody = submitBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: "Invalid form submission payload." },
      { status: 400, headers: noStoreHeaders }
    );
  }

  // Silent honeypot trap for automated spam bots
  if (parsedBody.data._hp && parsedBody.data._hp.trim().length > 0) {
    return NextResponse.json(
      { ok: true, message: "Thank you." },
      { status: 201, headers: noStoreHeaders }
    );
  }

  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const clientIp = extractClientIp(request.headers);
  const ipHash = hashIpDaily(clientIp, env.BETTER_AUTH_SECRET, now);

  if (!options.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "form_submit",
      identifier: `${blockId}:${ipHash}`,
      limit: env.RATE_LIMIT_FORM_MAX,
      windowSeconds: env.RATE_LIMIT_FORM_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many submissions. Please wait a few minutes and try again." },
        { status: 429, headers: noStoreHeaders }
      );
    }
  }

  if (env.TURNSTILE_SECRET_KEY) {
    const turnstile = await verifyTurnstileToken({
      token: parsedBody.data.turnstileToken,
      remoteIp: clientIp,
    });
    if (!turnstile.success) {
      return NextResponse.json(
        { error: "Verification check failed. Please try again." },
        { status: 400, headers: noStoreHeaders }
      );
    }
  }

  const [record] = await db
    .select({
      block: blocks,
      profile: profiles,
      workspace: workspaces,
      ownerEmail: users.email,
      ownerEmailBouncedAt: users.emailBouncedAt,
      ownerDeletedAt: users.deletedAt,
    })
    .from(blocks)
    .innerJoin(profiles, eq(profiles.id, blocks.profileId))
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        eq(blocks.id, blockId),
        eq(blocks.type, "FORM"),
        eq(blocks.isHidden, false),
        isNull(blocks.deletedAt)
      )
    )
    .limit(1);

  if (
    !record ||
    record.ownerDeletedAt ||
    record.profile.isSuspended ||
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now) ||
    !(await isBlockContainerPubliclyVisible(db, record.block, now))
  ) {
    return NextResponse.json(
      { error: "Form is currently unavailable." },
      { status: 404, headers: noStoreHeaders }
    );
  }

  const formConfig = migrateBlockData("FORM", record.block.data) as FormBlockData;
  const validated = validateFormSubmissionAgainstSchema(formConfig, parsedBody.data.answers);
  if (!validated.ok) {
    return NextResponse.json(
      { error: validated.message },
      { status: 400, headers: noStoreHeaders }
    );
  }

  if (validated.data.email && (await isDisposableEmail(validated.data.email, db))) {
    return NextResponse.json(
      { error: "Disposable email addresses are not accepted." },
      { status: 400, headers: noStoreHeaders }
    );
  }

  const [inserted] = await db
    .insert(formSubmissions)
    .values({
      profileId: record.profile.id,
      blockId: record.block.id,
      workspaceId: record.workspace.id,
      email: validated.data.email,
      answers: validated.data.answers,
      sourceType: "FORM",
      submitterIpHash: ipHash,
    })
    .returning({ id: formSubmissions.id });

  const enqueueEsp = options.enqueueEspSync ?? enqueueEspLeadSync;
  enqueueEsp(inserted.id).catch((err) => {
    logger.warn({ err, submissionId: inserted.id }, "Failed to enqueue ESP sync for form submission");
  });

  if (formConfig.notifyCreatorEmail && record.ownerEmail && !record.ownerEmailBouncedAt) {
    const lines = formConfig.fields.map(
      (f) => `${f.label}: ${validated.data.answers[f.id] ?? "-"}`
    );
    const safeSlug = escapeHtml(record.profile.slug);
    sendEmail({
      to: record.ownerEmail,
      subject: `New form response on @${record.profile.slug} (${record.block.title || "Lead Form"})`,
      text: `You received a new response on ${env.APP_NAME}.\n\n${lines.join("\n")}\n\nView all responses in Studio: ${env.APP_URL}/dashboard`,
      html: `<p>You received a new response on <strong>@${safeSlug}</strong>.</p><ul>${formConfig.fields
        .map(
          (f) =>
            `<li><strong>${escapeHtml(f.label)}:</strong> ${escapeHtml(
              String(validated.data.answers[f.id] ?? "-")
            )}</li>`
        )
        .join("")}</ul>`,
      idempotencyKey: `form-sub:${inserted.id}`,
    }).catch((err) => {
      logger.warn({ err, submissionId: inserted.id }, "Creator form alert email failed");
    });
  }

  return NextResponse.json(
    {
      ok: true,
      submissionId: inserted.id,
      message: formConfig.successMessage,
    },
    { status: 201, headers: noStoreHeaders }
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ blockId: string }> }
) {
  const { blockId } = await context.params;
  return handlePublicFormSubmit(request, blockId);
}
