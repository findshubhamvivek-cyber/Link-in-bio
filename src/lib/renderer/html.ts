import { DESIGN_TOKENS } from "@/config/design-tokens";
import { getEmbedProviderSpec } from "@/lib/renderer/embeds";
import {
  getTrackingPixelProviders,
  hasActiveTrackingPixels,
} from "@/lib/renderer/pixels";
import {
  buildProfileViewModel,
  SOCIAL_LABELS,
  type ProfileRenderModelInput,
  type RenderableBlock,
  type RenderNode,
} from "@/lib/renderer/view-model";
import type {
  CustomStyles,
  DividerBlockData,
  FolderBlockData,
  LinkBlockData,
  MediaBlockData,
  SocialsBlockData,
  TextBlockData,
  ThemeConfig,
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
    bgImage = `linear-gradient(color-mix(in srgb, ${theme.surfaceColor} 78%, transparent), color-mix(in srgb, ${theme.surfaceColor} 88%, transparent)), url("${theme.backgroundValue}")`;
  }

  const bannerBg = theme.bannerImageUrl
    ? `url("${theme.bannerImageUrl}") center/cover no-repeat`
    : theme.bannerColor || theme.accentColor;

  return {
    "--ll-bg": bgColor,
    "--ll-bg-image": bgImage,
    "--ll-banner-bg": bannerBg,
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
.ll-bio-shell{min-height:100vh;display:flex;justify-content:center;padding:40px 20px 72px}
.ll-bio-container{width:100%;max-width:560px;display:flex;flex-direction:column;gap:24px}
.ll-bio-header{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px}
.ll-header-banner{overflow:hidden;border-radius:20px;background:var(--ll-surface);border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.06);padding-bottom:24px}
.ll-banner-cover{width:100%;height:124px;background:var(--ll-banner-bg)}
.ll-header-banner .ll-bio-avatar{margin-top:-48px;border:4px solid var(--ll-surface)}
.ll-header-banner .ll-bio-name,.ll-header-banner .ll-bio-tagline{padding:0 20px}
.ll-bio-avatar{width:96px;height:96px;border-radius:999px;object-fit:cover;border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.08);background:var(--ll-surface)}
.ll-bio-avatar-fallback{display:grid;place-items:center;background:var(--ll-surface-subtle);color:var(--ll-ink);font-weight:700;font-size:28px;letter-spacing:-0.02em}
.ll-bio-name{margin:8px 0 0;font-size:26px;font-weight:700;letter-spacing:-0.025em;line-height:1.2}
.ll-bio-handle{margin:0;font-size:14px;color:var(--ll-ink-muted);font-weight:500}
.ll-bio-tagline{margin:6px 0 0;max-width:440px;font-size:15px;color:var(--ll-ink-muted);line-height:1.6}
.ll-share-pill{margin-top:8px;appearance:none;border:1px solid var(--ll-border);background:var(--ll-surface);color:var(--ll-ink);border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;transition:transform .15s ease,box-shadow .15s ease}
.ll-share-pill:hover{box-shadow:0 4px 12px rgba(0,0,0,0.08)}
.ll-share-pill:active{transform:scale(0.98)}
.ll-bio-blocks{display:flex;flex-direction:column;gap:12px}
.ll-bio-empty{text-align:center;color:var(--ll-ink-muted);font-size:14px;padding:24px;border:1px dashed var(--ll-border);border-radius:16px}
.ll-link-card{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:16px 20px;text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease;overflow:hidden}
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
.ll-link-badge{display:inline-block;margin-top:4px;width:fit-content;padding:2px 8px;border-radius:999px;background:var(--ll-surface-subtle);color:var(--ll-accent);font-size:11px;font-weight:700}
.ll-btn-shadow{box-shadow:0 4px 16px rgba(0,0,0,0.06)}
.ll-btn-shadow:hover{transform:translateY(-1px);box-shadow:0 8px 24px rgba(0,0,0,0.10);border-color:var(--ll-border-strong)}
.ll-btn-outline{background:transparent;border:1.5px solid var(--ll-ink)}
.ll-btn-outline:hover{background:var(--ll-surface-subtle)}
.ll-btn-flat{background:var(--ll-surface-subtle);border-color:transparent}
.ll-btn-flat:hover{border-color:var(--ll-border)}
.ll-radius-md{border-radius:12px}
.ll-radius-lg{border-radius:16px}
.ll-radius-pill{border-radius:999px}
.ll-link-highlight.ll-radius-pill,.ll-link-grid-card.ll-radius-pill{border-radius:20px}
.ll-link-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.ll-link-title{font-size:15px;font-weight:600;letter-spacing:-0.01em;overflow-wrap:anywhere}
.ll-link-subtitle{font-size:13px;color:var(--ll-ink-muted);overflow-wrap:anywhere}
.ll-link-arrow{flex-shrink:0;color:var(--ll-accent);font-weight:600;font-size:16px}
.ll-socials-row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:4px 0}
.ll-social-pill{text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600;transition:background .15s ease,border-color .15s ease}
.ll-social-pill:hover{background:var(--ll-surface-subtle);border-color:var(--ll-border-hover)}
.ll-text-card{background:var(--ll-surface);border:1px solid var(--ll-border);border-radius:16px;padding:18px 20px}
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
.ll-folder-body{display:flex;flex-direction:column;gap:10px;padding:0 16px 16px;border-top:1px solid var(--ll-border);padding-top:14px}
.ll-bio-footer{margin-top:auto;padding-top:16px;display:flex;flex-direction:column;align-items:center;gap:12px}
.ll-lite-badge{position:sticky;bottom:16px;display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:var(--ll-badge-bg);color:var(--ll-badge-ink);text-decoration:none;font-size:13px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,0.16);transition:transform .15s ease}
.ll-lite-badge:hover{transform:translateY(-1px)}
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

// Minimal vanilla JS (< 1.8 KB) for share button, /_e view/click beacons, and consent-gated pixels
export const PUBLIC_BIO_INLINE_SCRIPT = `
(function(){var s=document.querySelector('[data-ll-pid]');var pid=s&&s.getAttribute('data-ll-pid');var mode=(s&&s.getAttribute('data-ll-mode'))||'F';function beat(t,b){if(!pid)return;var p=JSON.stringify({p:pid,t:t,b:b||null,m:mode,r:document.referrer||''});if(navigator.sendBeacon){navigator.sendBeacon('/_e',new Blob([p],{type:'application/json'}));}else{fetch('/_e',{method:'POST',body:p,keepalive:true,credentials:'omit'}).catch(function(){});}}if(pid&&!s.hasAttribute('data-ll-no-beacon')){beat('v');}document.addEventListener('pointerdown',function(e){var a=e.target&&e.target.closest&&e.target.closest('[data-ll-block-id]');if(a&&pid&&!s.hasAttribute('data-ll-no-beacon')){beat('c',a.getAttribute('data-ll-block-id'));}});document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-ll-share]');if(!b)return;var u=window.location.href;if(navigator.share){navigator.share({url:u,title:document.title}).catch(function(){});return;}if(navigator.clipboard){navigator.clipboard.writeText(u).then(function(){var t=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=t;},1600);}).catch(function(){});}});var bar=document.querySelector('[data-ll-consent-bar]');if(bar){var loaded=false;function loadPx(){if(loaded)return;loaded=true;var ms=bar.getAttribute('data-ll-meta-src');var mi=bar.getAttribute('data-ll-meta-id');if(ms&&mi){var f=window.fbq=window.fbq||function(){f.callMethod?f.callMethod.apply(f,arguments):f.queue.push(arguments);};f.queue=f.queue||[];f.loaded=true;f.version='2.0';var sc=document.createElement('script');sc.async=true;sc.src=ms;document.head.appendChild(sc);f('init',mi);f('track','PageView');}var gs=bar.getAttribute('data-ll-ga-src');var gi=bar.getAttribute('data-ll-ga-id');if(gs&&gi){window.dataLayer=window.dataLayer||[];function gt(){window.dataLayer.push(arguments);}window.gtag=gt;var gsc=document.createElement('script');gsc.async=true;gsc.src=gs;document.head.appendChild(gsc);gt('js',new Date());gt('config',gi);}}var saved=null;try{saved=localStorage.getItem('ll_px_consent');}catch(_){}if(saved==='granted'){loadPx();}else if(saved!=='denied'){bar.removeAttribute('hidden');}bar.addEventListener('click',function(e){var act=e.target&&e.target.getAttribute&&e.target.getAttribute('data-ll-consent');if(!act)return;try{localStorage.setItem('ll_px_consent',act==='accept'?'granted':'denied');}catch(_){}bar.setAttribute('hidden','');if(act==='accept'){loadPx();}});}})();
`.trim();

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

  return `<a href="${escapeHtml(block.url)}"${externalAttrs}${blockAttr} class="ll-link-card ${buttonVariantClass} ${radiusClass}"${styleAttr}><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(label)}</span>${block.layout === "button_caption" || data.subtitle ? subtitleHtml : ""}${badgeHtml}</span><span class="ll-link-arrow" aria-hidden="true">&rarr;</span></a>`;
}

function renderNodeHtml(
  node: RenderNode,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean
): string {
  if (node.kind === "grid") {
    const cards = node.items
      .map((item) =>
        renderLinkCardHtml(item, buttonVariantClass, defaultRadiusClass, isLite, true)
      )
      .join("");
    return `<div class="ll-link-grid ll-link-grid-${node.columns}">${cards}</div>`;
  }

  if (node.kind === "folder") {
    const data = node.block.data as FolderBlockData;
    const openAttr = data.defaultOpen ? " open" : "";
    const descHtml = data.description
      ? `<span class="ll-folder-desc">${escapeHtml(data.description)}</span>`
      : "";
    const inner = node.children
      .map((child) => renderNodeHtml(child, buttonVariantClass, defaultRadiusClass, isLite))
      .join("");
    return `<details class="ll-folder"${openAttr}><summary class="ll-folder-summary"><span>${escapeHtml(node.block.title || "Collection")}${descHtml}</span><span class="ll-folder-chevron" aria-hidden="true">&#9662;</span></summary><div class="ll-folder-body">${inner || `<p class="ll-bio-empty">Empty folder</p>`}</div></details>`;
  }

  const block = node.block;
  if (block.type === "LINK") {
    return renderLinkCardHtml(block, buttonVariantClass, defaultRadiusClass, isLite, false);
  }

  if (block.type === "SOCIALS") {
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

  if (block.type === "TEXT") {
    const data = block.data as TextBlockData;
    const heading = block.title
      ? `<h2 class="ll-text-heading">${escapeHtml(block.title)}</h2>`
      : "";
    const alignClass = data.align === "center" ? " ll-text-center" : "";
    const styleAttr = buildCustomBlockInlineStyle(block.customStyles, isLite);
    return `<article class="ll-text-card${alignClass}"${styleAttr}>${heading}<p class="ll-text-body">${escapeHtml(data.body)}</p></article>`;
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
    return `<div class="ll-media-card">${titleBar}<iframe src="${escapeHtml(data.embedUrl)}" title="${escapeHtml(block.title || spec.label)}" class="ll-media-frame ${ratioClass}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="${escapeHtml(spec.sandbox)}" allow="encrypted-media; picture-in-picture"></iframe></div>`;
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
  const { profile, appName, mode } = props;
  const vm = buildProfileViewModel(props);
  const title = props.seoTitle?.trim() || `${profile.displayName} | ${appName}`;
  const description =
    props.seoDescription?.trim() || profile.bio || `${profile.displayName} on ${appName}`;
  const cssVars = serializeCssVars(buildThemeCssVarsMap(profile.theme, mode));

  const avatarMarkup = profile.avatarUrl
    ? `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.displayName)}" width="96" height="96" class="ll-bio-avatar" />`
    : `<div class="ll-bio-avatar ll-bio-avatar-fallback" aria-hidden="true">${escapeHtml(vm.initials)}</div>`;

  const blocksMarkup =
    vm.renderNodes.length === 0
      ? `<p class="ll-bio-empty">No links published yet.</p>`
      : vm.renderNodes
          .map((node) =>
            renderNodeHtml(node, vm.buttonVariantClass, vm.radiusClass, vm.isLite)
          )
          .join("");

  const shareMarkup = profile.showShareButton
    ? `<button type="button" class="ll-share-pill" data-ll-share="true" aria-label="Copy profile link">Share</button>`
    : "";

  const liteBadgeMarkup = vm.isLite
    ? `<a href="${escapeHtml(vm.signupRefUrl)}" class="ll-lite-badge" data-ll-lite-badge="true"><span class="ll-lite-dot" aria-hidden="true"></span><span>Made with ${escapeHtml(appName)}</span></a>`
    : "";

  const reportMarkup = profile.showReportLink
    ? `<a href="${escapeHtml(vm.reportUrl)}" class="ll-report-link">Report</a>`
    : "";

  const bannerCoverMarkup =
    vm.headerLayout === "banner" ? `<div class="ll-banner-cover" aria-hidden="true"></div>` : "";
  const headerClass =
    vm.headerLayout === "banner" ? "ll-bio-header ll-header-banner" : "ll-bio-header";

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
<body>
<div class="ll-bio-shell ${vm.isLite ? "ll-mode-lite" : "ll-mode-full"}${hasConsentClass}" ${shellBeaconAttrs}>
<main class="ll-bio-container">
<header class="${headerClass}">
${bannerCoverMarkup}
${avatarMarkup}
<h1 class="ll-bio-name">${escapeHtml(profile.displayName)}</h1>
<p class="ll-bio-handle">@${escapeHtml(profile.slug)}</p>
${profile.bio ? `<p class="ll-bio-tagline">${escapeHtml(profile.bio)}</p>` : ""}
${shareMarkup}
</header>
<section class="ll-bio-blocks" aria-label="Profile content">
${blocksMarkup}
</section>
<footer class="ll-bio-footer">
${liteBadgeMarkup}
${reportMarkup}
</footer>
</main>
</div>
${consentBarMarkup}
<script>${PUBLIC_BIO_INLINE_SCRIPT}</script>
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
