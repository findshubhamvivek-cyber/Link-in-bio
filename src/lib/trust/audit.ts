import { getEnv } from "@/config/env";
import { getDb, type Database } from "@/db";
import { adminAuditLog } from "@/db/schema";
import { hashIpDaily } from "./crypto";

export interface AdminAuditInput {
  adminId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  clientIp?: string;
  db?: Database;
}

export async function writeAdminAuditLog(input: AdminAuditInput): Promise<void> {
  const db = input.db ?? getDb();
  const env = getEnv();

  await db.insert(adminAuditLog).values({
    adminId: input.adminId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata ?? {},
    ipHash: input.clientIp ? hashIpDaily(input.clientIp, env.BETTER_AUTH_SECRET) : null,
  });
}
