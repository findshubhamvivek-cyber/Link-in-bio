import "dotenv/config";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { seedDatabase } from "@/db/seed";

let seeded = false;

export async function ensureSeeded(): Promise<void> {
  if (!seeded) {
    await seedDatabase();
    seeded = true;
  }
}

export function uniqueTestId(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

export async function cleanupUsersByIds(userIds: string[]): Promise<void> {
  const db = getDb();
  for (const id of userIds) {
    await db.delete(users).where(eq(users.id, id));
  }
}
