import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEmbedProviderSpec, resolveEmbedRenderSrc } from "@/lib/renderer/embeds";
import {
  getTrackingPixelProviders,
  hasActiveTrackingPixels,
} from "@/lib/renderer/pixels";
import { getShaderPresetById } from "@/lib/renderer/presets";
import {
  buildProfileViewModel,
  formatFileSize,
  SOCIAL_LABELS,
  type ProfileRenderModelInput,
  type RenderableBlock,
  type RenderNode,
} from "@/lib/renderer/view-model";
import type {
  AnnounceBlockData,
  CalendarBlockData,
  CountdownBlockData,
  CustomStyles,
  DividerBlockData,
  FaqBlockData,
  FileDownloadBlockData,
  FolderBlockData,
  FormBlockData,
  InstagramBlockData,
  LinkBlockData,
  MarqueeBlockData,
  MediaBlockData,
  QuoteBlockData,
  ResumeBlockData,
  SocialsBlockData,
  TestimonialsBlockData,
  TextBlockData,
  ThemeConfig,
  TimelineBlockData,
  TrackingPixelsConfig,
} from "@/lib/schemas/bio";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildNeutralCssVars(): string {
  return [
    `--ll-bg: ${DESIGN_TOKENS.canvas}`,
    `--ll-bg-image: none`,
    `--ll-bg-desktop: ${DESIGN_TOKENS.canvas}`,
    `--ll-banner-bg: ${DESIGN_TOKENS.brand}`,
    `--ll-surface: ${DESIGN_TOKENS.canvas}`,
    `--ll-surface-subtle: ${DESIGN_TOKENS.surface}`,
    `--ll-ink: ${DESIGN_TOKENS.ink}`,
    `--ll-ink-muted: ${DESIGN_TOKENS.inkSecondary}`,
    `--ll-accent: ${DESIGN_TOKENS.brand}`,
    `--ll-border: ${DESIGN_TOKENS.border}`,
    `--ll-border-strong: ${DESIGN_TOKENS.borderStrong}`,
    `--ll-border-hover: ${DESIGN_TOKENS.borderHover}`,
    `--ll-badge-bg: ${DESIGN_TOKENS.ink}`,
    `--ll-badge-ink: ${DESIGN_TOKENS.canvas}`,
    `--ll-font: ${DESIGN_TOKENS.fontSans}`,
  ].join("; ");
}

export function buildThemeCssVarsMap(
  theme: ThemeConfig,
  mode: "FULL" | "LITE"
): Record<string, string> {
  if (mode === "LITE") {
    return {
      "--ll-bg": DESIGN_TOKENS.canvas,
      "--ll-bg-image": "none",
      "--ll-bg-desktop": DESIGN_TOKENS.canvas,
      "--ll-banner-bg": DESIGN_TOKENS.brand,
      "--ll-surface": DESIGN_TOKENS.canvas,
      "--ll-surface-subtle": DESIGN_TOKENS.surface,
      "--ll-ink": DESIGN_TOKENS.ink,
      "--ll-ink-muted": DESIGN_TOKENS.inkSecondary,
      "--ll-accent": DESIGN_TOKENS.brand,
      "--ll-border": DESIGN_TOKENS.border,
      "--ll-border-strong": DESIGN_TOKENS.borderStrong,
      "--ll-border-hover": DESIGN_TOKENS.borderHover,
      "--ll-badge-bg": DESIGN_TOKENS.ink,
      "--ll-badge-ink": DESIGN_TOKENS.canvas,
      "--ll-font": DESIGN_TOKENS.fontSans,
    };
  }

  const fontStack =
    theme.fontPair === "editorial"
      ? DESIGN_TOKENS.fontEditorial
      : theme.fontPair === "mono"
        ? DESIGN_TOKENS.fontMono
        : DESIGN_TOKENS.fontSans;

  let bgColor: string = DESIGN_TOKENS.canvas;
  let bgImage = "none";

  if (theme.backgroundMode === "solid" && /^#[0-9a-fA-F]{6}$/.test(theme.backgroundValue)) {
    bgColor = theme.backgroundValue;
  } else if (theme.backgroundMode === "gradient") {
    bgImage = theme.backgroundValue;
  } else if (theme.backgroundMode === "image") {
    const scrimPct = Math.round((theme.imageScrimOpacity ?? 0.35) * 100);
    const scrimBottomPct = Math.min(92, scrimPct + 12);
    bgImage = `linear-gradient(color-mix(in srgb, ${theme.surfaceColor} ${scrimPct}%, transparent), color-mix(in srgb, ${theme.surfaceColor} ${scrimBottomPct}%, transparent)), url("${theme.backgroundValue}")`;
  } else if (theme.backgroundMode === "split") {
    const topColor = /^#[0-9a-fA-F]{6}$/.test(theme.backgroundValue)
      ? theme.backgroundValue
      : theme.surfaceColor;
    const bottomColor = theme.splitSecondaryColor ?? theme.surfaceColor;
    bgColor = bottomColor;
    bgImage = `linear-gradient(180deg, ${topColor} 0%, ${topColor} 38%, ${bottomColor} 38%, ${bottomColor} 100%)`;
  } else if (theme.backgroundMode === "animated") {
    const preset = getShaderPresetById(theme.animatedPreset ?? theme.backgroundValue);
    if (preset) {
      bgColor = preset.fallbackColor;
      const [c1, c2, c3, c4] = preset.stops;
      bgImage = `radial-gradient(at 15% 20%, ${c1} 0%, transparent 55%), radial-gradient(at 85% 25%, ${c3} 0%, transparent 55%), linear-gradient(135deg, ${c2} 0%, ${c4} 50%, ${c1} 100%)`;
    }
  }

  const bannerBg = theme.bannerImageUrl
    ? `url("${theme.bannerImageUrl}") center/cover no-repeat`
    : theme.bannerColor || theme.accentColor;

  return {
    "--ll-bg": bgColor,
    "--ll-bg-image": bgImage,
    "--ll-bg-desktop": theme.desktopBackgroundColor ?? bgColor,
    "--ll-banner-bg": bannerBg,
    "--ll-scrim-opacity": String(theme.imageScrimOpacity ?? 0.35),
    "--ll-surface": theme.surfaceColor,
    "--ll-surface-subtle": `color-mix(in srgb, ${theme.surfaceColor} 92%, ${theme.textColor} 8%)`,
    "--ll-ink": theme.textColor,
    "--ll-ink-muted": theme.mutedTextColor,
    "--ll-accent": theme.accentColor,
    "--ll-border": theme.borderColor,
    "--ll-border-strong": `color-mix(in srgb, ${theme.borderColor} 75%, ${theme.textColor} 25%)`,
    "--ll-border-hover": `color-mix(in srgb, ${theme.borderColor} 60%, ${theme.textColor} 40%)`,
    "--ll-badge-bg": DESIGN_TOKENS.ink,
    "--ll-badge-ink": DESIGN_TOKENS.canvas,
    "--ll-font": fontStack,
  };
}

function serializeCssVars(vars: Record<string, string>): string {
  return Object.entries(vars)
    .map(([k, v]) => `${k}: ${v}`)
    .join("; ");
}

function buildCustomBlockInlineStyle(styles: CustomStyles | null, isLite: boolean): string {
  if (isLite || !styles) return "";
  const parts: string[] = [];
  if (styles.backgroundColor) parts.push(`background-color:${styles.backgroundColor}`);
  if (styles.textColor) parts.push(`color:${styles.textColor}`);
  if (styles.borderColor) parts.push(`border-color:${styles.borderColor}`);
  return parts.length > 0 ? ` style="${escapeHtml(parts.join(";"))}"` : "";
}

function resolveBlockRadiusClass(
  block: RenderableBlock,
  defaultRadiusClass: string,
  isLite: boolean
): string {
  if (isLite || !block.customStyles?.radius) return defaultRadiusClass;
  if (block.customStyles.radius === "pill") return "ll-radius-pill";
  if (block.customStyles.radius === "md") return "ll-radius-md";
  return "ll-radius-lg";
}

export const PUBLIC_BIO_CRITICAL_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{background-color:var(--ll-bg);background-image:var(--ll-bg-image);background-size:cover;background-position:center;background-attachment:fixed;color:var(--ll-ink);font-family:var(--ll-font);-webkit-font-smoothing:antialiased;line-height:1.5}
.ll-bg-animated{background-size:180% 180%;animation:llShaderShift 18s ease-in-out infinite alternate}
@keyframes llShaderShift{0%{background-position:0% 50%}100%{background-position:100% 50%}}
@media (prefers-reduced-motion:reduce){.ll-bg-animated,.ll-marquee-track,.ll-fx-pulse{animation:none!important}}
@media (min-width:768px){body.ll-has-desktop-bg{background-color:var(--ll-bg-desktop);background-image:none}}
.ll-bio-shell{min-height:100vh;display:flex;justify-content:center;padding:40px 20px 72px}
.ll-bio-container{width:100%;max-width:560px;display:flex;flex-direction:column;gap:22px}
.ll-sheet{background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:24px;padding:24px 20px;box-shadow:0 10px 30px rgba(0,0,0,0.07)}
.ll-bio-header{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px}
.ll-header-banner{overflow:hidden;border-radius:20px;background:var(--ll-surface);border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.06);padding-bottom:24px}
.ll-banner-cover{width:100%;height:124px;background:var(--ll-banner-bg)}
.ll-header-banner .ll-bio-avatar{margin-top:-48px;border:4px solid var(--ll-surface)}
.ll-header-banner .ll-bio-name,.ll-header-banner .ll-bio-tagline{padding:0 20px}
.ll-header-business{flex-direction:row;align-items:center;text-align:left;gap:16px;padding:18px 20px;border-radius:20px;background:var(--ll-surface);border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.05)}
.ll-header-business .ll-bio-avatar{width:72px;height:72px;flex-shrink:0}
.ll-header-business-body{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.ll-header-business .ll-bio-name{margin:0;font-size:21px}
.ll-header-business .ll-header-actions{justify-content:flex-start}
.ll-header-headshot{position:relative;overflow:hidden;border-radius:24px;min-height:240px;justify-content:flex-end;padding:28px 20px 24px;background:var(--ll-banner-bg);color:var(--ll-badge-ink);border:1px solid var(--ll-border);box-shadow:0 12px 30px rgba(0,0,0,0.12)}
.ll-headshot-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ll-headshot-scrim{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0.08) 0%,rgba(0,0,0,0.68) 100%)}
.ll-header-headshot>*:not(.ll-headshot-bg):not(.ll-headshot-scrim){position:relative;z-index:1}
.ll-header-headshot .ll-bio-name{color:var(--ll-badge-ink)}
.ll-header-headshot .ll-bio-handle,.ll-header-headshot .ll-bio-tagline{color:rgba(255,255,255,0.88)}
.ll-bio-avatar{width:96px;height:96px;border-radius:999px;object-fit:cover;border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.08);background:var(--ll-surface)}
.ll-bio-avatar-fallback{display:grid;place-items:center;background:var(--ll-surface-subtle);color:var(--ll-ink);font-weight:700;font-size:28px;letter-spacing:-0.02em}
.ll-bio-name{margin:8px 0 0;font-size:26px;font-weight:700;letter-spacing:-0.025em;line-height:1.2}
.ll-bio-handle{margin:0;font-size:14px;color:var(--ll-ink-muted);font-weight:500}
.ll-bio-tagline{margin:6px 0 0;max-width:440px;font-size:15px;color:var(--ll-ink-muted);line-height:1.6}
.ll-header-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:8px}
.ll-share-pill{appearance:none;border:1px solid var(--ll-border);background:var(--ll-surface);color:var(--ll-ink);border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;transition:transform .15s ease,box-shadow .15s ease}
.ll-share-pill:hover{box-shadow:0 4px 12px rgba(0,0,0,0.08)}
.ll-share-pill-accent{background:var(--ll-accent);border-color:var(--ll-accent);color:var(--ll-badge-ink)}
.ll-tab-bar{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;padding:6px;border-radius:999px;background:var(--ll-surface-subtle);border:1px solid var(--ll-border)}
.ll-tab-pill{appearance:none;border:0;background:transparent;color:var(--ll-ink-muted);text-decoration:none;border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;transition:background .15s ease,color .15s ease}
.ll-tab-pill[aria-selected="true"]{background:var(--ll-surface);color:var(--ll-ink);box-shadow:0 2px 8px rgba(0,0,0,0.08)}
.ll-tab-panel[hidden]{display:none}
.ll-bio-blocks{display:flex;flex-direction:column;gap:12px}
.ll-bio-empty{text-align:center;color:var(--ll-ink-muted);font-size:14px;padding:24px;border:1px dashed var(--ll-border);border-radius:16px}
.ll-link-card{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:16px 20px;text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease;overflow:hidden}
.ll-link-compact{padding:11px 16px}
.ll-link-centered{justify-content:center;text-align:center}
.ll-link-centered .ll-link-text{align-items:center}
.ll-link-callout{border-left:4px solid var(--ll-accent)!important}
.ll-link-minimal{background:transparent!important;border:0!important;border-bottom:1px solid var(--ll-border)!important;border-radius:0!important;box-shadow:none!important;padding:12px 4px}
.ll-link-image-btn{position:relative;min-height:132px;align-items:flex-end;padding:16px 18px;color:var(--ll-badge-ink)}
.ll-link-image-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ll-link-image-scrim{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0.1) 0%,rgba(0,0,0,0.68) 100%)}
.ll-link-image-btn>*:not(.ll-link-image-bg):not(.ll-link-image-scrim){position:relative;z-index:1}
.ll-link-image-btn .ll-link-subtitle{color:rgba(255,255,255,0.85)}
.ll-link-highlight{flex-direction:column;align-items:stretch;justify-content:flex-start;padding:0}
.ll-link-highlight-body{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px}
.ll-link-highlight-img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;border-bottom:1px solid var(--ll-border)}
.ll-link-thumb{width:48px;height:48px;border-radius:10px;object-fit:cover;flex-shrink:0;border:1px solid var(--ll-border)}
.ll-link-thumb-placeholder{width:48px;height:48px;border-radius:10px;flex-shrink:0;background:var(--ll-surface-subtle);border:1px solid var(--ll-border);display:grid;place-items:center;color:var(--ll-accent);font-weight:700;font-size:15px}
.ll-link-grid{display:grid;gap:12px}
.ll-link-grid-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.ll-link-grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.ll-link-grid-card{flex-direction:column;align-items:stretch;justify-content:flex-start;padding:0;text-align:left;gap:0}
.ll-link-grid-media{width:100%;aspect-ratio:4/3;object-fit:cover;display:block;background:var(--ll-surface-subtle);border-bottom:1px solid var(--ll-border)}
.ll-link-grid-fallback{width:100%;aspect-ratio:4/3;display:grid;place-items:center;background:var(--ll-surface-subtle);border-bottom:1px solid var(--ll-border);color:var(--ll-accent);font-weight:700;font-size:20px}
.ll-link-grid-body{padding:12px 14px;display:flex;flex-direction:column;gap:2px}
.ll-carousel{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px;-webkit-overflow-scrolling:touch}
.ll-carousel .ll-link-grid-card{flex:0 0 76%;scroll-snap-align:start}
.ll-link-badge{display:inline-block;margin-top:4px;width:fit-content;padding:2px 8px;border-radius:999px;background:var(--ll-surface-subtle);color:var(--ll-accent);font-size:11px;font-weight:700}
.ll-btn-shadow{box-shadow:0 4px 16px rgba(0,0,0,0.06)}
.ll-btn-shadow:hover{transform:translateY(-1px);box-shadow:0 8px 24px rgba(0,0,0,0.10);border-color:var(--ll-border-strong)}
.ll-btn-outline{background:transparent;border:1.5px solid var(--ll-ink)}
.ll-btn-outline:hover{background:var(--ll-surface-subtle)}
.ll-btn-flat{background:var(--ll-surface-subtle);border-color:transparent}
.ll-btn-flat:hover{border-color:var(--ll-border)}
.ll-btn-concave{background:linear-gradient(180deg,var(--ll-surface-subtle) 0%,var(--ll-surface) 100%);box-shadow:inset 0 2px 5px rgba(0,0,0,0.08)}
.ll-btn-convex{background:linear-gradient(180deg,var(--ll-surface) 0%,var(--ll-surface-subtle) 100%);box-shadow:0 5px 14px rgba(0,0,0,0.08),inset 0 1px 0 rgba(255,255,255,0.75)}
.ll-btn-glass{background:color-mix(in srgb,var(--ll-surface) 70%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-color:color-mix(in srgb,var(--ll-border) 70%,transparent)}
.ll-btn-hard-shadow{box-shadow:4px 4px 0 var(--ll-ink)!important;border-color:var(--ll-ink)!important}
.ll-btn-hard-shadow:hover{transform:translate(-1px,-1px);box-shadow:5px 5px 0 var(--ll-ink)!important}
.ll-fx-lift:hover{transform:translateY(-3px)}
.ll-fx-glow:hover{box-shadow:0 0 0 3px color-mix(in srgb,var(--ll-accent) 26%,transparent),0 8px 22px rgba(0,0,0,0.09)}
@keyframes llPulseSoft{0%,100%{transform:scale(1)}50%{transform:scale(1.012)}}
.ll-fx-pulse{animation:llPulseSoft 3.6s ease-in-out infinite}
.ll-radius-md{border-radius:12px}
.ll-radius-lg{border-radius:16px}
.ll-radius-pill{border-radius:999px}
.ll-link-highlight.ll-radius-pill,.ll-link-grid-card.ll-radius-pill,.ll-link-image-btn.ll-radius-pill{border-radius:20px}
.ll-link-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.ll-link-title{font-size:15px;font-weight:600;letter-spacing:-0.01em;overflow-wrap:anywhere}
.ll-link-subtitle{font-size:13px;color:var(--ll-ink-muted);overflow-wrap:anywhere}
.ll-link-arrow{flex-shrink:0;color:var(--ll-accent);font-weight:600;font-size:16px}
.ll-socials-row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:4px 0}
.ll-social-pill{text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600;transition:background .15s ease,border-color .15s ease}
.ll-social-pill:hover{background:var(--ll-surface-subtle);border-color:var(--ll-border-hover)}
.ll-card-block{background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:16px;padding:18px 20px;box-shadow:0 4px 14px rgba(0,0,0,0.04)}
.ll-text-center{text-align:center}
.ll-text-heading{margin:0 0 6px;font-size:16px;font-weight:600;letter-spacing:-0.01em}
.ll-text-body{margin:0;font-size:14px;color:var(--ll-ink-muted);white-space:pre-wrap;line-height:1.6}
.ll-divider-line{display:flex;align-items:center;gap:12px;margin:6px 0;color:var(--ll-ink-muted);font-size:12px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase}
.ll-divider-line::before,.ll-divider-line::after{content:"";flex:1;height:1px;background:var(--ll-border)}
.ll-divider-space{height:20px}
.ll-media-card{overflow:hidden;border-radius:16px;border:1px solid var(--ll-border);background:var(--ll-surface);box-shadow:0 4px 16px rgba(0,0,0,0.06)}
.ll-media-title{padding:12px 16px;font-size:14px;font-weight:600;border-bottom:1px solid var(--ll-border)}
.ll-media-frame{width:100%;border:0;display:block}
.ll-media-16x9{aspect-ratio:16/9}
.ll-media-compact{height:152px}
.ll-media-tall{height:352px}
.ll-folder{border:1px solid var(--ll-border);border-radius:16px;background:var(--ll-surface);overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,0.05)}
.ll-folder-summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;cursor:pointer;font-weight:600;font-size:15px}
.ll-folder-summary::-webkit-details-marker{display:none}
.ll-folder-chevron{transition:transform .18s ease;color:var(--ll-accent);font-size:14px}
.ll-folder[open] .ll-folder-chevron{transform:rotate(180deg)}
.ll-folder-desc{display:block;font-size:13px;font-weight:400;color:var(--ll-ink-muted);margin-top:2px}
.ll-folder-body{display:flex;flex-direction:column;gap:10px;padding:14px 16px 16px;border-top:1px solid var(--ll-border)}
.ll-announce-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-radius:14px;background:var(--ll-accent);color:var(--ll-badge-ink);font-size:13px;font-weight:600}
.ll-announce-banner a{color:var(--ll-badge-ink);text-decoration:underline}
.ll-popup-card{position:fixed;right:16px;bottom:16px;z-index:45;max-width:340px;background:var(--ll-surface);border:1px solid var(--ll-border-strong);border-radius:18px;padding:16px 18px;box-shadow:0 16px 36px rgba(0,0,0,0.16)}
.ll-popup-card[hidden]{display:none}
.ll-countdown-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}
.ll-countdown-cell{padding:10px 6px;border-radius:12px;background:var(--ll-surface-subtle);border:1px solid var(--ll-border);text-align:center}
.ll-countdown-num{display:block;font-size:20px;font-weight:700;letter-spacing:-0.02em}
.ll-countdown-lbl{font-size:11px;color:var(--ll-ink-muted);text-transform:uppercase}
.ll-form{display:flex;flex-direction:column;gap:10px;margin-top:12px}
.ll-form-field{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:500}
.ll-form-input{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--ll-border-strong);background:var(--ll-surface);color:var(--ll-ink);font:inherit;font-size:14px}
.ll-form-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
.ll-form-btn{appearance:none;border:0;border-radius:999px;padding:11px 18px;background:var(--ll-accent);color:var(--ll-badge-ink);font:inherit;font-size:14px;font-weight:600;cursor:pointer}
.ll-form-status{margin:4px 0 0;font-size:13px;color:var(--ll-accent);font-weight:600}
.ll-faq-list{display:flex;flex-direction:column;gap:8px}
.ll-faq-item{border:1px solid var(--ll-border);border-radius:14px;background:var(--ll-surface);overflow:hidden}
.ll-faq-q{list-style:none;padding:14px 16px;font-size:14px;font-weight:600;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:10px}
.ll-faq-q::-webkit-details-marker{display:none}
.ll-faq-q span:last-child{transition:transform .16s ease}
.ll-faq-item[open] .ll-faq-q span:last-child{transform:rotate(45deg)}
.ll-faq-a{padding:0 16px 14px;font-size:13px;color:var(--ll-ink-muted);line-height:1.6}
.ll-quote{margin:0;border-left:3px solid var(--ll-accent);padding-left:14px}
.ll-quote-text{margin:0;font-size:16px;font-style:italic;line-height:1.55}
.ll-quote-cite{display:block;margin-top:8px;font-size:12px;font-style:normal;color:var(--ll-ink-muted);font-weight:600}
.ll-timeline{display:flex;flex-direction:column;gap:14px;border-left:2px solid var(--ll-border);padding-left:16px;margin-left:4px}
.ll-timeline-date{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--ll-accent)}
.ll-item-list{display:flex;flex-direction:column;gap:10px}
.ll-item-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding-top:10px;border-top:1px solid var(--ll-border)}
.ll-item-row:first-child{padding-top:0;border-top:0}
.ll-marquee{overflow:hidden;border:1px solid var(--ll-border);border-radius:999px;background:var(--ll-surface);padding:10px 0;white-space:nowrap}
.ll-marquee-track{display:inline-flex;gap:24px;padding-left:16px;animation:llMarquee 22s linear infinite;font-size:13px;font-weight:600}
.ll-marquee-slow .ll-marquee-track{animation-duration:34s}
.ll-marquee-fast .ll-marquee-track{animation-duration:13s}
@keyframes llMarquee{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}
.ll-stars{color:var(--ll-accent);font-size:13px;letter-spacing:1px}
.ll-bio-footer{margin-top:auto;padding-top:16px;display:flex;flex-direction:column;align-items:center;gap:12px}
.ll-lite-badge{position:sticky;bottom:16px;display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:var(--ll-badge-bg);color:var(--ll-badge-ink);text-decoration:none;font-size:13px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,0.16);transition:transform .15s ease}
.ll-lite-dot{width:8px;height:8px;border-radius:999px;background:var(--ll-accent)}
.ll-report-link{font-size:12px;color:var(--ll-ink-muted);text-decoration:none}
.ll-report-link:hover{text-decoration:underline}
.ll-consent-bar{position:fixed;left:16px;right:16px;bottom:16px;z-index:40;max-width:520px;margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-radius:16px;background:var(--ll-surface);border:1px solid var(--ll-border-strong);box-shadow:0 12px 32px rgba(0,0,0,0.14);font-size:13px;color:var(--ll-ink)}
.ll-consent-bar[hidden]{display:none}
.ll-consent-actions{display:flex;gap:8px;flex-shrink:0}
.ll-consent-btn{appearance:none;border-radius:999px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid var(--ll-border-strong);background:var(--ll-surface);color:var(--ll-ink)}
.ll-consent-btn-accept{background:var(--ll-accent);border-color:var(--ll-accent);color:var(--ll-badge-ink)}
@media (max-width:480px){.ll-link-grid-3{grid-template-columns:repeat(2,minmax(0,1fr))}}
`.trim();

// Base vanilla JS (~1.8 KB): share button, /_e beacon, and consent-gated pixels
export const PUBLIC_BIO_INLINE_SCRIPT = `
(function(){var s=document.querySelector('[data-ll-pid]');var pid=s&&s.getAttribute('data-ll-pid');var mode=(s&&s.getAttribute('data-ll-mode'))||'F';function beat(t,b){if(!pid)return;var p=JSON.stringify({p:pid,t:t,b:b||null,m:mode,r:document.referrer||''});if(navigator.sendBeacon){navigator.sendBeacon('/_e',new Blob([p],{type:'application/json'}));}else{fetch('/_e',{method:'POST',body:p,keepalive:true,credentials:'omit'}).catch(function(){});}}if(pid&&!s.hasAttribute('data-ll-no-beacon')){beat('v');}document.addEventListener('pointerdown',function(e){var a=e.target&&e.target.closest&&e.target.closest('[data-ll-block-id]');if(a&&pid&&!s.hasAttribute('data-ll-no-beacon')){beat('c',a.getAttribute('data-ll-block-id'));}});document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-ll-share]');if(!b)return;var u=window.location.href;if(navigator.share){navigator.share({url:u,title:document.title}).catch(function(){});return;}if(navigator.clipboard){navigator.clipboard.writeText(u).then(function(){var t=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=t;},1600);}).catch(function(){});}});var bar=document.querySelector('[data-ll-consent-bar]');if(bar){var loaded=false;function loadPx(){if(loaded)return;loaded=true;var ms=bar.getAttribute('data-ll-meta-src');var mi=bar.getAttribute('data-ll-meta-id');if(ms&&mi){var f=window.fbq=window.fbq||function(){f.callMethod?f.callMethod.apply(f,arguments):f.queue.push(arguments);};f.queue=f.queue||[];f.loaded=true;f.version='2.0';var sc=document.createElement('script');sc.async=true;sc.src=ms;document.head.appendChild(sc);f('init',mi);f('track','PageView');}var gs=bar.getAttribute('data-ll-ga-src');var gi=bar.getAttribute('data-ll-ga-id');if(gs&&gi){window.dataLayer=window.dataLayer||[];function gt(){window.dataLayer.push(arguments);}window.gtag=gt;var gsc=document.createElement('script');gsc.async=true;gsc.src=gs;document.head.appendChild(gsc);gt('js',new Date());gt('config',gi);}}var saved=null;try{saved=localStorage.getItem('ll_px_consent');}catch(_){}if(saved==='granted'){loadPx();}else if(saved!=='denied'){bar.removeAttribute('hidden');}bar.addEventListener('click',function(e){var act=e.target&&e.target.getAttribute&&e.target.getAttribute('data-ll-consent');if(!act)return;try{localStorage.setItem('ll_px_consent',act==='accept'?'granted':'denied');}catch(_){}bar.setAttribute('hidden','');if(act==='accept'){loadPx();}});}})();
`.trim();

const COUNTDOWN_MICRO_SCRIPT = `
(function(){var els=document.querySelectorAll('[data-ll-countdown]');if(!els.length)return;function tick(){var now=Date.now();els.forEach(function(el){var t=Date.parse(el.getAttribute('data-ll-countdown')||'');var d=Math.max(0,Math.floor((t-now)/1000));if(d<=0){el.textContent=el.getAttribute('data-ll-expired')||'Live now';return;}var days=Math.floor(d/86400),h=Math.floor((d%86400)/3600),m=Math.floor((d%3600)/60),s=d%60;var nums=el.querySelectorAll('[data-ll-cd-unit]');if(nums.length===4){nums[0].textContent=String(days);nums[1].textContent=String(h).padStart(2,'0');nums[2].textContent=String(m).padStart(2,'0');nums[3].textContent=String(s).padStart(2,'0');}});}tick();setInterval(tick,1000);})();
`.trim();

const TABS_POPUP_MICRO_SCRIPT = `
(function(){document.addEventListener('click',function(e){var tab=e.target&&e.target.closest&&e.target.closest('[data-ll-tab-id]');if(tab){e.preventDefault();var id=tab.getAttribute('data-ll-tab-id');document.querySelectorAll('[data-ll-tab-id]').forEach(function(t){t.setAttribute('aria-selected',t.getAttribute('data-ll-tab-id')===id?'true':'false');});document.querySelectorAll('[data-ll-tab-panel]').forEach(function(p){if(p.getAttribute('data-ll-tab-panel')===id){p.removeAttribute('hidden');}else{p.setAttribute('hidden','');}});var href=tab.getAttribute('href');if(href&&history.replaceState){history.replaceState(null,'',href);}}var x=e.target&&e.target.closest&&e.target.closest('[data-ll-popup-close]');if(x){var pop=x.closest('[data-ll-popup]');if(pop)pop.setAttribute('hidden','');}});})();
`.trim();

const FORM_MICRO_SCRIPT = `
(function(){document.addEventListener('submit',function(e){var f=e.target&&e.target.closest&&e.target.closest('[data-ll-form]');if(!f)return;e.preventDefault();var bid=f.getAttribute('data-ll-form');var st=f.querySelector('[data-ll-form-status]');var btn=f.querySelector('button[type="submit"]');var fd=new FormData(f);var ans={};var hp='';fd.forEach(function(v,k){if(k==='_hp'){hp=String(v);}else{ans[k]=String(v);}});if(btn)btn.disabled=true;fetch('/api/public/forms/'+encodeURIComponent(bid)+'/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers:ans,_hp:hp})}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});}).then(function(res){if(st)st.textContent=res.ok?(res.j.message||'Submitted.'):(res.j.error||'Could not submit.');if(res.ok)f.reset();}).catch(function(){if(st)st.textContent='Network error. Please retry.';}).finally(function(){if(btn)btn.disabled=false;});});})();
`.trim();

export function buildPublicBioInlineScript(features: {
  hasCountdown: boolean;
  hasTabs: boolean;
  hasPopup: boolean;
  hasForm: boolean;
}): string {
  const parts = [PUBLIC_BIO_INLINE_SCRIPT];
  if (features.hasCountdown) parts.push(COUNTDOWN_MICRO_SCRIPT);
  if (features.hasTabs || features.hasPopup) parts.push(TABS_POPUP_MICRO_SCRIPT);
  if (features.hasForm) parts.push(FORM_MICRO_SCRIPT);
  return parts.join("\n");
}

function renderLinkCardHtml(
  block: RenderableBlock,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  isGridItem = false
): string {
  if (!block.url) return "";
  const data = block.data as LinkBlockData;
  const openExternal = data.openInNewTab !== false;
  const externalAttrs = openExternal
    ? ' target="_blank" rel="noopener noreferrer nofollow"'
    : "";
  const blockAttr = ` data-ll-block-id="${escapeHtml(block.id)}"`;
  const styleAttr = buildCustomBlockInlineStyle(block.customStyles, isLite);
  const radiusClass = resolveBlockRadiusClass(block, defaultRadiusClass, isLite);
  const label = block.title || block.url;
  const subtitleHtml = data.subtitle
    ? `<span class="ll-link-subtitle">${escapeHtml(data.subtitle)}</span>`
    : "";
  const badgeHtml =
    !isLite && data.badge
      ? `<span class="ll-link-badge">${escapeHtml(data.badge)}</span>`
      : "";

  if (isGridItem && !isLite) {
    const mediaHtml = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" loading="lazy" class="ll-link-grid-media" />`
      : `<div class="ll-link-grid-fallback" aria-hidden="true">${escapeHtml(label.slice(0, 1).toUpperCase())}</div>`;
    return `<a href="${escapeHtml(block.url)}"${externalAttrs}${blockAttr} class="ll-link-card ll-link-grid-card ${buttonVariantClass} ${radiusClass}"${styleAttr}>${mediaHtml}<span class="ll-link-grid-body"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}</span></a>`;
  }

  if (!isLite && block.layout === "button_image") {
    const bgImg = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" loading="lazy" class="ll-link-image-bg" />`
      : "";
    return `<a href="${escapeHtml(block.url)}"${externalAttrs}${blockAttr} class="ll-link-card ll-link-image-btn ${buttonVariantClass} ${radiusClass}"${styleAttr}>${bgImg}<span class="ll-link-image-scrim" aria-hidden="true"></span><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}</span><span class="ll-link-arrow" aria-hidden="true">&rarr;</span></a>`;
  }

  if (!isLite && block.layout === "thumbnail_highlight") {
    const coverHtml = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" loading="lazy" class="ll-link-highlight-img" />`
      : "";
    return `<a href="${escapeHtml(block.url)}"${externalAttrs}${blockAttr} class="ll-link-card ll-link-highlight ${buttonVariantClass} ${radiusClass}"${styleAttr}>${coverHtml}<span class="ll-link-highlight-body"><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}</span><span class="ll-link-arrow" aria-hidden="true">&rarr;</span></span></a>`;
  }

  if (!isLite && block.layout === "thumbnail_basic") {
    const thumbHtml = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" width="48" height="48" loading="lazy" class="ll-link-thumb" />`
      : `<span class="ll-link-thumb-placeholder" aria-hidden="true">${escapeHtml(label.slice(0, 1).toUpperCase())}</span>`;
    return `<a href="${escapeHtml(block.url)}"${externalAttrs}${blockAttr} class="ll-link-card ${buttonVariantClass} ${radiusClass}"${styleAttr}>${thumbHtml}<span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}</span><span class="ll-link-arrow" aria-hidden="true">&rarr;</span></a>`;
  }

  const layoutVariantClass = !isLite
    ? block.layout === "card_compact"
      ? " ll-link-compact"
      : block.layout === "card_callout"
        ? " ll-link-callout"
        : block.layout === "card_minimal"
          ? " ll-link-minimal"
          : block.layout === "caption_centered"
            ? " ll-link-centered"
            : ""
    : "";

  const arrowHtml =
    !isLite && block.layout === "caption_centered"
      ? ""
      : `<span class="ll-link-arrow" aria-hidden="true">&rarr;</span>`;

  return `<a href="${escapeHtml(block.url)}"${externalAttrs}${blockAttr} class="ll-link-card${layoutVariantClass} ${buttonVariantClass} ${radiusClass}"${styleAttr}><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}</span>${arrowHtml}</a>`;
}

function renderSocialsHtml(block: RenderableBlock): string {
  const data = block.data as SocialsBlockData;
  if (!data.items || data.items.length === 0) return "";
  const pills = data.items
    .map((item) => {
      const externalAttrs = item.url.startsWith("mailto:")
        ? ""
        : ' target="_blank" rel="noopener noreferrer nofollow"';
      const label = item.label || SOCIAL_LABELS[item.platform] || item.platform;
      return `<a href="${escapeHtml(item.url)}"${externalAttrs} class="ll-social-pill">${escapeHtml(label)}</a>`;
    })
    .join("");
  return `<nav class="ll-socials-row" aria-label="Social links">${pills}</nav>`;
}

function renderNodeHtml(
  node: RenderNode,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  publicBaseUrl: string
): string {
  if (node.kind === "grid") {
    const cards = node.items
      .map((item) =>
        renderLinkCardHtml(item, buttonVariantClass, defaultRadiusClass, isLite, true)
      )
      .join("");
    return `<div class="ll-link-grid ll-link-grid-${node.columns}">${cards}</div>`;
  }

  if (node.kind === "carousel") {
    const cards = node.items
      .map((item) =>
        renderLinkCardHtml(item, buttonVariantClass, defaultRadiusClass, isLite, true)
      )
      .join("");
    return `<div class="ll-carousel" role="region" aria-label="Featured links">${cards}</div>`;
  }

  if (node.kind === "folder") {
    const data = node.block.data as FolderBlockData;
    const openAttr = data.defaultOpen ? " open" : "";
    const descHtml = data.description
      ? `<span class="ll-folder-desc">${escapeHtml(data.description)}</span>`
      : "";
    const inner = node.children
      .map((child) =>
        renderNodeHtml(child, buttonVariantClass, defaultRadiusClass, isLite, publicBaseUrl)
      )
      .join("");
    return `<details class="ll-folder"${openAttr}><summary class="ll-folder-summary"><span>${escapeHtml(node.block.title || "Collection")}${descHtml}</span><span class="ll-folder-chevron" aria-hidden="true">&#9662;</span></summary><div class="ll-folder-body">${inner || `<p class="ll-bio-empty">Empty folder</p>`}</div></details>`;
  }

  const block = node.block;
  const styleAttr = buildCustomBlockInlineStyle(block.customStyles, isLite);

  if (block.type === "LINK") {
    return renderLinkCardHtml(block, buttonVariantClass, defaultRadiusClass, isLite, false);
  }

  if (block.type === "SOCIALS") {
    return renderSocialsHtml(block);
  }

  if (block.type === "TEXT") {
    const data = block.data as TextBlockData;
    const heading = block.title
      ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>`
      : "";
    const alignClass = data.align === "center" ? " ll-text-center" : "";
    return `<article class="ll-card-block${alignClass}"${styleAttr}>${heading}<p class="ll-text-body">${escapeHtml(data.body)}</p></article>`;
  }

  if (block.type === "DIVIDER") {
    const data = block.data as DividerBlockData;
    if (data.style === "space") {
      return `<div class="ll-divider-space" aria-hidden="true"></div>`;
    }
    const labelHtml = data.label ? `<span>${escapeHtml(data.label)}</span>` : "";
    return `<div class="ll-divider-line" role="separator">${labelHtml}</div>`;
  }

  if (block.type === "MEDIA") {
    const data = block.data as MediaBlockData;
    const spec = getEmbedProviderSpec(data.provider);
    const ratioClass =
      data.aspectRatio === "compact"
        ? "ll-media-compact"
        : data.aspectRatio === "tall"
          ? "ll-media-tall"
          : "ll-media-16x9";
    const titleBar = block.title
      ? `<div class="ll-media-title">${escapeHtml(block.title)}</div>`
      : "";
    const src = resolveEmbedRenderSrc(data.provider, data.embedUrl, publicBaseUrl);
    return `<div class="ll-media-card">${titleBar}<iframe src="${escapeHtml(src)}" title="${escapeHtml(block.title || spec.label)}" class="ll-media-frame ${ratioClass}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="${escapeHtml(spec.sandbox)}" allow="encrypted-media; picture-in-picture"></iframe></div>`;
  }

  if (block.type === "FORM") {
    const data = block.data as FormBlockData;
    const fieldsHtml = data.fields
      .map((field) => {
        const reqAttr = field.required ? " required" : "";
        const phAttr = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : "";
        if (field.type === "textarea") {
          return `<label class="ll-form-field"><span>${escapeHtml(field.label)}</span><textarea name="${escapeHtml(field.id)}" rows="3" class="ll-form-input"${phAttr}${reqAttr}></textarea></label>`;
        }
        if (field.type === "select") {
          const opts = (field.options ?? [])
            .map((opt) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`)
            .join("");
          return `<label class="ll-form-field"><span>${escapeHtml(field.label)}</span><select name="${escapeHtml(field.id)}" class="ll-form-input"${reqAttr}><option value="">Select...</option>${opts}</select></label>`;
        }
        if (field.type === "checkbox") {
          return `<label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" name="${escapeHtml(field.id)}" value="yes"${reqAttr} /><span>${escapeHtml(field.label)}</span></label>`;
        }
        return `<label class="ll-form-field"><span>${escapeHtml(field.label)}</span><input type="${field.type === "email" ? "email" : "text"}" name="${escapeHtml(field.id)}" class="ll-form-input"${phAttr}${reqAttr} /></label>`;
      })
      .join("");
    const consentHtml = data.consentText
      ? `<p class="ll-link-subtitle" style="margin:0">${escapeHtml(data.consentText)}</p>`
      : "";
    return `<section class="ll-card-block"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}${data.description ? `<p class="ll-text-body">${escapeHtml(data.description)}</p>` : ""}<form class="ll-form" data-ll-form="${escapeHtml(block.id)}" method="post" action="/api/public/forms/${escapeHtml(block.id)}/submit"><input type="text" name="_hp" tabindex="-1" autocomplete="off" class="ll-form-hp" aria-hidden="true" />${fieldsHtml}${consentHtml}<button type="submit" class="ll-form-btn">${escapeHtml(data.submitLabel)}</button><p class="ll-form-status" data-ll-form-status="true" aria-live="polite"></p></form></section>`;
  }

  if (block.type === "COUNTDOWN") {
    const data = block.data as CountdownBlockData;
    const ctaHtml =
      data.ctaLabel && data.ctaUrl
        ? `<div style="margin-top:12px"><a href="${escapeHtml(data.ctaUrl)}" target="_blank" rel="noopener noreferrer nofollow" class="ll-share-pill ll-share-pill-accent" data-ll-block-id="${escapeHtml(block.id)}">${escapeHtml(data.ctaLabel)}</a></div>`
        : "";
    return `<section class="ll-card-block ll-text-center"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}${data.subtitle ? `<p class="ll-text-body">${escapeHtml(data.subtitle)}</p>` : ""}<div class="ll-countdown-grid" data-ll-countdown="${escapeHtml(data.targetIso)}" data-ll-expired="${escapeHtml(data.expiredLabel)}"><div class="ll-countdown-cell"><span class="ll-countdown-num" data-ll-cd-unit="d">0</span><span class="ll-countdown-lbl">Days</span></div><div class="ll-countdown-cell"><span class="ll-countdown-num" data-ll-cd-unit="h">00</span><span class="ll-countdown-lbl">Hrs</span></div><div class="ll-countdown-cell"><span class="ll-countdown-num" data-ll-cd-unit="m">00</span><span class="ll-countdown-lbl">Min</span></div><div class="ll-countdown-cell"><span class="ll-countdown-num" data-ll-cd-unit="s">00</span><span class="ll-countdown-lbl">Sec</span></div></div>${ctaHtml}</section>`;
  }

  if (block.type === "FILE_DOWNLOAD") {
    const data = block.data as FileDownloadBlockData;
    const fileName = block.fileMeta?.filename || data.fileName || "Downloadable file";
    const sizeText = formatFileSize(block.fileMeta?.size ?? data.fileSizeBytes);
    const metaLine = [fileName, sizeText].filter(Boolean).join(" · ");
    const href = `/api/public/files/${encodeURIComponent(block.id)}`;
    return `<a href="${escapeHtml(href)}" data-ll-block-id="${escapeHtml(block.id)}" class="ll-link-card ${buttonVariantClass} ${resolveBlockRadiusClass(block, defaultRadiusClass, isLite)}"${styleAttr}><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(block.title || data.buttonLabel)}</span>${data.description ? `<span class="ll-link-subtitle">${escapeHtml(data.description)}</span>` : ""}<span class="ll-link-badge">${escapeHtml(metaLine)}</span></span><span class="ll-link-arrow" aria-hidden="true">&darr;</span></a>`;
  }

  if (block.type === "ANNOUNCE") {
    const data = block.data as AnnounceBlockData;
    const ctaHtml =
      data.ctaLabel && data.ctaUrl
        ? `<a href="${escapeHtml(data.ctaUrl)}" target="_blank" rel="noopener noreferrer nofollow" data-ll-block-id="${escapeHtml(block.id)}">${escapeHtml(data.ctaLabel)} &rarr;</a>`
        : "";
    if (data.style === "banner") {
      return `<aside class="ll-announce-banner" role="note"><span>${data.badge ? `[${escapeHtml(data.badge)}] ` : ""}${escapeHtml(data.body)}</span>${ctaHtml}</aside>`;
    }
    return `<aside class="ll-card-block ll-link-callout"${styleAttr}>${data.badge ? `<span class="ll-link-badge" style="margin-bottom:6px">${escapeHtml(data.badge)}</span>` : ""}${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}<p class="ll-text-body">${escapeHtml(data.body)}</p>${ctaHtml ? `<div style="margin-top:10px;font-size:13px;font-weight:600">${ctaHtml}</div>` : ""}</aside>`;
  }

  if (block.type === "FAQ") {
    const data = block.data as FaqBlockData;
    const itemsHtml = data.items
      .map(
        (item) =>
          `<details class="ll-faq-item"><summary class="ll-faq-q"><span>${escapeHtml(item.question)}</span><span aria-hidden="true">+</span></summary><div class="ll-faq-a">${escapeHtml(item.answer)}</div></details>`
      )
      .join("");
    return `<section class="ll-faq-list" aria-label="${escapeHtml(block.title || "FAQ")}">${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}${itemsHtml}</section>`;
  }

  if (block.type === "TESTIMONIALS") {
    const data = block.data as TestimonialsBlockData;
    const rows = data.items
      .map((item) => {
        const stars = item.rating ? `<div class="ll-stars" aria-label="${item.rating} out of 5 stars">${"&#9733;".repeat(item.rating)}</div>` : "";
        return `<div class="ll-item-row"><div style="flex:1">${stars}<p class="ll-text-body" style="color:var(--ll-ink)">&ldquo;${escapeHtml(item.quote)}&rdquo;</p><p class="ll-link-subtitle" style="margin:4px 0 0">${escapeHtml(item.author)}${item.role ? ` &middot; ${escapeHtml(item.role)}` : ""}</p></div></div>`;
      })
      .join("");
    return `<section class="ll-card-block"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}<div class="ll-item-list">${rows}</div></section>`;
  }

  if (block.type === "TIMELINE") {
    const data = block.data as TimelineBlockData;
    const entries = data.items
      .map(
        (item) =>
          `<div><span class="ll-timeline-date">${escapeHtml(item.dateLabel)}</span><div class="ll-link-title">${escapeHtml(item.title)}</div>${item.description ? `<p class="ll-text-body">${escapeHtml(item.description)}</p>` : ""}</div>`
      )
      .join("");
    return `<section class="ll-card-block"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}<div class="ll-timeline">${entries}</div></section>`;
  }

  if (block.type === "RESUME") {
    const data = block.data as ResumeBlockData;
    const entries = data.items
      .map(
        (item) =>
          `<div class="ll-item-row"><div style="flex:1"><div class="ll-link-title">${escapeHtml(item.role)}</div><div class="ll-link-subtitle">${escapeHtml(item.organization)}</div>${item.summary ? `<p class="ll-text-body" style="margin-top:4px">${escapeHtml(item.summary)}</p>` : ""}</div><span class="ll-link-badge">${escapeHtml(item.period)}</span></div>`
      )
      .join("");
    return `<section class="ll-card-block"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}<div class="ll-item-list">${entries}</div></section>`;
  }

  if (block.type === "CALENDAR") {
    const data = block.data as CalendarBlockData;
    const entries = data.items
      .map((item) => {
        const action = item.url
          ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer nofollow" class="ll-share-pill" data-ll-block-id="${escapeHtml(block.id)}">Details</a>`
          : "";
        return `<div class="ll-item-row"><div style="flex:1"><span class="ll-timeline-date">${escapeHtml(item.dateLabel)}</span><div class="ll-link-title">${escapeHtml(item.title)}</div>${item.location ? `<div class="ll-link-subtitle">${escapeHtml(item.location)}</div>` : ""}</div>${action}</div>`;
      })
      .join("");
    return `<section class="ll-card-block"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}<div class="ll-item-list">${entries}</div></section>`;
  }

  if (block.type === "QUOTE") {
    const data = block.data as QuoteBlockData;
    const citeParts = [data.author, data.source].filter(Boolean).join(" — ");
    return `<article class="ll-card-block"${styleAttr}><blockquote class="ll-quote"><p class="ll-quote-text">&ldquo;${escapeHtml(data.text)}&rdquo;</p>${citeParts ? `<cite class="ll-quote-cite">${escapeHtml(citeParts)}</cite>` : ""}</blockquote></article>`;
  }

  if (block.type === "MARQUEE") {
    const data = block.data as MarqueeBlockData;
    const speedClass =
      data.speed === "slow"
        ? " ll-marquee-slow"
        : data.speed === "fast"
          ? " ll-marquee-fast"
          : "";
    const chunk = data.items.map((item) => `<span>${escapeHtml(item)}</span>`).join(`<span aria-hidden="true">&middot;</span>`);
    return `<div class="ll-marquee${speedClass}" role="marquee" aria-label="${escapeHtml(block.title || "Highlights")}"><div class="ll-marquee-track">${chunk}<span aria-hidden="true">&middot;</span>${chunk}</div></div>`;
  }

  if (block.type === "INSTAGRAM") {
    const data = block.data as InstagramBlockData;
    if (!data.items || data.items.length === 0) return "";
    const cols = data.columns === 2 ? 2 : 3;
    const cards = data.items
      .map(
        (item) =>
          `<a href="${escapeHtml(item.extractedUrl || item.permalink)}" target="_blank" rel="noopener noreferrer nofollow" data-ll-block-id="${escapeHtml(block.id)}" class="ll-link-card ll-link-grid-card ${buttonVariantClass} ${defaultRadiusClass}"><img src="${escapeHtml(item.mediaUrl)}" alt="${escapeHtml(item.caption?.slice(0, 60) || "Instagram post")}" loading="lazy" class="ll-link-grid-media" /></a>`
      )
      .join("");
    return `<div class="ll-link-grid ll-link-grid-${cols}">${cards}</div>`;
  }

  return "";
}

export function renderPublicBioHtml(
  props: ProfileRenderModelInput & {
    seoTitle?: string;
    seoDescription?: string;
    isNoindex: boolean;
    trackingPixels?: TrackingPixelsConfig;
    disableBeacon?: boolean;
  }
): string {
  const { profile, appName, mode, publicBaseUrl } = props;
  const vm = buildProfileViewModel(props);
  const title = props.seoTitle?.trim() || `${profile.displayName} | ${appName}`;
  const description =
    props.seoDescription?.trim() || profile.bio || `${profile.displayName} on ${appName}`;
  const cssVars = serializeCssVars(buildThemeCssVarsMap(profile.theme, mode));

  const avatarMarkup = profile.avatarUrl
    ? `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.displayName)}" width="96" height="96" class="ll-bio-avatar" />`
    : `<div class="ll-bio-avatar ll-bio-avatar-fallback" aria-hidden="true">${escapeHtml(vm.initials)}</div>`;

  const renderNodesList = (nodes: RenderNode[]) =>
    nodes.length === 0
      ? `<p class="ll-bio-empty">No links published yet.</p>`
      : nodes
          .map((node) =>
            renderNodeHtml(node, vm.buttonVariantClass, vm.radiusClass, vm.isLite, publicBaseUrl)
          )
          .join("");

  let tabsBarMarkup = "";
  let blocksMarkup = "";
  if (vm.hasTabs) {
    const tabPills = vm.tabSections
      .map((sec) => {
        const selected = sec.isActive ? "true" : "false";
        if (sec.href) {
          return `<a href="${escapeHtml(sec.href)}" role="tab" aria-selected="${selected}" data-ll-tab-id="${escapeHtml(sec.tab.id)}" class="ll-tab-pill">${escapeHtml(sec.tab.label)}</a>`;
        }
        return `<button type="button" role="tab" aria-selected="${selected}" data-ll-tab-id="${escapeHtml(sec.tab.id)}" class="ll-tab-pill">${escapeHtml(sec.tab.label)}</button>`;
      })
      .join("");
    tabsBarMarkup = `<nav class="ll-tab-bar" role="tablist" data-ll-tabs="true" aria-label="Profile sections">${tabPills}</nav>`;
    blocksMarkup = vm.tabSections
      .map(
        (sec) =>
          `<div class="ll-bio-blocks ll-tab-panel" role="tabpanel" data-ll-tab-panel="${escapeHtml(sec.tab.id)}"${sec.isActive ? "" : " hidden"}>${renderNodesList(sec.nodes)}</div>`
      )
      .join("");
  } else {
    blocksMarkup = renderNodesList(vm.renderNodes);
  }

  const shareMarkup = profile.showShareButton
    ? `<button type="button" class="ll-share-pill" data-ll-share="true" aria-label="Copy profile link">Share</button>`
    : "";
  const vcardMarkup = vm.vcardEnabled
    ? `<a href="${escapeHtml(vm.vcardUrl)}" class="ll-share-pill ll-share-pill-accent" download>Save contact</a>`
    : "";
  const actionsMarkup =
    shareMarkup || vcardMarkup
      ? `<div class="ll-header-actions">${vcardMarkup}${shareMarkup}</div>`
      : "";

  let headerMarkup = "";
  if (vm.headerLayout === "business") {
    headerMarkup = `<header class="ll-bio-header ll-header-business">${avatarMarkup}<div class="ll-header-business-body"><h1 class="ll-bio-name">${escapeHtml(profile.displayName)}</h1><p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</div></header>`;
  } else if (vm.headerLayout === "headshot") {
    const heroBg = profile.avatarUrl
      ? `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.displayName)}" class="ll-headshot-bg" />`
      : "";
    headerMarkup = `<header class="ll-bio-header ll-header-headshot">${heroBg}<span class="ll-headshot-scrim" aria-hidden="true"></span><h1 class="ll-bio-name">${escapeHtml(profile.displayName)}</h1><p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</header>`;
  } else if (vm.headerLayout === "banner") {
    headerMarkup = `<header class="ll-bio-header ll-header-banner"><div class="ll-banner-cover" aria-hidden="true"></div>${avatarMarkup}<h1 class="ll-bio-name">${escapeHtml(profile.displayName)}</h1><p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</header>`;
  } else {
    headerMarkup = `<header class="ll-bio-header">${avatarMarkup}<h1 class="ll-bio-name">${escapeHtml(profile.displayName)}</h1><p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</header>`;
  }

  const topSocialsMarkup =
    vm.socialsPosition === "top" && vm.pinnedSocialsBlock
      ? renderSocialsHtml(vm.pinnedSocialsBlock)
      : "";
  const bottomSocialsMarkup =
    vm.socialsPosition === "bottom" && vm.pinnedSocialsBlock
      ? renderSocialsHtml(vm.pinnedSocialsBlock)
      : "";

  let popupMarkup = "";
  if (vm.popupBlock) {
    const pData = vm.popupBlock.data as AnnounceBlockData;
    const pCta =
      pData.ctaLabel && pData.ctaUrl
        ? `<a href="${escapeHtml(pData.ctaUrl)}" target="_blank" rel="noopener noreferrer nofollow" class="ll-share-pill ll-share-pill-accent" data-ll-block-id="${escapeHtml(vm.popupBlock.id)}">${escapeHtml(pData.ctaLabel)}</a>`
        : "";
    const pClose = pData.dismissible
      ? `<button type="button" class="ll-share-pill" data-ll-popup-close="true" aria-label="Dismiss announcement">Dismiss</button>`
      : "";
    popupMarkup = `<aside class="ll-popup-card" data-ll-popup="true" role="dialog" aria-label="${escapeHtml(vm.popupBlock.title || "Announcement")}">${pData.badge ? `<span class="ll-link-badge" style="margin-bottom:6px">${escapeHtml(pData.badge)}</span>` : ""}${vm.popupBlock.title ? `<h2 class="ll-text-heading">${escapeHtml(vm.popupBlock.title)}</h2>` : ""}<p class="ll-text-body">${escapeHtml(pData.body)}</p><div class="ll-header-actions" style="justify-content:flex-start;margin-top:12px">${pCta}${pClose}</div></aside>`;
  }

  const liteBadgeMarkup = vm.isLite
    ? `<a href="${escapeHtml(vm.signupRefUrl)}" class="ll-lite-badge" data-ll-lite-badge="true"><span class="ll-lite-dot" aria-hidden="true"></span><span>Made with ${escapeHtml(appName)}</span></a>`
    : "";

  const reportMarkup = profile.showReportLink
    ? `<a href="${escapeHtml(vm.reportUrl)}" class="ll-report-link">Report</a>`
    : "";

  let consentBarMarkup = "";
  if (!props.disableBeacon && hasActiveTrackingPixels(props.trackingPixels, mode)) {
    const providers = getTrackingPixelProviders();
    const metaAttrs = props.trackingPixels?.metaPixelId
      ? ` data-ll-meta-id="${escapeHtml(props.trackingPixels.metaPixelId)}" data-ll-meta-src="${escapeHtml(providers.meta.scriptUrl)}"`
      : "";
    const gaAttrs = props.trackingPixels?.gaMeasurementId
      ? ` data-ll-ga-id="${escapeHtml(props.trackingPixels.gaMeasurementId)}" data-ll-ga-src="${escapeHtml(`${providers.ga4.scriptUrlPrefix}${encodeURIComponent(props.trackingPixels.gaMeasurementId)}`)}"`
      : "";
    consentBarMarkup = `<aside class="ll-consent-bar" data-ll-consent-bar="true"${metaAttrs}${gaAttrs} hidden role="dialog" aria-label="Analytics consent"><span>This creator uses optional analytics pixels. Allow tracking cookies?</span><span class="ll-consent-actions"><button type="button" class="ll-consent-btn" data-ll-consent="decline">Decline</button><button type="button" class="ll-consent-btn ll-consent-btn-accept" data-ll-consent="accept">Accept</button></span></aside>`;
  }

  const shellBeaconAttrs = `data-ll-pid="${escapeHtml(profile.id)}" data-ll-mode="${vm.isLite ? "L" : "F"}"${props.disableBeacon ? ' data-ll-no-beacon="true"' : ""}`;
  const hasConsentClass = consentBarMarkup ? " ll-has-consent" : "";
  const bodyClasses = [
    !vm.isLite && profile.theme.backgroundMode === "animated" ? "ll-bg-animated" : "",
    !vm.isLite && profile.theme.desktopBackgroundColor ? "ll-has-desktop-bg" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const containerClass = vm.enableSheet ? "ll-bio-container ll-sheet" : "ll-bio-container";

  const inlineScript = buildPublicBioInlineScript({
    hasCountdown: vm.hasCountdown,
    hasTabs: vm.hasTabs,
    hasPopup: vm.hasPopup,
    hasForm: vm.hasForm,
  });

  return `<!doctype html>
<html lang="en" style="${escapeHtml(cssVars)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
${props.isNoindex ? '<meta name="robots" content="noindex, nofollow" />' : ""}
<style>${PUBLIC_BIO_CRITICAL_CSS}${consentBarMarkup ? "\n.ll-has-consent{padding-bottom:124px}" : ""}</style>
</head>
<body${bodyClasses ? ` class="${bodyClasses}"` : ""}>
<div class="ll-bio-shell ${vm.isLite ? "ll-mode-lite" : "ll-mode-full"}${hasConsentClass}" ${shellBeaconAttrs}>
<main class="${containerClass}">
${headerMarkup}
${topSocialsMarkup}
${tabsBarMarkup}
<section class="ll-bio-blocks" aria-label="Profile content">
${blocksMarkup}
</section>
${bottomSocialsMarkup}
<footer class="ll-bio-footer">
${liteBadgeMarkup}
${reportMarkup}
</footer>
</main>
</div>
${popupMarkup}
${consentBarMarkup}
<script>${inlineScript}</script>
</body>
</html>`;
}

export function renderUnavailableHtml(appName: string): string {
  const safeApp = escapeHtml(appName);
  const cssVars = buildNeutralCssVars();
  return `<!doctype html>
<html lang="en" style="${escapeHtml(cssVars)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>Page unavailable | ${safeApp}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:var(--ll-font);background:var(--ll-bg);color:var(--ll-ink);padding:24px}.card{max-width:420px;text-align:center;padding:36px 28px;border:1px solid var(--ll-border);border-radius:20px;box-shadow:0 6px 20px rgba(0,0,0,0.06)}h1{margin:0 0 8px;font-size:22px;letter-spacing:-0.02em}p{margin:0;font-size:15px;color:var(--ll-ink-muted);line-height:1.6}</style>
</head>
<body>
<main class="card">
<h1>This page is unavailable</h1>
<p>The page you tried to visit is currently unavailable on ${safeApp}.</p>
</main>
</body>
</html>`;
}
