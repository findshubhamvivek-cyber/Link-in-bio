import { and, desc, eq, ne } from "drizzle-orm";
import type { MetadataRoute } from "next";
import { getEnv } from "@/config/env";
import { getReadDb } from "@/db";
import { profiles, workspaces } from "@/db/schema";
import { getSeoToolsCatalog } from "@/lib/tools/catalog";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const env = getEnv();
  const baseUrl = env.PUBLIC_URL.replace(/\/$/, "");
  const db = getReadDb();

  const toolEntries: MetadataRoute.Sitemap = [
    { url: `${baseUrl}/tools`, changeFrequency: "weekly", priority: 0.85 },
    ...getSeoToolsCatalog().map((tool) => ({
      url: `${baseUrl}/tools/${encodeURIComponent(tool.slug)}`,
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),
  ];

  const staticEntries: MetadataRoute.Sitemap = [
    { url: `${baseUrl}/`, changeFrequency: "weekly", priority: 1.0 },
    { url: `${baseUrl}/pricing`, changeFrequency: "monthly", priority: 0.8 },
    ...toolEntries,
    { url: `${baseUrl}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${baseUrl}/terms`, changeFrequency: "yearly", priority: 0.3 },
  ];

  const liveProfiles = await db
    .select({
      slug: profiles.slug,
      updatedAt: profiles.updatedAt,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        eq(profiles.isNoindex, false),
        eq(profiles.isSuspended, false),
        ne(workspaces.subscriptionStatus, "PROSPECT")
      )
    )
    .orderBy(desc(profiles.updatedAt))
    .limit(5000);

  const profileEntries: MetadataRoute.Sitemap = liveProfiles.map((row) => ({
    url: `${baseUrl}/${encodeURIComponent(row.slug)}`,
    lastModified: row.updatedAt,
    changeFrequency: "weekly",
    priority: 0.6,
  }));

  return [...staticEntries, ...profileEntries];
}
