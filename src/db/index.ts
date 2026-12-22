import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/config/env";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

let poolInstance: Pool | null = null;
let dbInstance: Database | null = null;

export function getPool(): Pool {
  if (!poolInstance) {
    const env = getEnv();
    poolInstance = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DB_POOL_MAX,
    });
  }
  return poolInstance;
}

export function getDb(): Database {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema });
  }
  return dbInstance;
}

export async function pingDb(): Promise<number> {
  const start = Date.now();
  await getPool().query("SELECT 1");
  return Date.now() - start;
}

export async function closeDb(): Promise<void> {
  if (poolInstance) {
    const pool = poolInstance;
    poolInstance = null;
    dbInstance = null;
    await pool.end();
  }
}
