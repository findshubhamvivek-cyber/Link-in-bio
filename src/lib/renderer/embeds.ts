import embedProvidersData from "../../../data/embed-providers.json";

export type MediaProviderId = "youtube" | "spotify" | "vimeo";
export type MediaAspectRatio = "16:9" | "compact" | "tall";

export interface EmbedProviderSpec {
  id: MediaProviderId;
  label: string;
  frameOrigin: string;
  sandbox: string;
  defaultAspectRatio: MediaAspectRatio;
}

const PROVIDERS = embedProvidersData as EmbedProviderSpec[];
const PROVIDER_BY_ID = new Map<MediaProviderId, EmbedProviderSpec>(
  PROVIDERS.map((provider) => [provider.id, provider])
);

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_KIND_REGEX = /^(track|album|playlist|episode|show)$/;
const SPOTIFY_ID_REGEX = /^[A-Za-z0-9]{22}$/;
const VIMEO_ID_REGEX = /^\d{1,15}$/;

export interface ParsedMediaEmbed {
  provider: MediaProviderId;
  embedUrl: string;
  sourceUrl: string;
  aspectRatio: MediaAspectRatio;
}

export function getEmbedProviders(): EmbedProviderSpec[] {
  return PROVIDERS;
}

export function getEmbedProviderSpec(provider: MediaProviderId): EmbedProviderSpec {
  const spec = PROVIDER_BY_ID.get(provider);
  if (!spec) {
    throw new Error(`Unsupported embed provider: ${provider}`);
  }
  return spec;
}

export function getAllowedFrameOrigins(): string[] {
  return PROVIDERS.map((provider) => provider.frameOrigin);
}

/**
 * Strictly parses a user-supplied share or embed URL into an allow-listed iframe embed URL.
 * Never returns raw provider HTML and rejects every host/path outside the allow-list.
 */
export function parseAllowedMediaUrl(rawUrl: string): ParsedMediaEmbed {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Enter a valid https:// URL from YouTube, Spotify, or Vimeo.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Media URLs must use https:// or http://.");
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);

  // YouTube
  if (
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "m.youtube.com" ||
    host === "youtu.be" ||
    host === "www.youtube-nocookie.com" ||
    host === "youtube-nocookie.com"
  ) {
    let videoId: string | null = null;
    if (host === "youtu.be") {
      videoId = segments[0] ?? null;
    } else if (segments[0] === "watch") {
      videoId = parsed.searchParams.get("v");
    } else if (segments[0] === "embed" || segments[0] === "shorts" || segments[0] === "live") {
      videoId = segments[1] ?? null;
    }

    if (!videoId || !YOUTUBE_ID_REGEX.test(videoId)) {
      throw new Error("Could not extract a valid YouTube video ID from that URL.");
    }

    const spec = getEmbedProviderSpec("youtube");
    return {
      provider: "youtube",
      embedUrl: `${spec.frameOrigin}/embed/${videoId}`,
      sourceUrl: parsed.toString(),
      aspectRatio: "16:9",
    };
  }

  // Spotify
  if (host === "open.spotify.com") {
    const normalizedSegments = segments[0]?.startsWith("intl-")
      ? segments.slice(1)
      : segments;
    const withoutEmbed =
      normalizedSegments[0] === "embed" ? normalizedSegments.slice(1) : normalizedSegments;
    const kind = withoutEmbed[0] ?? "";
    const itemId = withoutEmbed[1] ?? "";

    if (!SPOTIFY_KIND_REGEX.test(kind) || !SPOTIFY_ID_REGEX.test(itemId)) {
      throw new Error(
        "Spotify URL must link to a track, album, playlist, episode, or show."
      );
    }

    const spec = getEmbedProviderSpec("spotify");
    const aspectRatio: MediaAspectRatio =
      kind === "track" || kind === "episode" ? "compact" : "tall";
    return {
      provider: "spotify",
      embedUrl: `${spec.frameOrigin}/embed/${kind}/${itemId}`,
      sourceUrl: parsed.toString(),
      aspectRatio,
    };
  }

  // Vimeo
  if (host === "vimeo.com" || host === "www.vimeo.com" || host === "player.vimeo.com") {
    const candidateId =
      host === "player.vimeo.com" && segments[0] === "video"
        ? segments[1]
        : segments[segments.length - 1];

    if (!candidateId || !VIMEO_ID_REGEX.test(candidateId)) {
      throw new Error("Could not extract a valid Vimeo video ID from that URL.");
    }

    const spec = getEmbedProviderSpec("vimeo");
    return {
      provider: "vimeo",
      embedUrl: `${spec.frameOrigin}/video/${candidateId}`,
      sourceUrl: parsed.toString(),
      aspectRatio: "16:9",
    };
  }

  throw new Error(
    "Only YouTube, Spotify, and Vimeo URLs are supported for embedded media."
  );
}

export function isAllowListedEmbedUrl(provider: MediaProviderId, embedUrl: string): boolean {
  try {
    const reparsed = parseAllowedMediaUrl(embedUrl);
    return reparsed.provider === provider && reparsed.embedUrl === embedUrl;
  } catch {
    return false;
  }
}
