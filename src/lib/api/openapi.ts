import { getEnv } from "@/config/env";
import { getApiScopeCatalog } from "./scopes";

/**
 * Generates an OpenAPI 3.1.0 specification dynamically from runtime environment
 * configuration and data/api-scopes.json (zero hardcoded hostnames or scopes).
 */
export function buildApiV1OpenApiSpec(): Record<string, unknown> {
  const env = getEnv();
  const baseUrl = env.APP_URL.replace(/\/$/, "");
  const scopes = getApiScopeCatalog();

  const scopeDescriptions = Object.fromEntries(
    scopes.map((s) => [s.id, `${s.label}: ${s.description}`])
  );

  return {
    openapi: "3.1.0",
    info: {
      title: `${env.APP_NAME} Public REST API`,
      version: "1.2.0",
      description: `Scoped Bearer API for programmatic management of ${env.APP_NAME} profiles, blocks, branded shortlinks, form submissions, and analytics. Requires an active Pro plan.`,
    },
    servers: [{ url: `${baseUrl}/api/v1`, description: "Primary API v1 endpoint" }],
    security: [{ BearerApiKey: [] }],
    components: {
      securitySchemes: {
        BearerApiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: `${env.API_KEY_PREFIX}_<id>_<secret>`,
          description:
            "Workspace-scoped API key created in Studio -> Tools -> API Keys. Include as `Authorization: Bearer <api_key>`.",
        },
      },
      schemas: {
        ErrorEnvelope: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: {},
              },
            },
          },
        },
      },
      "x-scopes": scopeDescriptions,
    },
    paths: {
      "/workspace": {
        get: {
          summary: "Get authenticated workspace summary",
          "x-required-scope": "workspace:read",
          responses: {
            "200": { description: "Workspace status, plan, limits, and active key scopes." },
            "401": { description: "Missing, invalid, revoked, or expired API key." },
            "403": { description: "Pro plan required or insufficient scope." },
          },
        },
      },
      "/profiles": {
        get: {
          summary: "List workspace profiles",
          "x-required-scope": "profiles:read",
          responses: { "200": { description: "List of workspace bio profiles." } },
        },
        post: {
          summary: "Create a bio profile",
          "x-required-scope": "profiles:write",
          responses: {
            "201": { description: "Created profile." },
            "400": { description: "Validation or content-safety error." },
            "403": { description: "Profile limit reached or Lite mode." },
            "409": { description: "Slug already claimed." },
          },
        },
      },
      "/profiles/{profileId}": {
        get: {
          summary: "Get profile details and tabs",
          "x-required-scope": "profiles:read",
          responses: {
            "200": { description: "Profile detail including tabs." },
            "404": { description: "Profile not found." },
          },
        },
        patch: {
          summary: "Update profile fields, slug, SEO, vCard, or pixels",
          "x-required-scope": "profiles:write",
          responses: { "200": { description: "Updated profile." } },
        },
        delete: {
          summary: "Delete profile and associated caches/mirrored assets",
          "x-required-scope": "profiles:write",
          responses: { "200": { description: "Profile deleted." } },
        },
      },
      "/profiles/{profileId}/blocks": {
        get: {
          summary: "List active blocks on a profile",
          "x-required-scope": "blocks:read",
          responses: { "200": { description: "Ordered list of blocks (gate secrets stripped)." } },
        },
        post: {
          summary: "Create a block on a profile",
          "x-required-scope": "blocks:write",
          responses: { "201": { description: "Created block." } },
        },
      },
      "/profiles/{profileId}/blocks/{blockId}": {
        patch: {
          summary: "Update a block's content, visibility, schedule, or gate",
          "x-required-scope": "blocks:write",
          responses: { "200": { description: "Updated block." } },
        },
        delete: {
          summary: "Soft-delete a block to 30-day trash",
          "x-required-scope": "blocks:write",
          responses: { "200": { description: "Block moved to trash." } },
        },
      },
      "/profiles/{profileId}/blocks/reorder": {
        post: {
          summary: "Reorder blocks on a profile (omitted siblings preserved)",
          "x-required-scope": "blocks:write",
          responses: { "200": { description: "Updated block order." } },
        },
      },
      "/profiles/{profileId}/analytics": {
        get: {
          summary: "Get timezone-aware analytics summary for a profile",
          "x-required-scope": "analytics:read",
          parameters: [
            {
              name: "days",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 90, default: 7 },
            },
          ],
          responses: { "200": { description: "Analytics totals, daily series, top links, referrers." } },
        },
      },
      "/profiles/{profileId}/submissions": {
        get: {
          summary: "List captured form and lead-gate submissions for a profile",
          "x-required-scope": "forms:read",
          parameters: [
            {
              name: "limit",
              in: "query",
              schema: {
                type: "integer",
                minimum: 1,
                maximum: env.API_V1_MAX_PAGE_SIZE,
                default: env.API_V1_DEFAULT_PAGE_SIZE,
              },
            },
            {
              name: "cursor",
              in: "query",
              schema: { type: "string", format: "date-time" },
              description: "ISO timestamp cursor from previous page's nextCursor.",
            },
            {
              name: "blockId",
              in: "query",
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: { "200": { description: "Paginated submissions list." } },
        },
      },
      "/shortlinks": {
        get: {
          summary: "List workspace shortlinks",
          "x-required-scope": "shortlinks:read",
          responses: { "200": { description: "Shortlinks list (clickCount null in Lite mode)." } },
        },
        post: {
          summary: "Create a branded shortlink (Web Risk & loop checked)",
          "x-required-scope": "shortlinks:write",
          responses: { "201": { description: "Created shortlink." } },
        },
      },
      "/shortlinks/{shortLinkId}": {
        patch: {
          summary: "Update shortlink destination, title, domain, or active state",
          "x-required-scope": "shortlinks:write",
          responses: { "200": { description: "Updated shortlink." } },
        },
        delete: {
          summary: "Delete a shortlink",
          "x-required-scope": "shortlinks:write",
          responses: { "200": { description: "Shortlink deleted." } },
        },
      },
    },
  };
}
