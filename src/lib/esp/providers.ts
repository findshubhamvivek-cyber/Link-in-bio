import { z } from "zod";
import rawEspProviders from "../../../data/esp-providers.json";

export const ESP_PROVIDER_IDS = ["MAILCHIMP", "KIT", "BEEHIIV", "WEBHOOK"] as const;
export type EspProviderId = (typeof ESP_PROVIDER_IDS)[number];

export const espProviderIdSchema = z.enum(ESP_PROVIDER_IDS);

const espProviderMetaSchema = z.object({
  id: espProviderIdSchema,
  name: z.string().min(1),
  description: z.string().min(1),
  requiresEmail: z.boolean(),
  secretLabel: z.string().min(1),
  secretPlaceholder: z.string().min(1),
  configFields: z.array(z.string().min(1)).min(1),
});

export type EspProviderMeta = z.infer<typeof espProviderMetaSchema>;

const ESP_PROVIDERS_CATALOG: readonly EspProviderMeta[] = z
  .array(espProviderMetaSchema)
  .min(1)
  .parse(rawEspProviders);

const ESP_PROVIDER_BY_ID = new Map<EspProviderId, EspProviderMeta>(
  ESP_PROVIDERS_CATALOG.map((item) => [item.id, item])
);

export function getEspProviderCatalog(): readonly EspProviderMeta[] {
  return ESP_PROVIDERS_CATALOG;
}

export function getEspProviderMeta(id: EspProviderId): EspProviderMeta {
  const found = ESP_PROVIDER_BY_ID.get(id);
  if (!found) {
    throw new Error(`Unknown ESP provider: ${id}`);
  }
  return found;
}

const PROVIDER_IDENTIFIER_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const MAILCHIMP_DATACENTER_REGEX = /^[a-z]{2,4}\d{1,3}$/;

const optionalTrimmedString = (maxLength: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().max(maxLength).optional()
  );

const optionalProviderIdentifier = (fieldName: string) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z
      .string()
      .trim()
      .regex(
        PROVIDER_IDENTIFIER_REGEX,
        `${fieldName} must contain only letters, numbers, hyphens, or underscores (1-80 chars).`
      )
      .optional()
  );

export const mailchimpConfigSchema = z.object({
  datacenter: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      MAILCHIMP_DATACENTER_REGEX,
      "Mailchimp datacenter must match format like us21 (2-4 letters + 1-3 digits)."
    ),
  listId: z
    .string()
    .trim()
    .regex(
      PROVIDER_IDENTIFIER_REGEX,
      "Mailchimp Audience / List ID must be 1-80 alphanumeric, hyphen, or underscore characters."
    ),
  doubleOptIn: z.boolean().optional().default(false),
  tag: optionalTrimmedString(64),
});

export const kitConfigSchema = z.object({
  formId: optionalProviderIdentifier("Kit Form ID"),
  tagId: optionalProviderIdentifier("Kit Tag ID"),
});

export const beehiivConfigSchema = z.object({
  publicationId: z
    .string()
    .trim()
    .regex(
      PROVIDER_IDENTIFIER_REGEX,
      "Beehiiv Publication ID must be 1-80 alphanumeric, hyphen, or underscore characters."
    ),
  sendWelcomeEmail: z.boolean().optional().default(false),
  utmSource: optionalTrimmedString(80),
});

export const webhookConfigSchema = z.object({
  targetUrl: z
    .string()
    .trim()
    .min(8, "Webhook URL is required.")
    .max(1024, "Webhook URL is too long.")
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === "https:";
      } catch {
        return false;
      }
    }, "Custom webhook URL must be a valid https:// URL."),
});

export type MailchimpConfig = z.infer<typeof mailchimpConfigSchema>;
export type KitConfig = z.infer<typeof kitConfigSchema>;
export type BeehiivConfig = z.infer<typeof beehiivConfigSchema>;
export type WebhookConfig = z.infer<typeof webhookConfigSchema>;

export type EspConnectionConfig =
  | MailchimpConfig
  | KitConfig
  | BeehiivConfig
  | WebhookConfig;

export function parseProviderConfig(
  provider: EspProviderId,
  rawConfig: unknown
): EspConnectionConfig {
  switch (provider) {
    case "MAILCHIMP":
      return mailchimpConfigSchema.parse(rawConfig);
    case "KIT":
      return kitConfigSchema.parse(rawConfig);
    case "BEEHIIV":
      return beehiivConfigSchema.parse(rawConfig);
    case "WEBHOOK":
      return webhookConfigSchema.parse(rawConfig);
  }
}

export function isMailchimpConfig(
  provider: EspProviderId,
  config: EspConnectionConfig
): config is MailchimpConfig {
  return provider === "MAILCHIMP" && typeof config === "object" && config !== null;
}

export function isKitConfig(
  provider: EspProviderId,
  config: EspConnectionConfig
): config is KitConfig {
  return provider === "KIT" && typeof config === "object" && config !== null;
}

export function isBeehiivConfig(
  provider: EspProviderId,
  config: EspConnectionConfig
): config is BeehiivConfig {
  return provider === "BEEHIIV" && typeof config === "object" && config !== null;
}

export function isWebhookConfig(
  provider: EspProviderId,
  config: EspConnectionConfig
): config is WebhookConfig {
  return provider === "WEBHOOK" && typeof config === "object" && config !== null;
}
