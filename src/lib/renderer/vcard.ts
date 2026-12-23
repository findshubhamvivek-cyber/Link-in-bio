import type { VcardConfig } from "@/lib/schemas/bio";

function escapeVcardValue(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\r\n", "\\n")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,");
}

function splitNameParts(fullName: string): { family: string; given: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { family: "", given: "" };
  if (parts.length === 1) return { family: "", given: parts[0] };
  return {
    given: parts.slice(0, -1).join(" "),
    family: parts[parts.length - 1],
  };
}

/**
 * Generates an RFC 6350 / vCard 3.0 compatible contact file (.vcf) with CRLF line endings.
 */
export function buildVcardContent(input: {
  slug: string;
  displayName: string;
  bio?: string;
  profileUrl: string;
  config: VcardConfig;
}): string {
  const fn = (input.config.fullName?.trim() || input.displayName).trim();
  const { family, given } = splitNameParts(fn);
  const lines: string[] = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${escapeVcardValue(fn)}`,
    `N:${escapeVcardValue(family)};${escapeVcardValue(given)};;;`,
  ];

  if (input.config.organization?.trim()) {
    lines.push(`ORG:${escapeVcardValue(input.config.organization.trim())}`);
  }
  if (input.config.jobTitle?.trim()) {
    lines.push(`TITLE:${escapeVcardValue(input.config.jobTitle.trim())}`);
  }
  if (input.config.phone?.trim()) {
    lines.push(`TEL;TYPE=CELL,VOICE:${escapeVcardValue(input.config.phone.trim())}`);
  }
  if (input.config.email?.trim()) {
    lines.push(`EMAIL;TYPE=INTERNET:${escapeVcardValue(input.config.email.trim())}`);
  }
  if (input.config.location?.trim()) {
    lines.push(`ADR;TYPE=WORK:;;${escapeVcardValue(input.config.location.trim())};;;;`);
  }

  const primaryUrl = input.config.website?.trim() || input.profileUrl;
  lines.push(`URL:${escapeVcardValue(primaryUrl)}`);
  if (input.config.website?.trim() && input.config.website.trim() !== input.profileUrl) {
    lines.push(`URL;TYPE=PROFILE:${escapeVcardValue(input.profileUrl)}`);
  }

  const note = input.config.note?.trim() || input.bio?.trim();
  if (note) {
    lines.push(`NOTE:${escapeVcardValue(note)}`);
  }

  lines.push("END:VCARD");
  return `${lines.join("\r\n")}\r\n`;
}
