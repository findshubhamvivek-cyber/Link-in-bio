export interface UtmBuildInput {
  baseUrl: string;
  source?: string;
  medium?: string;
  campaign?: string;
  term?: string;
  content?: string;
  id?: string;
  lowercase?: boolean;
  replaceSpacesWithUnderscores?: boolean;
}

export interface UtmParamEntry {
  key: string;
  value: string;
}

export type UtmBuildResult =
  | {
      ok: true;
      finalUrl: string;
      normalizedBaseUrl: string;
      utmParams: UtmParamEntry[];
      preservedParams: UtmParamEntry[];
      hash: string;
    }
  | {
      ok: false;
      error: string;
    };

const BARE_DOMAIN_PATTERN =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+(?:[/:?#].*)?$/;

function sanitizeUtmValue(
  raw: string | undefined,
  options: { lowercase: boolean; replaceSpacesWithUnderscores: boolean }
): string {
  if (!raw) return "";
  let value = raw.trim();
  if (!value) return "";
  if (options.replaceSpacesWithUnderscores) {
    value = value.replace(/\s+/g, "_");
  }
  if (options.lowercase) {
    value = value.toLowerCase();
  }
  return value.slice(0, 200);
}

/**
 * Parses a destination URL safely, merges UTM parameters without clobbering existing
 * query parameters or #hash fragments, and rejects unsafe non-http(s) schemes.
 */
export function buildUtmUrl(input: UtmBuildInput): UtmBuildResult {
  const raw = input.baseUrl.trim();
  if (!raw) {
    return { ok: false, error: "Enter a destination URL to build your UTM link." };
  }

  let candidate = raw;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    if (!BARE_DOMAIN_PATTERN.test(candidate)) {
      return {
        ok: false,
        error: "Enter a valid website URL starting with https:// or http://.",
      };
    }
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      error: "Enter a valid website URL starting with https:// or http://.",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: "Only https:// and http:// URLs are supported.",
    };
  }

  const normalizeOpts = {
    lowercase: input.lowercase ?? true,
    replaceSpacesWithUnderscores: input.replaceSpacesWithUnderscores ?? true,
  };

  const utmEntries: Array<[string, string]> = [
    ["utm_source", sanitizeUtmValue(input.source, normalizeOpts)],
    ["utm_medium", sanitizeUtmValue(input.medium, normalizeOpts)],
    ["utm_campaign", sanitizeUtmValue(input.campaign, normalizeOpts)],
    ["utm_term", sanitizeUtmValue(input.term, normalizeOpts)],
    ["utm_content", sanitizeUtmValue(input.content, normalizeOpts)],
    ["utm_id", sanitizeUtmValue(input.id, normalizeOpts)],
  ];

  const utmKeySet = new Set(utmEntries.map(([k]) => k));
  const preservedParams: UtmParamEntry[] = [];
  parsed.searchParams.forEach((value, key) => {
    if (!utmKeySet.has(key)) {
      preservedParams.push({ key, value });
    }
  });

  const utmParams: UtmParamEntry[] = [];
  for (const [key, value] of utmEntries) {
    if (value) {
      parsed.searchParams.set(key, value);
      utmParams.push({ key, value });
    } else {
      parsed.searchParams.delete(key);
    }
  }

  return {
    ok: true,
    finalUrl: parsed.toString(),
    normalizedBaseUrl: `${parsed.origin}${parsed.pathname}`,
    utmParams,
    preservedParams,
    hash: parsed.hash,
  };
}
