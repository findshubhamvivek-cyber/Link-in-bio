"use client";

import { CalendarClock, FileUp, Lock, Plus, Trash2 } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Input, TextArea } from "@/components/ui/primitives";
import {
  BLOCK_ITEM_CAPS,
  type AnnounceBlockData,
  type BlockGateInput,
  type BlockType,
  type CalendarBlockData,
  type CountdownBlockData,
  type FaqBlockData,
  type FileDownloadBlockData,
  type FormBlockData,
  type FormFieldDefinition,
  type InstagramBlockData,
  type MarqueeBlockData,
  type QuoteBlockData,
  type ResumeBlockData,
  type TestimonialsBlockData,
  type TimelineBlockData,
} from "@/lib/schemas/bio";
import type { StudioBlock, StudioUploadConfig } from "./types";

export const V1_NEW_BLOCK_TYPES = new Set<BlockType>([
  "FORM",
  "COUNTDOWN",
  "FILE_DOWNLOAD",
  "ANNOUNCE",
  "FAQ",
  "TESTIMONIALS",
  "TIMELINE",
  "RESUME",
  "CALENDAR",
  "QUOTE",
  "MARQUEE",
  "INSTAGRAM",
]);

export function toDatetimeLocalValue(value: Date | string | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDatetimeLocalValue(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function getDefaultCountdownLocalValue(daysAhead = 7): string {
  const target = new Date(Date.now() + daysAhead * 86_400_000);
  target.setMinutes(0, 0, 0);
  return toDatetimeLocalValue(target);
}

export interface ScheduleGateDraft {
  publishAtLocal: string;
  unpublishAtLocal: string;
  gateType: BlockGateInput["type"];
  gatePassword: string;
  gateHint: string;
  gateMinAge: number;
  gateConfirmLabel: string;
  gateLeadPrompt: string;
  gateRequireName: boolean;
}

export function createInitialScheduleGateDraft(block?: StudioBlock): ScheduleGateDraft {
  return {
    publishAtLocal: toDatetimeLocalValue(block?.publishAt),
    unpublishAtLocal: toDatetimeLocalValue(block?.unpublishAt),
    gateType: block?.gate?.type ?? "none",
    gatePassword: "",
    gateHint: block?.gate?.hint ?? "",
    gateMinAge: block?.gate?.minAge ?? 18,
    gateConfirmLabel:
      block?.gate?.confirmLabel ?? "I confirm I want to view this content",
    gateLeadPrompt: block?.gate?.leadPrompt ?? "Enter your email to unlock",
    gateRequireName: Boolean(block?.gate?.requireName),
  };
}

export function resolveScheduleAndGateSubmission(
  draft: ScheduleGateDraft,
  options: {
    canGate: boolean;
    hasExistingPassword?: boolean;
    isEditMode?: boolean;
  }
):
  | {
      ok: true;
      publishAt: string | null;
      unpublishAt: string | null;
      gateConfig?: BlockGateInput | null;
    }
  | { ok: false; error: string } {
  const publishAt = fromDatetimeLocalValue(draft.publishAtLocal);
  const unpublishAt = fromDatetimeLocalValue(draft.unpublishAtLocal);
  if (
    publishAt &&
    unpublishAt &&
    new Date(unpublishAt).getTime() <= new Date(publishAt).getTime()
  ) {
    return { ok: false, error: "Unpublish time must be strictly after publish time." };
  }

  let gateConfig: BlockGateInput | null | undefined;
  if (options.canGate) {
    if (draft.gateType === "none") {
      gateConfig = options.isEditMode ? { type: "none" } : null;
    } else if (draft.gateType === "password") {
      if (!draft.gatePassword && !options.hasExistingPassword) {
        return { ok: false, error: "Enter a password to enable a password gate." };
      }
      gateConfig = {
        type: "password",
        password: draft.gatePassword || undefined,
        hint: draft.gateHint.trim() || undefined,
      };
    } else if (draft.gateType === "age") {
      gateConfig = {
        type: "age",
        minAge: Math.min(25, Math.max(13, Number(draft.gateMinAge) || 18)),
      };
    } else if (draft.gateType === "confirmation") {
      gateConfig = {
        type: "confirmation",
        confirmLabel: draft.gateConfirmLabel.trim() || undefined,
      };
    } else {
      gateConfig = {
        type: "lead",
        leadPrompt: draft.gateLeadPrompt.trim() || undefined,
        requireName: draft.gateRequireName,
      };
    }
  }

  return { ok: true, publishAt, unpublishAt, gateConfig };
}

export function ScheduleAndGateControls({
  draft,
  canGate,
  hasExistingPassword = false,
  defaultOpenSchedule = false,
  defaultOpenGate = false,
  onChange,
}: {
  draft: ScheduleGateDraft;
  canGate: boolean;
  hasExistingPassword?: boolean;
  defaultOpenSchedule?: boolean;
  defaultOpenGate?: boolean;
  onChange: (patch: Partial<ScheduleGateDraft>) => void;
}) {
  return (
    <>
      <details
        open={defaultOpenSchedule}
        className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold">
          <span className="inline-flex items-center gap-1.5">
            <CalendarClock className="h-3.5 w-3.5 text-[var(--color-brand)]" />
            Schedule visibility
          </span>
          <span className="text-[11px] font-medium text-[var(--color-ink-secondary)]">
            {draft.publishAtLocal || draft.unpublishAtLocal ? "Window active" : "Always visible"}
          </span>
        </summary>
        <div className="mt-3 space-y-2.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="space-y-1 text-[11px] font-medium text-[var(--color-ink-secondary)]">
              <span>Publish at (local time)</span>
              <input
                type="datetime-local"
                aria-label="Publish at"
                value={draft.publishAtLocal}
                onChange={(e) => onChange({ publishAtLocal: e.target.value })}
                className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs text-[var(--color-ink)]"
              />
            </label>
            <label className="space-y-1 text-[11px] font-medium text-[var(--color-ink-secondary)]">
              <span>Unpublish at (local time)</span>
              <input
                type="datetime-local"
                aria-label="Unpublish at"
                value={draft.unpublishAtLocal}
                onChange={(e) => onChange({ unpublishAtLocal: e.target.value })}
                className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs text-[var(--color-ink)]"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-[var(--color-ink-secondary)]">
              Automatically reveals or hides this block on schedule and refreshes edge cache.
            </p>
            {draft.publishAtLocal || draft.unpublishAtLocal ? (
              <button
                type="button"
                onClick={() => onChange({ publishAtLocal: "", unpublishAtLocal: "" })}
                className="text-[11px] font-semibold text-[var(--color-danger)] hover:underline cursor-pointer"
              >
                Clear schedule
              </button>
            ) : null}
          </div>
        </div>
      </details>

      {canGate ? (
        <details
          open={defaultOpenGate}
          className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-[var(--color-brand)]" />
              Access gate
            </span>
            <span className="text-[11px] font-medium text-[var(--color-ink-secondary)]">
              {draft.gateType === "none" ? "Public" : `${draft.gateType} gate`}
            </span>
          </summary>
          <div className="mt-3 space-y-2.5">
            <label className="block space-y-1 text-[11px] font-medium text-[var(--color-ink-secondary)]">
              <span>Gate type</span>
              <select
                aria-label="Access gate type"
                value={draft.gateType}
                onChange={(e) =>
                  onChange({ gateType: e.target.value as BlockGateInput["type"] })
                }
                className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs text-[var(--color-ink)]"
              >
                <option value="none">No gate (open immediately)</option>
                <option value="password">Password protected</option>
                <option value="age">Age verification</option>
                <option value="confirmation">Sensitive / confirmation prompt</option>
                <option value="lead">Email lead capture unlock</option>
              </select>
            </label>

            {draft.gateType === "password" ? (
              <div className="grid gap-2.5 sm:grid-cols-2">
                <Input
                  type="password"
                  aria-label="Gate password"
                  placeholder={
                    hasExistingPassword
                      ? "Leave blank to keep existing password"
                      : "Set unlock password"
                  }
                  value={draft.gatePassword}
                  onChange={(e) => onChange({ gatePassword: e.target.value })}
                />
                <Input
                  aria-label="Password hint"
                  placeholder="Optional hint for visitors"
                  maxLength={120}
                  value={draft.gateHint}
                  onChange={(e) => onChange({ gateHint: e.target.value })}
                />
              </div>
            ) : null}

            {draft.gateType === "age" ? (
              <label className="block space-y-1 text-[11px] font-medium text-[var(--color-ink-secondary)]">
                <span>Minimum age (13–25)</span>
                <Input
                  type="number"
                  aria-label="Minimum age"
                  min={13}
                  max={25}
                  value={draft.gateMinAge}
                  onChange={(e) => onChange({ gateMinAge: Number(e.target.value) })}
                />
              </label>
            ) : null}

            {draft.gateType === "confirmation" ? (
              <Input
                aria-label="Confirmation prompt"
                placeholder="Confirmation prompt text"
                maxLength={120}
                value={draft.gateConfirmLabel}
                onChange={(e) => onChange({ gateConfirmLabel: e.target.value })}
              />
            ) : null}

            {draft.gateType === "lead" ? (
              <div className="space-y-2">
                <Input
                  aria-label="Lead gate prompt"
                  placeholder="Prompt shown above email field"
                  maxLength={160}
                  value={draft.gateLeadPrompt}
                  onChange={(e) => onChange({ gateLeadPrompt: e.target.value })}
                />
                <label className="flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={draft.gateRequireName}
                    onChange={(e) => onChange({ gateRequireName: e.target.checked })}
                    className="h-4 w-4 accent-[var(--color-brand)]"
                  />
                  Also require visitor name before unlocking
                </label>
              </div>
            ) : null}

            <p className="text-[11px] text-[var(--color-ink-secondary)]">
              Verified server-side. Destination URLs and private downloads stay hidden from page
              HTML until unlocked.
            </p>
          </div>
        </details>
      ) : null}
    </>
  );
}

export interface EditableFormField extends FormFieldDefinition {
  optionsText?: string;
}

export interface V1BlockDraft {
  // FORM
  formDesc: string;
  formSubmitLabel: string;
  formSuccess: string;
  formConsent: string;
  formNotify: boolean;
  formFields: EditableFormField[];
  // COUNTDOWN
  countdownLocal: string;
  countdownSubtitle: string;
  countdownExpired: string;
  countdownCtaLabel: string;
  countdownCtaUrl: string;
  // FILE_DOWNLOAD
  fileDesc: string;
  fileBtnLabel: string;
  uploadedFile: {
    uploadId: string;
    filename: string;
    size: number;
    mime: string;
  } | null;
  existingFileName: string;
  // ANNOUNCE
  announceStyle: "banner" | "card" | "popup";
  announceBadge: string;
  announceBody: string;
  announceCtaLabel: string;
  announceCtaUrl: string;
  announceDismissible: boolean;
  // FAQ
  faqItems: Array<{ question: string; answer: string }>;
  // TESTIMONIALS
  testimonials: Array<{ quote: string; author: string; role: string; rating: number }>;
  // TIMELINE
  timelineItems: Array<{ dateLabel: string; title: string; description: string }>;
  // RESUME
  resumeItems: Array<{ role: string; organization: string; period: string; summary: string }>;
  // CALENDAR
  calendarItems: Array<{ dateLabel: string; title: string; location: string; url: string }>;
  // QUOTE
  quoteText: string;
  quoteAuthor: string;
  quoteSource: string;
  // MARQUEE
  marqueeLines: string;
  marqueeSpeed: "slow" | "normal" | "fast";
  // INSTAGRAM
  igColumns: 2 | 3;
  existingIgItems: InstagramBlockData["items"];
}

export function buildInitialV1Draft(block?: StudioBlock): V1BlockDraft {
  const base: V1BlockDraft = {
    formDesc: "",
    formSubmitLabel: "Join list",
    formSuccess: "Thanks! You're on the list.",
    formConsent: "",
    formNotify: true,
    formFields: [
      {
        id: "email",
        label: "Email address",
        type: "email",
        required: true,
        placeholder: "you@domain.com",
      },
      { id: "name", label: "Name", type: "text", required: false, placeholder: "Your name" },
    ],
    countdownLocal: getDefaultCountdownLocalValue(7),
    countdownSubtitle: "",
    countdownExpired: "Live now",
    countdownCtaLabel: "",
    countdownCtaUrl: "",
    fileDesc: "",
    fileBtnLabel: "Download file",
    uploadedFile: null,
    existingFileName: "",
    announceStyle: "card",
    announceBadge: "New",
    announceBody: "",
    announceCtaLabel: "",
    announceCtaUrl: "",
    announceDismissible: true,
    faqItems: [{ question: "", answer: "" }],
    testimonials: [{ quote: "", author: "", role: "", rating: 5 }],
    timelineItems: [{ dateLabel: "", title: "", description: "" }],
    resumeItems: [{ role: "", organization: "", period: "", summary: "" }],
    calendarItems: [{ dateLabel: "", title: "", location: "", url: "" }],
    quoteText: "",
    quoteAuthor: "",
    quoteSource: "",
    marqueeLines: "New release out now\nBookings open\nWorldwide shipping",
    marqueeSpeed: "normal",
    igColumns: 3,
    existingIgItems: [],
  };

  if (!block) return base;

  switch (block.type) {
    case "FORM": {
      const d = block.data as FormBlockData;
      return {
        ...base,
        formDesc: d.description ?? "",
        formSubmitLabel: d.submitLabel ?? "Submit",
        formSuccess: d.successMessage ?? "Thanks! Your response has been recorded.",
        formConsent: d.consentText ?? "",
        formNotify: Boolean(d.notifyCreatorEmail),
        formFields: (d.fields ?? []).map((f) => ({
          ...f,
          optionsText: (f.options ?? []).join(", "),
        })),
      };
    }
    case "COUNTDOWN": {
      const d = block.data as CountdownBlockData;
      return {
        ...base,
        countdownLocal: toDatetimeLocalValue(d.targetIso) || getDefaultCountdownLocalValue(7),
        countdownSubtitle: d.subtitle ?? "",
        countdownExpired: d.expiredLabel ?? "Live now",
        countdownCtaLabel: d.ctaLabel ?? "",
        countdownCtaUrl: d.ctaUrl ?? "",
      };
    }
    case "FILE_DOWNLOAD": {
      const d = block.data as FileDownloadBlockData;
      return {
        ...base,
        fileDesc: d.description ?? "",
        fileBtnLabel: d.buttonLabel ?? "Download file",
        existingFileName: block.fileMeta?.filename || d.fileName || "",
      };
    }
    case "ANNOUNCE": {
      const d = block.data as AnnounceBlockData;
      return {
        ...base,
        announceStyle: d.style ?? "card",
        announceBadge: d.badge ?? "",
        announceBody: d.body ?? "",
        announceCtaLabel: d.ctaLabel ?? "",
        announceCtaUrl: d.ctaUrl ?? "",
        announceDismissible: d.dismissible !== false,
      };
    }
    case "FAQ": {
      const d = block.data as FaqBlockData;
      return {
        ...base,
        faqItems: d.items.length > 0 ? d.items.map((i) => ({ ...i })) : base.faqItems,
      };
    }
    case "TESTIMONIALS": {
      const d = block.data as TestimonialsBlockData;
      return {
        ...base,
        testimonials:
          d.items.length > 0
            ? d.items.map((i) => ({
                quote: i.quote,
                author: i.author,
                role: i.role ?? "",
                rating: i.rating ?? 5,
              }))
            : base.testimonials,
      };
    }
    case "TIMELINE": {
      const d = block.data as TimelineBlockData;
      return {
        ...base,
        timelineItems:
          d.items.length > 0
            ? d.items.map((i) => ({
                dateLabel: i.dateLabel,
                title: i.title,
                description: i.description ?? "",
              }))
            : base.timelineItems,
      };
    }
    case "RESUME": {
      const d = block.data as ResumeBlockData;
      return {
        ...base,
        resumeItems:
          d.items.length > 0
            ? d.items.map((i) => ({
                role: i.role,
                organization: i.organization,
                period: i.period,
                summary: i.summary ?? "",
              }))
            : base.resumeItems,
      };
    }
    case "CALENDAR": {
      const d = block.data as CalendarBlockData;
      return {
        ...base,
        calendarItems:
          d.items.length > 0
            ? d.items.map((i) => ({
                dateLabel: i.dateLabel,
                title: i.title,
                location: i.location ?? "",
                url: i.url ?? "",
              }))
            : base.calendarItems,
      };
    }
    case "QUOTE": {
      const d = block.data as QuoteBlockData;
      return {
        ...base,
        quoteText: d.text ?? "",
        quoteAuthor: d.author ?? "",
        quoteSource: d.source ?? "",
      };
    }
    case "MARQUEE": {
      const d = block.data as MarqueeBlockData;
      return {
        ...base,
        marqueeLines: (d.items ?? []).join("\n"),
        marqueeSpeed: d.speed ?? "normal",
      };
    }
    case "INSTAGRAM": {
      const d = block.data as InstagramBlockData;
      return {
        ...base,
        igColumns: d.columns === 2 ? 2 : 3,
        existingIgItems: d.items ?? [],
      };
    }
    default:
      return base;
  }
}

export function serializeV1Draft(
  blockType: BlockType,
  draft: V1BlockDraft,
  existingBlock?: StudioBlock
):
  | {
      ok: true;
      layout: string;
      defaultTitle: string;
      fileUploadId?: string | null;
      data: unknown;
    }
  | { ok: false; error: string } {
  if (blockType === "FORM") {
    const normalizedFields: FormFieldDefinition[] = [];
    for (let i = 0; i < draft.formFields.length; i++) {
      const f = draft.formFields[i];
      const parsedOptions =
        f.type === "select"
          ? (f.optionsText ?? (f.options ?? []).join(","))
              .split(/[\n,]/)
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, BLOCK_ITEM_CAPS.formSelectOptions)
          : undefined;
      if (f.type === "select" && (!parsedOptions || parsedOptions.length === 0)) {
        return {
          ok: false,
          error: `Dropdown field "${f.label || `Field ${i + 1}`}" needs at least one option.`,
        };
      }
      normalizedFields.push({
        id: f.id,
        label: f.label.trim() || `Field ${i + 1}`,
        type: f.type,
        required: Boolean(f.required),
        placeholder: f.placeholder?.trim() || undefined,
        ...(parsedOptions ? { options: parsedOptions } : {}),
      });
    }
    if (normalizedFields.length === 0) {
      return { ok: false, error: "Add at least one form field." };
    }
    return {
      ok: true,
      layout: "card",
      defaultTitle: "Stay in touch",
      data: {
        v: 1,
        description: draft.formDesc.trim() || undefined,
        submitLabel: draft.formSubmitLabel.trim() || "Submit",
        successMessage: draft.formSuccess.trim() || "Thanks! Recorded.",
        consentText: draft.formConsent.trim() || undefined,
        notifyCreatorEmail: draft.formNotify,
        fields: normalizedFields,
      },
    };
  }

  if (blockType === "COUNTDOWN") {
    const parsedDate = new Date(draft.countdownLocal);
    if (Number.isNaN(parsedDate.getTime())) {
      return { ok: false, error: "Enter a valid target date and time." };
    }
    return {
      ok: true,
      layout: "card",
      defaultTitle: "Upcoming launch",
      data: {
        v: 1,
        targetIso: parsedDate.toISOString(),
        subtitle: draft.countdownSubtitle.trim() || undefined,
        expiredLabel: draft.countdownExpired.trim() || "Live now",
        ctaLabel: draft.countdownCtaLabel.trim() || undefined,
        ctaUrl: draft.countdownCtaUrl.trim() || undefined,
      },
    };
  }

  if (blockType === "FILE_DOWNLOAD") {
    const existingData =
      existingBlock?.type === "FILE_DOWNLOAD"
        ? (existingBlock.data as FileDownloadBlockData)
        : null;
    const nextUploadId =
      draft.uploadedFile?.uploadId ?? existingBlock?.fileUploadId ?? null;
    return {
      ok: true,
      layout: "card",
      defaultTitle: draft.fileBtnLabel.trim() || "Download file",
      fileUploadId: nextUploadId,
      data: {
        v: 1,
        description: draft.fileDesc.trim() || undefined,
        buttonLabel: draft.fileBtnLabel.trim() || "Download file",
        fileName: draft.uploadedFile?.filename ?? existingData?.fileName,
        fileSizeBytes: draft.uploadedFile?.size ?? existingData?.fileSizeBytes,
        fileMime: draft.uploadedFile?.mime ?? existingData?.fileMime,
      },
    };
  }

  if (blockType === "ANNOUNCE") {
    if (!draft.announceBody.trim()) {
      return { ok: false, error: "Enter an announcement message." };
    }
    return {
      ok: true,
      layout: `announce_${draft.announceStyle}`,
      defaultTitle: "",
      data: {
        v: 1,
        style: draft.announceStyle,
        badge: draft.announceBadge.trim() || undefined,
        body: draft.announceBody.trim(),
        ctaLabel: draft.announceCtaLabel.trim() || undefined,
        ctaUrl: draft.announceCtaUrl.trim() || undefined,
        dismissible: draft.announceDismissible,
      },
    };
  }

  if (blockType === "FAQ") {
    const valid = draft.faqItems
      .map((i) => ({ question: i.question.trim(), answer: i.answer.trim() }))
      .filter((i) => i.question && i.answer);
    if (valid.length === 0) {
      return { ok: false, error: "Add at least one question and answer." };
    }
    return {
      ok: true,
      layout: "accordion",
      defaultTitle: "Frequently asked questions",
      data: { v: 1, items: valid },
    };
  }

  if (blockType === "TESTIMONIALS") {
    const valid = draft.testimonials
      .map((i) => ({
        quote: i.quote.trim(),
        author: i.author.trim(),
        role: i.role.trim() || undefined,
        rating: Math.min(5, Math.max(1, Math.round(i.rating || 5))),
      }))
      .filter((i) => i.quote && i.author);
    if (valid.length === 0) {
      return { ok: false, error: "Add at least one testimonial quote and author." };
    }
    return {
      ok: true,
      layout: "cards",
      defaultTitle: "Kind words",
      data: { v: 1, items: valid },
    };
  }

  if (blockType === "TIMELINE") {
    const valid = draft.timelineItems
      .map((i) => ({
        dateLabel: i.dateLabel.trim(),
        title: i.title.trim(),
        description: i.description.trim() || undefined,
      }))
      .filter((i) => i.dateLabel && i.title);
    if (valid.length === 0) {
      return { ok: false, error: "Add at least one milestone date and title." };
    }
    return {
      ok: true,
      layout: "vertical",
      defaultTitle: "Milestones",
      data: { v: 1, items: valid },
    };
  }

  if (blockType === "RESUME") {
    const valid = draft.resumeItems
      .map((i) => ({
        role: i.role.trim(),
        organization: i.organization.trim(),
        period: i.period.trim(),
        summary: i.summary.trim() || undefined,
      }))
      .filter((i) => i.role && i.organization && i.period);
    if (valid.length === 0) {
      return { ok: false, error: "Add at least one role, organization, and period." };
    }
    return {
      ok: true,
      layout: "list",
      defaultTitle: "Experience",
      data: { v: 1, items: valid },
    };
  }

  if (blockType === "CALENDAR") {
    const valid = draft.calendarItems
      .map((i) => ({
        dateLabel: i.dateLabel.trim(),
        title: i.title.trim(),
        location: i.location.trim() || undefined,
        url: i.url.trim() || undefined,
      }))
      .filter((i) => i.dateLabel && i.title);
    if (valid.length === 0) {
      return { ok: false, error: "Add at least one event date and title." };
    }
    return {
      ok: true,
      layout: "list",
      defaultTitle: "Upcoming dates",
      data: { v: 1, items: valid },
    };
  }

  if (blockType === "QUOTE") {
    if (!draft.quoteText.trim()) {
      return { ok: false, error: "Enter quote text." };
    }
    return {
      ok: true,
      layout: "card",
      defaultTitle: "",
      data: {
        v: 1,
        text: draft.quoteText.trim(),
        author: draft.quoteAuthor.trim() || undefined,
        source: draft.quoteSource.trim() || undefined,
      },
    };
  }

  if (blockType === "MARQUEE") {
    const items = draft.marqueeLines
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, BLOCK_ITEM_CAPS.marqueeItems);
    if (items.length === 0) {
      return { ok: false, error: "Add at least one ticker line." };
    }
    return {
      ok: true,
      layout: "strip",
      defaultTitle: "Highlights",
      data: { v: 1, items, speed: draft.marqueeSpeed },
    };
  }

  return {
    ok: true,
    layout: draft.igColumns === 2 ? "grid_2" : "grid_3",
    defaultTitle: "Instagram",
    data: { v: 1, columns: draft.igColumns, items: draft.existingIgItems },
  };
}

export function V1BlockFields({
  blockType,
  draft,
  uploadConfig,
  fileUploading,
  onPatch,
  onPrivateFilePick,
}: {
  blockType: BlockType;
  draft: V1BlockDraft;
  uploadConfig?: StudioUploadConfig;
  fileUploading: boolean;
  onPatch: (patch: Partial<V1BlockDraft>) => void;
  onPrivateFilePick?: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      {blockType === "FORM" ? (
        <div className="space-y-3">
          <Input
            placeholder="Short description shown above the fields"
            value={draft.formDesc}
            onChange={(e) => onPatch({ formDesc: e.target.value })}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="Submit button label"
              value={draft.formSubmitLabel}
              onChange={(e) => onPatch({ formSubmitLabel: e.target.value })}
              required
            />
            <Input
              placeholder="Success message"
              value={draft.formSuccess}
              onChange={(e) => onPatch({ formSuccess: e.target.value })}
              required
            />
          </div>
          <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">
                Fields ({draft.formFields.length}/{BLOCK_ITEM_CAPS.formFields})
              </span>
              {draft.formFields.length < BLOCK_ITEM_CAPS.formFields ? (
                <button
                  type="button"
                  onClick={() => {
                    const existingIds = new Set(draft.formFields.map((f) => f.id));
                    let nextNum = draft.formFields.length + 1;
                    while (existingIds.has(`field_${nextNum}`)) nextNum += 1;
                    onPatch({
                      formFields: [
                        ...draft.formFields,
                        {
                          id: `field_${nextNum}`,
                          label: `Field ${nextNum}`,
                          type: "text",
                          required: false,
                        },
                      ],
                    });
                  }}
                  className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
                >
                  + Add field
                </button>
              ) : null}
            </div>
            {draft.formFields.map((field, idx) => (
              <div key={field.id} className="space-y-1.5">
                <div className="grid gap-2 sm:grid-cols-12 items-center">
                  <Input
                    className="sm:col-span-5"
                    value={field.label}
                    onChange={(e) =>
                      onPatch({
                        formFields: draft.formFields.map((f, i) =>
                          i === idx ? { ...f, label: e.target.value } : f
                        ),
                      })
                    }
                    placeholder="Field label"
                    required
                  />
                  <select
                    aria-label={`Field ${idx + 1} type`}
                    value={field.type}
                    onChange={(e) => {
                      const nextType = e.target.value as FormFieldDefinition["type"];
                      onPatch({
                        formFields: draft.formFields.map((f, i) =>
                          i === idx
                            ? {
                                ...f,
                                type: nextType,
                                optionsText:
                                  nextType === "select"
                                    ? f.optionsText || "Option 1, Option 2"
                                    : f.optionsText,
                              }
                            : f
                        ),
                      });
                    }}
                    className="sm:col-span-4 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 py-2 text-xs"
                  >
                    <option value="email">Email</option>
                    <option value="text">Short text</option>
                    <option value="textarea">Long note</option>
                    <option value="select">Dropdown (select)</option>
                    <option value="checkbox">Checkbox</option>
                  </select>
                  <label className="sm:col-span-2 inline-flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={field.required}
                      onChange={(e) =>
                        onPatch({
                          formFields: draft.formFields.map((f, i) =>
                            i === idx ? { ...f, required: e.target.checked } : f
                          ),
                        })
                      }
                    />
                    Req
                  </label>
                  {draft.formFields.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`Remove ${field.label}`}
                      onClick={() =>
                        onPatch({
                          formFields: draft.formFields.filter((_, i) => i !== idx),
                        })
                      }
                      className="sm:col-span-1 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
                {field.type === "select" ? (
                  <Input
                    aria-label={`Dropdown options for ${field.label}`}
                    placeholder="Comma-separated options (e.g. Starter, Pro, Enterprise)"
                    value={field.optionsText ?? (field.options ?? []).join(", ")}
                    onChange={(e) =>
                      onPatch({
                        formFields: draft.formFields.map((f, i) =>
                          i === idx ? { ...f, optionsText: e.target.value } : f
                        ),
                      })
                    }
                    required
                  />
                ) : null}
              </div>
            ))}
          </div>
          <Input
            placeholder="Optional privacy / consent note"
            value={draft.formConsent}
            onChange={(e) => onPatch({ formConsent: e.target.value })}
          />
          <label className="inline-flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={draft.formNotify}
              onChange={(e) => onPatch({ formNotify: e.target.checked })}
              className="accent-[var(--color-brand)]"
            />
            Email me on each new submission
          </label>
        </div>
      ) : null}

      {blockType === "COUNTDOWN" ? (
        <div className="space-y-2.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-medium">
              <span>Target date &amp; time</span>
              <Input
                type="datetime-local"
                value={draft.countdownLocal}
                onChange={(e) => onPatch({ countdownLocal: e.target.value })}
                required
              />
            </label>
            <label className="space-y-1 text-xs font-medium">
              <span>Expired label</span>
              <Input
                value={draft.countdownExpired}
                onChange={(e) => onPatch({ countdownExpired: e.target.value })}
                required
              />
            </label>
          </div>
          <Input
            placeholder="Subtitle (optional)"
            value={draft.countdownSubtitle}
            onChange={(e) => onPatch({ countdownSubtitle: e.target.value })}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="CTA button label (optional)"
              value={draft.countdownCtaLabel}
              onChange={(e) => onPatch({ countdownCtaLabel: e.target.value })}
            />
            <Input
              type="url"
              placeholder="CTA https:// URL (optional)"
              value={draft.countdownCtaUrl}
              onChange={(e) => onPatch({ countdownCtaUrl: e.target.value })}
            />
          </div>
        </div>
      ) : null}

      {blockType === "FILE_DOWNLOAD" ? (
        <div className="space-y-2.5">
          <Input
            placeholder="Button label (e.g. Download Press Kit)"
            value={draft.fileBtnLabel}
            onChange={(e) => onPatch({ fileBtnLabel: e.target.value })}
            required
          />
          <Input
            placeholder="Description (optional)"
            value={draft.fileDesc}
            onChange={(e) => onPatch({ fileDesc: e.target.value })}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
            <span className="text-xs text-[var(--color-ink-secondary)]">
              {draft.uploadedFile
                ? `Uploaded: ${draft.uploadedFile.filename}`
                : draft.existingFileName
                  ? `Current file: ${draft.existingFileName}`
                  : uploadConfig?.fileConfigured
                    ? "Attach a private PDF, ZIP, MP3, DOCX, EPUB, CSV, or image"
                    : "Configure Cloudflare R2 private bucket in .env to attach files"}
            </span>
            {uploadConfig?.fileConfigured && onPrivateFilePick ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--color-surface-hover)]">
                <FileUp className="h-3.5 w-3.5 text-[var(--color-brand)]" />
                <span>
                  {fileUploading
                    ? "Uploading..."
                    : draft.uploadedFile || draft.existingFileName
                      ? "Replace file"
                      : "Choose file"}
                </span>
                <input
                  type="file"
                  className="sr-only"
                  accept={uploadConfig.allowedFileTypes.map((t) => `.${t.ext}`).join(",")}
                  disabled={fileUploading}
                  onChange={onPrivateFilePick}
                />
              </label>
            ) : null}
          </div>
        </div>
      ) : null}

      {blockType === "ANNOUNCE" ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-3 gap-2">
            {(["card", "banner", "popup"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => onPatch({ announceStyle: st })}
                className={`rounded-[var(--radius-md)] border px-3 py-1.5 text-xs font-semibold capitalize cursor-pointer ${
                  draft.announceStyle === st
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)]"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
          <Input
            placeholder="Badge (e.g. Drop, Promo)"
            value={draft.announceBadge}
            onChange={(e) => onPatch({ announceBadge: e.target.value })}
            maxLength={32}
          />
          <TextArea
            rows={2}
            placeholder="Announcement message"
            value={draft.announceBody}
            onChange={(e) => onPatch({ announceBody: e.target.value })}
            required
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="CTA label (optional)"
              value={draft.announceCtaLabel}
              onChange={(e) => onPatch({ announceCtaLabel: e.target.value })}
            />
            <Input
              type="url"
              placeholder="CTA https:// URL (optional)"
              value={draft.announceCtaUrl}
              onChange={(e) => onPatch({ announceCtaUrl: e.target.value })}
            />
          </div>
          {draft.announceStyle === "popup" ? (
            <label className="inline-flex items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={draft.announceDismissible}
                onChange={(e) => onPatch({ announceDismissible: e.target.checked })}
                className="accent-[var(--color-brand)]"
              />
              Allow visitors to dismiss popup
            </label>
          ) : null}
        </div>
      ) : null}

      {blockType === "FAQ" ? (
        <div className="space-y-2">
          {draft.faqItems.map((item, idx) => (
            <div
              key={idx}
              className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5"
            >
              <div className="flex items-center gap-2">
                <Input
                  className="flex-1"
                  placeholder="Question"
                  value={item.question}
                  onChange={(e) =>
                    onPatch({
                      faqItems: draft.faqItems.map((q, i) =>
                        i === idx ? { ...q, question: e.target.value } : q
                      ),
                    })
                  }
                  required
                />
                {draft.faqItems.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Remove question ${idx + 1}`}
                    onClick={() =>
                      onPatch({ faqItems: draft.faqItems.filter((_, i) => i !== idx) })
                    }
                    className="p-1.5 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <TextArea
                rows={2}
                placeholder="Answer"
                value={item.answer}
                onChange={(e) =>
                  onPatch({
                    faqItems: draft.faqItems.map((q, i) =>
                      i === idx ? { ...q, answer: e.target.value } : q
                    ),
                  })
                }
                required
              />
            </div>
          ))}
          {draft.faqItems.length < BLOCK_ITEM_CAPS.faqItems ? (
            <button
              type="button"
              onClick={() =>
                onPatch({ faqItems: [...draft.faqItems, { question: "", answer: "" }] })
              }
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add question ({draft.faqItems.length}/{BLOCK_ITEM_CAPS.faqItems})
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "TESTIMONIALS" ? (
        <div className="space-y-2">
          {draft.testimonials.map((item, idx) => (
            <div
              key={idx}
              className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5"
            >
              <div className="flex items-start gap-2">
                <TextArea
                  rows={2}
                  className="flex-1"
                  placeholder="Client quote"
                  value={item.quote}
                  onChange={(e) =>
                    onPatch({
                      testimonials: draft.testimonials.map((t, i) =>
                        i === idx ? { ...t, quote: e.target.value } : t
                      ),
                    })
                  }
                  required
                />
                {draft.testimonials.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Remove testimonial ${idx + 1}`}
                    onClick={() =>
                      onPatch({
                        testimonials: draft.testimonials.filter((_, i) => i !== idx),
                      })
                    }
                    className="p-1.5 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <Input
                  placeholder="Author name"
                  value={item.author}
                  onChange={(e) =>
                    onPatch({
                      testimonials: draft.testimonials.map((t, i) =>
                        i === idx ? { ...t, author: e.target.value } : t
                      ),
                    })
                  }
                  required
                />
                <Input
                  placeholder="Role or company (optional)"
                  value={item.role}
                  onChange={(e) =>
                    onPatch({
                      testimonials: draft.testimonials.map((t, i) =>
                        i === idx ? { ...t, role: e.target.value } : t
                      ),
                    })
                  }
                />
                <select
                  aria-label={`Rating for testimonial ${idx + 1}`}
                  value={item.rating}
                  onChange={(e) =>
                    onPatch({
                      testimonials: draft.testimonials.map((t, i) =>
                        i === idx ? { ...t, rating: Number(e.target.value) } : t
                      ),
                    })
                  }
                  className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs"
                >
                  {[5, 4, 3, 2, 1].map((stars) => (
                    <option key={stars} value={stars}>
                      {stars} star{stars === 1 ? "" : "s"}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
          {draft.testimonials.length < BLOCK_ITEM_CAPS.testimonialItems ? (
            <button
              type="button"
              onClick={() =>
                onPatch({
                  testimonials: [
                    ...draft.testimonials,
                    { quote: "", author: "", role: "", rating: 5 },
                  ],
                })
              }
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add testimonial ({draft.testimonials.length}/{BLOCK_ITEM_CAPS.testimonialItems})
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "TIMELINE" ? (
        <div className="space-y-2">
          {draft.timelineItems.map((item, idx) => (
            <div
              key={idx}
              className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5"
            >
              <div className="flex items-center gap-2">
                <div className="grid flex-1 gap-2 sm:grid-cols-2">
                  <Input
                    placeholder="Date label (e.g. 2026)"
                    value={item.dateLabel}
                    onChange={(e) =>
                      onPatch({
                        timelineItems: draft.timelineItems.map((t, i) =>
                          i === idx ? { ...t, dateLabel: e.target.value } : t
                        ),
                      })
                    }
                    required
                  />
                  <Input
                    placeholder="Milestone title"
                    value={item.title}
                    onChange={(e) =>
                      onPatch({
                        timelineItems: draft.timelineItems.map((t, i) =>
                          i === idx ? { ...t, title: e.target.value } : t
                        ),
                      })
                    }
                    required
                  />
                </div>
                {draft.timelineItems.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Remove milestone ${idx + 1}`}
                    onClick={() =>
                      onPatch({
                        timelineItems: draft.timelineItems.filter((_, i) => i !== idx),
                      })
                    }
                    className="p-1.5 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <Input
                placeholder="Details (optional)"
                value={item.description}
                onChange={(e) =>
                  onPatch({
                    timelineItems: draft.timelineItems.map((t, i) =>
                      i === idx ? { ...t, description: e.target.value } : t
                    ),
                  })
                }
              />
            </div>
          ))}
          {draft.timelineItems.length < BLOCK_ITEM_CAPS.timelineItems ? (
            <button
              type="button"
              onClick={() =>
                onPatch({
                  timelineItems: [
                    ...draft.timelineItems,
                    { dateLabel: "", title: "", description: "" },
                  ],
                })
              }
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add milestone ({draft.timelineItems.length}/{BLOCK_ITEM_CAPS.timelineItems})
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "RESUME" ? (
        <div className="space-y-2">
          {draft.resumeItems.map((item, idx) => (
            <div
              key={idx}
              className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5"
            >
              <div className="flex items-center gap-2">
                <div className="grid flex-1 gap-2 sm:grid-cols-3">
                  <Input
                    placeholder="Role"
                    value={item.role}
                    onChange={(e) =>
                      onPatch({
                        resumeItems: draft.resumeItems.map((r, i) =>
                          i === idx ? { ...r, role: e.target.value } : r
                        ),
                      })
                    }
                    required
                  />
                  <Input
                    placeholder="Organization"
                    value={item.organization}
                    onChange={(e) =>
                      onPatch({
                        resumeItems: draft.resumeItems.map((r, i) =>
                          i === idx ? { ...r, organization: e.target.value } : r
                        ),
                      })
                    }
                    required
                  />
                  <Input
                    placeholder="Period (e.g. 2024–Present)"
                    value={item.period}
                    onChange={(e) =>
                      onPatch({
                        resumeItems: draft.resumeItems.map((r, i) =>
                          i === idx ? { ...r, period: e.target.value } : r
                        ),
                      })
                    }
                    required
                  />
                </div>
                {draft.resumeItems.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Remove experience ${idx + 1}`}
                    onClick={() =>
                      onPatch({
                        resumeItems: draft.resumeItems.filter((_, i) => i !== idx),
                      })
                    }
                    className="p-1.5 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <Input
                placeholder="Role summary (optional)"
                value={item.summary}
                onChange={(e) =>
                  onPatch({
                    resumeItems: draft.resumeItems.map((r, i) =>
                      i === idx ? { ...r, summary: e.target.value } : r
                    ),
                  })
                }
              />
            </div>
          ))}
          {draft.resumeItems.length < BLOCK_ITEM_CAPS.resumeItems ? (
            <button
              type="button"
              onClick={() =>
                onPatch({
                  resumeItems: [
                    ...draft.resumeItems,
                    { role: "", organization: "", period: "", summary: "" },
                  ],
                })
              }
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add experience ({draft.resumeItems.length}/{BLOCK_ITEM_CAPS.resumeItems})
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "CALENDAR" ? (
        <div className="space-y-2">
          {draft.calendarItems.map((item, idx) => (
            <div
              key={idx}
              className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5"
            >
              <div className="flex items-start gap-2">
                <div className="grid flex-1 gap-2 sm:grid-cols-2">
                  <Input
                    placeholder="Date (e.g. Jan 24 · 7 PM)"
                    value={item.dateLabel}
                    onChange={(e) =>
                      onPatch({
                        calendarItems: draft.calendarItems.map((c, i) =>
                          i === idx ? { ...c, dateLabel: e.target.value } : c
                        ),
                      })
                    }
                    required
                  />
                  <Input
                    placeholder="Event title"
                    value={item.title}
                    onChange={(e) =>
                      onPatch({
                        calendarItems: draft.calendarItems.map((c, i) =>
                          i === idx ? { ...c, title: e.target.value } : c
                        ),
                      })
                    }
                    required
                  />
                  <Input
                    placeholder="Venue / City (optional)"
                    value={item.location}
                    onChange={(e) =>
                      onPatch({
                        calendarItems: draft.calendarItems.map((c, i) =>
                          i === idx ? { ...c, location: e.target.value } : c
                        ),
                      })
                    }
                  />
                  <Input
                    type="url"
                    placeholder="RSVP / Ticket URL (optional)"
                    value={item.url}
                    onChange={(e) =>
                      onPatch({
                        calendarItems: draft.calendarItems.map((c, i) =>
                          i === idx ? { ...c, url: e.target.value } : c
                        ),
                      })
                    }
                  />
                </div>
                {draft.calendarItems.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`Remove event ${idx + 1}`}
                    onClick={() =>
                      onPatch({
                        calendarItems: draft.calendarItems.filter((_, i) => i !== idx),
                      })
                    }
                    className="p-1.5 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
          ))}
          {draft.calendarItems.length < BLOCK_ITEM_CAPS.calendarItems ? (
            <button
              type="button"
              onClick={() =>
                onPatch({
                  calendarItems: [
                    ...draft.calendarItems,
                    { dateLabel: "", title: "", location: "", url: "" },
                  ],
                })
              }
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add event ({draft.calendarItems.length}/{BLOCK_ITEM_CAPS.calendarItems})
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "QUOTE" ? (
        <div className="space-y-2">
          <TextArea
            rows={2}
            placeholder="Quote text"
            value={draft.quoteText}
            onChange={(e) => onPatch({ quoteText: e.target.value })}
            required
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="Author (optional)"
              value={draft.quoteAuthor}
              onChange={(e) => onPatch({ quoteAuthor: e.target.value })}
            />
            <Input
              placeholder="Source / publication (optional)"
              value={draft.quoteSource}
              onChange={(e) => onPatch({ quoteSource: e.target.value })}
            />
          </div>
        </div>
      ) : null}

      {blockType === "MARQUEE" ? (
        <div className="space-y-2">
          <TextArea
            rows={3}
            placeholder={`One ticker phrase per line (up to ${BLOCK_ITEM_CAPS.marqueeItems})`}
            value={draft.marqueeLines}
            onChange={(e) => onPatch({ marqueeLines: e.target.value })}
            required
          />
          <div className="flex items-center gap-2">
            {(["slow", "normal", "fast"] as const).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onPatch({ marqueeSpeed: spd })}
                className={`rounded-full border px-3 py-1 text-xs font-semibold capitalize cursor-pointer ${
                  draft.marqueeSpeed === spd
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)]"
                }`}
              >
                {spd}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {blockType === "INSTAGRAM" ? (
        <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-xs text-[var(--color-ink-secondary)]">
          <p>
            Connect your Instagram Business account in <strong>Settings</strong> to populate this
            grid automatically with mirrored thumbnails.
          </p>
          <div className="flex items-center gap-2 pt-1">
            {([3, 2] as const).map((cols) => (
              <button
                key={cols}
                type="button"
                onClick={() => onPatch({ igColumns: cols })}
                className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                  draft.igColumns === cols
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)]"
                }`}
              >
                {cols}-column grid
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

interface V1BlockComposerProps {
  blockType: BlockType;
  tabId: string | null;
  folders: StudioBlock[];
  targetFolderId: string;
  onTargetFolderChange: (folderId: string) => void;
  uploadConfig?: StudioUploadConfig;
  isCreating: boolean;
  onSubmit: (payload: {
    tabId?: string | null;
    parentFolderId?: string | null;
    type: BlockType;
    layout: string;
    title: string;
    url?: string | null;
    fileUploadId?: string | null;
    data: unknown;
    gateConfig?: BlockGateInput | null;
    publishAt?: string | null;
    unpublishAt?: string | null;
  }) => Promise<void>;
  onUploadPrivateFile?: (
    file: File
  ) => Promise<{ uploadId: string; filename: string; size: number; mime: string }>;
}

export function V1BlockComposer({
  blockType,
  tabId,
  folders,
  targetFolderId,
  onTargetFolderChange,
  uploadConfig,
  isCreating,
  onSubmit,
  onUploadPrivateFile,
}: V1BlockComposerProps) {
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState<V1BlockDraft>(() => buildInitialV1Draft());
  const [scheduleGate, setScheduleGate] = useState<ScheduleGateDraft>(() =>
    createInitialScheduleGateDraft()
  );
  const [fileUploading, setFileUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePrivateFilePick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadPrivateFile) return;
    setFileUploading(true);
    setError(null);
    try {
      const result = await onUploadPrivateFile(file);
      setDraft((prev) => ({ ...prev, uploadedFile: result }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload file.");
    } finally {
      setFileUploading(false);
    }
  }

  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const serialized = serializeV1Draft(blockType, draft);
    if (!serialized.ok) {
      setError(serialized.error);
      return;
    }

    const canGate = blockType === "FILE_DOWNLOAD";
    const resolvedTiming = resolveScheduleAndGateSubmission(scheduleGate, {
      canGate,
      isEditMode: false,
    });
    if (!resolvedTiming.ok) {
      setError(resolvedTiming.error);
      return;
    }

    try {
      await onSubmit({
        tabId,
        parentFolderId: targetFolderId || null,
        type: blockType,
        layout: serialized.layout,
        title: title.trim() || serialized.defaultTitle,
        fileUploadId: serialized.fileUploadId,
        data: serialized.data,
        publishAt: resolvedTiming.publishAt,
        unpublishAt: resolvedTiming.unpublishAt,
        gateConfig: resolvedTiming.gateConfig,
      });

      setTitle("");
      setDraft(buildInitialV1Draft());
      setScheduleGate(createInitialScheduleGateDraft());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add block.");
    }
  }

  return (
    <form onSubmit={handleFormSubmit} className="mt-4 space-y-3">
      <Input
        placeholder="Block heading (optional)"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={160}
      />

      <V1BlockFields
        blockType={blockType}
        draft={draft}
        uploadConfig={uploadConfig}
        fileUploading={fileUploading}
        onPatch={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
        onPrivateFilePick={(e) => void handlePrivateFilePick(e)}
      />

      {folders.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
          <span className="font-medium text-[var(--color-ink-secondary)]">Place inside:</span>
          <select
            aria-label="Target folder"
            value={targetFolderId}
            onChange={(e) => onTargetFolderChange(e.target.value)}
            className="h-9 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs"
          >
            <option value="">Top of page</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                Folder: {folder.title || "Collection"}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <ScheduleAndGateControls
        draft={scheduleGate}
        canGate={blockType === "FILE_DOWNLOAD"}
        onChange={(patch) => setScheduleGate((prev) => ({ ...prev, ...patch }))}
      />

      {error ? <p className="text-xs text-[var(--color-danger)]">{error}</p> : null}

      <Button type="submit" size="sm" disabled={isCreating || fileUploading}>
        <Plus className="h-4 w-4" />
        {isCreating ? "Adding..." : `Add ${blockType.toLowerCase().replace("_", " ")}`}
      </Button>
    </form>
  );
}
