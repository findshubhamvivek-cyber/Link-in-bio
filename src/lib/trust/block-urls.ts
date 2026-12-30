import type {
  AnnounceBlockData,
  BlockType,
  CalendarBlockData,
  CountdownBlockData,
  FaqBlockData,
  FileDownloadBlockData,
  FormBlockData,
  InstagramBlockData,
  LinkBlockData,
  MarqueeBlockData,
  MediaBlockData,
  QuoteBlockData,
  ResumeBlockData,
  SocialsBlockData,
  TestimonialsBlockData,
  TextBlockData,
  TimelineBlockData,
  VcardConfig,
} from "@/lib/schemas/bio";

export function isHttpUrl(value: string | null | undefined): value is string {
  return Boolean(value && (value.startsWith("http://") || value.startsWith("https://")));
}

/**
 * Extracts every outbound http(s) URL carried by a block (including SOCIALS items,
 * CTA URLs, media URLs, calendar event URLs, and Instagram items) for Web Risk & content-rule scanning.
 */
export function extractBlockOutboundUrls(
  type: BlockType,
  url: string | null | undefined,
  data: unknown
): string[] {
  const urls: string[] = [];
  if (isHttpUrl(url)) {
    urls.push(url);
  }
  if (!data || typeof data !== "object") {
    return urls;
  }

  if (type === "SOCIALS") {
    const items = (data as SocialsBlockData).items ?? [];
    for (const item of items) {
      if (isHttpUrl(item.url)) urls.push(item.url);
    }
  } else if (type === "MEDIA") {
    const media = data as MediaBlockData;
    if (isHttpUrl(media.sourceUrl)) urls.push(media.sourceUrl);
    if (isHttpUrl(media.embedUrl)) urls.push(media.embedUrl);
  } else if (type === "ANNOUNCE") {
    const announce = data as AnnounceBlockData;
    if (isHttpUrl(announce.ctaUrl)) urls.push(announce.ctaUrl);
  } else if (type === "COUNTDOWN") {
    const countdown = data as CountdownBlockData;
    if (isHttpUrl(countdown.ctaUrl)) urls.push(countdown.ctaUrl);
  } else if (type === "CALENDAR") {
    const calendar = data as CalendarBlockData;
    for (const item of calendar.items ?? []) {
      if (isHttpUrl(item.url)) urls.push(item.url);
    }
  } else if (type === "INSTAGRAM") {
    const ig = data as InstagramBlockData;
    for (const item of ig.items ?? []) {
      if (isHttpUrl(item.permalink)) urls.push(item.permalink);
      if (isHttpUrl(item.extractedUrl)) urls.push(item.extractedUrl);
    }
  }

  return Array.from(new Set(urls));
}

/**
 * Extracts visible text strings from a block for Trust & Safety content-rule checks.
 */
export function extractBlockTexts(
  type: BlockType,
  title: string | null | undefined,
  data: unknown
): string[] {
  const texts: string[] = [];
  if (title && title.trim()) texts.push(title);
  if (!data || typeof data !== "object") return texts;

  if (type === "LINK") {
    const d = data as LinkBlockData;
    if (d.subtitle) texts.push(d.subtitle);
    if (d.badge) texts.push(d.badge);
  } else if (type === "TEXT") {
    const d = data as TextBlockData;
    if (d.body) texts.push(d.body);
  } else if (type === "FORM") {
    const d = data as FormBlockData;
    if (d.description) texts.push(d.description);
    if (d.submitLabel) texts.push(d.submitLabel);
    if (d.consentText) texts.push(d.consentText);
    if (d.successMessage) texts.push(d.successMessage);
    for (const f of d.fields ?? []) {
      if (f.label) texts.push(f.label);
      if (f.placeholder) texts.push(f.placeholder);
      for (const opt of f.options ?? []) {
        if (opt) texts.push(opt);
      }
    }
  } else if (type === "FILE_DOWNLOAD") {
    const d = data as FileDownloadBlockData;
    if (d.description) texts.push(d.description);
    if (d.buttonLabel) texts.push(d.buttonLabel);
    if (d.fileName) texts.push(d.fileName);
  } else if (type === "ANNOUNCE") {
    const d = data as AnnounceBlockData;
    if (d.body) texts.push(d.body);
    if (d.ctaLabel) texts.push(d.ctaLabel);
  } else if (type === "COUNTDOWN") {
    const d = data as CountdownBlockData;
    if (d.subtitle) texts.push(d.subtitle);
    if (d.ctaLabel) texts.push(d.ctaLabel);
  } else if (type === "FAQ") {
    for (const item of (data as FaqBlockData).items ?? []) {
      texts.push(item.question, item.answer);
    }
  } else if (type === "TESTIMONIALS") {
    for (const item of (data as TestimonialsBlockData).items ?? []) {
      texts.push(item.quote, item.author);
    }
  } else if (type === "TIMELINE") {
    for (const item of (data as TimelineBlockData).items ?? []) {
      texts.push(item.title, item.description ?? "");
    }
  } else if (type === "RESUME") {
    for (const item of (data as ResumeBlockData).items ?? []) {
      texts.push(item.role, item.organization, item.summary ?? "");
    }
  } else if (type === "CALENDAR") {
    for (const item of (data as CalendarBlockData).items ?? []) {
      texts.push(item.title, item.location ?? "");
    }
  } else if (type === "QUOTE") {
    const d = data as QuoteBlockData;
    if (d.text) texts.push(d.text);
  } else if (type === "MARQUEE") {
    for (const item of (data as MarqueeBlockData).items ?? []) {
      texts.push(item);
    }
  } else if (type === "INSTAGRAM") {
    for (const item of (data as InstagramBlockData).items ?? []) {
      if (item.caption) texts.push(item.caption);
    }
  }

  return texts.filter((t) => t.trim().length > 0);
}

export function extractVcardTexts(vcard: Partial<VcardConfig> | null | undefined): string[] {
  if (!vcard) return [];
  return [
    vcard.fullName,
    vcard.organization,
    vcard.jobTitle,
    vcard.location,
    vcard.note,
  ].filter((t): t is string => Boolean(t && t.trim().length > 0));
}
