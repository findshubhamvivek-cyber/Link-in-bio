import { eq } from "drizzle-orm";
import type Redis from "ioredis";
import { renderVcardResponseForSlug } from "@/app/bio/[slug]/vcf/route";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { profiles, workspaces } from "@/db/schema";
import {
  resolveCustomDomainHost,
  stripPortAndNormalizeHost,
} from "@/lib/domains/cloudflare-saas";
import { isRscRequest, renderBioResponseForSlug } from "@/lib/renderer/serve-bio";
import { handleShortLinkRedirect } from "@/lib/shortlinks/service";
import { isWorkspaceFullAccess } from "@/server/trpc/routers/workspace";

function appendDomainCacheTag(response: Response, domainId: string): Response {
  const headers = new Headers(response.headers);
  const existing = headers.get("Cache-Tag");
  const domainTag = `d-${domainId}`;
  headers.set("Cache-Tag", existing ? `${existing}, ${domainTag}` : domainTag);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleCustomHostRequest(
  request: Request,
  options: {
    db?: Database;
    cacheRedis?: Redis;
    queueRedis?: Redis;
    now?: Date;
    analyticsListKey?: string;
  } = {}
): Promise<Response> {
  const env = getEnv();
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const rscBypass = isRscRequest(request);

  const rawHost =
    request.headers.get("x-ll-custom-host") ??
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host");
  const host = stripPortAndNormalizeHost(rawHost);

  const rawPath =
    request.headers.get("x-ll-custom-path") ??
    (() => {
      try {
        return new URL(request.url).pathname;
      } catch {
        return "/";
      }
    })();

  const cleanPath = rawPath.replace(/\/+$/, "") || "/";

  if (!host) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const domain = await resolveCustomDomainHost(host, {
    db,
    cacheRedis: options.cacheRedis,
  });

  if (!domain || domain.status !== "ACTIVE") {
    return new Response("Domain not configured", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": rscBypass
          ? "private, no-store"
          : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
      },
    });
  }

  if (domain.targetType === "SHORTLINK") {
    const segments = cleanPath.split("/").filter(Boolean);
    if (segments.length === 1) {
      return handleShortLinkRedirect(request, segments[0], {
        domainId: domain.id,
        db,
        now,
        queueRedis: options.queueRedis,
        analyticsListKey: options.analyticsListKey,
      });
    }

    // Root on a SHORTLINK domain redirects to its attached profile (if any)
    if (segments.length === 0 && domain.profileId) {
      const [attached] = await db
        .select({ slug: profiles.slug })
        .from(profiles)
        .where(eq(profiles.id, domain.profileId))
        .limit(1);
      if (attached) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(attached.slug)}`,
            "Cache-Control": "public, s-maxage=300",
            "Cache-Tag": `d-${domain.id}`,
          },
        });
      }
    }

    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  // PROFILE custom domain
  if (!domain.profileId) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": `d-${domain.id}`,
      },
    });
  }

  const [record] = await db
    .select({
      profile: profiles,
      workspace: workspaces,
    })
    .from(profiles)
    .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(eq(profiles.id, domain.profileId))
    .limit(1);

  if (!record) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": `d-${domain.id}`,
      },
    });
  }

  // Lite mode degradation (v1.1 §2.4): temporary redirect to creator's live Lite page on PUBLIC_URL
  if (
    !record.profile.isSuspended &&
    record.workspace.subscriptionStatus !== "PROSPECT" &&
    !isWorkspaceFullAccess(record.workspace, now)
  ) {
    const liteUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(record.profile.slug)}`;
    return new Response(null, {
      status: 302,
      headers: {
        Location: liteUrl,
        "Cache-Control": rscBypass ? "private, no-store" : "public, s-maxage=300",
        "Cache-Tag": `p-${record.profile.id}, d-${domain.id}`,
      },
    });
  }

  const segments = cleanPath.split("/").filter(Boolean);
  if (segments.length === 1 && segments[0].toLowerCase() === "vcf") {
    const vcfRes = await renderVcardResponseForSlug(record.profile.slug, { db, now });
    return appendDomainCacheTag(vcfRes, domain.id);
  }

  if (segments.length > 1) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": `p-${record.profile.id}, d-${domain.id}`,
      },
    });
  }

  const activeTabSlug = segments.length === 1 ? segments[0].toLowerCase() : null;
  const bioRes = await renderBioResponseForSlug(record.profile.slug, {
    db,
    now,
    request,
    activeTabSlug,
  });
  return appendDomainCacheTag(bioRes, domain.id);
}

export async function GET(request: Request) {
  return handleCustomHostRequest(request);
}
