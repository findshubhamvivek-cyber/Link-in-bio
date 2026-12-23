import embedProvidersData from "../../../data/embed-providers.json";
import { DESIGN_TOKENS } from "@/config/design-tokens";

export type MediaProviderId =
  | "youtube"
  | "spotify"
  | "vimeo"
  | "apple_music"
  | "soundcloud"
  | "twitch"
  | "tiktok"
  | "bandcamp"
  | "audiomack";

export type MediaAspectRatio = "16:9" | "compact" | "tall";

export interface EmbedProviderSpec {
  id: MediaProviderId;
  label: string;
  frameOrigin: string;
  sandbox: string;
  defaultAspectRatio: MediaAspectRatio;
  placeholder?: string;
}

const PROVIDERS = embedProvidersData as EmbedProviderSpec[];
const PROVIDER_BY_ID = new Map<MediaProviderId, EmbedProviderSpec>(
  PROVIDERS.map((provider) => [provider.id, provider])
);

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_KIND_REGEX = /^(track|album|playlist|episode|show)$/;
const SPOTIFY_ID_REGEX = /^[A-Za-z0-9]{22}$/;
const VIMEO_ID_REGEX = /^\d{1,15}$/;
const APPLE_MUSIC_PATH_REGEX = /^\/[a-z]{2}\/(album|playlist|song|station|music-video)\/[a-zA-Z0-9%._~/-]+$/;
const SOUNDCLOUD_PATH_REGEX = /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+){1,2}$/;
const TWITCH_CHANNEL_REGEX = /^[a-zA-Z0-9_]{3,32}$/;
const TWITCH_VIDEO_REGEX = /^\d{5,20}$/;
const TIKTOK_VIDEO_REGEX = /^\d{8,24}$/;
const BANDCAMP_ID_REGEX = /^\d{5,20}$/;
const AUDIOMACK_KIND_REGEX = /^(song|album|playlist)$/;
const AUDIOMACK_SEGMENT_REGEX = /^[a-zA-Z0-9_-]{1,120}$/;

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
 * Resolves the final iframe src for rendering (e.g. injecting Twitch's required `parent` host
 * derived dynamically from the public base URL rather than hardcoding a hostname).
 */
export function resolveEmbedRenderSrc(
  provider: MediaProviderId,
  embedUrl: string,
  publicBaseUrl: string
): string {
  if (provider !== "twitch") {
    return embedUrl;
  }
  try {
    const parsed = new URL(embedUrl);
    const parentHost = new URL(publicBaseUrl).hostname;
    if (parentHost && !parsed.searchParams.has("parent")) {
      parsed.searchParams.set("parent", parentHost);
    }
    return parsed.toString();
  } catch {
    return embedUrl;
  }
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
    throw new Error(
      `Enter a valid https:// URL from a supported provider (${PROVIDERS.map((p) => p.label).join(", ")}).`
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Media URLs must use https:// or http://.");
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);

  // 1. YouTube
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

  // 2. Spotify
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

  // 3. Vimeo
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

  // 4. Apple Music
  if (host === "music.apple.com" || host === "embed.music.apple.com") {
    if (!APPLE_MUSIC_PATH_REGEX.test(parsed.pathname)) {
      throw new Error("Apple Music URL must link to an album, playlist, song, or station.");
    }
    const spec = getEmbedProviderSpec("apple_music");
    const kind = segments[1] ?? "";
    const songParam = parsed.searchParams.get("i");
    const querySuffix = songParam && /^\d{4,18}$/.test(songParam) ? `?i=${songParam}` : "";
    const aspectRatio: MediaAspectRatio =
      kind === "song" || Boolean(querySuffix) ? "compact" : "tall";
    return {
      provider: "apple_music",
      embedUrl: `${spec.frameOrigin}${parsed.pathname}${querySuffix}`,
      sourceUrl: parsed.toString(),
      aspectRatio,
    };
  }

  // 5. SoundCloud
  if (host === "soundcloud.com" || host === "www.soundcloud.com" || host === "w.soundcloud.com") {
    const spec = getEmbedProviderSpec("soundcloud");
    if (host === "w.soundcloud.com" && parsed.pathname === "/player/") {
      const innerUrl = parsed.searchParams.get("url");
      if (!innerUrl) {
        throw new Error("SoundCloud player URL is missing a track or playlist target.");
      }
      const reparsedInner = parseAllowedMediaUrl(innerUrl);
      if (reparsedInner.provider !== "soundcloud") {
        throw new Error("SoundCloud player URL must target soundcloud.com.");
      }
      return reparsedInner;
    }

    if (!SOUNDCLOUD_PATH_REGEX.test(parsed.pathname)) {
      throw new Error("SoundCloud URL must link to an artist track or set.");
    }

    const cleanTarget = `${parsed.protocol}//soundcloud.com${parsed.pathname}`;
    const brandParam = encodeURIComponent(DESIGN_TOKENS.brand);
    return {
      provider: "soundcloud",
      embedUrl: `${spec.frameOrigin}/player/?url=${encodeURIComponent(cleanTarget)}&color=${brandParam}&auto_play=false&hide_related=true&show_comments=false`,
      sourceUrl: cleanTarget,
      aspectRatio: segments[1] === "sets" ? "tall" : "compact",
    };
  }

  // 6. Twitch
  if (host === "twitch.tv" || host === "www.twitch.tv" || host === "player.twitch.tv") {
    const spec = getEmbedProviderSpec("twitch");
    if (host === "player.twitch.tv") {
      const video = parsed.searchParams.get("video");
      const channel = parsed.searchParams.get("channel");
      if (video && TWITCH_VIDEO_REGEX.test(video)) {
        return {
          provider: "twitch",
          embedUrl: `${spec.frameOrigin}/?video=${video}&autoplay=false`,
          sourceUrl: parsed.toString(),
          aspectRatio: "16:9",
        };
      }
      if (channel && TWITCH_CHANNEL_REGEX.test(channel)) {
        return {
          provider: "twitch",
          embedUrl: `${spec.frameOrigin}/?channel=${channel}&autoplay=false`,
          sourceUrl: parsed.toString(),
          aspectRatio: "16:9",
        };
      }
      throw new Error("Twitch player URL must include a valid channel or video ID.");
    }

    if (segments[0] === "videos" && segments[1] && TWITCH_VIDEO_REGEX.test(segments[1])) {
      return {
        provider: "twitch",
        embedUrl: `${spec.frameOrigin}/?video=${segments[1]}&autoplay=false`,
        sourceUrl: parsed.toString(),
        aspectRatio: "16:9",
      };
    }

    if (segments.length === 1 && TWITCH_CHANNEL_REGEX.test(segments[0])) {
      return {
        provider: "twitch",
        embedUrl: `${spec.frameOrigin}/?channel=${segments[0]}&autoplay=false`,
        sourceUrl: parsed.toString(),
        aspectRatio: "16:9",
      };
    }

    throw new Error("Twitch URL must link to a channel or /videos/<id>.");
  }

  // 7. TikTok
  if (host === "tiktok.com" || host === "www.tiktok.com") {
    const spec = getEmbedProviderSpec("tiktok");
    let videoId: string | null = null;
    if (segments[0] === "embed" && segments[1] === "v2" && segments[2]) {
      videoId = segments[2];
    } else if (segments[1] === "video" && segments[2]) {
      videoId = segments[2];
    }

    if (!videoId || !TIKTOK_VIDEO_REGEX.test(videoId)) {
      throw new Error("TikTok URL must link to a video (/@user/video/<id>).");
    }

    return {
      provider: "tiktok",
      embedUrl: `${spec.frameOrigin}/embed/v2/${videoId}`,
      sourceUrl: parsed.toString(),
      aspectRatio: "tall",
    };
  }

  // 8. Bandcamp (strict EmbeddedPlayer URL with album or track ID)
  if (host === "bandcamp.com" || host === "www.bandcamp.com") {
    const spec = getEmbedProviderSpec("bandcamp");
    const albumMatch = /\/EmbeddedPlayer\/(?:.*\/)?album=(\d{5,20})/.exec(parsed.pathname);
    const trackMatch = /\/EmbeddedPlayer\/(?:.*\/)?track=(\d{5,20})/.exec(parsed.pathname);
    if (albumMatch && BANDCAMP_ID_REGEX.test(albumMatch[1])) {
      return {
        provider: "bandcamp",
        embedUrl: `${spec.frameOrigin}/EmbeddedPlayer/album=${albumMatch[1]}/size=small/transparent=true/`,
        sourceUrl: parsed.toString(),
        aspectRatio: "compact",
      };
    }
    if (trackMatch && BANDCAMP_ID_REGEX.test(trackMatch[1])) {
      return {
        provider: "bandcamp",
        embedUrl: `${spec.frameOrigin}/EmbeddedPlayer/track=${trackMatch[1]}/size=small/transparent=true/`,
        sourceUrl: parsed.toString(),
        aspectRatio: "compact",
      };
    }
    throw new Error(
      "Bandcamp URL must be an EmbeddedPlayer album or track URL (bandcamp.com/EmbeddedPlayer/album=...)."
    );
  }

  // 9. Audiomack
  if (host === "audiomack.com" || host === "www.audiomack.com") {
    const spec = getEmbedProviderSpec("audiomack");
    const normalized = segments[0] === "embed" ? segments.slice(1) : segments;
    const artist = normalized[0] ?? "";
    const kind = normalized[1] ?? "";
    const slug = normalized[2] ?? "";

    if (
      !AUDIOMACK_SEGMENT_REGEX.test(artist) ||
      !AUDIOMACK_KIND_REGEX.test(kind) ||
      !AUDIOMACK_SEGMENT_REGEX.test(slug)
    ) {
      throw new Error("Audiomack URL must link to /<artist>/song/<slug> or album/playlist.");
    }

    return {
      provider: "audiomack",
      embedUrl: `${spec.frameOrigin}/embed/${artist}/${kind}/${slug}`,
      sourceUrl: parsed.toString(),
      aspectRatio: kind === "song" ? "compact" : "tall",
    };
  }

  throw new Error(
    `Only allow-listed embed providers are supported (${PROVIDERS.map((p) => p.label).join(", ")}).`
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
