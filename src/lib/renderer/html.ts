import { DESIGN_TOKENS } from "@/config/design-tokens";
import {
  buildProfileViewModel,
  SOCIAL_LABELS,
  type ProfileRenderModelInput,
} from "@/lib/renderer/view-model";
import type {
  CustomStyles,
  LinkBlockData,
  SocialsBlockData,
  TextBlockData,
  ThemeConfig,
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

function buildThemeCssVars(theme: ThemeConfig, mode: "FULL" | "LITE"): string {
  if (mode === "LITE") {
    return buildNeutralCssVars();
  }

  const fontStack =
    theme.fontPair === "editorial"
      ? DESIGN_TOKENS.fontEditorial
      : theme.fontPair === "mono"
        ? DESIGN_TOKENS.fontMono
        : DESIGN_TOKENS.fontSans;

  const bgValue =
    theme.backgroundMode === "solid" && /^#[0-9a-fA-F]{6}$/.test(theme.backgroundValue)
      ? theme.backgroundValue
      : DESIGN_TOKENS.canvas;

  return [
    `--ll-bg: ${bgValue}`,
    `--ll-surface: ${theme.surfaceColor}`,
    `--ll-surface-subtle: ${DESIGN_TOKENS.surface}`,
    `--ll-ink: ${theme.textColor}`,
    `--ll-ink-muted: ${theme.mutedTextColor}`,
    `--ll-accent: ${theme.accentColor}`,
    `--ll-border: ${theme.borderColor}`,
    `--ll-border-strong: ${DESIGN_TOKENS.borderStrong}`,
    `--ll-border-hover: ${DESIGN_TOKENS.borderHover}`,
    `--ll-badge-bg: ${DESIGN_TOKENS.ink}`,
    `--ll-badge-ink: ${DESIGN_TOKENS.canvas}`,
    `--ll-font: ${fontStack}`,
  ].join("; ");
}

function buildCustomBlockInlineStyle(styles: CustomStyles | null, isLite: boolean): string {
  if (isLite || !styles) return "";
  const parts: string[] = [];
  if (styles.backgroundColor) parts.push(`background-color:${styles.backgroundColor}`);
  if (styles.textColor) parts.push(`color:${styles.textColor}`);
  if (styles.borderColor) parts.push(`border-color:${styles.borderColor}`);
  return parts.length > 0 ? ` style="${escapeHtml(parts.join(";"))}"` : "";
}

export const PUBLIC_BIO_CRITICAL_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{background:var(--ll-bg);color:var(--ll-ink);font-family:var(--ll-font);-webkit-font-smoothing:antialiased;line-height:1.5}
.ll-bio-shell{min-height:100vh;display:flex;justify-content:center;padding:40px 20px 72px}
.ll-bio-container{width:100%;max-width:560px;display:flex;flex-direction:column;gap:28px}
.ll-bio-header{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px}
.ll-bio-avatar{width:96px;height:96px;border-radius:999px;object-fit:cover;border:1px solid var(--ll-border);box-shadow:0 6px 20px rgba(0,0,0,0.08)}
.ll-bio-avatar-fallback{display:grid;place-items:center;background:var(--ll-surface-subtle);color:var(--ll-ink);font-weight:700;font-size:28px;letter-spacing:-0.02em}
.ll-bio-name{margin:8px 0 0;font-size:26px;font-weight:700;letter-spacing:-0.025em;line-height:1.2}
.ll-bio-handle{margin:0;font-size:14px;color:var(--ll-ink-muted);font-weight:500}
.ll-bio-tagline{margin:6px 0 0;max-width:440px;font-size:15px;color:var(--ll-ink-muted);line-height:1.6}
.ll-share-pill{margin-top:8px;appearance:none;border:1px solid var(--ll-border);background:var(--ll-surface);color:var(--ll-ink);border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;transition:transform .15s ease,box-shadow .15s ease}
.ll-share-pill:hover{box-shadow:0 4px 12px rgba(0,0,0,0.08)}
.ll-share-pill:active{transform:scale(0.98)}
.ll-bio-blocks{display:flex;flex-direction:column;gap:12px}
.ll-bio-empty{text-align:center;color:var(--ll-ink-muted);font-size:14px;padding:24px;border:1px dashed var(--ll-border);border-radius:16px}
.ll-link-card{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 20px;text-decoration:none;color:var(--ll-ink);background:var(--ll-surface);border:1px solid var(--ll-border);transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
.ll-btn-shadow{box-shadow:0 4px 16px rgba(0,0,0,0.06)}
.ll-btn-shadow:hover{transform:translateY(-1px);box-shadow:0 8px 24px rgba(0,0,0,0.10);border-color:var(--ll-border-strong)}
.ll-btn-outline{background:transparent;border:1.5px solid var(--ll-ink)}
.ll-btn-outline:hover{background:var(--ll-surface-subtle)}
.ll-btn-flat{background:var(--ll-surface-subtle);border-color:transparent}
.ll-btn-flat:hover{border-color:var(--ll-border)}
.ll-radius-md{border-radius:12px}
.ll-radius-lg{border-radius:16px}
.ll-radius-pill{border-radius:999px}
.ll-link-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.ll-link-title{font-size:15px;font-weight:600;letter-spacing:-0.01em;overflow-wrap:anywhere}
.ll-link-subtitle{font-size:13px;color:var(--ll-ink-muted);overflow-wrap:anywhere}
.ll-link-arrow{flex-shrink:0;color:var(--ll-accent);font-weight:600;font-size:16px}
.ll-socials-row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:4px 0}
.ll-social-pill{text-decoration:none;color:var(--ll-ink);background:var(--ll-surface-subtle);border:1px solid var(--ll-border);border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600;transition:background .15s ease,border-color .15s ease}
.ll-social-pill:hover{background:var(--ll-surface);border-color:var(--ll-border-hover)}
.ll-text-card{background:var(--ll-surface-subtle);border:1px solid var(--ll-border);border-radius:16px;padding:18px 20px}
.ll-text-center{text-align:center}
.ll-text-heading{margin:0 0 6px;font-size:16px;font-weight:600;letter-spacing:-0.01em}
.ll-text-body{margin:0;font-size:14px;color:var(--ll-ink-muted);white-space:pre-wrap;line-height:1.6}
.ll-bio-footer{margin-top:auto;padding-top:16px;display:flex;flex-direction:column;align-items:center;gap:12px}
.ll-lite-badge{position:sticky;bottom:16px;display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:var(--ll-badge-bg);color:var(--ll-badge-ink);text-decoration:none;font-size:13px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,0.16);transition:transform .15s ease}
.ll-lite-badge:hover{transform:translateY(-1px)}
.ll-lite-dot{width:8px;height:8px;border-radius:999px;background:var(--ll-accent)}
.ll-report-link{font-size:12px;color:var(--ll-ink-muted);text-decoration:none}
.ll-report-link:hover{text-decoration:underline}
`.trim();

// Minimal vanilla JS (< 400 bytes) for share button clipboard copy — zero React hydration
export const PUBLIC_BIO_INLINE_SCRIPT = `
document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-ll-share]');if(!b)return;var u=window.location.href;if(navigator.share){navigator.share({url:u,title:document.title}).catch(function(){});return;}if(navigator.clipboard){navigator.clipboard.writeText(u).then(function(){var t=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=t;},1600);}).catch(function(){});}});
`.trim();

export function renderPublicBioHtml(
  props: ProfileRenderModelInput & {
    seoTitle?: string;
    seoDescription?: string;
    isNoindex: boolean;
  }
): string {
  const { profile, appName, mode } = props;
  const vm = buildProfileViewModel(props);
  const title = props.seoTitle?.trim() || `${profile.displayName} | ${appName}`;
  const description =
    props.seoDescription?.trim() || profile.bio || `${profile.displayName} on ${appName}`;
  const cssVars = buildThemeCssVars(profile.theme, mode);

  const avatarMarkup = profile.avatarUrl
    ? `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.displayName)}" width="96" height="96" class="ll-bio-avatar" />`
    : `<div class="ll-bio-avatar ll-bio-avatar-fallback" aria-hidden="true">${escapeHtml(vm.initials)}</div>`;

  const blocksMarkup =
    vm.visibleBlocks.length === 0
      ? `<p class="ll-bio-empty">No links published yet.</p>`
      : vm.visibleBlocks
          .map((block) => {
            if (block.type === "LINK" && block.url) {
              const data = block.data as LinkBlockData;
              const openExternal = data.openInNewTab !== false;
              const externalAttrs = openExternal
                ? ' target="_blank" rel="noopener noreferrer nofollow"'
                : "";
              const styleAttr = buildCustomBlockInlineStyle(block.customStyles, vm.isLite);
              const subtitleHtml = data.subtitle
                ? `<span class="ll-link-subtitle">${escapeHtml(data.subtitle)}</span>`
                : "";
              return `<a href="${escapeHtml(block.url)}"${externalAttrs} class="ll-link-card ${vm.buttonVariantClass} ${vm.radiusClass}"${styleAttr}><span class="ll-link-text"><span class="ll-link-title">${escapeHtml(block.title || block.url)}</span>${subtitleHtml}</span><span class="ll-link-arrow" aria-hidden="true">&rarr;</span></a>`;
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
              return `<article class="ll-text-card${alignClass}">${heading}<p class="ll-text-body">${escapeHtml(data.body)}</p></article>`;
            }

            return "";
          })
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

  return `<!doctype html>
<html lang="en" style="${escapeHtml(cssVars)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
${props.isNoindex ? '<meta name="robots" content="noindex, nofollow" />' : ""}
<style>${PUBLIC_BIO_CRITICAL_CSS}</style>
</head>
<body>
<div class="ll-bio-shell ${vm.isLite ? "ll-mode-lite" : "ll-mode-full"}">
<main class="ll-bio-container">
<header class="ll-bio-header">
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
