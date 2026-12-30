import { z } from "zod";
import type { FormBlockData } from "@/lib/schemas/bio";

const FORMULA_TRIGGER_REGEX = /^[\s]*[=+\-@\t\r]/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Escapes a CSV cell per RFC 4180 while neutralizing spreadsheet formula injection
 * (cells beginning with =, +, -, @, tab, or CR are prefixed with a single quote).
 */
export function escapeFormulaSafeCsvCell(
  value: string | number | boolean | null | undefined
): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = FORMULA_TRIGGER_REGEX.test(raw) ? `'${raw}` : raw;
  if (
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r")
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildFormSubmissionsCsv(
  fieldDefs: FormBlockData["fields"],
  rows: Array<{
    id: string;
    email: string | null;
    sourceType: string;
    answers: Record<string, string>;
    createdAt: Date | string;
  }>
): string {
  const knownIds = new Set(fieldDefs.map((f) => f.id));
  const historicalExtraIds: string[] = [];
  const seenExtras = new Set<string>();

  for (const row of rows) {
    if (!row.answers || typeof row.answers !== "object") continue;
    for (const key of Object.keys(row.answers)) {
      if (!knownIds.has(key) && !seenExtras.has(key) && key !== "email") {
        seenExtras.add(key);
        historicalExtraIds.push(key);
      }
    }
  }

  const allColumns: Array<{ id: string; label: string }> = [
    ...fieldDefs.map((f) => ({ id: f.id, label: f.label })),
    ...historicalExtraIds.map((id) => ({ id, label: id })),
  ];

  const headers = [
    "submission_id",
    "submitted_at",
    "source",
    "email",
    ...allColumns.map((col) => col.label),
  ];

  const lines: string[] = [headers.map((h) => escapeFormulaSafeCsvCell(h)).join(",")];

  for (const row of rows) {
    const createdIso =
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt);
    const cells = [
      row.id,
      createdIso,
      row.sourceType,
      row.email ?? "",
      ...allColumns.map((col) => row.answers?.[col.id] ?? ""),
    ];
    lines.push(cells.map((c) => escapeFormulaSafeCsvCell(c)).join(","));
  }

  return lines.join("\n");
}

const rawAnswersRecordSchema = z.record(z.string().max(64), z.union([z.string(), z.boolean(), z.number()]));

export interface ValidatedFormSubmission {
  email: string | null;
  answers: Record<string, string>;
}

/**
 * Validates public form submission answers against the block's dynamic FormBlockData.fields schema.
 */
export function validateFormSubmissionAgainstSchema(
  formConfig: FormBlockData,
  rawAnswers: unknown
): { ok: true; data: ValidatedFormSubmission } | { ok: false; message: string } {
  const parsedMap = rawAnswersRecordSchema.safeParse(rawAnswers);
  if (!parsedMap.success) {
    return { ok: false, message: "Invalid form response format." };
  }

  const sanitized: Record<string, string> = {};
  let detectedEmail: string | null = null;

  for (const field of formConfig.fields) {
    const rawVal = parsedMap.data[field.id];
    const stringVal =
      typeof rawVal === "boolean"
        ? rawVal
          ? "yes"
          : ""
        : rawVal === undefined
          ? ""
          : String(rawVal).trim();

    if (field.type === "checkbox") {
      const checked = rawVal === true || stringVal.toLowerCase() === "yes" || stringVal === "true" || stringVal === "on";
      if (field.required && !checked) {
        return { ok: false, message: `${field.label} is required.` };
      }
      sanitized[field.id] = checked ? "yes" : "no";
      continue;
    }

    if (field.required && stringVal.length === 0) {
      return { ok: false, message: `${field.label} is required.` };
    }

    if (stringVal.length > 1000) {
      return { ok: false, message: `${field.label} is too long (max 1000 characters).` };
    }

    if (field.type === "email" && stringVal.length > 0) {
      if (!EMAIL_REGEX.test(stringVal) || stringVal.length > 160) {
        return { ok: false, message: `Please enter a valid email for ${field.label}.` };
      }
      if (!detectedEmail) {
        detectedEmail = stringVal.toLowerCase();
      }
    }

    if (
      field.type === "select" &&
      stringVal.length > 0 &&
      field.options &&
      field.options.length > 0 &&
      !field.options.includes(stringVal)
    ) {
      return { ok: false, message: `Invalid selection for ${field.label}.` };
    }

    if (stringVal.length > 0) {
      sanitized[field.id] = stringVal;
    }
  }

  return {
    ok: true,
    data: {
      email: detectedEmail,
      answers: sanitized,
    },
  };
}
