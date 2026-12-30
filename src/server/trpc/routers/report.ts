import { TRPCError } from "@trpc/server";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { abuseReports, profiles, workspaces } from "@/db/schema";
import { hashIpDaily } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";
import { verifyTurnstileToken } from "@/lib/trust/turnstile";
import { createTRPCRouter, publicProcedure } from "../init";

export const reportRouter = createTRPCRouter({
  submit: publicProcedure
    .input(
      z.object({
        slug: z.string().trim().min(2).max(80),
        reason: z.enum([
          "phishing_or_malware",
          "impersonation",
          "spam_or_scam",
          "illegal_content",
          "other",
        ]),
        details: z.string().trim().max(1000).default(""),
        turnstileToken: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const env = getEnv();
      const reporterIpHash = hashIpDaily(ctx.clientIp, env.BETTER_AUTH_SECRET);

      if (!ctx.skipRateLimit) {
        const rate = await checkRateLimit({
          namespace: "abuse_report",
          identifier: reporterIpHash,
          limit: env.RATE_LIMIT_REPORT_MAX,
          windowSeconds: env.RATE_LIMIT_REPORT_WINDOW_SECONDS,
        });
        if (!rate.allowed) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: "Too many reports submitted recently. Please try again later.",
          });
        }
      }

      const turnstile = await verifyTurnstileToken({
        token: input.turnstileToken,
        remoteIp: ctx.clientIp,
      });
      if (!turnstile.success) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Bot verification failed.",
        });
      }

      const [targetProfile] = await ctx.db
        .select({ id: profiles.id })
        .from(profiles)
        .innerJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
        .where(
          and(
            eq(profiles.slug, input.slug.toLowerCase()),
            ne(workspaces.subscriptionStatus, "PROSPECT")
          )
        )
        .limit(1);

      if (!targetProfile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "The reported profile could not be found.",
        });
      }

      const [created] = await ctx.db
        .insert(abuseReports)
        .values({
          profileId: targetProfile.id,
          reason: input.reason,
          details: input.details,
          reporterIpHash,
        })
        .returning({ id: abuseReports.id });

      return { reportId: created.id };
    }),
});
