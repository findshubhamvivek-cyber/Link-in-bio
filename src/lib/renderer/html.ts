import { DESIGN_TOKENS, THEME_DEFAULTS } from "@/config/design-tokens";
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
    const scrimPct = Math.round((theme.imageScrimOpacity ?? THEME_DEFAULTS.imageScrimOpacity) * 100);
    const scrimBottomPct = Math.min(
      THEME_DEFAULTS.imageScrimMaxPct,
      scrimPct + THEME_DEFAULTS.imageScrimBottomDeltaPct
    );
    bgImage = `linear-gradient(color-mix(in srgb, ${theme.surfaceColor} ${scrimPct}%, transparent), color-mix(in srgb, ${theme.surfaceColor} ${scrimBottomPct}%, transparent)), url("${theme.backgroundValue}")`;
  } else if (theme.backgroundMode === "split") {
    const topColor = /^#[0-9a-fA-F]{6}$/.test(theme.backgroundValue)
      ? theme.backgroundValue
      : theme.surfaceColor;
    const bottomColor = theme.splitSecondaryColor ?? theme.surfaceColor;
    bgColor = bottomColor;
    const horizon = THEME_DEFAULTS.splitHorizonPct;
    bgImage = `linear-gradient(180deg, ${topColor} 0%, ${topColor} ${horizon}%, ${bottomColor} ${horizon}%, ${bottomColor} 100%)`;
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
    "--ll-scrim-opacity": String(theme.imageScrimOpacity ?? THEME_DEFAULTS.imageScrimOpacity),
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

export const PUBLIC_BIO_CRITICAL_CSS = [
  "*,*::before,*::after{box-sizing:border-box}",
  "html,body{margin:0;padding:0;min-height:100%}",
  "body{background-color:var(--ll-bg);background-image:var(--ll-bg-image);background-size:cover;background-position:center;background-attachment:fixed;color:var(--ll-ink);font-family:var(--ll-font);-webkit-font-smoothing:antialiased;line-height:1.5}",
  ".ll-bio-shell{min-height:100vh;display:flex;justify-content:center;padding:40px 20px 72px}",
  ".ll-bio-container{width:100%;max-width:560px;display:flex;flex-direction:column;gap:22px}",
  ".ll-bio-header{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px}",
  ".ll-bio-avatar{width:96px;height:96px;border-radius:999px;object-fit:cover;border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.08);background:var(--ll-surface)}",
  ".ll-bio-avatar-fallback{display:grid;place-items:center;background:var(--ll-surface-subtle);color:var(--ll-ink);font-weight:700;font-size:28px;letter-spacing:-0.02em}",
  ".ll-bio-name{margin:8px 0 0;font-size:26px;font-weight:700;letter-spacing:-0.025em;line-height:1.2}",
  ".ll-bio-handle{margin:0;font-size:14px;color:var(--ll-ink-muted);font-weight:500}",
  ".ll-bio-tagline{margin:6px 0 0;max-width:440px;font-size:15px;color:var(--ll-ink-muted);line-height:1.6}",
  ".ll-header-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:8px}",
  ".ll-share-pill{appearance:none;border:1px solid var(--ll-border);background:var(--ll-surface);color:var(--ll-ink);border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;transition:transform .15s ease,box-shadow .15s ease}",
  ".ll-share-pill:hover{box-shadow:0 4px 12px rgba(0,0,0,0.08)}",
  ".ll-share-pill-accent{background:var(--ll-accent);border-color:var(--ll-accent);color:var(--ll-badge-ink)}",
  ".ll-bio-blocks{display:flex;flex-direction:column;gap:12px}",
  ".ll-bio-empty{text-align:center;color:var(--ll-ink-muted);font-size:14px;padding:24px;border:1px dashed var(--ll-border);border-radius:16px}",
  ".ll-link-card{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:16px 20px;text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease;overflow:hidden}",
  ".ll-link-badge{display:inline-block;margin-top:4px;width:fit-content;padding:2px 8px;border-radius:999px;background:var(--ll-surface-subtle);color:var(--ll-accent);font-size:11px;font-weight:700}",
  ".ll-radius-md{border-radius:12px}",
  ".ll-radius-lg{border-radius:16px}",
  ".ll-radius-pill{border-radius:999px}",
  ".ll-btn-shadow{box-shadow:0 4px 16px rgba(0,0,0,0.06)}",
  ".ll-btn-shadow:hover{transform:translateY(-1px);box-shadow:0 8px 24px rgba(0,0,0,0.10);border-color:var(--ll-border-strong)}",
  ".ll-link-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}",
  ".ll-link-title{font-size:15px;font-weight:600;letter-spacing:-0.01em;overflow-wrap:anywhere}",
  ".ll-link-subtitle{font-size:13px;color:var(--ll-ink-muted);overflow-wrap:anywhere}",
  ".ll-link-arrow{flex-shrink:0;color:var(--ll-accent);font-weight:600;font-size:16px}",
  ".ll-socials-row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:4px 0}",
  ".ll-social-pill{text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600;transition:background .15s ease,border-color .15s ease}",
  ".ll-social-pill:hover{background:var(--ll-surface-subtle);border-color:var(--ll-border-hover)}",
  ".ll-card-block{background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:16px;padding:18px 20px;box-shadow:0 4px 14px rgba(0,0,0,0.04)}",
  ".ll-text-center{text-align:center}",
  ".ll-text-heading{margin:0 0 6px;font-size:16px;font-weight:600;letter-spacing:-0.01em}",
  ".ll-text-body{margin:0;font-size:14px;color:var(--ll-ink-muted);white-space:pre-wrap;line-height:1.6}",
  ".ll-bio-footer{margin-top:auto;padding-top:16px;display:flex;flex-direction:column;align-items:center;gap:12px}",
  ".ll-lite-badge{position:sticky;bottom:16px;display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:var(--ll-badge-bg);color:var(--ll-badge-ink);text-decoration:none;font-size:13px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,0.16);transition:transform .15s ease}",
  ".ll-lite-dot{width:8px;height:8px;border-radius:999px;background:var(--ll-accent)}",
  ".ll-report-link{font-size:12px;color:var(--ll-ink-muted);text-decoration:none}",
  ".ll-report-link:hover{text-decoration:underline}",
].join("");

const CSS_CHUNKS = {
  animatedBg:
    ".ll-bg-animated{background-size:180% 180%;animation:llShaderShift 18s ease-in-out infinite alternate}@keyframes llShaderShift{0%{background-position:0% 50%}100%{background-position:100% 50%}}@media (prefers-reduced-motion:reduce){.ll-bg-animated{animation:none!important}}",
  desktopBg:
    "@media (min-width:768px){body.ll-has-desktop-bg{background-color:var(--ll-bg-desktop);background-image:none}}",
  sheet:
    ".ll-sheet{background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:24px;padding:24px 20px;box-shadow:0 10px 30px rgba(0,0,0,0.07)}",
  headerBanner:
    ".ll-header-banner{overflow:hidden;border-radius:20px;background:var(--ll-surface);border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.06);padding-bottom:24px}.ll-banner-cover{width:100%;height:124px;background:var(--ll-banner-bg)}.ll-header-banner .ll-bio-avatar{margin-top:-48px;border:4px solid var(--ll-surface)}.ll-header-banner .ll-bio-name,.ll-header-banner .ll-bio-tagline{padding:0 20px}",
  headerBusiness:
    ".ll-header-business{flex-direction:row;align-items:center;text-align:left;gap:16px;padding:18px 20px;border-radius:20px;background:var(--ll-surface);border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.05)}.ll-header-business .ll-bio-avatar{width:72px;height:72px;flex-shrink:0}.ll-header-business-body{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}.ll-header-business .ll-bio-name{margin:0;font-size:21px}.ll-header-business .ll-header-actions{justify-content:flex-start}",
  headerHeadshot:
    ".ll-header-headshot{position:relative;overflow:hidden;border-radius:24px;min-height:240px;justify-content:flex-end;padding:28px 20px 24px;background:var(--ll-banner-bg);color:var(--ll-badge-ink);border:1px solid var(--ll-border);box-shadow:0 12px 30px rgba(0,0,0,0.12)}.ll-headshot-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.ll-headshot-scrim{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0.08) 0%,rgba(0,0,0,0.68) 100%)}.ll-header-headshot>*:not(.ll-headshot-bg):not(.ll-headshot-scrim){position:relative;z-index:1}.ll-header-headshot .ll-bio-name{color:var(--ll-badge-ink)}.ll-header-headshot .ll-bio-handle,.ll-header-headshot .ll-bio-tagline{color:rgba(255,255,255,0.88)}",
  tabs:
    '.ll-tab-bar{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;padding:6px;border-radius:999px;background:var(--ll-surface-subtle);border:1px solid var(--ll-border)}.ll-tab-pill{appearance:none;border:0;background:transparent;color:var(--ll-ink-muted);text-decoration:none;border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;transition:background .15s ease,color .15s ease}.ll-tab-pill[aria-selected="true"]{background:var(--ll-surface);color:var(--ll-ink);box-shadow:0 2px 8px rgba(0,0,0,0.08)}.ll-tab-panel[hidden]{display:none}',
  btnVariants: {
    outline:
      ".ll-btn-outline{background:transparent;border:1.5px solid var(--ll-ink)}.ll-btn-outline:hover{background:var(--ll-surface-subtle)}",
    flat:
      ".ll-btn-flat{background:var(--ll-surface-subtle);border-color:transparent}.ll-btn-flat:hover{border-color:var(--ll-border)}",
    concave:
      ".ll-btn-concave{background:linear-gradient(180deg,var(--ll-surface-subtle) 0%,var(--ll-surface) 100%);box-shadow:inset 0 2px 5px rgba(0,0,0,0.08)}",
    convex:
      ".ll-btn-convex{background:linear-gradient(180deg,var(--ll-surface) 0%,var(--ll-surface-subtle) 100%);box-shadow:0 5px 14px rgba(0,0,0,0.08),inset 0 1px 0 rgba(255,255,255,0.75)}",
    frosted_glass:
      ".ll-btn-glass{background:color-mix(in srgb,var(--ll-surface) 70%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-color:color-mix(in srgb,var(--ll-border) 70%,transparent)}",
  } as Record<string, string>,
  hardShadow:
    ".ll-btn-hard-shadow{box-shadow:4px 4px 0 var(--ll-ink)!important;border-color:var(--ll-ink)!important}.ll-btn-hard-shadow:hover{transform:translate(-1px,-1px);box-shadow:5px 5px 0 var(--ll-ink)!important}",
  effects: {
    lift: ".ll-fx-lift:hover{transform:translateY(-3px)}",
    glow: ".ll-fx-glow:hover{box-shadow:0 0 0 3px color-mix(in srgb,var(--ll-accent) 26%,transparent),0 8px 22px rgba(0,0,0,0.09)}",
    pulse:
      "@keyframes llPulseSoft{0%,100%{transform:scale(1)}50%{transform:scale(1.012)}}.ll-fx-pulse{animation:llPulseSoft 3.6s ease-in-out infinite}@media (prefers-reduced-motion:reduce){.ll-fx-pulse{animation:none!important}}",
  } as Record<string, string>,
  linkExtras:
    ".ll-link-compact{padding:11px 16px}.ll-link-centered{justify-content:center;text-align:center}.ll-link-centered .ll-link-text{align-items:center}.ll-link-callout{border-left:4px solid var(--ll-accent)!important}.ll-link-minimal{background:transparent!important;border:0!important;border-bottom:1px solid var(--ll-border)!important;border-radius:0!important;box-shadow:none!important;padding:12px 4px}.ll-link-image-btn{position:relative;min-height:132px;align-items:flex-end;padding:16px 18px;color:var(--ll-badge-ink)}.ll-link-image-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.ll-link-image-scrim{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0.1) 0%,rgba(0,0,0,0.68) 100%)}.ll-link-image-btn>*:not(.ll-link-image-bg):not(.ll-link-image-scrim){position:relative;z-index:1}.ll-link-image-btn .ll-link-subtitle{color:rgba(255,255,255,0.85)}.ll-link-highlight{flex-direction:column;align-items:stretch;justify-content:flex-start;padding:0}.ll-link-highlight-body{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px}.ll-link-highlight-img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;border-bottom:1px solid var(--ll-border)}.ll-link-thumb{width:48px;height:48px;border-radius:10px;object-fit:cover;flex-shrink:0;border:1px solid var(--ll-border)}.ll-link-thumb-placeholder{width:48px;height:48px;border-radius:10px;flex-shrink:0;background:var(--ll-surface-subtle);border:1px solid var(--ll-border);display:grid;place-items:center;color:var(--ll-accent);font-weight:700;font-size:15px}.ll-link-highlight.ll-radius-pill,.ll-link-grid-card.ll-radius-pill,.ll-link-image-btn.ll-radius-pill{border-radius:20px}",
  gridCarousel:
    ".ll-link-grid{display:grid;gap:12px}.ll-link-grid-2{grid-template-columns:repeat(2,minmax(0,1fr))}.ll-link-grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}.ll-link-grid-card{flex-direction:column;align-items:stretch;justify-content:flex-start;padding:0;text-align:left;gap:0}.ll-link-grid-media{width:100%;aspect-ratio:4/3;object-fit:cover;display:block;background:var(--ll-surface-subtle);border-bottom:1px solid var(--ll-border)}.ll-link-grid-fallback{width:100%;aspect-ratio:4/3;display:grid;place-items:center;background:var(--ll-surface-subtle);border-bottom:1px solid var(--ll-border);color:var(--ll-accent);font-weight:700;font-size:20px}.ll-link-grid-body{padding:12px 14px;display:flex;flex-direction:column;gap:2px}.ll-carousel{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px;-webkit-overflow-scrolling:touch}.ll-carousel .ll-link-grid-card{flex:0 0 76%;scroll-snap-align:start}@media (max-width:480px){.ll-link-grid-3{grid-template-columns:repeat(2,minmax(0,1fr))}}",
  divider:
    '.ll-divider-line{display:flex;align-items:center;gap:12px;margin:6px 0;color:var(--ll-ink-muted);font-size:12px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase}.ll-divider-line::before,.ll-divider-line::after{content:"";flex:1;height:1px;background:var(--ll-border)}.ll-divider-space{height:20px}',
  media:
    ".ll-media-card{overflow:hidden;border-radius:16px;border:1px solid var(--ll-border);background:var(--ll-surface);box-shadow:0 4px 16px rgba(0,0,0,0.06)}.ll-media-title{padding:12px 16px;font-size:14px;font-weight:600;border-bottom:1px solid var(--ll-border)}.ll-media-frame{width:100%;border:0;display:block}.ll-media-16x9{aspect-ratio:16/9}.ll-media-compact{height:152px}.ll-media-tall{height:352px}",
  folder:
    ".ll-folder{border:1px solid var(--ll-border);border-radius:16px;background:var(--ll-surface);overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,0.05)}.ll-folder-summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;cursor:pointer;font-weight:600;font-size:15px}.ll-folder-summary::-webkit-details-marker{display:none}.ll-folder-chevron{transition:transform .18s ease;color:var(--ll-accent);font-size:14px}.ll-folder[open] .ll-folder-chevron{transform:rotate(180deg)}.ll-folder-desc{display:block;font-size:13px;font-weight:400;color:var(--ll-ink-muted);margin-top:2px}.ll-folder-body{display:flex;flex-direction:column;gap:10px;padding:14px 16px 16px;border-top:1px solid var(--ll-border)}",
  announce:
    ".ll-announce-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-radius:14px;background:var(--ll-accent);color:var(--ll-badge-ink);font-size:13px;font-weight:600}.ll-announce-banner a{color:var(--ll-badge-ink);text-decoration:underline}.ll-popup-card{position:fixed;right:16px;bottom:16px;z-index:45;max-width:340px;background:var(--ll-surface);border:1px solid var(--ll-border-strong);border-radius:18px;padding:16px 18px;box-shadow:0 16px 36px rgba(0,0,0,0.16)}.ll-popup-card[hidden]{display:none}.ll-link-callout{border-left:4px solid var(--ll-accent)!important}",
  countdown:
    ".ll-countdown-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}.ll-countdown-cell{padding:10px 6px;border-radius:12px;background:var(--ll-surface-subtle);border:1px solid var(--ll-border);text-align:center}.ll-countdown-num{display:block;font-size:20px;font-weight:700;letter-spacing:-0.02em}.ll-countdown-lbl{font-size:11px;color:var(--ll-ink-muted);text-transform:uppercase}@media (max-width:360px){.ll-countdown-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}",
  form:
    ".ll-form{display:flex;flex-direction:column;gap:10px;margin-top:12px}.ll-form-field{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:500}.ll-form-input{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--ll-border-strong);background:var(--ll-surface);color:var(--ll-ink);font:inherit;font-size:14px}.ll-form-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}.ll-form-btn{appearance:none;border:0;border-radius:999px;padding:11px 18px;background:var(--ll-accent);color:var(--ll-badge-ink);font:inherit;font-size:14px;font-weight:600;cursor:pointer}.ll-form-status{margin:4px 0 0;font-size:13px;color:var(--ll-accent);font-weight:600}",
  faq:
    ".ll-faq-list{display:flex;flex-direction:column;gap:8px}.ll-faq-item{border:1px solid var(--ll-border);border-radius:14px;background:var(--ll-surface);overflow:hidden}.ll-faq-q{list-style:none;padding:14px 16px;font-size:14px;font-weight:600;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:10px}.ll-faq-q::-webkit-details-marker{display:none}.ll-faq-q span:last-child{transition:transform .16s ease}.ll-faq-item[open] .ll-faq-q span:last-child{transform:rotate(45deg)}.ll-faq-a{padding:0 16px 14px;font-size:13px;color:var(--ll-ink-muted);line-height:1.6}",
  quote:
    ".ll-quote{margin:0;border-left:3px solid var(--ll-accent);padding-left:14px}.ll-quote-text{margin:0;font-size:16px;font-style:italic;line-height:1.55}.ll-quote-cite{display:block;margin-top:8px;font-size:12px;font-style:normal;color:var(--ll-ink-muted);font-weight:600}",
  timeline:
    ".ll-timeline{display:flex;flex-direction:column;gap:14px;border-left:2px solid var(--ll-border);padding-left:16px;margin-left:4px}.ll-timeline-date{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--ll-accent)}",
  listItems:
    ".ll-item-list{display:flex;flex-direction:column;gap:10px}.ll-item-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding-top:10px;border-top:1px solid var(--ll-border)}.ll-item-row:first-child{padding-top:0;border-top:0}.ll-stars{color:var(--ll-accent);font-size:13px;letter-spacing:1px}",
  marquee:
    ".ll-marquee{overflow:hidden;border:1px solid var(--ll-border);border-radius:999px;background:var(--ll-surface);padding:10px 0;white-space:nowrap}.ll-marquee-track{display:inline-flex;gap:24px;padding-left:16px;animation:llMarquee 22s linear infinite;font-size:13px;font-weight:600}.ll-marquee-slow .ll-marquee-track{animation-duration:34s}.ll-marquee-fast .ll-marquee-track{animation-duration:13s}@keyframes llMarquee{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}@media (prefers-reduced-motion:reduce){.ll-marquee-track{animation:none!important}}",
  consent:
    ".ll-consent-bar{position:fixed;left:16px;right:16px;bottom:16px;z-index:40;max-width:520px;margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-radius:16px;background:var(--ll-surface);border:1px solid var(--ll-border-strong);box-shadow:0 12px 32px rgba(0,0,0,0.14);font-size:13px;color:var(--ll-ink)}.ll-consent-bar[hidden]{display:none}.ll-consent-actions{display:flex;gap:8px;flex-shrink:0}.ll-consent-btn{appearance:none;border-radius:999px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid var(--ll-border-strong);background:var(--ll-surface);color:var(--ll-ink)}.ll-consent-btn-accept{background:var(--ll-accent);border-color:var(--ll-accent);color:var(--ll-badge-ink)}.ll-has-consent{padding-bottom:124px}",
  gates:
    ".ll-gate-trigger{width:100%;font:inherit;text-align:left;cursor:pointer;appearance:none}.ll-gate-pill{display:inline-flex;align-items:center;gap:4px;margin-top:4px;width:fit-content;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--ll-accent) 12%,transparent);color:var(--ll-accent);font-size:11px;font-weight:700}.ll-gate-dialog{width:min(420px,calc(100vw - 32px));padding:0;border:1px solid var(--ll-border-strong);border-radius:20px;background:var(--ll-surface);color:var(--ll-ink);box-shadow:0 20px 50px rgba(0,0,0,0.22);font-family:var(--ll-font)}.ll-gate-dialog::backdrop{background:rgba(0,0,0,0.48);backdrop-filter:blur(4px)}.ll-gate-sheet{padding:22px 22px 20px;display:flex;flex-direction:column;gap:12px}.ll-gate-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.ll-gate-close{appearance:none;border:1px solid var(--ll-border);background:var(--ll-surface);color:var(--ll-ink);border-radius:999px;width:30px;height:30px;cursor:pointer;font-size:16px;line-height:1;flex-shrink:0}.ll-gate-check{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.45;cursor:pointer}.ll-gate-err{margin:0;font-size:13px;font-weight:600;color:var(--ll-accent)}",
  wordmark:
    ".ll-wordmark{display:flex;justify-content:center;max-width:260px;width:100%;margin:2px auto 0}.ll-header-business .ll-wordmark{justify-content:flex-start;margin:0}.ll-wordmark svg{width:100%;height:auto;max-height:56px;display:block}.ll-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",
  aiChat:
    ".ll-chat-fab{position:fixed;right:18px;bottom:18px;z-index:42;display:inline-flex;align-items:center;gap:8px;padding:11px 18px;border:0;border-radius:999px;background:var(--ll-accent);color:var(--ll-badge-ink);font:inherit;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 10px 28px rgba(0,0,0,0.2)}.ll-chat-dialog{width:min(440px,calc(100vw - 24px));max-height:min(620px,calc(100vh - 32px));padding:0;border:1px solid var(--ll-border-strong);border-radius:20px;background:var(--ll-surface);color:var(--ll-ink);box-shadow:0 24px 56px rgba(0,0,0,0.24);font-family:var(--ll-font)}.ll-chat-dialog::backdrop{background:rgba(0,0,0,0.45);backdrop-filter:blur(4px)}.ll-chat-sheet{display:flex;flex-direction:column;max-height:min(616px,calc(100vh - 36px));padding:18px;gap:12px}.ll-chat-log{flex:1;min-height:160px;max-height:320px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:4px 2px}.ll-chat-msg{max-width:88%;padding:10px 13px;border-radius:14px;font-size:13px;line-height:1.5;white-space:pre-wrap;word-break:break-word}.ll-chat-msg-bot{align-self:flex-start;background:var(--ll-surface-subtle);color:var(--ll-ink);border:1px solid var(--ll-border)}.ll-chat-msg-usr{align-self:flex-end;background:var(--ll-accent);color:var(--ll-badge-ink)}.ll-chat-prompts{display:flex;flex-wrap:wrap;gap:6px}.ll-chat-chip{appearance:none;border:1px solid var(--ll-border);background:var(--ll-surface);color:var(--ll-ink);border-radius:999px;padding:5px 11px;font:inherit;font-size:12px;cursor:pointer}.ll-chat-row{display:flex;gap:8px;align-items:center}.ll-chat-row .ll-form-input{flex:1}",
};

function buildPublicBioCss(options: {
  vm: ReturnType<typeof buildProfileViewModel>;
  theme: ThemeConfig;
  hasConsent: boolean;
}): string {
  const { vm, theme, hasConsent } = options;
  const parts: string[] = [PUBLIC_BIO_CRITICAL_CSS];

  if (!vm.isLite) {
    if (theme.backgroundMode === "animated") parts.push(CSS_CHUNKS.animatedBg);
    if (theme.desktopBackgroundColor) parts.push(CSS_CHUNKS.desktopBg);
    if (vm.enableSheet) parts.push(CSS_CHUNKS.sheet);
    if (vm.headerLayout === "banner") parts.push(CSS_CHUNKS.headerBanner);
    else if (vm.headerLayout === "business") parts.push(CSS_CHUNKS.headerBusiness);
    else if (vm.headerLayout === "headshot") parts.push(CSS_CHUNKS.headerHeadshot);

    const btnCss = CSS_CHUNKS.btnVariants[theme.buttonStyle];
    if (btnCss) parts.push(btnCss);
    if (theme.buttonHardShadow) parts.push(CSS_CHUNKS.hardShadow);
    const fxCss = theme.attentionEffect ? CSS_CHUNKS.effects[theme.attentionEffect] : undefined;
    if (fxCss) parts.push(fxCss);

    if (vm.hasTabs) parts.push(CSS_CHUNKS.tabs);
    if (vm.activeWordmarkSvg) parts.push(CSS_CHUNKS.wordmark);

    const types = new Set(vm.visibleBlocks.map((b) => b.type));
    const hasLinkVariants = vm.visibleBlocks.some(
      (b) => b.type === "LINK" && b.layout !== "button"
    );
    const hasGridOrCarousel =
      types.has("INSTAGRAM") ||
      vm.visibleBlocks.some(
        (b) =>
          b.type === "LINK" &&
          (b.layout === "grid_2" || b.layout === "grid_3" || b.layout === "carousel")
      );
    if (hasLinkVariants) parts.push(CSS_CHUNKS.linkExtras);
    if (hasGridOrCarousel) parts.push(CSS_CHUNKS.gridCarousel);
    if (types.has("DIVIDER")) parts.push(CSS_CHUNKS.divider);
    if (vm.hasMediaEmbeds) parts.push(CSS_CHUNKS.media);
    if (types.has("FOLDER")) parts.push(CSS_CHUNKS.folder);
    if (types.has("ANNOUNCE") || vm.hasPopup) parts.push(CSS_CHUNKS.announce);
    if (vm.hasCountdown) parts.push(CSS_CHUNKS.countdown);
    if (vm.hasForm || vm.hasGates || vm.hasAiChat) parts.push(CSS_CHUNKS.form);
    if (vm.hasGates || vm.hasAiChat) parts.push(CSS_CHUNKS.gates);
    if (vm.hasAiChat) parts.push(CSS_CHUNKS.aiChat);
    if (types.has("FAQ")) parts.push(CSS_CHUNKS.faq);
    if (types.has("QUOTE")) parts.push(CSS_CHUNKS.quote);
    if (types.has("TIMELINE") || types.has("CALENDAR")) parts.push(CSS_CHUNKS.timeline);
    if (types.has("TESTIMONIALS") || types.has("RESUME") || types.has("CALENDAR")) {
      parts.push(CSS_CHUNKS.listItems);
    }
    if (types.has("MARQUEE")) parts.push(CSS_CHUNKS.marquee);
  }

  if (hasConsent) parts.push(CSS_CHUNKS.consent);
  return parts.join("");
}

// Base vanilla JS (~1.9 KB): share button, /_e beacon (skipping locked gate triggers), and consent-gated pixels
export const PUBLIC_BIO_INLINE_SCRIPT = `
(function(){var s=document.querySelector('[data-ll-pid]');var pid=s&&s.getAttribute('data-ll-pid');var mode=(s&&s.getAttribute('data-ll-mode'))||'F';function beat(t,b){if(!pid||!s||s.hasAttribute('data-ll-no-beacon'))return;var p=JSON.stringify({p:pid,t:t,b:b||null,m:mode,r:document.referrer||''});if(navigator.sendBeacon){navigator.sendBeacon('/_e',new Blob([p],{type:'application/json'}));}else{fetch('/_e',{method:'POST',body:p,keepalive:true,credentials:'omit'}).catch(function(){});}}window.__llBeat=beat;if(pid&&s&&!s.hasAttribute('data-ll-no-beacon')){beat('v');}document.addEventListener('pointerdown',function(e){var a=e.target&&e.target.closest&&e.target.closest('[data-ll-block-id]');if(a&&!a.hasAttribute('data-ll-gate-block')){beat('c',a.getAttribute('data-ll-block-id'));}});document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-ll-share]');if(!b)return;var u=window.location.href;if(navigator.share){navigator.share({url:u,title:document.title}).catch(function(){});return;}if(navigator.clipboard){navigator.clipboard.writeText(u).then(function(){var t=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=t;},1600);}).catch(function(){});}});var bar=document.querySelector('[data-ll-consent-bar]');if(bar){var loaded=false;function loadPx(){if(loaded)return;loaded=true;var ms=bar.getAttribute('data-ll-meta-src');var mi=bar.getAttribute('data-ll-meta-id');if(ms&&mi){var f=window.fbq=window.fbq||function(){f.callMethod?f.callMethod.apply(f,arguments):f.queue.push(arguments);};f.queue=f.queue||[];f.loaded=true;f.version='2.0';var sc=document.createElement('script');sc.async=true;sc.src=ms;document.head.appendChild(sc);f('init',mi);f('track','PageView');}var gs=bar.getAttribute('data-ll-ga-src');var gi=bar.getAttribute('data-ll-ga-id');if(gs&&gi){window.dataLayer=window.dataLayer||[];function gt(){window.dataLayer.push(arguments);}window.gtag=gt;var gsc=document.createElement('script');gsc.async=true;gsc.src=gs;document.head.appendChild(gsc);gt('js',new Date());gt('config',gi);}}var saved=null;try{saved=localStorage.getItem('ll_px_consent');}catch(_){}if(saved==='granted'){loadPx();}else if(saved!=='denied'){bar.removeAttribute('hidden');}bar.addEventListener('click',function(e){var act=e.target&&e.target.getAttribute&&e.target.getAttribute('data-ll-consent');if(!act)return;try{localStorage.setItem('ll_px_consent',act==='accept'?'granted':'denied');}catch(_){}bar.setAttribute('hidden','');if(act==='accept'){loadPx();}});}})();
`.trim();

const COUNTDOWN_MICRO_SCRIPT = `
(function(){var els=document.querySelectorAll('[data-ll-countdown]');if(!els.length)return;function tick(){var now=Date.now();els.forEach(function(el){var t=Date.parse(el.getAttribute('data-ll-countdown')||'');var d=Math.max(0,Math.floor((t-now)/1000));if(d<=0){el.textContent=el.getAttribute('data-ll-expired')||'Live now';return;}var days=Math.floor(d/86400),h=Math.floor((d%86400)/3600),m=Math.floor((d%3600)/60),s=d%60;var nums=el.querySelectorAll('[data-ll-cd-unit]');if(nums.length===4){nums[0].textContent=String(days);nums[1].textContent=String(h).padStart(2,'0');nums[2].textContent=String(m).padStart(2,'0');nums[3].textContent=String(s).padStart(2,'0');}});}tick();setInterval(tick,1000);})();
`.trim();

const TABS_POPUP_MICRO_SCRIPT = `
(function(){document.addEventListener('click',function(e){var tab=e.target&&e.target.closest&&e.target.closest('[data-ll-tab-id]');if(tab){e.preventDefault();var id=tab.getAttribute('data-ll-tab-id');document.querySelectorAll('[data-ll-tab-id]').forEach(function(t){t.setAttribute('aria-selected',t.getAttribute('data-ll-tab-id')===id?'true':'false');});document.querySelectorAll('[data-ll-tab-panel]').forEach(function(p){if(p.getAttribute('data-ll-tab-panel')===id){p.removeAttribute('hidden');}else{p.setAttribute('hidden','');}});var href=tab.getAttribute('href');if(href&&history.replaceState){history.replaceState(null,'',href);}}var x=e.target&&e.target.closest&&e.target.closest('[data-ll-popup-close]');if(x){var pop=x.closest('[data-ll-popup]');if(pop)pop.setAttribute('hidden','');}});})();
`.trim();

const FORM_MICRO_SCRIPT = `
(function(){var tsLoaded=false;function ensureTs(f){if(tsLoaded)return;var src=f.getAttribute('data-ll-ts-src');if(!src)return;tsLoaded=true;var sc=document.createElement('script');sc.src=src;sc.async=true;sc.defer=true;document.head.appendChild(sc);}document.addEventListener('focusin',function(e){var f=e.target&&e.target.closest&&e.target.closest('[data-ll-form]');if(f)ensureTs(f);});document.addEventListener('submit',function(e){var f=e.target&&e.target.closest&&e.target.closest('[data-ll-form]');if(!f)return;e.preventDefault();ensureTs(f);var bid=f.getAttribute('data-ll-form');var st=f.querySelector('[data-ll-form-status]');var btn=f.querySelector('button[type="submit"]');var fd=new FormData(f);var ans={};var hp='';var ts='';fd.forEach(function(v,k){if(k==='_hp'){hp=String(v);}else if(k==='cf-turnstile-response'){ts=String(v);}else{ans[k]=String(v);}});if(btn)btn.disabled=true;fetch('/api/public/forms/'+encodeURIComponent(bid)+'/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers:ans,_hp:hp,turnstileToken:ts||undefined})}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});}).then(function(res){if(st)st.textContent=res.ok?(res.j.message||'Submitted.'):(res.j.error||'Could not submit.');if(res.ok)f.reset();}).catch(function(){if(st)st.textContent='Network error. Please retry.';}).finally(function(){if(btn)btn.disabled=false;});});})();
`.trim();

const GATE_MICRO_SCRIPT = `
(function(){var d=document,dlg=d.querySelector('[data-ll-gate-dialog]');if(!dlg)return;function q(s){return dlg.querySelector('[data-ll-gate-'+s+']');}var hd=q('heading'),sub=q('sub'),flds=q('fields'),err=q('err'),form=q('form'),btn=q('submit'),cur=null;function mk(t,c,tx){var e=d.createElement(t);if(c)e.className=c;if(tx)e.textContent=tx;return e;}function addF(lb,ty,nm,ph){var l=mk('label','ll-form-field');l.appendChild(mk('span','',lb));var i=mk('input','ll-form-input');i.type=ty;i.name=nm;i.required=true;if(ph)i.placeholder=ph;l.appendChild(i);flds.appendChild(l);return i;}function cls(){if(dlg.close){try{dlg.close();}catch(_){dlg.removeAttribute('open');}}else{dlg.removeAttribute('open');}}function openGate(el){function g(k){return el.getAttribute('data-ll-gate-'+k);}cur={id:g('block'),type:g('type')};if(hd)hd.textContent=g('title')||'Protected content';if(err)err.textContent='';if(btn){btn.disabled=false;btn.hidden=false;btn.textContent='Unlock';}if(flds)flds.textContent='';var st='';if(cur.type==='password'){st=g('hint')||'Enter the password to unlock.';addF('Password','password','password','Enter password').autocomplete='off';}else if(cur.type==='age'){st='You must be at least '+(g('min-age')||'18')+' years old to continue.';addF('Date of birth','date','dob');}else if(cur.type==='confirmation'){st='Confirm below to continue.';var l3=mk('label','ll-gate-check'),cb=mk('input');cb.type='checkbox';cb.name='confirmed';cb.value='1';cb.required=true;l3.appendChild(cb);l3.appendChild(mk('span','',g('confirm')||'I confirm I want to view this content'));flds.appendChild(l3);}else if(cur.type==='lead'){st=g('prompt')||'Enter your email to unlock.';if(g('req-name')==='1')addF('Name','text','name','Your name');addF('Email','email','email','Email address');}if(sub)sub.textContent=st;if(dlg.showModal){try{dlg.showModal();}catch(_){dlg.setAttribute('open','');}}else{dlg.setAttribute('open','');}var f1=flds&&flds.querySelector('input');if(f1)f1.focus();}d.addEventListener('click',function(e){var tg=e.target&&e.target.closest&&e.target.closest('[data-ll-gate-block]');if(tg){e.preventDefault();openGate(tg);return;}if(e.target&&e.target.closest&&e.target.closest('[data-ll-gate-close]')){cls();return;}if(e.target===dlg)cls();});if(form){form.addEventListener('submit',function(e){e.preventDefault();if(!cur)return;if(err)err.textContent='';if(btn)btn.disabled=true;var pl={blockId:cur.id},fd=new FormData(form);if(cur.type==='password')pl.password=String(fd.get('password')||'');if(cur.type==='age')pl.dob=String(fd.get('dob')||'');if(cur.type==='confirmation')pl.confirmed=fd.get('confirmed')==='1';if(cur.type==='lead'){pl.email=String(fd.get('email')||'');if(fd.has('name'))pl.name=String(fd.get('name')||'');}fetch('/api/public/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pl)}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});}).then(function(res){if(!res.ok||!res.j.unlocked||!res.j.destinationUrl){if(err)err.textContent=(res.j&&res.j.error)||'Could not unlock.';if(btn)btn.disabled=false;return;}if(window.__llBeat)window.__llBeat('c',cur.id);if(flds){flds.textContent='';var lk=mk('a','ll-form-btn',res.j.isDownload?'Download file':'Continue to destination');lk.href=res.j.destinationUrl;lk.setAttribute('data-ll-gate-unlocked-link','true');if(!res.j.isDownload){lk.target='_blank';lk.rel='noopener noreferrer';}lk.style.textAlign='center';lk.style.textDecoration='none';flds.appendChild(lk);}if(sub)sub.textContent='Unlocked! Open your destination below.';if(btn)btn.hidden=true;if(res.j.isDownload)window.location.assign(res.j.destinationUrl);}).catch(function(){if(err)err.textContent='Network error. Please retry.';if(btn)btn.disabled=false;});});}})();
`.trim();

const CHAT_MICRO_SCRIPT = `
(function(){var f=document.querySelector('[data-ll-chat-open]'),l=false;if(!f)return;f.addEventListener('click',function(){if(l)return;l=true;var s=document.createElement('script');s.src='/ll-chat.js';s.defer=true;document.head.appendChild(s);});})();
`.trim();

export function buildPublicBioInlineScript(features: {
  hasCountdown: boolean;
  hasTabs: boolean;
  hasPopup: boolean;
  hasForm: boolean;
  hasGates?: boolean;
  hasAiChat?: boolean;
}): string {
  const parts = [PUBLIC_BIO_INLINE_SCRIPT];
  if (features.hasCountdown) parts.push(COUNTDOWN_MICRO_SCRIPT);
  if (features.hasTabs || features.hasPopup) parts.push(TABS_POPUP_MICRO_SCRIPT);
  if (features.hasForm) parts.push(FORM_MICRO_SCRIPT);
  if (features.hasGates) parts.push(GATE_MICRO_SCRIPT);
  if (features.hasAiChat) parts.push(CHAT_MICRO_SCRIPT);
  return parts.join("\n");
}

const LOCK_ICON_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

function formatGatePillText(gate: NonNullable<RenderableBlock["gate"]>): string {
  if (gate.type === "password") return "Password";
  if (gate.type === "age") return `${gate.minAge ?? 18}+`;
  if (gate.type === "confirmation") return "Confirm";
  return "Email unlock";
}

function buildGateTriggerAttrs(
  block: RenderableBlock,
  gate: NonNullable<RenderableBlock["gate"]>
): string {
  const attrs = [
    'type="button"',
    `data-ll-block-id="${escapeHtml(block.id)}"`,
    `data-ll-gate-block="${escapeHtml(block.id)}"`,
    `data-ll-gate-type="${escapeHtml(gate.type)}"`,
    `data-ll-gate-title="${escapeHtml(block.title || "Protected content")}"`,
  ];
  if (gate.hint) attrs.push(`data-ll-gate-hint="${escapeHtml(gate.hint)}"`);
  if (gate.minAge) attrs.push(`data-ll-gate-min-age="${escapeHtml(String(gate.minAge))}"`);
  if (gate.confirmLabel) {
    attrs.push(`data-ll-gate-confirm="${escapeHtml(gate.confirmLabel)}"`);
  }
  if (gate.leadPrompt) attrs.push(`data-ll-gate-prompt="${escapeHtml(gate.leadPrompt)}"`);
  if (gate.requireName) attrs.push('data-ll-gate-req-name="1"');
  return attrs.join(" ");
}

function renderLinkCardHtml(
  block: RenderableBlock,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  isGridItem = false
): string {
  const gate = !isLite ? (block.gate ?? null) : null;
  if (!gate && !block.url) return "";

  const data = block.data as LinkBlockData;
  const openExternal = data.openInNewTab !== false;
  const externalAttrs = openExternal
    ? ' target="_blank" rel="noopener noreferrer nofollow"'
    : "";
  const blockAttr = ` data-ll-block-id="${escapeHtml(block.id)}"`;
  const styleAttr = buildCustomBlockInlineStyle(block.customStyles, isLite);
  const radiusClass = resolveBlockRadiusClass(block, defaultRadiusClass, isLite);
  const label = block.title || block.url || "Protected link";
  const subtitleHtml = data.subtitle
    ? `<span class="ll-link-subtitle">${escapeHtml(data.subtitle)}</span>`
    : "";
  const badgeHtml =
    !isLite && data.badge
      ? `<span class="ll-link-badge">${escapeHtml(data.badge)}</span>`
      : "";
  const gatePillHtml = gate
    ? `<span class="ll-gate-pill">${escapeHtml(formatGatePillText(gate))}</span>`
    : "";

  const wrapInteractive = (className: string, innerHtml: string): string => {
    if (gate) {
      return `<button ${buildGateTriggerAttrs(block, gate)} class="${className} ll-gate-trigger"${styleAttr}>${innerHtml}</button>`;
    }
    return `<a href="${escapeHtml(block.url ?? "")}"${externalAttrs}${blockAttr} class="${className}"${styleAttr}>${innerHtml}</a>`;
  };

  const trailingIcon = gate
    ? `<span class="ll-link-arrow" aria-hidden="true">${LOCK_ICON_SVG}</span>`
    : `<span class="ll-link-arrow" aria-hidden="true">&rarr;</span>`;

  if (isGridItem && !isLite) {
    const mediaHtml = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" loading="lazy" class="ll-link-grid-media" />`
      : `<div class="ll-link-grid-fallback" aria-hidden="true">${escapeHtml(label.slice(0, 1).toUpperCase())}</div>`;
    return wrapInteractive(
      `ll-link-card ll-link-grid-card ${buttonVariantClass} ${radiusClass}`,
      `${mediaHtml}<span class="ll-link-grid-body"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}${gatePillHtml}</span>`
    );
  }

  if (!isLite && block.layout === "button_image") {
    const bgImg = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" loading="lazy" class="ll-link-image-bg" />`
      : "";
    return wrapInteractive(
      `ll-link-card ll-link-image-btn ${buttonVariantClass} ${radiusClass}`,
      `${bgImg}<span class="ll-link-image-scrim" aria-hidden="true"></span><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}${gatePillHtml}</span>${trailingIcon}`
    );
  }

  if (!isLite && block.layout === "thumbnail_highlight") {
    const coverHtml = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" loading="lazy" class="ll-link-highlight-img" />`
      : "";
    return wrapInteractive(
      `ll-link-card ll-link-highlight ${buttonVariantClass} ${radiusClass}`,
      `${coverHtml}<span class="ll-link-highlight-body"><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}${gatePillHtml}</span>${trailingIcon}</span>`
    );
  }

  if (!isLite && block.layout === "thumbnail_basic") {
    const thumbHtml = block.thumbnailUrl
      ? `<img src="${escapeHtml(block.thumbnailUrl)}" alt="" width="48" height="48" loading="lazy" class="ll-link-thumb" />`
      : `<span class="ll-link-thumb-placeholder" aria-hidden="true">${escapeHtml(label.slice(0, 1).toUpperCase())}</span>`;
    return wrapInteractive(
      `ll-link-card ${buttonVariantClass} ${radiusClass}`,
      `${thumbHtml}<span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}${gatePillHtml}</span>${trailingIcon}`
    );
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
    !isLite && block.layout === "caption_centered" && !gate ? "" : trailingIcon;

  return wrapInteractive(
    `ll-link-card${layoutVariantClass} ${buttonVariantClass} ${radiusClass}`,
    `<span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${subtitleHtml}${badgeHtml}${gatePillHtml}</span>${arrowHtml}`
  );
}

function renderSocialsHtml(block: RenderableBlock): string {
  const data = block.data as SocialsBlockData;
  if (!data.items || data.items.length === 0) return "";
  const blockAttr = ` data-ll-block-id="${escapeHtml(block.id)}"`;
  const pills = data.items
    .map((item) => {
      const externalAttrs = item.url.startsWith("mailto:")
        ? ""
        : ' target="_blank" rel="noopener noreferrer nofollow"';
      const label = item.label || SOCIAL_LABELS[item.platform] || item.platform;
      return `<a href="${escapeHtml(item.url)}"${externalAttrs}${blockAttr} class="ll-social-pill">${escapeHtml(label)}</a>`;
    })
    .join("");
  return `<nav class="ll-socials-row" aria-label="Social links">${pills}</nav>`;
}

function renderNodeHtml(
  node: RenderNode,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  publicBaseUrl: string,
  formSecurity?: {
    turnstileSiteKey?: string;
    turnstileScriptUrl?: string;
  }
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
        renderNodeHtml(
          child,
          buttonVariantClass,
          defaultRadiusClass,
          isLite,
          publicBaseUrl,
          formSecurity
        )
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
    const tsSiteKey = formSecurity?.turnstileSiteKey?.trim() || "";
    const tsScriptUrl = formSecurity?.turnstileScriptUrl?.trim() || "";
    const tsFormAttr =
      tsSiteKey && tsScriptUrl ? ` data-ll-ts-src="${escapeHtml(tsScriptUrl)}"` : "";
    const turnstileWidgetHtml = tsSiteKey
      ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(tsSiteKey)}"></div>`
      : "";
    return `<section class="ll-card-block"${styleAttr}>${block.title ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>` : ""}${data.description ? `<p class="ll-text-body">${escapeHtml(data.description)}</p>` : ""}<form class="ll-form" data-ll-form="${escapeHtml(block.id)}"${tsFormAttr} method="post" action="/api/public/forms/${escapeHtml(block.id)}/submit"><input type="text" name="_hp" tabindex="-1" autocomplete="off" class="ll-form-hp" aria-hidden="true" />${fieldsHtml}${consentHtml}${turnstileWidgetHtml}<button type="submit" class="ll-form-btn">${escapeHtml(data.submitLabel)}</button><p class="ll-form-status" data-ll-form-status="true" aria-live="polite"></p></form></section>`;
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
    const radiusClass = resolveBlockRadiusClass(block, defaultRadiusClass, isLite);
    const gate = !isLite ? (block.gate ?? null) : null;
    if (gate) {
      return `<button ${buildGateTriggerAttrs(block, gate)} class="ll-link-card ll-gate-trigger ${buttonVariantClass} ${radiusClass}"${styleAttr}><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(block.title || data.buttonLabel)}</span>${data.description ? `<span class="ll-link-subtitle">${escapeHtml(data.description)}</span>` : ""}<span class="ll-link-badge">Protected file</span><span class="ll-gate-pill">${escapeHtml(formatGatePillText(gate))}</span></span><span class="ll-link-arrow" aria-hidden="true">${LOCK_ICON_SVG}</span></button>`;
    }
    const fileName = block.fileMeta?.filename || data.fileName || "Downloadable file";
    const sizeText = formatFileSize(block.fileMeta?.size ?? data.fileSizeBytes);
    const metaLine = [fileName, sizeText].filter(Boolean).join(" · ");
    const href = `/api/public/files/${encodeURIComponent(block.id)}`;
    return `<a href="${escapeHtml(href)}" data-ll-block-id="${escapeHtml(block.id)}" class="ll-link-card ${buttonVariantClass} ${radiusClass}"${styleAttr}><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(block.title || data.buttonLabel)}</span>${data.description ? `<span class="ll-link-subtitle">${escapeHtml(data.description)}</span>` : ""}<span class="ll-link-badge">${escapeHtml(metaLine)}</span></span><span class="ll-link-arrow" aria-hidden="true">&darr;</span></a>`;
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
    return `<section aria-label="${escapeHtml(block.title || "Instagram feed")}">${block.title ? `<h2 class="ll-text-heading" style="margin-bottom:8px">${escapeHtml(block.title)}</h2>` : ""}<div class="ll-link-grid ll-link-grid-${cols}">${cards}</div></section>`;
  }

  return "";
}

export function renderPublicBioHtml(
  props: ProfileRenderModelInput & {
    seoTitle?: string;
    seoDescription?: string;
    seoOgImageUrl?: string;
    isNoindex: boolean;
    trackingPixels?: TrackingPixelsConfig;
    disableBeacon?: boolean;
    turnstileSiteKey?: string;
    turnstileScriptUrl?: string;
    aiChatMaxPromptChars?: number;
    aiChatMaxHistoryTurns?: number;
  }
): string {
  const { profile, appName, mode, publicBaseUrl } = props;
  const vm = buildProfileViewModel(props);
  const title = props.seoTitle?.trim() || `${profile.displayName} | ${appName}`;
  const description =
    props.seoDescription?.trim() || profile.bio || `${profile.displayName} on ${appName}`;
  const publicScheme = publicBaseUrl.startsWith("http://") ? "http://" : "https://";
  const customBaseUrl =
    props.isCustomDomain && props.servingHost
      ? `${publicScheme}${props.servingHost.replace(/\/$/, "")}`
      : null;
  const activeTabSection = vm.hasTabs ? vm.tabSections.find((s) => s.isActive) : undefined;
  const canonicalUrl = customBaseUrl
    ? activeTabSection && !activeTabSection.tab.isDefault
      ? `${customBaseUrl}/${encodeURIComponent(activeTabSection.tab.slug)}`
      : `${customBaseUrl}/`
    : activeTabSection && !activeTabSection.tab.isDefault
      ? `${publicBaseUrl.replace(/\/$/, "")}/${encodeURIComponent(profile.slug)}/${encodeURIComponent(activeTabSection.tab.slug)}`
      : `${publicBaseUrl.replace(/\/$/, "")}/${encodeURIComponent(profile.slug)}`;
  const embedParentUrl = customBaseUrl ?? publicBaseUrl;
  const formSecurity =
    props.turnstileSiteKey && props.turnstileScriptUrl
      ? {
          turnstileSiteKey: props.turnstileSiteKey,
          turnstileScriptUrl: props.turnstileScriptUrl,
        }
      : undefined;
  const ogImageUrl = props.seoOgImageUrl?.trim() || profile.avatarUrl || "";
  const cssVars = serializeCssVars(buildThemeCssVarsMap(profile.theme, mode));

  const avatarMarkup = profile.avatarUrl
    ? `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.displayName)}" width="96" height="96" class="ll-bio-avatar" />`
    : `<div class="ll-bio-avatar ll-bio-avatar-fallback" aria-hidden="true">${escapeHtml(vm.initials)}</div>`;

  const renderNodesList = (nodes: RenderNode[]) =>
    nodes.length === 0
      ? `<p class="ll-bio-empty">No links published yet.</p>`
      : nodes
          .map((node) =>
            renderNodeHtml(
              node,
              vm.buttonVariantClass,
              vm.radiusClass,
              vm.isLite,
              embedParentUrl,
              formSecurity
            )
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

  const titleHeadingMarkup = vm.activeWordmarkSvg
    ? `<h1 class="ll-bio-name"><span class="ll-wordmark">${vm.activeWordmarkSvg}</span><span class="ll-sr-only">${escapeHtml(profile.displayName)}</span></h1>`
    : `<h1 class="ll-bio-name">${escapeHtml(profile.displayName)}</h1>`;

  let headerMarkup = "";
  if (vm.headerLayout === "business") {
    headerMarkup = `<header class="ll-bio-header ll-header-business">${avatarMarkup}<div class="ll-header-business-body">${titleHeadingMarkup}<p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</div></header>`;
  } else if (vm.headerLayout === "headshot") {
    const heroBg = profile.avatarUrl
      ? `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.displayName)}" class="ll-headshot-bg" />`
      : "";
    headerMarkup = `<header class="ll-bio-header ll-header-headshot">${heroBg}<span class="ll-headshot-scrim" aria-hidden="true"></span>${titleHeadingMarkup}<p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</header>`;
  } else if (vm.headerLayout === "banner") {
    headerMarkup = `<header class="ll-bio-header ll-header-banner"><div class="ll-banner-cover" aria-hidden="true"></div>${avatarMarkup}${titleHeadingMarkup}<p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</header>`;
  } else {
    headerMarkup = `<header class="ll-bio-header">${avatarMarkup}${titleHeadingMarkup}<p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}${actionsMarkup}</header>`;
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

  // Mandatory "Report" link on every public page per Plan v1.0 §4 (cannot be hidden by creators)
  const reportMarkup = `<a href="${escapeHtml(vm.reportUrl)}" class="ll-report-link">Report</a>`;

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

  const gateDialogMarkup = vm.hasGates
    ? `<dialog class="ll-gate-dialog" data-ll-gate-dialog="true" aria-labelledby="ll-gate-heading"><div class="ll-gate-sheet"><div class="ll-gate-head"><div><h2 id="ll-gate-heading" class="ll-text-heading" data-ll-gate-heading="true">Protected content</h2><p class="ll-link-subtitle" data-ll-gate-sub="true" style="margin:2px 0 0"></p></div><button type="button" class="ll-gate-close" data-ll-gate-close="true" aria-label="Close">&times;</button></div><form class="ll-form" data-ll-gate-form="true" style="margin-top:0"><div data-ll-gate-fields="true" style="display:flex;flex-direction:column;gap:10px"></div><p class="ll-gate-err" data-ll-gate-err="true" aria-live="polite"></p><button type="submit" class="ll-form-btn" data-ll-gate-submit="true">Unlock</button></form></div></dialog>`
    : "";

  let aiChatMarkup = "";
  if (vm.hasAiChat) {
    const chipsMarkup =
      vm.aiChatSuggestedPrompts.length > 0
        ? `<div class="ll-chat-prompts">${vm.aiChatSuggestedPrompts
            .map(
              (prompt) =>
                `<button type="button" class="ll-chat-chip" data-ll-chat-chip="true">${escapeHtml(prompt)}</button>`
            )
            .join("")}</div>`
        : "";
    const chatTsAttrs = formSecurity
      ? ` data-ll-ts-src="${escapeHtml(formSecurity.turnstileScriptUrl)}"`
      : "";
    const chatTsWidget = formSecurity
      ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(formSecurity.turnstileSiteKey)}"></div>`
      : "";
    const chatMaxPromptChars = Math.max(100, props.aiChatMaxPromptChars ?? 600);
    const chatMaxHistMsgs = Math.max(2, (props.aiChatMaxHistoryTurns ?? 6) * 2);
    aiChatMarkup = `<button type="button" class="ll-chat-fab" data-ll-chat-open="true" aria-label="Ask AI assistant">Ask AI</button><dialog class="ll-chat-dialog" data-ll-chat-dialog="true" data-ll-chat-pid="${escapeHtml(profile.id)}" data-ll-chat-max-hist="${chatMaxHistMsgs}"${chatTsAttrs} aria-labelledby="ll-chat-heading"><div class="ll-chat-sheet"><div class="ll-gate-head"><div><h2 id="ll-chat-heading" class="ll-text-heading">Ask ${escapeHtml(profile.displayName)}&apos;s AI</h2><p class="ll-link-subtitle" style="margin:2px 0 0">Grounded in this page&apos;s public info</p></div><button type="button" class="ll-gate-close" data-ll-chat-close="true" aria-label="Close">&times;</button></div><div class="ll-chat-log" data-ll-chat-log="true"><div class="ll-chat-msg ll-chat-msg-bot">${escapeHtml(vm.aiChatGreeting)}</div></div>${chipsMarkup}<form class="ll-form" data-ll-chat-form="true" style="margin-top:0"><input type="text" name="_hp" tabindex="-1" autocomplete="off" class="ll-form-hp" aria-hidden="true" />${chatTsWidget}<div class="ll-chat-row"><input type="text" class="ll-form-input" data-ll-chat-input="true" placeholder="Ask a question..." maxlength="${chatMaxPromptChars}" required /><button type="submit" class="ll-form-btn" data-ll-chat-send="true">Send</button></div><p class="ll-gate-err" data-ll-chat-err="true" aria-live="polite"></p></form></div></dialog>`;
  }

  const criticalCss = buildPublicBioCss({
    vm,
    theme: profile.theme,
    hasConsent: Boolean(consentBarMarkup),
  });

  const inlineScript = buildPublicBioInlineScript({
    hasCountdown: vm.hasCountdown,
    hasTabs: vm.hasTabs,
    hasPopup: vm.hasPopup,
    hasForm: vm.hasForm,
    hasGates: vm.hasGates,
    hasAiChat: vm.hasAiChat,
  });

  const ogTags = [
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:type" content="profile" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    ...(ogImageUrl
      ? [
          `<meta property="og:image" content="${escapeHtml(ogImageUrl)}" />`,
          `<meta name="twitter:card" content="summary_large_image" />`,
          `<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />`,
        ]
      : [`<meta name="twitter:card" content="summary" />`]),
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
  ].join("\n");

  return `<!doctype html>
<html lang="en" style="${escapeHtml(cssVars)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
${ogTags}
${props.isNoindex ? '<meta name="robots" content="noindex, nofollow" />' : ""}
<style>${criticalCss}</style>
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
${gateDialogMarkup}
${aiChatMarkup}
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
