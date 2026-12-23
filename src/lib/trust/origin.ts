import { getEnv } from "@/config/env";

export function isTrustedMutationOrigin(request: Request): boolean {
  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    return true;
  }

  let originHost: string;
  try {
    const parsedOrigin = new URL(originHeader);
    originHost = parsedOrigin.host.toLowerCase();
  } catch {
    return false;
  }

  const requestHost = (
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host") ??
    ""
  ).toLowerCase();
  if (requestHost && originHost === requestHost) {
    return true;
  }

  const env = getEnv();
  const allowedOrigins = new Set(
    [env.APP_URL, env.PUBLIC_URL, env.BETTER_AUTH_URL].map((u) => new URL(u).origin)
  );
  return allowedOrigins.has(originHeader);
}
