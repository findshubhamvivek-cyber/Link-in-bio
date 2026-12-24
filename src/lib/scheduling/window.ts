/**
 * Pure, runtime-agnostic helpers for evaluating block publish/unpublish windows.
 * Safe to import from both Server Components/Workers and Client Components.
 */

export function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function isBlockWithinScheduleWindow(
  block: {
    publishAt?: Date | string | null;
    unpublishAt?: Date | string | null;
  },
  now: Date = new Date()
): boolean {
  const pub = toDateOrNull(block.publishAt);
  const unpub = toDateOrNull(block.unpublishAt);
  const nowMs = now.getTime();
  if (pub && nowMs < pub.getTime()) return false;
  if (unpub && nowMs >= unpub.getTime()) return false;
  return true;
}

export function validateScheduleWindow(
  publishAt: Date | null,
  unpublishAt: Date | null
): void {
  if (publishAt && unpublishAt && unpublishAt.getTime() <= publishAt.getTime()) {
    throw new Error("Unpublish time must be strictly after publish time.");
  }
}
