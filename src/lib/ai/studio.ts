import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import {
  aiEditSessions,
  blocks,
  customDomains,
  profiles,
  workspaces,
} from "@/db/schema";
import { markDomainDirty, markProfileDirty } from "@/lib/cache/purge-batcher";
import {
  migrateBlockData,
  migrateProfileSettings,
  migrateTheme,
  profileAiChatConfigSchema,
  themeSchemaV1,
  type BlockData,
  type ProfileAiChatConfig,
  type ThemeConfig,
} from "@/lib/schemas/bio";
import { evaluateContentRules } from "@/lib/trust/content-rules";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";
import {
  AiServiceError,
  extractJsonObjectFromLlmText,
  reserveAndRunAiCompletion,
  type AiFetcher,
} from "./client";
import {
  aiProfilePatchSchema,
  getAiWordmarkStyleById,
  type AiDiffEntry,
  type AiEditSessionStatus,
  type AiProfileBlockSnapshot,
  type AiProfilePatch,
  type AiProfileSnapshot,
} from "./schemas";
import { sanitizeWordmarkSvg } from "./svg-sanitizer";

export interface SerializedAiEditSession {
  id: string;
  profileId: string;
  prompt: string;
  status: AiEditSessionStatus;
  summary: string;
  diffEntries: AiDiffEntry[];
  model: string;
  promptTokens: number;
  completionTokens: number;
  appliedAt: string | null;
  undoneAt: string | null;
  createdAt: string;
}

function serializeSession(
  row: typeof aiEditSessions.$inferSelect
): SerializedAiEditSession {
  return {
    id: row.id,
    profileId: row.profileId,
    prompt: row.prompt,
    status: row.status,
    summary: row.summary,
    diffEntries: row.diffEntries,
    model: row.model,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    undoneAt: row.undoneAt ? row.undoneAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function purgeProfileAndCustomDomains(
  db: Database,
  profileId: string,
  slug: string
): Promise<void> {
  await markProfileDirty({ profileId, slug });
  const boundDomains = await db
    .select({ id: customDomains.id })
    .from(customDomains)
    .where(eq(customDomains.profileId, profileId));
  for (const dom of boundDomains) {
    await markDomainDirty({ domainId: dom.id });
  }
}

function captureProfileSnapshot(
  profile: typeof profiles.$inferSelect,
  profileBlocks: Array<typeof blocks.$inferSelect>
): AiProfileSnapshot {
  const migratedTheme = migrateTheme(profile.theme);
  return {
    displayName: profile.displayName,
    bio: profile.bio,
    seo: {
      ...(profile.seo.title ? { title: profile.seo.title } : {}),
      ...(profile.seo.description ? { description: profile.seo.description } : {}),
      ...(profile.seo.ogImageUrl ? { ogImageUrl: profile.seo.ogImageUrl } : {}),
    },
    theme: migratedTheme as unknown as Record<string, unknown>,
    blocks: profileBlocks.map((b): AiProfileBlockSnapshot => {
      const migrated = migrateBlockData(b.type, b.data) as Record<string, unknown>;
      return {
        id: b.id,
        title: b.title,
        ...(typeof migrated.subtitle === "string" ? { subtitle: migrated.subtitle } : {}),
        ...(typeof migrated.badge === "string" ? { badge: migrated.badge } : {}),
        isHidden: b.isHidden,
        orderKey: b.orderKey,
      };
    }),
  };
}

function mergeThemeWithAiPatch(
  currentTheme: ThemeConfig,
  themePatch: NonNullable<AiProfilePatch["theme"]>
): ThemeConfig {
  const next: Record<string, unknown> = { ...currentTheme, ...themePatch, v: 1 };
  if (themePatch.backgroundMode === "animated" && themePatch.animatedPreset) {
    next.backgroundValue = themePatch.animatedPreset;
  }
  if (
    themePatch.backgroundMode === "solid" &&
    !themePatch.backgroundValue &&
    currentTheme.backgroundMode !== "solid"
  ) {
    next.backgroundValue = themePatch.surfaceColor ?? currentTheme.surfaceColor;
  }
  const parsed = themeSchemaV1.safeParse(next);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => i.message).join(" ");
    throw new AiServiceError("BAD_REQUEST", `AI suggested an invalid theme configuration: ${details}`);
  }
  return parsed.data;
}

function computeDiffEntries(
  snapshot: AiProfileSnapshot,
  patch: AiProfilePatch,
  mergedTheme: ThemeConfig | null
): AiDiffEntry[] {
  const diffs: AiDiffEntry[] = [];

  if (patch.displayName !== undefined && patch.displayName !== snapshot.displayName) {
    diffs.push({
      field: "displayName",
      label: "Display name",
      before: snapshot.displayName,
      after: patch.displayName,
    });
  }
  if (patch.bio !== undefined && patch.bio !== snapshot.bio) {
    diffs.push({
      field: "bio",
      label: "Bio",
      before: snapshot.bio || "(empty)",
      after: patch.bio || "(empty)",
    });
  }
  if (patch.seo?.title !== undefined && patch.seo.title !== (snapshot.seo.title ?? "")) {
    diffs.push({
      field: "seo.title",
      label: "SEO title",
      before: snapshot.seo.title || "(default)",
      after: patch.seo.title || "(default)",
    });
  }
  if (
    patch.seo?.description !== undefined &&
    patch.seo.description !== (snapshot.seo.description ?? "")
  ) {
    diffs.push({
      field: "seo.description",
      label: "SEO description",
      before: snapshot.seo.description || "(default)",
      after: patch.seo.description || "(default)",
    });
  }

  if (mergedTheme && patch.theme) {
    const currentTheme = snapshot.theme;
    for (const key of Object.keys(patch.theme)) {
      const beforeVal = currentTheme[key];
      const afterVal = (mergedTheme as unknown as Record<string, unknown>)[key];
      if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
        diffs.push({
          field: `theme.${key}`,
          label: `Theme · ${key}`,
          before: beforeVal === undefined ? "(unset)" : String(beforeVal),
          after: afterVal === undefined ? "(unset)" : String(afterVal),
        });
      }
    }
  }

  const blockById = new Map(snapshot.blocks.map((b) => [b.id, b]));
  for (const edit of patch.blockEdits ?? []) {
    const target = blockById.get(edit.blockId);
    if (!target) continue;
    if (edit.title !== undefined && edit.title !== target.title) {
      diffs.push({
        field: `block.${target.id}.title`,
        label: `Block "${target.title}" · title`,
        before: target.title,
        after: edit.title,
      });
    }
    if (edit.subtitle !== undefined && edit.subtitle !== (target.subtitle ?? "")) {
      diffs.push({
        field: `block.${target.id}.subtitle`,
        label: `Block "${target.title}" · subtitle`,
        before: target.subtitle || "(none)",
        after: edit.subtitle || "(none)",
      });
    }
    if (edit.badge !== undefined && edit.badge !== (target.badge ?? "")) {
      diffs.push({
        field: `block.${target.id}.badge`,
        label: `Block "${target.title}" · badge`,
        before: target.badge || "(none)",
        after: edit.badge || "(none)",
      });
    }
    if (edit.isHidden !== undefined && edit.isHidden !== target.isHidden) {
      diffs.push({
        field: `block.${target.id}.isHidden`,
        label: `Block "${target.title}" · visibility`,
        before: target.isHidden ? "Hidden" : "Visible",
        after: edit.isHidden ? "Hidden" : "Visible",
      });
    }
  }

  if (patch.blockOrder && patch.blockOrder.length > 1) {
    const currentOrder = snapshot.blocks.map((b) => b.id);
    const validProvided = patch.blockOrder.filter((id) => blockById.has(id));
    const finalOrder = [
      ...validProvided,
      ...currentOrder.filter((id) => !validProvided.includes(id)),
    ];
    if (JSON.stringify(currentOrder) !== JSON.stringify(finalOrder)) {
      diffs.push({
        field: "blockOrder",
        label: "Block order",
        before: currentOrder
          .slice(0, 5)
          .map((id) => blockById.get(id)?.title ?? id)
          .join(" → "),
        after: finalOrder
          .slice(0, 5)
          .map((id) => blockById.get(id)?.title ?? id)
          .join(" → "),
      });
    }
  }

  return diffs;
}

function assertCleanContentRules(texts: Array<string | undefined>): void {
  const evaluation = evaluateContentRules({ texts });
  if (evaluation.flagged) {
    throw new AiServiceError(
      "BAD_REQUEST",
      `Proposed content was blocked by platform safety rules: ${evaluation.reasons[0] ?? "restricted phrase"}`
    );
  }
}

export async function listAiEditSessions(
  workspaceId: string,
  profileId: string,
  options: { db?: Database; limit?: number } = {}
): Promise<SerializedAiEditSession[]> {
  const db = options.db ?? getDb();
  const limit = Math.max(1, Math.min(25, options.limit ?? 10));
  const rows = await db
    .select()
    .from(aiEditSessions)
    .where(
      and(
        eq(aiEditSessions.workspaceId, workspaceId),
        eq(aiEditSessions.profileId, profileId)
      )
    )
    .orderBy(desc(aiEditSessions.createdAt))
    .limit(limit);

  return rows.map(serializeSession);
}

/**
 * Generates a schema-validated, safety-checked AI edit preview session without
 * mutating the live profile until the creator explicitly clicks Apply.
 */
export async function previewAiPageEdit(
  input: {
    workspaceId: string;
    profileId: string;
    userId: string;
    prompt: string;
  },
  options: {
    db?: Database;
    now?: Date;
    fetcher?: AiFetcher;
    skipRateLimit?: boolean;
  } = {}
): Promise<SerializedAiEditSession> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const cleanPrompt = input.prompt.trim();

  if (cleanPrompt.length < 3 || cleanPrompt.length > env.AI_MAX_PROMPT_CHARS) {
    throw new AiServiceError(
      "BAD_REQUEST",
      `Prompt must be between 3 and ${env.AI_MAX_PROMPT_CHARS} characters.`
    );
  }

  if (!options.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "ai_studio",
      identifier: input.workspaceId,
      limit: env.RATE_LIMIT_AI_STUDIO_MAX,
      windowSeconds: env.RATE_LIMIT_AI_STUDIO_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      throw new AiServiceError(
        "TOO_MANY_REQUESTS",
        "Too many AI Studio requests. Please wait a few minutes and try again."
      );
    }
  }

  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        eq(profiles.id, input.profileId),
        eq(profiles.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!record) {
    throw new AiServiceError("NOT_FOUND", "Profile not found in this workspace.");
  }

  if (
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    throw new AiServiceError(
      "FORBIDDEN",
      "AI Page Editor is paused in Lite or Prospect mode."
    );
  }

  const profileBlocks = await db
    .select()
    .from(blocks)
    .where(and(eq(blocks.profileId, record.profile.id), isNull(blocks.deletedAt)))
    .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

  const snapshot = captureProfileSnapshot(record.profile, profileBlocks);
  const blockIdsSet = new Set(profileBlocks.map((b) => b.id));

  const systemPrompt = [
    "You are an expert link-in-bio page designer and copywriter.",
    "Return ONLY a valid JSON object matching this schema (omit unchanged keys):",
    "{",
    '  "summary": "short 1-sentence summary of edits (required)",',
    '  "displayName": "optional string <= 80 chars",',
    '  "bio": "optional string <= 300 chars",',
    '  "seo": { "title": "optional <= 120", "description": "optional <= 240" },',
    '  "theme": { "headerLayout": "classic|banner|business|headshot", "backgroundMode": "solid|gradient|split|animated", "backgroundValue": "#RRGGBB or linear-gradient(135deg, #RRGGBB 0%, #RRGGBB 100%)", "surfaceColor": "#RRGGBB", "textColor": "#RRGGBB", "mutedTextColor": "#RRGGBB", "accentColor": "#RRGGBB", "borderColor": "#RRGGBB", "buttonStyle": "flat|outline|shadow|concave|convex|frosted_glass", "buttonRadius": "md|lg|pill", "fontPair": "jakarta|editorial|mono", "enableSheet": true/false },',
    '  "blockEdits": [{ "blockId": "existing-uuid", "title": "optional", "subtitle": "optional", "badge": "optional <=24 chars", "isHidden": true/false }],',
    '  "blockOrder": ["existing-uuid-1", "existing-uuid-2"]',
    "}",
    "Rules: Never invent URLs, never reference unknown blockIds, always ensure high text contrast on colors, and output strictly JSON with no markdown commentary.",
  ].join("\n");

  const userContext = JSON.stringify({
    currentProfile: {
      slug: record.profile.slug,
      displayName: snapshot.displayName,
      bio: snapshot.bio,
      seo: {
        title: snapshot.seo.title ?? "",
        description: snapshot.seo.description ?? "",
      },
      theme: snapshot.theme,
      blocks: snapshot.blocks.map((b) => ({
        id: b.id,
        title: b.title,
        subtitle: b.subtitle ?? "",
        badge: b.badge ?? "",
        isHidden: b.isHidden,
      })),
    },
    creatorRequest: cleanPrompt,
  }).slice(0, env.AI_MAX_CONTEXT_CHARS);

  const completion = await reserveAndRunAiCompletion({
    workspaceId: input.workspaceId,
    profileId: record.profile.id,
    feature: "PAGE_EDITOR",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContext },
    ],
    maxTokens: env.AI_EDITOR_MAX_TOKENS,
    temperature: 0.3,
    jsonMode: true,
    db,
    now,
    fetcher: options.fetcher,
  });

  const rawParsed = extractJsonObjectFromLlmText(completion.content);
  const validated = aiProfilePatchSchema.safeParse(rawParsed);
  if (!validated.success) {
    const details = validated.error.issues.map((i) => i.message).join(" ");
    throw new AiServiceError(
      "BAD_REQUEST",
      `AI generated an invalid edit patch: ${details}`
    );
  }

  // Strip any unknown blockIds defensively so foreign/hallucinated IDs can never be touched
  const sanitizedPatch: AiProfilePatch = {
    ...validated.data,
    ...(validated.data.blockEdits
      ? {
          blockEdits: validated.data.blockEdits.filter((e) => blockIdsSet.has(e.blockId)),
        }
      : {}),
    ...(validated.data.blockOrder
      ? {
          blockOrder: Array.from(
            new Set(validated.data.blockOrder.filter((id) => blockIdsSet.has(id)))
          ),
        }
      : {}),
  };

  const mergedTheme = sanitizedPatch.theme
    ? mergeThemeWithAiPatch(migrateTheme(record.profile.theme), sanitizedPatch.theme)
    : null;

  assertCleanContentRules([
    sanitizedPatch.displayName,
    sanitizedPatch.bio,
    sanitizedPatch.seo?.title,
    sanitizedPatch.seo?.description,
    ...(sanitizedPatch.blockEdits ?? []).flatMap((e) => [e.title, e.subtitle, e.badge]),
  ]);

  const diffEntries = computeDiffEntries(snapshot, sanitizedPatch, mergedTheme);
  if (diffEntries.length === 0) {
    throw new AiServiceError(
      "BAD_REQUEST",
      "The AI suggestion produced no changes to your profile. Try giving a more specific instruction."
    );
  }

  const [session] = await db
    .insert(aiEditSessions)
    .values({
      workspaceId: input.workspaceId,
      profileId: record.profile.id,
      createdByUserId: input.userId,
      prompt: cleanPrompt,
      status: "PREVIEW",
      summary: sanitizedPatch.summary,
      beforeSnapshot: snapshot,
      proposedPatch: sanitizedPatch,
      diffEntries,
      model: completion.model,
      promptTokens: completion.promptTokens,
      completionTokens: completion.completionTokens,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return serializeSession(session);
}

/**
 * Applies a PREVIEW AI edit session atomically inside a transaction and purges edge cache.
 */
export async function applyAiEditSession(
  input: { workspaceId: string; sessionId: string },
  options: { db?: Database; now?: Date } = {}
): Promise<SerializedAiEditSession> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const applied = await db.transaction(async (tx) => {
    const [lockedWs] = await tx
      .select({
        id: workspaces.id,
        subscriptionStatus: workspaces.subscriptionStatus,
        accessExpiresAt: workspaces.accessExpiresAt,
        graceEndsAt: workspaces.graceEndsAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update")
      .limit(1);

    if (
      !lockedWs ||
      lockedWs.subscriptionStatus === "PROSPECT" ||
      !isWorkspaceFullAccess(lockedWs, now)
    ) {
      throw new AiServiceError(
        "FORBIDDEN",
        "AI edits cannot be applied while the workspace is in Lite or Prospect mode."
      );
    }

    const [sessionRow] = await tx
      .select()
      .from(aiEditSessions)
      .where(
        and(
          eq(aiEditSessions.id, input.sessionId),
          eq(aiEditSessions.workspaceId, input.workspaceId)
        )
      )
      .for("update")
      .limit(1);

    if (!sessionRow) {
      throw new AiServiceError("NOT_FOUND", "AI edit session not found.");
    }

    if (sessionRow.status !== "PREVIEW") {
      throw new AiServiceError(
        "BAD_REQUEST",
        `Only PREVIEW sessions can be applied (current status: ${sessionRow.status}).`
      );
    }

    const [profileRow] = await tx
      .select()
      .from(profiles)
      .where(
        and(
          eq(profiles.id, sessionRow.profileId),
          eq(profiles.workspaceId, input.workspaceId)
        )
      )
      .for("update")
      .limit(1);

    if (!profileRow) {
      throw new AiServiceError("NOT_FOUND", "Profile not found.");
    }

    const currentBlocks = await tx
      .select()
      .from(blocks)
      .where(and(eq(blocks.profileId, profileRow.id), isNull(blocks.deletedAt)))
      .orderBy(asc(blocks.orderKey), asc(blocks.createdAt));

    const freshBefore = captureProfileSnapshot(profileRow, currentBlocks);
    const patch = aiProfilePatchSchema.parse(sessionRow.proposedPatch);

    assertCleanContentRules([
      patch.displayName,
      patch.bio,
      patch.seo?.title,
      patch.seo?.description,
      ...(patch.blockEdits ?? []).flatMap((e) => [e.title, e.subtitle, e.badge]),
    ]);

    const nextTheme = patch.theme
      ? mergeThemeWithAiPatch(migrateTheme(profileRow.theme), patch.theme)
      : migrateTheme(profileRow.theme);

    const nextSeo = patch.seo
      ? {
          ...profileRow.seo,
          ...(patch.seo.title !== undefined ? { title: patch.seo.title || undefined } : {}),
          ...(patch.seo.description !== undefined
            ? { description: patch.seo.description || undefined }
            : {}),
        }
      : profileRow.seo;

    await tx
      .update(profiles)
      .set({
        ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
        ...(patch.seo !== undefined ? { seo: nextSeo } : {}),
        ...(patch.theme !== undefined ? { theme: nextTheme } : {}),
        updatedAt: now,
      })
      .where(eq(profiles.id, profileRow.id));

    const blocksById = new Map(currentBlocks.map((b) => [b.id, b]));
    for (const edit of patch.blockEdits ?? []) {
      const target = blocksById.get(edit.blockId);
      if (!target) continue;
      const currentData = migrateBlockData(target.type, target.data) as Record<string, unknown>;
      const nextData = { ...currentData };
      if (target.type === "LINK" || target.type === "FILE_DOWNLOAD") {
        if (edit.subtitle !== undefined) nextData.subtitle = edit.subtitle || undefined;
        if (edit.badge !== undefined) nextData.badge = edit.badge || undefined;
      }

      await tx
        .update(blocks)
        .set({
          ...(edit.title !== undefined ? { title: edit.title } : {}),
          ...(edit.isHidden !== undefined ? { isHidden: edit.isHidden } : {}),
          ...(edit.subtitle !== undefined || edit.badge !== undefined
            ? { data: nextData as BlockData }
            : {}),
          updatedAt: now,
        })
        .where(and(eq(blocks.id, target.id), eq(blocks.profileId, profileRow.id)));
    }

    if (patch.blockOrder && patch.blockOrder.length > 0) {
      const validIds = patch.blockOrder.filter((id) => blocksById.has(id));
      const remainingIds = currentBlocks
        .map((b) => b.id)
        .filter((id) => !validIds.includes(id));
      const orderedIds = [...validIds, ...remainingIds];
      for (let i = 0; i < orderedIds.length; i += 1) {
        const orderKey = String(i + 1).padStart(6, "0");
        await tx
          .update(blocks)
          .set({ orderKey, updatedAt: now })
          .where(and(eq(blocks.id, orderedIds[i]), eq(blocks.profileId, profileRow.id)));
      }
    }

    const [updatedSession] = await tx
      .update(aiEditSessions)
      .set({
        status: "APPLIED",
        beforeSnapshot: freshBefore,
        appliedAt: now,
        updatedAt: now,
      })
      .where(eq(aiEditSessions.id, sessionRow.id))
      .returning();

    return { session: updatedSession, slug: profileRow.slug };
  });

  await purgeProfileAndCustomDomains(db, applied.session.profileId, applied.slug);
  return serializeSession(applied.session);
}

/**
 * 1-click Undo: restores the exact pre-apply profile & block snapshot atomically.
 */
export async function undoAiEditSession(
  input: { workspaceId: string; sessionId: string },
  options: { db?: Database; now?: Date } = {}
): Promise<SerializedAiEditSession> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const undone = await db.transaction(async (tx) => {
    const [lockedWs] = await tx
      .select({
        id: workspaces.id,
        subscriptionStatus: workspaces.subscriptionStatus,
        accessExpiresAt: workspaces.accessExpiresAt,
        graceEndsAt: workspaces.graceEndsAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .for("update")
      .limit(1);

    if (
      !lockedWs ||
      lockedWs.subscriptionStatus === "PROSPECT" ||
      !isWorkspaceFullAccess(lockedWs, now)
    ) {
      throw new AiServiceError(
        "FORBIDDEN",
        "AI edits cannot be undone while the workspace is in Lite or Prospect mode."
      );
    }

    const [sessionRow] = await tx
      .select()
      .from(aiEditSessions)
      .where(
        and(
          eq(aiEditSessions.id, input.sessionId),
          eq(aiEditSessions.workspaceId, input.workspaceId)
        )
      )
      .for("update")
      .limit(1);

    if (!sessionRow) {
      throw new AiServiceError("NOT_FOUND", "AI edit session not found.");
    }

    if (sessionRow.status !== "APPLIED") {
      throw new AiServiceError(
        "BAD_REQUEST",
        `Only APPLIED sessions can be undone (current status: ${sessionRow.status}).`
      );
    }

    const [profileRow] = await tx
      .select()
      .from(profiles)
      .where(
        and(
          eq(profiles.id, sessionRow.profileId),
          eq(profiles.workspaceId, input.workspaceId)
        )
      )
      .for("update")
      .limit(1);

    if (!profileRow) {
      throw new AiServiceError("NOT_FOUND", "Profile not found.");
    }

    const snap = sessionRow.beforeSnapshot;
    const restoredTheme = migrateTheme(snap.theme);

    await tx
      .update(profiles)
      .set({
        displayName: snap.displayName,
        bio: snap.bio,
        seo: snap.seo,
        theme: restoredTheme,
        updatedAt: now,
      })
      .where(eq(profiles.id, profileRow.id));

    const existingBlocks = await tx
      .select()
      .from(blocks)
      .where(and(eq(blocks.profileId, profileRow.id), isNull(blocks.deletedAt)));
    const existingMap = new Map(existingBlocks.map((b) => [b.id, b]));

    for (const snapBlock of snap.blocks) {
      const current = existingMap.get(snapBlock.id);
      if (!current) continue;
      const currentData = migrateBlockData(current.type, current.data) as Record<string, unknown>;
      const nextData = { ...currentData };
      if (current.type === "LINK" || current.type === "FILE_DOWNLOAD") {
        nextData.subtitle = snapBlock.subtitle;
        nextData.badge = snapBlock.badge;
      }

      await tx
        .update(blocks)
        .set({
          title: snapBlock.title,
          isHidden: snapBlock.isHidden,
          orderKey: snapBlock.orderKey,
          data: nextData as BlockData,
          updatedAt: now,
        })
        .where(and(eq(blocks.id, current.id), eq(blocks.profileId, profileRow.id)));
    }

    const [updatedSession] = await tx
      .update(aiEditSessions)
      .set({
        status: "UNDONE",
        undoneAt: now,
        updatedAt: now,
      })
      .where(eq(aiEditSessions.id, sessionRow.id))
      .returning();

    return { session: updatedSession, slug: profileRow.slug };
  });

  await purgeProfileAndCustomDomains(db, undone.session.profileId, undone.slug);
  return serializeSession(undone.session);
}

export async function discardAiEditSession(
  input: { workspaceId: string; sessionId: string },
  options: { db?: Database; now?: Date } = {}
): Promise<SerializedAiEditSession> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [updated] = await db
    .update(aiEditSessions)
    .set({ status: "DISCARDED", updatedAt: now })
    .where(
      and(
        eq(aiEditSessions.id, input.sessionId),
        eq(aiEditSessions.workspaceId, input.workspaceId),
        eq(aiEditSessions.status, "PREVIEW")
      )
    )
    .returning();

  if (!updated) {
    throw new AiServiceError("NOT_FOUND", "Preview session not found or already finalized.");
  }

  return serializeSession(updated);
}

/**
 * Generates a custom brand SVG wordmark and sanitizes it through the strict allowlist parser.
 */
export async function generateAiWordmark(
  input: {
    workspaceId: string;
    profileId: string;
    text: string;
    styleId: string;
    accentColor?: string;
    inkColor?: string;
  },
  options: {
    db?: Database;
    now?: Date;
    fetcher?: AiFetcher;
    skipRateLimit?: boolean;
  } = {}
): Promise<{
  svg: string;
  styleId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const cleanText = input.text.trim();

  if (cleanText.length < 1 || cleanText.length > 40) {
    throw new AiServiceError("BAD_REQUEST", "Wordmark text must be between 1 and 40 characters.");
  }

  const style = getAiWordmarkStyleById(input.styleId);
  if (!style) {
    throw new AiServiceError("BAD_REQUEST", `Unknown wordmark style "${input.styleId}".`);
  }

  assertCleanContentRules([cleanText]);

  if (!options.skipRateLimit) {
    const rate = await checkRateLimit({
      namespace: "ai_studio",
      identifier: input.workspaceId,
      limit: env.RATE_LIMIT_AI_STUDIO_MAX,
      windowSeconds: env.RATE_LIMIT_AI_STUDIO_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      throw new AiServiceError(
        "TOO_MANY_REQUESTS",
        "Too many AI Studio requests. Please wait a few minutes and try again."
      );
    }
  }

  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        eq(profiles.id, input.profileId),
        eq(profiles.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!record) {
    throw new AiServiceError("NOT_FOUND", "Profile not found in this workspace.");
  }

  if (
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    throw new AiServiceError("FORBIDDEN", "AI Wordmark generator is paused in Lite or Prospect mode.");
  }

  const theme = migrateTheme(record.profile.theme);
  const ink = input.inkColor && /^#[0-9a-fA-F]{6}$/.test(input.inkColor)
    ? input.inkColor
    : theme.textColor;
  const accent = input.accentColor && /^#[0-9a-fA-F]{6}$/.test(input.accentColor)
    ? input.accentColor
    : theme.accentColor;

  const systemPrompt = [
    "You are an expert brand identity vector designer.",
    "Return ONLY a single standalone inline <svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 320 72\">...</svg> wordmark.",
    "Allowed SVG tags ONLY: svg, g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, title.",
    "NEVER include <script>, <style>, <foreignObject>, <image>, <use>, event handlers, external URLs, or markdown prose outside the SVG.",
    "Ensure crisp legibility centered inside viewBox=\"0 0 320 72\".",
  ].join("\n");

  const userPrompt = [
    `Brand text: "${cleanText}"`,
    `Style: ${style.name} — ${style.promptDirective}`,
    `Primary ink color: ${ink}`,
    `Accent color: ${accent}`,
  ].join("\n");

  const completion = await reserveAndRunAiCompletion({
    workspaceId: input.workspaceId,
    profileId: record.profile.id,
    feature: "WORDMARK",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    maxTokens: env.AI_WORDMARK_MAX_TOKENS,
    temperature: 0.5,
    jsonMode: false,
    db,
    now,
    fetcher: options.fetcher,
  });

  const sanitized = sanitizeWordmarkSvg(completion.content, {
    maxBytes: env.AI_WORDMARK_MAX_SVG_BYTES,
    fallbackLabel: cleanText,
  });

  if (!sanitized.ok) {
    throw new AiServiceError(
      "BAD_REQUEST",
      `Generated SVG failed security sanitization: ${sanitized.reason}`
    );
  }

  return {
    svg: sanitized.svg,
    styleId: style.id,
    model: completion.model,
    promptTokens: completion.promptTokens,
    completionTokens: completion.completionTokens,
  };
}

/**
 * Re-sanitizes and persists a wordmark SVG onto `profile.settings` and purges edge cache.
 */
export async function saveProfileWordmark(
  input: {
    workspaceId: string;
    profileId: string;
    wordmarkEnabled: boolean;
    wordmarkSvg?: string | null;
  },
  options: { db?: Database; now?: Date } = {}
): Promise<{ wordmarkEnabled: boolean; wordmarkSvg: string | null }> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        eq(profiles.id, input.profileId),
        eq(profiles.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!record) {
    throw new AiServiceError("NOT_FOUND", "Profile not found in this workspace.");
  }

  if (
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    throw new AiServiceError("FORBIDDEN", "Wordmarks cannot be modified in Lite or Prospect mode.");
  }

  const currentSettings = migrateProfileSettings(record.profile.settings);
  let nextSvg: string | null = currentSettings.wordmarkSvg ?? null;

  if (input.wordmarkSvg !== undefined) {
    if (input.wordmarkSvg === null || input.wordmarkSvg.trim() === "") {
      nextSvg = null;
    } else {
      const sanitized = sanitizeWordmarkSvg(input.wordmarkSvg, {
        maxBytes: getEnv().AI_WORDMARK_MAX_SVG_BYTES,
        fallbackLabel: record.profile.displayName,
      });
      if (!sanitized.ok) {
        throw new AiServiceError(
          "BAD_REQUEST",
          `Wordmark SVG rejected by sanitizer: ${sanitized.reason}`
        );
      }
      nextSvg = sanitized.svg;
    }
  }

  const nextEnabled = Boolean(input.wordmarkEnabled && nextSvg);
  await db
    .update(profiles)
    .set({
      settings: {
        ...currentSettings,
        wordmarkEnabled: nextEnabled,
        wordmarkSvg: nextSvg,
      },
      updatedAt: now,
    })
    .where(eq(profiles.id, record.profile.id));

  await purgeProfileAndCustomDomains(db, record.profile.id, record.profile.slug);
  return { wordmarkEnabled: nextEnabled, wordmarkSvg: nextSvg };
}

/**
 * Updates opt-in Visitor AI Chat settings on `profile.settings` and purges edge cache.
 */
export async function updateProfileAiChatSettings(
  input: {
    workspaceId: string;
    profileId: string;
    config: ProfileAiChatConfig;
  },
  options: { db?: Database; now?: Date } = {}
): Promise<ProfileAiChatConfig> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const parsed = profileAiChatConfigSchema.safeParse(input.config);
  if (!parsed.success) {
    throw new AiServiceError(
      "BAD_REQUEST",
      parsed.error.issues.map((i) => i.message).join(" ")
    );
  }

  assertCleanContentRules([
    parsed.data.greeting,
    parsed.data.instructions,
    ...(parsed.data.suggestedPrompts ?? []),
  ]);

  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        eq(profiles.id, input.profileId),
        eq(profiles.workspaceId, input.workspaceId)
      )
    )
    .limit(1);

  if (!record) {
    throw new AiServiceError("NOT_FOUND", "Profile not found in this workspace.");
  }

  if (
    record.workspace.subscriptionStatus === "PROSPECT" ||
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    throw new AiServiceError(
      "FORBIDDEN",
      "Visitor AI Chat settings cannot be modified in Lite or Prospect mode."
    );
  }

  const currentSettings = migrateProfileSettings(record.profile.settings);
  const cleanedChat: ProfileAiChatConfig = {
    enabled: parsed.data.enabled,
    ...(parsed.data.greeting?.trim() ? { greeting: parsed.data.greeting.trim() } : {}),
    ...(parsed.data.instructions?.trim() ? { instructions: parsed.data.instructions.trim() } : {}),
    ...(parsed.data.suggestedPrompts && parsed.data.suggestedPrompts.length > 0
      ? {
          suggestedPrompts: parsed.data.suggestedPrompts
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 3),
        }
      : {}),
  };

  await db
    .update(profiles)
    .set({
      settings: {
        ...currentSettings,
        aiChat: cleanedChat,
      },
      updatedAt: now,
    })
    .where(eq(profiles.id, record.profile.id));

  await purgeProfileAndCustomDomains(db, record.profile.id, record.profile.slug);
  return cleanedChat;
}
