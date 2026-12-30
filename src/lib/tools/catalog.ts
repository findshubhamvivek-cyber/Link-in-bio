import seoToolsData from "../../../data/seo-tools.json";
import utmPresetsData from "../../../data/utm-presets.json";

export type SeoToolId =
  | "qr-code-generator"
  | "utm-builder"
  | "bio-link-checker"
  | "vcard-generator"
  | "username-checker";

export interface SeoToolFaq {
  question: string;
  answer: string;
}

export interface SeoToolEntry {
  id: SeoToolId;
  slug: string;
  name: string;
  shortName: string;
  category: string;
  tagline: string;
  seoTitle: string;
  seoDescription: string;
  icon: "qr-code" | "link-2" | "shield-check" | "contact" | "at-sign";
  ctaHeading: string;
  ctaBody: string;
  faqs: SeoToolFaq[];
}

export interface UtmPreset {
  id: string;
  label: string;
  source: string;
  medium: string;
  campaign: string;
}

export interface UtmPresetsCatalog {
  presets: UtmPreset[];
  commonSources: string[];
  commonMediums: string[];
}

const SEO_TOOLS: SeoToolEntry[] = seoToolsData as SeoToolEntry[];
const UTM_PRESETS: UtmPresetsCatalog = utmPresetsData as UtmPresetsCatalog;

export function getSeoToolsCatalog(): SeoToolEntry[] {
  return SEO_TOOLS;
}

export function getSeoToolBySlug(slug: string): SeoToolEntry | null {
  const normalized = slug.trim().toLowerCase();
  return SEO_TOOLS.find((tool) => tool.slug === normalized) ?? null;
}

export function getUtmPresetsCatalog(): UtmPresetsCatalog {
  return UTM_PRESETS;
}

/**
 * Safely serializes a JSON-LD object for embedding inside <script type="application/ld+json">.
 * Escapes HTML/script-breaking characters (<, >, &, U+2028, U+2029).
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function buildToolsHubJsonLd(input: {
  publicBaseUrl: string;
  appName: string;
}): Record<string, unknown> {
  const origin = input.publicBaseUrl.replace(/\/$/, "");
  const tools = getSeoToolsCatalog();
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: `Free Creator Tools | ${input.appName}`,
        description: `Zero-sign-up creator utilities built by ${input.appName}: QR code generator, UTM builder, bio link checker, vCard generator, and username checker.`,
        url: `${origin}/tools`,
      },
      {
        "@type": "ItemList",
        itemListElement: tools.map((tool, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: tool.name,
          url: `${origin}/tools/${encodeURIComponent(tool.slug)}`,
        })),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: input.appName, item: `${origin}/` },
          { "@type": "ListItem", position: 2, name: "Free Tools", item: `${origin}/tools` },
        ],
      },
    ],
  };
}

export function buildToolPageJsonLd(input: {
  tool: SeoToolEntry;
  publicBaseUrl: string;
  appName: string;
}): Record<string, unknown> {
  const origin = input.publicBaseUrl.replace(/\/$/, "");
  const toolUrl = `${origin}/tools/${encodeURIComponent(input.tool.slug)}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebApplication",
        name: input.tool.name,
        description: input.tool.seoDescription,
        url: toolUrl,
        applicationCategory: "UtilitiesApplication",
        operatingSystem: "Any",
        isAccessibleForFree: true,
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
        },
        publisher: {
          "@type": "Organization",
          name: input.appName,
          url: `${origin}/`,
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: input.appName, item: `${origin}/` },
          { "@type": "ListItem", position: 2, name: "Free Tools", item: `${origin}/tools` },
          { "@type": "ListItem", position: 3, name: input.tool.shortName, item: toolUrl },
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: input.tool.faqs.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: faq.answer,
          },
        })),
      },
    ],
  };
}
