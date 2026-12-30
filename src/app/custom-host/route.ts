import { eq } from "drizzle-orm";
import type Redis from "ioredis";
import { renderVcardResponseForSlug } from "@/app/bio/[slug]/vcf/route";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { profiles, users, workspaces } from "@/db/schema";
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
    const headers: Record<string, string> = {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": rscBypass
        ? "private, no-store"
        : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
    };
    if (domain) {
      headers["Cache-Tag"] = `d-${domain.id}`;
    }
    return new Response("Domain not configured", {
      status: 404,
      headers,
    });
  }

  const [wsRecord] = await db
    .select({
      workspace: workspaces,
      ownerDeletedAt: users.deletedAt,
    })
    .from(workspaces)
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(workspaces.id, domain.workspaceId))
    .limit(1);

  if (
    !wsRecord ||
    wsRecord.ownerDeletedAt ||
    wsRecord.workspace.subscriptionStatus === "PROSPECT"
  ) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": rscBypass
          ? "private, no-store"
          : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": `d-${domain.id}`,
      },
    });
  }

  if (domain.targetType === "SHORTLINK") {
    // Custom shortlink domains require the PRO plan (Starter downgrades deactivate custom domains)
    if (wsRecord.workspace.plan !== "PRO") {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": rscBypass
            ? "private, no-store"
            : `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
          "Cache-Tag": `d-${domain.id}`,
        },
      });
    }

    const segments = cleanPath.split("/").filter(Boolean);
    if (segments.length === 1) {
      const shortRes = await handleShortLinkRedirect(request, segments[0], {
        domainId: domain.id,
        db,
        now,
        cacheRedis: options.cacheRedis,
        queueRedis: options.queueRedis,
        analyticsListKey: options.analyticsListKey,
      });
      return appendDomainCacheTag(shortRes, domain.id);
    }

    // Root on a SHORTLINK domain redirects to its attached active, non-suspended profile (if any)
    if (segments.length === 0 && domain.profileId) {
      const [attached] = await db
        .select({
          id: profiles.id,
          slug: profiles.slug,
          isSuspended: profiles.isSuspended,
        })
        .from(profiles)
        .where(eq(profiles.id, domain.profileId))
        .limit(1);
      if (attached && !attached.isSuspended) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(attached.slug)}`,
            "Cache-Control": rscBypass
              ? "private, no-store"
              : `public, s-maxage=${env.CUSTOM_HOST_REDIRECT_CACHE_SECONDS}`,
            "Cache-Tag": `p-${attached.id}, d-${domain.id}`,
          },
        });
      }
    }

    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Cache-Tag": `d-${domain.id}`,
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

  const [profile] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.id, domain.profileId))
    .limit(1);

  if (!profile) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": `d-${domain.id}`,
      },
    });
  }

  // Non-Pro downgrade OR Lite mode degradation (v1.1 §2.4): temporary 302 redirect to live page on PUBLIC_URL
  const canServeWhiteLabelPro =
    wsRecord.workspace.plan === "PRO" && isWorkspaceFullAccess(wsRecord.workspace, now);
  if (!profile.isSuspended && !canServeWhiteLabelPro) {
    const fallbackUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/${encodeURIComponent(profile.slug)}`;
    return new Response(null, {
      status: 302,
      headers: {
        Location: fallbackUrl,
        "Cache-Control": rscBypass
          ? "private, no-store"
          : `public, s-maxage=${env.CUSTOM_HOST_REDIRECT_CACHE_SECONDS}`,
        "Cache-Tag": `p-${profile.id}, d-${domain.id}`,
      },
    });
  }

  const segments = cleanPath.split("/").filter(Boolean);
  if (segments.length === 1 && segments[0].toLowerCase() === "vcf") {
    const vcfRes = await renderVcardResponseForSlug(profile.slug, { db, now });
    return appendDomainCacheTag(vcfRes, domain.id);
  }

  if (segments.length > 1) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": `public, s-maxage=${env.PUBLIC_NOT_FOUND_CACHE_SECONDS}`,
        "Cache-Tag": `p-${profile.id}, d-${domain.id}`,
      },
    });
  }

  const activeTabSlug = segments.length === 1 ? segments[0].toLowerCase() : null;
  const bioRes = await renderBioResponseForSlug(profile.slug, {
    db,
    now,
    request,
    activeTabSlug,
    isCustomDomain: true,
    servingHost: domain.hostname,
  });
  return appendDomainCacheTag(bioRes, domain.id);
}

export async function GET(request: Request) {
  return handleCustomHostRequest(request);
}
