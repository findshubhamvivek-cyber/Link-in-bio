import os from "node:os";
import { getEnv } from "@/config/env";
import {
  getDbPoolMetrics,
  isSeparateReadReplicaConfigured,
  pingDb,
  pingReadDb,
  type DbPoolMetricsSnapshot,
} from "@/db";
import { logger } from "@/lib/logger";
import { pingRedis } from "@/lib/redis";

const PROCESS_STARTED_AT = Date.now();
const DRAIN_KEY = "__linkleaseServerDraining" as const;
const SIGNAL_HOOK_KEY = "__linkleaseDrainSignalRegistered" as const;

type GlobalDrainState = typeof globalThis & {
  [DRAIN_KEY]?: boolean;
  [SIGNAL_HOOK_KEY]?: boolean;
};

function getGlobalState(): GlobalDrainState {
  return globalThis as GlobalDrainState;
}

function ensureDrainSignalHook(): void {
  const state = getGlobalState();
  if (state[SIGNAL_HOOK_KEY] || process.env.NODE_ENV === "test") {
    return;
  }
  state[SIGNAL_HOOK_KEY] = true;
  process.once("SIGTERM", () => {
    state[DRAIN_KEY] = true;
    logger.info("Received SIGTERM; marking readiness probes as draining");
  });
}

export function isServerDraining(): boolean {
  return Boolean(getGlobalState()[DRAIN_KEY]);
}

export function markServerDraining(): void {
  getGlobalState()[DRAIN_KEY] = true;
}

export function resetServerDrainingForTests(): void {
  getGlobalState()[DRAIN_KEY] = false;
}

export function resolveReplicaId(): string {
  try {
    const configured = getEnv().REPLICA_ID;
    if (configured) return configured;
  } catch {
    // Allow liveness probe to answer even if non-critical env vars are missing
  }
  return os.hostname();
}

async function withProbeTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} health check timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface LivenessSnapshot {
  status: "alive";
  replicaId: string;
  uptimeSeconds: number;
  draining: boolean;
  timestamp: string;
}

export function getLivenessSnapshot(): LivenessSnapshot {
  ensureDrainSignalHook();
  return {
    status: "alive",
    replicaId: resolveReplicaId(),
    uptimeSeconds: Math.max(0, Math.floor((Date.now() - PROCESS_STARTED_AT) / 1000)),
    draining: isServerDraining(),
    timestamp: new Date().toISOString(),
  };
}

export interface ReadinessResult {
  httpStatus: 200 | 503;
  body: {
    status: "ok" | "draining" | "degraded";
    replicaId: string;
    timestamp: string;
    checks?: {
      postgres: { status: "ok"; latencyMs: number };
      postgresReadReplica?: { status: "ok"; latencyMs: number };
      redisQueue: { status: "ok"; latencyMs: number };
      redisCache: { status: "ok"; latencyMs: number };
    };
    pool?: DbPoolMetricsSnapshot;
    error?: string;
  };
}

export interface ReadinessProbeDeps {
  pingPrimaryDb?: () => Promise<number>;
  pingReplicaDb?: () => Promise<number>;
  pingRedisFn?: () => Promise<{ queueMs: number; cacheMs: number }>;
  separateReadReplica?: boolean;
  timeoutMs?: number;
  draining?: boolean;
}

export async function evaluateReadinessProbe(
  deps: ReadinessProbeDeps = {}
): Promise<ReadinessResult> {
  ensureDrainSignalHook();
  const env = getEnv();
  const replicaId = resolveReplicaId();
  const timestamp = new Date().toISOString();
  const draining = deps.draining ?? isServerDraining();

  if (draining) {
    return {
      httpStatus: 503,
      body: {
        status: "draining",
        replicaId,
        timestamp,
        error: "Instance is draining in-flight requests prior to shutdown.",
      },
    };
  }

  const timeoutMs = deps.timeoutMs ?? env.HEALTH_CHECK_TIMEOUT_MS;
  const checkPrimary = deps.pingPrimaryDb ?? pingDb;
  const checkReplica = deps.pingReplicaDb ?? pingReadDb;
  const checkRedis = deps.pingRedisFn ?? pingRedis;
  const separateReadReplica = deps.separateReadReplica ?? isSeparateReadReplicaConfigured(env);

  try {
    const [postgresMs, redis, replicaMs] = await Promise.all([
      withProbeTimeout(checkPrimary(), timeoutMs, "postgres"),
      withProbeTimeout(checkRedis(), timeoutMs, "redis"),
      separateReadReplica
        ? withProbeTimeout(checkReplica(), timeoutMs, "postgresReadReplica")
        : Promise.resolve<number | null>(null),
    ]);

    return {
      httpStatus: 200,
      body: {
        status: "ok",
        replicaId,
        timestamp,
        checks: {
          postgres: { status: "ok", latencyMs: postgresMs },
          ...(replicaMs !== null
            ? { postgresReadReplica: { status: "ok", latencyMs: replicaMs } }
            : {}),
          redisQueue: { status: "ok", latencyMs: redis.queueMs },
          redisCache: { status: "ok", latencyMs: redis.cacheMs },
        },
        pool: getDbPoolMetrics(),
      },
    };
  } catch (error) {
    logger.error({ err: error, replicaId }, "Health/readiness dependency check failed");
    return {
      httpStatus: 503,
      body: {
        status: "degraded",
        replicaId,
        timestamp,
        error: "One or more service dependencies are unavailable.",
      },
    };
  }
}
