import type Redis from "ioredis";
import { getCacheRedis } from "@/lib/redis";

const RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if current == 1 or ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

export interface RateLimitInput {
  namespace: string;
  identifier: string;
  limit: number;
  windowSeconds: number;
  redis?: Redis;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  remaining: number;
  resetAt: Date;
}

export async function checkRateLimit(input: RateLimitInput): Promise<RateLimitResult> {
  const redis = input.redis ?? getCacheRedis();
  const key = `rl:${input.namespace}:${input.identifier}`;
  const windowMs = input.windowSeconds * 1000;

  const [rawCount, rawTtl] = (await redis.eval(
    RATE_LIMIT_LUA,
    1,
    key,
    String(windowMs)
  )) as [number, number];

  const count = Number(rawCount);
  const ttlMs = Number(rawTtl) > 0 ? Number(rawTtl) : windowMs;
  const remaining = Math.max(0, input.limit - count);

  return {
    allowed: count <= input.limit,
    count,
    remaining,
    resetAt: new Date(Date.now() + ttlMs),
  };
}
