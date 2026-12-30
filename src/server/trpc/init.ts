import { initTRPC, TRPCError } from "@trpc/server";
import { and, asc, eq, isNull } from "drizzle-orm";
import superjson from "superjson";
import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { users, workspaceMembers, workspaces } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { extractClientIp } from "@/lib/trust/crypto";
import { checkRateLimit } from "@/lib/trust/rate-limit";

export type WorkspaceRole = "OWNER" | "ADMIN" | "EDITOR";

export function assertWorkspaceRole(
  role: WorkspaceRole,
  allowedRoles: ReadonlyArray<WorkspaceRole>,
  message = "You do not have permission to perform this workspace action."
): void {
  if (!allowedRoles.includes(role)) {
    throw new TRPCError({ code: "FORBIDDEN", message });
  }
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  role: "USER" | "ADMIN";
  timezone: string;
  twoFactorEnabled: boolean;
}

export interface TRPCContext {
  db: Database;
  headers: Headers;
  clientIp: string;
  user: AuthenticatedUser | null;
  skipRateLimit?: boolean;
  workspaceIdOverride?: string;
}

export async function createTRPCContext(options: {
  headers: Headers;
  userOverride?: AuthenticatedUser | null;
  skipRateLimit?: boolean;
  workspaceIdOverride?: string;
  dbOverride?: Database;
}): Promise<TRPCContext> {
  const db = options.dbOverride ?? getDb();
  const clientIp = extractClientIp(options.headers);

  if (options.userOverride !== undefined) {
    return {
      db,
      headers: options.headers,
      clientIp,
      user: options.userOverride,
      skipRateLimit: options.skipRateLimit,
      workspaceIdOverride: options.workspaceIdOverride,
    };
  }

  const session = await getAuth().api.getSession({ headers: options.headers });
  if (!session?.user?.id) {
    return { db, headers: options.headers, clientIp, user: null };
  }

  const [dbUser] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      emailVerified: users.emailVerified,
      role: users.role,
      timezone: users.timezone,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(and(eq(users.id, session.user.id), isNull(users.deletedAt)))
    .limit(1);

  return {
    db,
    headers: options.headers,
    clientIp,
    user: dbUser ?? null,
  };
}

export async function getActiveWorkspaceForUser(
  db: Database,
  userId: string,
  workspaceIdOverride?: string
) {
  const whereClause = workspaceIdOverride
    ? and(
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.workspaceId, workspaceIdOverride)
      )
    : eq(workspaceMembers.userId, userId);

  const [membership] = await db
    .select({
      role: workspaceMembers.role,
      workspace: workspaces,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(whereClause)
    .orderBy(asc(workspaceMembers.createdAt))
    .limit(1);

  if (!membership) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No active workspace found for this account.",
    });
  }

  return membership;
}

const t = initTRPC.context<TRPCContext>().create({
  transformer: superjson,
});

export const createTRPCRouter = t.router;
export const createCallerFactory = t.createCallerFactory;
export const publicProcedure = t.procedure;

export const protectedProcedure = t.procedure.use(async ({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in required." });
  }

  if (!ctx.skipRateLimit) {
    const env = getEnv();
    const rate = await checkRateLimit({
      namespace: "api",
      identifier: ctx.user.id,
      limit: env.RATE_LIMIT_API_MAX,
      windowSeconds: env.RATE_LIMIT_API_WINDOW_SECONDS,
    });
    if (!rate.allowed) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Rate limit exceeded. Please wait before trying again.",
      });
    }
  }

  const membership = await getActiveWorkspaceForUser(
    ctx.db,
    ctx.user.id,
    ctx.workspaceIdOverride
  );

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
      workspace: membership.workspace,
      workspaceRole: membership.role,
    },
  });
});

export const adminProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== "ADMIN") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Admin privileges required." });
  }
  if (!ctx.user.twoFactorEnabled) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Admin accounts must enable TOTP two-factor authentication.",
    });
  }
  return next({ ctx });
});
