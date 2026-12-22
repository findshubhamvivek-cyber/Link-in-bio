import { NextResponse } from "next/server";
import { pingDb } from "@/db";
import { pingRedis } from "@/lib/redis";

export async function GET() {
  try {
    const [postgresMs, redis] = await Promise.all([pingDb(), pingRedis()]);
    return NextResponse.json(
      {
        status: "ok",
        timestamp: new Date().toISOString(),
        checks: {
          postgres: { status: "ok", latencyMs: postgresMs },
          redisQueue: { status: "ok", latencyMs: redis.queueMs },
          redisCache: { status: "ok", latencyMs: redis.cacheMs },
        },
      },
      {
        status: 200,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (error) {
    return NextResponse.json(
      {
        status: "degraded",
        timestamp: new Date().toISOString(),
        error: error instanceof Error ? error.message : "Health check failed",
      },
      {
        status: 503,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  }
}
