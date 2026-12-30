import { z } from "zod";
import rawApiScopes from "../../../data/api-scopes.json";

const apiScopeDefinitionSchema = z.object({
  id: z.string().min(3).max(64),
  label: z.string().min(2).max(80),
  description: z.string().min(4).max(240),
  category: z.string().min(2).max(40),
  access: z.enum(["read", "write"]),
});

export type ApiScopeDefinition = z.infer<typeof apiScopeDefinitionSchema>;

const PARSED_SCOPES: readonly ApiScopeDefinition[] = z
  .array(apiScopeDefinitionSchema)
  .min(1)
  .parse(rawApiScopes);

export const API_SCOPE_IDS = [
  "workspace:read",
  "profiles:read",
  "profiles:write",
  "blocks:read",
  "blocks:write",
  "shortlinks:read",
  "shortlinks:write",
  "forms:read",
  "analytics:read",
] as const;

export type ApiScope = (typeof API_SCOPE_IDS)[number];

export const apiScopeSchema = z.enum(API_SCOPE_IDS);

const SCOPE_MAP = new Map<string, ApiScopeDefinition>(
  PARSED_SCOPES.map((def) => [def.id, def])
);

export function getApiScopeCatalog(): readonly ApiScopeDefinition[] {
  return PARSED_SCOPES;
}

export function normalizeApiScopes(scopes: readonly string[]): ApiScope[] {
  const seen = new Set<ApiScope>();
  for (const raw of scopes) {
    const parsed = apiScopeSchema.safeParse(raw.trim());
    if (parsed.success) {
      seen.add(parsed.data);
    }
  }
  return Array.from(seen);
}

export function isWriteScope(scope: ApiScope): boolean {
  return SCOPE_MAP.get(scope)?.access === "write";
}

export function hasRequiredScope(
  grantedScopes: readonly string[],
  requiredScope: ApiScope
): boolean {
  if (grantedScopes.includes(requiredScope)) {
    return true;
  }
  // Write permission for a resource implicitly grants read permission for the same resource
  if (requiredScope.endsWith(":read")) {
    const resource = requiredScope.slice(0, -":read".length);
    if (grantedScopes.includes(`${resource}:write`)) {
      return true;
    }
  }
  return false;
}
