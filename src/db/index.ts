import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import { getEnv, type ServerEnv } from "@/config/env";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

let primaryPoolInstance: Pool | null = null;
let primaryDbInstance: Database | null = null;
let readPoolInstance: Pool | null = null;
let readDbInstance: Database | null = null;

/**
 * Builds a pg.Pool configuration compatible with direct Postgres, PgBouncer session mode,
 * and PgBouncer transaction pooling (which rejects startup statement_timeout parameters).
 */
export function buildPgPoolConfig(
  connectionString: string,
  maxConnections: number,
  env: Pick<
    ServerEnv,
    | "DB_IDLE_TIMEOUT_MS"
    | "DB_CONNECTION_TIMEOUT_MS"
    | "DB_STATEMENT_TIMEOUT_MS"
    | "DB_POOLER_MODE"
    | "NODE_ENV"
  >
): PoolConfig {
  const config: PoolConfig = {
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
    allowExitOnIdle: env.NODE_ENV === "test",
  };

  if (env.DB_POOLER_MODE !== "transaction") {
    config.statement_timeout = env.DB_STATEMENT_TIMEOUT_MS;
  }

  return config;
}

export function isSeparateReadReplicaConfigured(
  env: Pick<ServerEnv, "DATABASE_URL" | "DATABASE_READ_URL"> = getEnv()
): boolean {
  return Boolean(
    env.DATABASE_READ_URL && env.DATABASE_READ_URL.trim() !== env.DATABASE_URL.trim()
  );
}

export function getPool(): Pool {
  if (!primaryPoolInstance) {
    const env = getEnv();
    primaryPoolInstance = new Pool(
      buildPgPoolConfig(env.DATABASE_URL, env.DB_POOL_MAX, env)
    );
  }
  return primaryPoolInstance;
}

export function getDb(): Database {
  if (!primaryDbInstance) {
    primaryDbInstance = drizzle(getPool(), { schema });
  }
  return primaryDbInstance;
}

/**
 * Returns a dedicated read-replica pg.Pool when DATABASE_READ_URL is configured and distinct
 * from DATABASE_URL; otherwise aliases the primary pool with zero extra connections.
 */
export function getReadPool(): Pool {
  const env = getEnv();
  if (!isSeparateReadReplicaConfigured(env)) {
    return getPool();
  }
  if (!readPoolInstance) {
    readPoolInstance = new Pool(
      buildPgPoolConfig(env.DATABASE_READ_URL!, env.DB_READ_POOL_MAX, env)
    );
  }
  return readPoolInstance;
}

/**
 * Read-only Drizzle handle routed to DATABASE_READ_URL when configured, or primary otherwise.
 * Use strictly for read-only public hot paths (bio rendering, sitemap, handle lookups).
 */
export function getReadDb(): Database {
  const env = getEnv();
  if (!isSeparateReadReplicaConfigured(env)) {
    return getDb();
  }
  if (!readDbInstance) {
    readDbInstance = drizzle(getReadPool(), { schema });
  }
  return readDbInstance;
}

export async function pingDb(): Promise<number> {
  const start = Date.now();
  await getPool().query("SELECT 1");
  return Date.now() - start;
}

export async function pingReadDb(): Promise<number> {
  const start = Date.now();
  await getReadPool().query("SELECT 1");
  return Date.now() - start;
}

export interface DbPoolStats {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  max: number;
}

export interface DbPoolMetricsSnapshot {
  poolerMode: ServerEnv["DB_POOLER_MODE"];
  separateReadReplica: boolean;
  primary: DbPoolStats;
  read: DbPoolStats | null;
}

export function getDbPoolMetrics(): DbPoolMetricsSnapshot {
  const env = getEnv();
  const primary = primaryPoolInstance
    ? {
        totalCount: primaryPoolInstance.totalCount,
        idleCount: primaryPoolInstance.idleCount,
        waitingCount: primaryPoolInstance.waitingCount,
        max: env.DB_POOL_MAX,
      }
    : {
        totalCount: 0,
        idleCount: 0,
        waitingCount: 0,
        max: env.DB_POOL_MAX,
      };

  const separateReadReplica = isSeparateReadReplicaConfigured(env);
  const read =
    separateReadReplica && readPoolInstance
      ? {
          totalCount: readPoolInstance.totalCount,
          idleCount: readPoolInstance.idleCount,
          waitingCount: readPoolInstance.waitingCount,
          max: env.DB_READ_POOL_MAX,
        }
      : null;

  return {
    poolerMode: env.DB_POOLER_MODE,
    separateReadReplica,
    primary,
    read,
  };
}

export async function closeDb(): Promise<void> {
  const primary = primaryPoolInstance;
  const read = readPoolInstance;
  primaryPoolInstance = null;
  primaryDbInstance = null;
  readPoolInstance = null;
  readDbInstance = null;

  const closers: Array<Promise<void>> = [];
  if (primary) {
    closers.push(primary.end());
  }
  if (read && read !== primary) {
    closers.push(read.end());
  }
  await Promise.all(closers);
}
