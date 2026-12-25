"use client";

import { FileUp, Plus, Trash2 } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Input, TextArea } from "@/components/ui/primitives";
import type { BlockType, FormFieldDefinition } from "@/lib/schemas/bio";
import type { StudioUploadConfig } from "./types";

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

interface V1BlockComposerProps {
  blockType: BlockType;
  tabId: string | null;
  uploadConfig?: StudioUploadConfig;
  isCreating: boolean;
  onSubmit: (payload: {
    tabId?: string | null;
    type: BlockType;
    layout: string;
    title: string;
    url?: string | null;
    fileUploadId?: string | null;
    data: unknown;
  }) => Promise<void>;
  onUploadPrivateFile?: (
    file: File
  ) => Promise<{ uploadId: string; filename: string; size: number; mime: string }>;
}

export function V1BlockComposer({
  blockType,
  tabId,
  uploadConfig,
  isCreating,
  onSubmit,
  onUploadPrivateFile,
}: V1BlockComposerProps) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  // FORM state
  const [formDesc, setFormDesc] = useState("");
  const [formSubmitLabel, setFormSubmitLabel] = useState("Join list");
  const [formSuccess, setFormSuccess] = useState("Thanks! You're on the list.");
  const [formConsent, setFormConsent] = useState("");
  const [formNotify, setFormNotify] = useState(true);
  const [formFields, setFormFields] = useState<FormFieldDefinition[]>([
    { id: "email", label: "Email address", type: "email", required: true, placeholder: "you@domain.com" },
    { id: "name", label: "Name", type: "text", required: false, placeholder: "Your name" },
  ]);

  // COUNTDOWN state
  const [countdownLocal, setCountdownLocal] = useState("2027-01-15T18:00");
  const [countdownSubtitle, setCountdownSubtitle] = useState("");
  const [countdownExpired, setCountdownExpired] = useState("Live now");
  const [countdownCtaLabel, setCountdownCtaLabel] = useState("");
  const [countdownCtaUrl, setCountdownCtaUrl] = useState("");

  // FILE_DOWNLOAD state
  const [fileDesc, setFileDesc] = useState("");
  const [fileBtnLabel, setFileBtnLabel] = useState("Download PDF");
  const [uploadedFile, setUploadedFile] = useState<{
    uploadId: string;
    filename: string;
    size: number;
    mime: string;
  } | null>(null);
  const [fileUploading, setFileUploading] = useState(false);

  // ANNOUNCE state
  const [announceStyle, setAnnounceStyle] = useState<"banner" | "card" | "popup">("card");
  const [announceBadge, setAnnounceBadge] = useState("New");
  const [announceBody, setAnnounceBody] = useState("");
  const [announceCtaLabel, setAnnounceCtaLabel] = useState("");
  const [announceCtaUrl, setAnnounceCtaUrl] = useState("");

  // FAQ state
  const [faqItems, setFaqItems] = useState([{ question: "", answer: "" }]);

  // TESTIMONIALS state
  const [testimonials, setTestimonials] = useState([
    { quote: "", author: "", role: "", rating: 5 },
  ]);

  // TIMELINE state
  const [timelineItems, setTimelineItems] = useState([
    { dateLabel: "", title: "", description: "" },
  ]);

  // RESUME state
  const [resumeItems, setResumeItems] = useState([
    { role: "", organization: "", period: "", summary: "" },
  ]);

  // CALENDAR state
  const [calendarItems, setCalendarItems] = useState([
    { dateLabel: "", title: "", location: "", url: "" },
  ]);

  // QUOTE state
  const [quoteText, setQuoteText] = useState("");
  const [quoteAuthor, setQuoteAuthor] = useState("");
  const [quoteSource, setQuoteSource] = useState("");

  // MARQUEE state
  const [marqueeLines, setMarqueeLines] = useState("New release out now\nBookings open\nWorldwide shipping");
  const [marqueeSpeed, setMarqueeSpeed] = useState<"slow" | "normal" | "fast">("normal");

  // INSTAGRAM state
  const [igColumns, setIgColumns] = useState<2 | 3>(3);

  async function handlePrivateFilePick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadPrivateFile) return;
    setFileUploading(true);
    setError(null);
    try {
      const result = await onUploadPrivateFile(file);
      setUploadedFile(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload file.");
    } finally {
      setFileUploading(false);
    }
  }

  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    try {
      if (blockType === "FORM") {
        await onSubmit({
          tabId,
          type: "FORM",
          layout: "card",
          title: title.trim() || "Stay in touch",
          data: {
            v: 1,
            description: formDesc.trim() || undefined,
            submitLabel: formSubmitLabel.trim() || "Submit",
            successMessage: formSuccess.trim() || "Thanks! Recorded.",
            consentText: formConsent.trim() || undefined,
            notifyCreatorEmail: formNotify,
            fields: formFields,
          },
        });
      } else if (blockType === "COUNTDOWN") {
        const parsedDate = new Date(countdownLocal);
        if (Number.isNaN(parsedDate.getTime())) {
          setError("Enter a valid target date and time.");
          return;
        }
        await onSubmit({
          tabId,
          type: "COUNTDOWN",
          layout: "card",
          title: title.trim() || "Upcoming launch",
          data: {
            v: 1,
            targetIso: parsedDate.toISOString(),
            subtitle: countdownSubtitle.trim() || undefined,
            expiredLabel: countdownExpired.trim() || "Live now",
            ctaLabel: countdownCtaLabel.trim() || undefined,
            ctaUrl: countdownCtaUrl.trim() || undefined,
          },
        });
      } else if (blockType === "FILE_DOWNLOAD") {
        await onSubmit({
          tabId,
          type: "FILE_DOWNLOAD",
          layout: "card",
          title: title.trim() || fileBtnLabel.trim() || "Download file",
          fileUploadId: uploadedFile?.uploadId ?? null,
          data: {
            v: 1,
            description: fileDesc.trim() || undefined,
            buttonLabel: fileBtnLabel.trim() || "Download file",
            fileName: uploadedFile?.filename,
            fileSizeBytes: uploadedFile?.size,
            fileMime: uploadedFile?.mime,
          },
        });
      } else if (blockType === "ANNOUNCE") {
        await onSubmit({
          tabId,
          type: "ANNOUNCE",
          layout: `announce_${announceStyle}`,
          title: title.trim(),
          data: {
            v: 1,
            style: announceStyle,
            badge: announceBadge.trim() || undefined,
            body: announceBody.trim(),
            ctaLabel: announceCtaLabel.trim() || undefined,
            ctaUrl: announceCtaUrl.trim() || undefined,
            dismissible: true,
          },
        });
      } else if (blockType === "FAQ") {
        const valid = faqItems
          .map((i) => ({ question: i.question.trim(), answer: i.answer.trim() }))
          .filter((i) => i.question && i.answer);
        if (valid.length === 0) {
          setError("Add at least one question and answer.");
          return;
        }
        await onSubmit({
          tabId,
          type: "FAQ",
          layout: "accordion",
          title: title.trim() || "Frequently asked questions",
          data: { v: 1, items: valid },
        });
      } else if (blockType === "TESTIMONIALS") {
        const valid = testimonials
          .map((i) => ({
            quote: i.quote.trim(),
            author: i.author.trim(),
            role: i.role.trim() || undefined,
            rating: i.rating,
          }))
          .filter((i) => i.quote && i.author);
        if (valid.length === 0) {
          setError("Add at least one testimonial quote and author.");
          return;
        }
        await onSubmit({
          tabId,
          type: "TESTIMONIALS",
          layout: "cards",
          title: title.trim() || "Kind words",
          data: { v: 1, items: valid },
        });
      } else if (blockType === "TIMELINE") {
        const valid = timelineItems
          .map((i) => ({
            dateLabel: i.dateLabel.trim(),
            title: i.title.trim(),
            description: i.description.trim() || undefined,
          }))
          .filter((i) => i.dateLabel && i.title);
        if (valid.length === 0) {
          setError("Add at least one milestone date and title.");
          return;
        }
        await onSubmit({
          tabId,
          type: "TIMELINE",
          layout: "vertical",
          title: title.trim() || "Milestones",
          data: { v: 1, items: valid },
        });
      } else if (blockType === "RESUME") {
        const valid = resumeItems
          .map((i) => ({
            role: i.role.trim(),
            organization: i.organization.trim(),
            period: i.period.trim(),
            summary: i.summary.trim() || undefined,
          }))
          .filter((i) => i.role && i.organization && i.period);
        if (valid.length === 0) {
          setError("Add at least one role, organization, and period.");
          return;
        }
        await onSubmit({
          tabId,
          type: "RESUME",
          layout: "list",
          title: title.trim() || "Experience",
          data: { v: 1, items: valid },
        });
      } else if (blockType === "CALENDAR") {
        const valid = calendarItems
          .map((i) => ({
            dateLabel: i.dateLabel.trim(),
            title: i.title.trim(),
            location: i.location.trim() || undefined,
            url: i.url.trim() || undefined,
          }))
          .filter((i) => i.dateLabel && i.title);
        if (valid.length === 0) {
          setError("Add at least one event date and title.");
          return;
        }
        await onSubmit({
          tabId,
          type: "CALENDAR",
          layout: "list",
          title: title.trim() || "Upcoming dates",
          data: { v: 1, items: valid },
        });
      } else if (blockType === "QUOTE") {
        await onSubmit({
          tabId,
          type: "QUOTE",
          layout: "card",
          title: title.trim(),
          data: {
            v: 1,
            text: quoteText.trim(),
            author: quoteAuthor.trim() || undefined,
            source: quoteSource.trim() || undefined,
          },
        });
      } else if (blockType === "MARQUEE") {
        const items = marqueeLines
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        if (items.length === 0) {
          setError("Add at least one ticker line.");
          return;
        }
        await onSubmit({
          tabId,
          type: "MARQUEE",
          layout: "strip",
          title: title.trim() || "Highlights",
          data: { v: 1, items, speed: marqueeSpeed },
        });
      } else if (blockType === "INSTAGRAM") {
        await onSubmit({
          tabId,
          type: "INSTAGRAM",
          layout: igColumns === 2 ? "grid_2" : "grid_3",
          title: title.trim() || "Instagram",
          data: { v: 1, columns: igColumns, items: [] },
        });
      }

      setTitle("");
      setAnnounceBody("");
      setQuoteText("");
      setUploadedFile(null);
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

      {blockType === "FORM" ? (
        <div className="space-y-3">
          <Input
            placeholder="Short description shown above the fields"
            value={formDesc}
            onChange={(e) => setFormDesc(e.target.value)}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="Submit button label"
              value={formSubmitLabel}
              onChange={(e) => setFormSubmitLabel(e.target.value)}
              required
            />
            <Input
              placeholder="Success message"
              value={formSuccess}
              onChange={(e) => setFormSuccess(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Fields ({formFields.length}/8)</span>
              {formFields.length < 8 ? (
                <button
                  type="button"
                  onClick={() =>
                    setFormFields((prev) => [
                      ...prev,
                      {
                        id: `field_${prev.length + 1}`,
                        label: `Field ${prev.length + 1}`,
                        type: "text",
                        required: false,
                      },
                    ])
                  }
                  className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
                >
                  + Add field
                </button>
              ) : null}
            </div>
            {formFields.map((field, idx) => (
              <div key={field.id} className="grid gap-2 sm:grid-cols-12 items-center">
                <Input
                  className="sm:col-span-5"
                  value={field.label}
                  onChange={(e) =>
                    setFormFields((prev) =>
                      prev.map((f, i) => (i === idx ? { ...f, label: e.target.value } : f))
                    )
                  }
                  placeholder="Field label"
                  required
                />
                <select
                  value={field.type}
                  onChange={(e) =>
                    setFormFields((prev) =>
                      prev.map((f, i) =>
                        i === idx
                          ? { ...f, type: e.target.value as FormFieldDefinition["type"] }
                          : f
                      )
                    )
                  }
                  className="sm:col-span-4 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 py-2 text-xs"
                >
                  <option value="email">Email</option>
                  <option value="text">Short text</option>
                  <option value="textarea">Long note</option>
                  <option value="checkbox">Checkbox</option>
                </select>
                <label className="sm:col-span-2 inline-flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={field.required}
                    onChange={(e) =>
                      setFormFields((prev) =>
                        prev.map((f, i) =>
                          i === idx ? { ...f, required: e.target.checked } : f
                        )
                      )
                    }
                  />
                  Req
                </label>
                {formFields.length > 1 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setFormFields((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="sm:col-span-1 text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          <Input
            placeholder="Optional privacy / consent note"
            value={formConsent}
            onChange={(e) => setFormConsent(e.target.value)}
          />
          <label className="inline-flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={formNotify}
              onChange={(e) => setFormNotify(e.target.checked)}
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
                value={countdownLocal}
                onChange={(e) => setCountdownLocal(e.target.value)}
                required
              />
            </label>
            <label className="space-y-1 text-xs font-medium">
              <span>Expired label</span>
              <Input
                value={countdownExpired}
                onChange={(e) => setCountdownExpired(e.target.value)}
                required
              />
            </label>
          </div>
          <Input
            placeholder="Subtitle (optional)"
            value={countdownSubtitle}
            onChange={(e) => setCountdownSubtitle(e.target.value)}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="CTA button label (optional)"
              value={countdownCtaLabel}
              onChange={(e) => setCountdownCtaLabel(e.target.value)}
            />
            <Input
              type="url"
              placeholder="CTA https:// URL (optional)"
              value={countdownCtaUrl}
              onChange={(e) => setCountdownCtaUrl(e.target.value)}
            />
          </div>
        </div>
      ) : null}

      {blockType === "FILE_DOWNLOAD" ? (
        <div className="space-y-2.5">
          <Input
            placeholder="Button label (e.g. Download Press Kit)"
            value={fileBtnLabel}
            onChange={(e) => setFileBtnLabel(e.target.value)}
            required
          />
          <Input
            placeholder="Description (optional)"
            value={fileDesc}
            onChange={(e) => setFileDesc(e.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
            <span className="text-xs text-[var(--color-ink-secondary)]">
              {uploadedFile
                ? `Uploaded: ${uploadedFile.filename}`
                : uploadConfig?.fileConfigured
                  ? "Attach a private PDF, ZIP, MP3, DOCX, EPUB, CSV, or image"
                  : "Configure Cloudflare R2 credentials in .env to attach private files"}
            </span>
            {uploadConfig?.fileConfigured && onUploadPrivateFile ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--color-surface-hover)]">
                <FileUp className="h-3.5 w-3.5 text-[var(--color-brand)]" />
                <span>{fileUploading ? "Uploading..." : "Choose file"}</span>
                <input
                  type="file"
                  className="sr-only"
                  accept={uploadConfig.allowedFileTypes.map((t) => `.${t.ext}`).join(",")}
                  disabled={fileUploading}
                  onChange={(e) => void handlePrivateFilePick(e)}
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
                onClick={() => setAnnounceStyle(st)}
                className={`rounded-[var(--radius-md)] border px-3 py-1.5 text-xs font-semibold capitalize cursor-pointer ${
                  announceStyle === st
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
            value={announceBadge}
            onChange={(e) => setAnnounceBadge(e.target.value)}
            maxLength={32}
          />
          <TextArea
            rows={2}
            placeholder="Announcement message"
            value={announceBody}
            onChange={(e) => setAnnounceBody(e.target.value)}
            required
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="CTA label (optional)"
              value={announceCtaLabel}
              onChange={(e) => setAnnounceCtaLabel(e.target.value)}
            />
            <Input
              type="url"
              placeholder="CTA https:// URL (optional)"
              value={announceCtaUrl}
              onChange={(e) => setAnnounceCtaUrl(e.target.value)}
            />
          </div>
        </div>
      ) : null}

      {blockType === "FAQ" ? (
        <div className="space-y-2">
          {faqItems.map((item, idx) => (
            <div key={idx} className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5">
              <Input
                placeholder="Question"
                value={item.question}
                onChange={(e) =>
                  setFaqItems((prev) =>
                    prev.map((q, i) => (i === idx ? { ...q, question: e.target.value } : q))
                  )
                }
                required
              />
              <TextArea
                rows={2}
                placeholder="Answer"
                value={item.answer}
                onChange={(e) =>
                  setFaqItems((prev) =>
                    prev.map((q, i) => (i === idx ? { ...q, answer: e.target.value } : q))
                  )
                }
                required
              />
            </div>
          ))}
          {faqItems.length < 10 ? (
            <button
              type="button"
              onClick={() => setFaqItems((prev) => [...prev, { question: "", answer: "" }])}
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add question
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "TESTIMONIALS" ? (
        <div className="space-y-2">
          {testimonials.map((item, idx) => (
            <div key={idx} className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5">
              <TextArea
                rows={2}
                placeholder="Client quote"
                value={item.quote}
                onChange={(e) =>
                  setTestimonials((prev) =>
                    prev.map((t, i) => (i === idx ? { ...t, quote: e.target.value } : t))
                  )
                }
                required
              />
              <div className="grid gap-2 sm:grid-cols-2">
                <Input
                  placeholder="Author name"
                  value={item.author}
                  onChange={(e) =>
                    setTestimonials((prev) =>
                      prev.map((t, i) => (i === idx ? { ...t, author: e.target.value } : t))
                    )
                  }
                  required
                />
                <Input
                  placeholder="Role or company (optional)"
                  value={item.role}
                  onChange={(e) =>
                    setTestimonials((prev) =>
                      prev.map((t, i) => (i === idx ? { ...t, role: e.target.value } : t))
                    )
                  }
                />
              </div>
            </div>
          ))}
          {testimonials.length < 8 ? (
            <button
              type="button"
              onClick={() =>
                setTestimonials((prev) => [
                  ...prev,
                  { quote: "", author: "", role: "", rating: 5 },
                ])
              }
              className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
            >
              + Add testimonial
            </button>
          ) : null}
        </div>
      ) : null}

      {blockType === "TIMELINE" ? (
        <div className="space-y-2">
          {timelineItems.map((item, idx) => (
            <div key={idx} className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5 sm:grid-cols-2">
              <Input
                placeholder="Date label (e.g. 2026)"
                value={item.dateLabel}
                onChange={(e) =>
                  setTimelineItems((prev) =>
                    prev.map((t, i) => (i === idx ? { ...t, dateLabel: e.target.value } : t))
                  )
                }
                required
              />
              <Input
                placeholder="Milestone title"
                value={item.title}
                onChange={(e) =>
                  setTimelineItems((prev) =>
                    prev.map((t, i) => (i === idx ? { ...t, title: e.target.value } : t))
                  )
                }
                required
              />
              <Input
                className="sm:col-span-2"
                placeholder="Details (optional)"
                value={item.description}
                onChange={(e) =>
                  setTimelineItems((prev) =>
                    prev.map((t, i) =>
                      i === idx ? { ...t, description: e.target.value } : t
                    )
                  )
                }
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setTimelineItems((prev) => [...prev, { dateLabel: "", title: "", description: "" }])
            }
            className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
          >
            + Add milestone
          </button>
        </div>
      ) : null}

      {blockType === "RESUME" ? (
        <div className="space-y-2">
          {resumeItems.map((item, idx) => (
            <div key={idx} className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5 sm:grid-cols-3">
              <Input
                placeholder="Role"
                value={item.role}
                onChange={(e) =>
                  setResumeItems((prev) =>
                    prev.map((r, i) => (i === idx ? { ...r, role: e.target.value } : r))
                  )
                }
                required
              />
              <Input
                placeholder="Organization"
                value={item.organization}
                onChange={(e) =>
                  setResumeItems((prev) =>
                    prev.map((r, i) =>
                      i === idx ? { ...r, organization: e.target.value } : r
                    )
                  )
                }
                required
              />
              <Input
                placeholder="Period (e.g. 2024–Present)"
                value={item.period}
                onChange={(e) =>
                  setResumeItems((prev) =>
                    prev.map((r, i) => (i === idx ? { ...r, period: e.target.value } : r))
                  )
                }
                required
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setResumeItems((prev) => [
                ...prev,
                { role: "", organization: "", period: "", summary: "" },
              ])
            }
            className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
          >
            + Add experience
          </button>
        </div>
      ) : null}

      {blockType === "CALENDAR" ? (
        <div className="space-y-2">
          {calendarItems.map((item, idx) => (
            <div key={idx} className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-2.5 sm:grid-cols-2">
              <Input
                placeholder="Date (e.g. Jan 24 · 7 PM)"
                value={item.dateLabel}
                onChange={(e) =>
                  setCalendarItems((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, dateLabel: e.target.value } : c))
                  )
                }
                required
              />
              <Input
                placeholder="Event title"
                value={item.title}
                onChange={(e) =>
                  setCalendarItems((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, title: e.target.value } : c))
                  )
                }
                required
              />
              <Input
                placeholder="Venue / City (optional)"
                value={item.location}
                onChange={(e) =>
                  setCalendarItems((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, location: e.target.value } : c))
                  )
                }
              />
              <Input
                type="url"
                placeholder="RSVP / Ticket URL (optional)"
                value={item.url}
                onChange={(e) =>
                  setCalendarItems((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, url: e.target.value } : c))
                  )
                }
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setCalendarItems((prev) => [
                ...prev,
                { dateLabel: "", title: "", location: "", url: "" },
              ])
            }
            className="text-xs font-semibold text-[var(--color-brand)] hover:underline cursor-pointer"
          >
            + Add event
          </button>
        </div>
      ) : null}

      {blockType === "QUOTE" ? (
        <div className="space-y-2">
          <TextArea
            rows={2}
            placeholder="Quote text"
            value={quoteText}
            onChange={(e) => setQuoteText(e.target.value)}
            required
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="Author (optional)"
              value={quoteAuthor}
              onChange={(e) => setQuoteAuthor(e.target.value)}
            />
            <Input
              placeholder="Source / publication (optional)"
              value={quoteSource}
              onChange={(e) => setQuoteSource(e.target.value)}
            />
          </div>
        </div>
      ) : null}

      {blockType === "MARQUEE" ? (
        <div className="space-y-2">
          <TextArea
            rows={3}
            placeholder="One ticker phrase per line"
            value={marqueeLines}
            onChange={(e) => setMarqueeLines(e.target.value)}
            required
          />
          <div className="flex items-center gap-2">
            {(["slow", "normal", "fast"] as const).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => setMarqueeSpeed(spd)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold capitalize cursor-pointer ${
                  marqueeSpeed === spd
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
                onClick={() => setIgColumns(cols)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                  igColumns === cols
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

      {error ? <p className="text-xs text-[var(--color-danger)]">{error}</p> : null}

      <Button type="submit" size="sm" disabled={isCreating || fileUploading}>
        <Plus className="h-4 w-4" />
        {isCreating ? "Adding..." : `Add ${blockType.toLowerCase().replace("_", " ")}`}
      </Button>
    </form>
  );
}
