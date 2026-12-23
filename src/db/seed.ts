import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { closeDb, getDb } from "./index";
import {
  disposableEmailDomains,
  featureFlags,
  reservedSlugs,
  templates,
  type TemplateSnapshot,
} from "./schema";

interface ReservedSlugSeed {
  slug: string;
  reason: string;
}

interface FeatureFlagSeed {
  key: string;
  enabled: boolean;
  description: string;
}

interface TemplateSeed {
  slug: string;
  name: string;
  niche: string;
  description: string;
  snapshot: TemplateSnapshot;
}

export async function seedDatabase(): Promise<void> {
  const db = getDb();
  const dataDir = path.resolve(process.cwd(), "data");

  const [reservedRaw, disposableRaw, flagsRaw, templatesRaw] = await Promise.all([
    readFile(path.join(dataDir, "reserved-slugs.json"), "utf-8"),
    readFile(path.join(dataDir, "disposable-email-domains.json"), "utf-8"),
    readFile(path.join(dataDir, "feature-flags.json"), "utf-8"),
    readFile(path.join(dataDir, "niche-templates.json"), "utf-8"),
  ]);

  const reservedRows = JSON.parse(reservedRaw) as ReservedSlugSeed[];
  const disposableRows = (JSON.parse(disposableRaw) as string[]).map((domain) => ({
    domain: domain.trim().toLowerCase(),
  }));
  const flagRows = JSON.parse(flagsRaw) as FeatureFlagSeed[];
  const templateRows = JSON.parse(templatesRaw) as TemplateSeed[];

  if (reservedRows.length > 0) {
    await db
      .insert(reservedSlugs)
      .values(reservedRows)
      .onConflictDoNothing({ target: reservedSlugs.slug });
  }

  if (disposableRows.length > 0) {
    await db
      .insert(disposableEmailDomains)
      .values(disposableRows)
      .onConflictDoNothing({ target: disposableEmailDomains.domain });
  }

  if (flagRows.length > 0) {
    await db
      .insert(featureFlags)
      .values(flagRows)
      .onConflictDoNothing({ target: featureFlags.key });
  }

  if (templateRows.length > 0) {
    await db
      .insert(templates)
      .values(templateRows)
      .onConflictDoNothing({ target: templates.slug });
  }
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join("src", "db", "seed.ts"));

if (isMainModule) {
  seedDatabase()
    .then(async () => {
      await closeDb();
      console.log("Database seed completed.");
    })
    .catch(async (error) => {
      console.error("Database seed failed:", error);
      await closeDb();
      process.exit(1);
    });
}
