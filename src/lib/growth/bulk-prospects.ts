import { and, desc, eq } from "drizzle-orm";
import type Redis from "ioredis";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { prospectImportBatches, type BulkProspectRowReport } from "@/db/schema";
import { escapeFormulaSafeCsvCell } from "@/lib/forms/csv";
import { ClaimServiceError, createProspectPage } from "@/lib/growth/claim-service";
import { importProfileFromUrl, type ImportedProfileDraft } from "@/lib/growth/importer";
import { logger } from "@/lib/logger";
import { getCacheRedis } from "@/lib/redis";

const BULK_CSV_REDIS_PREFIX = "bulk_prospect_csv:";

export interface ParsedBulkProspectRow {
  rowNumber: number;
  slug: string;
  sourceUrl: string | null;
  displayName: string | null;
  bio: string | null;
  themePresetId: string | null;
  templateSlug: string | null;
}

export interface BulkProspectImportJobPayload {
  batchId: string;
  adminId: string;
  rows: ParsedBulkProspectRow[];
}

export interface BulkProspectCsvExportResult {
  available: boolean;
  filename: string;
  csv: string | null;
  expiresInSeconds?: number;
}

/**
 * RFC 4180 compliant CSV parser supporting quoted fields, escaped quotes (""),
 * UTF-8 BOM stripping, and CRLF/LF newlines.
 */
export function parseCsvRecords(rawCsv: string): string[][] {
  const input = rawCsv.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim().length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("CSV contains an unterminated quoted field.");
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) {
      records.push(row);
    }
  }

  return records;
}

export function parseBulkProspectCsv(
  rawCsv: string,
  options: { maxRows?: number } = {}
): ParsedBulkProspectRow[] {
  const maxRows = options.maxRows ?? getEnv().BULK_PROSPECT_MAX_ROWS;
  const records = parseCsvRecords(rawCsv);
  if (records.length < 2) {
    throw new Error(
      "CSV must include a header row (slug,source_url,display_name,bio) and at least one data row."
    );
  }

  const headers = records[0].map((h) => h.trim().toLowerCase());
  const slugIdx = headers.indexOf("slug");
  if (slugIdx === -1) {
    throw new Error('CSV header must contain a "slug" column.');
  }

  const sourceUrlIdx = headers.indexOf("source_url");
  const displayNameIdx = headers.indexOf("display_name");
  const bioIdx = headers.indexOf("bio");
  const themePresetIdx = headers.indexOf("theme_preset_id");
  const templateSlugIdx = headers.indexOf("template_slug");

  const dataRows = records.slice(1);
  if (dataRows.length > maxRows) {
    throw new Error(
      `CSV exceeds the maximum of ${maxRows} rows per batch (received ${dataRows.length}).`
    );
  }

  return dataRows.map((cols, idx) => {
    const cell = (colIndex: number) =>
      colIndex >= 0 && colIndex < cols.length ? cols[colIndex].trim() : "";

    const slug = cell(slugIdx);
    const sourceUrl = cell(sourceUrlIdx) || null;
    const displayName = cell(displayNameIdx) || null;
    const bio = cell(bioIdx) || null;
    const themePresetId = cell(themePresetIdx) || null;
    const templateSlug = cell(templateSlugIdx) || null;

    return {
      rowNumber: idx + 2, // 1-indexed including header row
      slug,
      sourceUrl,
      displayName,
      bio,
      themePresetId,
      templateSlug,
    };
  });
}

function buildBulkExportCsvKey(batchId: string): string {
  return `${BULK_CSV_REDIS_PREFIX}${batchId}`;
}

export async function getBulkImportExportCsv(
  batchId: string,
  options: { cacheRedis?: Redis; batchTag?: string } = {}
): Promise<BulkProspectCsvExportResult> {
  const redis = options.cacheRedis ?? getCacheRedis();
  const key = buildBulkExportCsvKey(batchId);
  const safeTag = (options.batchTag || batchId)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const filename = `prospects-${safeTag || "batch"}.csv`;

  const [csv, ttl] = await Promise.all([redis.get(key), redis.ttl(key)]);
  if (!csv) {
    return {
      available: false,
      filename,
      csv: null,
    };
  }

  return {
    available: true,
    filename,
    csv,
    expiresInSeconds: ttl > 0 ? ttl : undefined,
  };
}

/**
 * Creates a queued `prospect_import_batches` record from validated CSV rows.
 * Raw claim tokens are NEVER persisted in PostgreSQL.
 */
export async function createBulkProspectImportBatch(input: {
  adminId: string;
  csvText: string;
  batchTag: string;
  grantPlan: "STARTER" | "PRO";
  grantDays?: number;
  db?: Database;
}) {
  const env = getEnv();
  const db = input.db ?? getDb();
  const rows = parseBulkProspectCsv(input.csvText, { maxRows: env.BULK_PROSPECT_MAX_ROWS });

  const grantDays = input.grantDays ?? env.PROSPECT_DEFAULT_GRANT_DAYS;
  const cleanTag = input.batchTag.trim() || "bulk";

  const [batch] = await db
    .insert(prospectImportBatches)
    .values({
      createdByAdminId: input.adminId,
      batchTag: cleanTag,
      grantPlan: input.grantPlan,
      grantDays,
      totalRows: rows.length,
      status: "QUEUED",
      rowsReport: [],
    })
    .returning();

  return { batch, rows };
}

/**
 * Worker handler processing a bulk CSV prospect import batch sequentially.
 * Stores safe per-row outcomes in Postgres (`rows_report`) and puts one-time DM-ready
 * URLs (`preview_url`, `claim_url`, `remove_url`) exclusively in ephemeral `redis-cache`.
 */
export async function processBulkProspectImportBatch(
  payload: BulkProspectImportJobPayload,
  options: {
    db?: Database;
    cacheRedis?: Redis;
    importer?: (url: string) => Promise<ImportedProfileDraft>;
    now?: Date;
  } = {}
): Promise<{
  batchId: string;
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  csvAvailable: boolean;
}> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const cacheRedis = options.cacheRedis ?? getCacheRedis();
  const runImporter = options.importer ?? ((url: string) => importProfileFromUrl(url));
  const now = options.now ?? new Date();

  const [batch] = await db
    .update(prospectImportBatches)
    .set({ status: "PROCESSING" })
    .where(
      and(
        eq(prospectImportBatches.id, payload.batchId),
        eq(prospectImportBatches.status, "QUEUED")
      )
    )
    .returning();

  if (!batch) {
    const [existing] = await db
      .select()
      .from(prospectImportBatches)
      .where(eq(prospectImportBatches.id, payload.batchId))
      .limit(1);
    if (!existing) {
      logger.warn({ batchId: payload.batchId }, "Bulk prospect batch not found; skipping job");
      return {
        batchId: payload.batchId,
        createdCount: 0,
        skippedCount: 0,
        failedCount: 0,
        csvAvailable: false,
      };
    }
    return {
      batchId: existing.id,
      createdCount: existing.createdCount,
      skippedCount: existing.skippedCount,
      failedCount: existing.failedCount,
      csvAvailable: false,
    };
  }

  const safeReport: BulkProspectRowReport[] = [];
  const csvLines: string[] = [
    ["row_number", "slug", "status", "reason", "preview_url", "claim_url", "remove_url"].join(","),
  ];

  let createdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  try {
    for (const row of payload.rows) {
      if (!row.slug) {
        failedCount += 1;
        const reason = "Missing slug";
        safeReport.push({
          rowNumber: row.rowNumber,
          slug: "",
          sourceUrl: row.sourceUrl,
          status: "FAILED",
          reason,
        });
        csvLines.push(
          [row.rowNumber, "", "FAILED", escapeFormulaSafeCsvCell(reason), "", "", ""].join(",")
        );
        continue;
      }

      let imported: ImportedProfileDraft | null = null;
      if (row.sourceUrl) {
        try {
          imported = await runImporter(row.sourceUrl);
        } catch (error) {
          failedCount += 1;
          const reason =
            error instanceof Error ? error.message : "Failed to import source URL.";
          safeReport.push({
            rowNumber: row.rowNumber,
            slug: row.slug,
            sourceUrl: row.sourceUrl,
            status: "FAILED",
            reason,
          });
          csvLines.push(
            [
              row.rowNumber,
              escapeFormulaSafeCsvCell(row.slug),
              "FAILED",
              escapeFormulaSafeCsvCell(reason),
              "",
              "",
              "",
            ].join(",")
          );
          continue;
        }
      }

      try {
        const importedBlocks = imported
          ? [
              ...(imported.socials.length > 0
                ? [
                    {
                      type: "SOCIALS" as const,
                      layout: "pills",
                      title: "Socials",
                      data: { v: 1 as const, items: imported.socials },
                    },
                  ]
                : []),
              ...imported.links.map((link) => ({
                type: "LINK" as const,
                layout: "button",
                title: link.title,
                url: link.url,
                data: { v: 1 as const, openInNewTab: true },
              })),
            ]
          : undefined;

        const created = await createProspectPage({
          adminId: payload.adminId,
          slug: row.slug,
          displayName: row.displayName || imported?.displayName || row.slug,
          bio: row.bio ?? imported?.bio ?? "",
          themePresetId: row.themePresetId ?? undefined,
          templateSlug: row.templateSlug ?? undefined,
          blocksInput: importedBlocks,
          sourceUrl: row.sourceUrl,
          batchTag: batch.batchTag,
          grantPlan: batch.grantPlan,
          grantDays: batch.grantDays,
          db,
          now,
        });

        createdCount += 1;
        safeReport.push({
          rowNumber: row.rowNumber,
          slug: created.slug,
          sourceUrl: row.sourceUrl,
          status: "CREATED",
          claimId: created.claimId,
          profileId: created.profileId,
        });
        csvLines.push(
          [
            row.rowNumber,
            escapeFormulaSafeCsvCell(created.slug),
            "CREATED",
            "",
            escapeFormulaSafeCsvCell(created.previewUrl),
            escapeFormulaSafeCsvCell(created.claimUrl),
            escapeFormulaSafeCsvCell(created.removeUrl),
          ].join(",")
        );
      } catch (error) {
        const isSkipped =
          error instanceof ClaimServiceError &&
          (error.code === "OPTED_OUT" || error.code === "SLUG_UNAVAILABLE");
        const status = isSkipped ? "SKIPPED" : "FAILED";
        const reason = error instanceof Error ? error.message : "Failed to create prospect.";

        if (isSkipped) {
          skippedCount += 1;
        } else {
          failedCount += 1;
        }

        safeReport.push({
          rowNumber: row.rowNumber,
          slug: row.slug,
          sourceUrl: row.sourceUrl,
          status,
          reason,
        });
        csvLines.push(
          [
            row.rowNumber,
            escapeFormulaSafeCsvCell(row.slug),
            status,
            escapeFormulaSafeCsvCell(reason),
            "",
            "",
            "",
          ].join(",")
        );
      }
    }

    const csvOutput = csvLines.join("\n");
    let csvAvailable = false;
    try {
      await cacheRedis.set(
        buildBulkExportCsvKey(batch.id),
        csvOutput,
        "EX",
        env.BULK_PROSPECT_EXPORT_TTL_SECONDS
      );
      csvAvailable = true;
    } catch (error) {
      logger.warn(
        { err: error, batchId: batch.id },
        "Could not store ephemeral bulk prospect CSV in Redis"
      );
    }

    await db
      .update(prospectImportBatches)
      .set({
        status: "COMPLETED",
        createdCount,
        skippedCount,
        failedCount,
        rowsReport: safeReport,
        completedAt: new Date(),
      })
      .where(eq(prospectImportBatches.id, batch.id));

    logger.info(
      { batchId: batch.id, createdCount, skippedCount, failedCount },
      "Completed bulk CSV prospect import batch"
    );

    return {
      batchId: batch.id,
      createdCount,
      skippedCount,
      failedCount,
      csvAvailable,
    };
  } catch (error) {
    await db
      .update(prospectImportBatches)
      .set({
        status: "FAILED",
        createdCount,
        skippedCount,
        failedCount,
        rowsReport: safeReport,
        completedAt: new Date(),
      })
      .where(eq(prospectImportBatches.id, batch.id));
    throw error;
  }
}

export async function listBulkImportBatches(
  options: { db?: Database; limit?: number } = {}
) {
  const db = options.db ?? getDb();
  const limit = options.limit ?? 20;
  return db
    .select()
    .from(prospectImportBatches)
    .orderBy(desc(prospectImportBatches.createdAt))
    .limit(limit);
}
