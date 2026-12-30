import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db";
import { blocks, profileTabs } from "@/db/schema";
import { isBlockWithinScheduleWindow } from "@/lib/scheduling/schedule-purge";

/**
 * Verifies that a block AND its parent folder (if nested) AND its profile tab (if tabbed)
 * are all visible, non-trashed, and within their active publish/unpublish schedule window.
 */
export async function isBlockContainerPubliclyVisible(
  db: Database,
  block: {
    id: string;
    profileId: string;
    parentFolderId: string | null;
    tabId: string | null;
    isHidden: boolean;
    deletedAt: Date | null;
    publishAt: Date | null;
    unpublishAt: Date | null;
  },
  now: Date = new Date()
): Promise<boolean> {
  if (block.isHidden || block.deletedAt || !isBlockWithinScheduleWindow(block, now)) {
    return false;
  }

  let effectiveTabId = block.tabId;

  if (block.parentFolderId) {
    const [folder] = await db
      .select({
        id: blocks.id,
        tabId: blocks.tabId,
        isHidden: blocks.isHidden,
        deletedAt: blocks.deletedAt,
        publishAt: blocks.publishAt,
        unpublishAt: blocks.unpublishAt,
      })
      .from(blocks)
      .where(
        and(
          eq(blocks.id, block.parentFolderId),
          eq(blocks.profileId, block.profileId),
          eq(blocks.type, "FOLDER"),
          eq(blocks.isHidden, false),
          isNull(blocks.deletedAt)
        )
      )
      .limit(1);

    if (!folder || !isBlockWithinScheduleWindow(folder, now)) {
      return false;
    }

    effectiveTabId = folder.tabId ?? effectiveTabId;
  }

  if (effectiveTabId) {
    const [tab] = await db
      .select({
        id: profileTabs.id,
        isVisible: profileTabs.isVisible,
      })
      .from(profileTabs)
      .where(
        and(
          eq(profileTabs.id, effectiveTabId),
          eq(profileTabs.profileId, block.profileId)
        )
      )
      .limit(1);

    // If the tab still exists and is hidden, block access; if tab was deleted (FK set null), allow default tab
    if (tab && !tab.isVisible) {
      return false;
    }
  }

  return true;
}

/**
 * Reads an HTTP request body as UTF-8 text while strictly enforcing `maxBytes`
 * on both `Content-Length` and the underlying stream so oversized payloads
 * never allocate unbounded heap buffers.
 */
export async function readBoundedTextBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; reason: "too_large" | "read_error" }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, reason: "too_large" };
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, reason: "too_large" };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { ok: false, reason: "read_error" };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder("utf-8").decode(merged) };
}
