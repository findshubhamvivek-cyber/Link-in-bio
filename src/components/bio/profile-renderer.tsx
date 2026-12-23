import type { CSSProperties } from "react";
import { getEmbedProviderSpec } from "@/lib/renderer/embeds";
import { buildThemeCssVarsMap } from "@/lib/renderer/html";
import {
  buildProfileViewModel,
  SOCIAL_LABELS,
  type ProfileRenderModelInput,
  type RenderableBlock,
  type RenderNode,
} from "@/lib/renderer/view-model";
import type {
  DividerBlockData,
  FolderBlockData,
  LinkBlockData,
  MediaBlockData,
  SocialsBlockData,
  TextBlockData,
} from "@/lib/schemas/bio";

export type ProfileRendererProps = ProfileRenderModelInput;

function resolveRadiusClass(
  block: RenderableBlock,
  defaultRadiusClass: string,
  isLite: boolean
): string {
  if (isLite || !block.customStyles?.radius) return defaultRadiusClass;
  if (block.customStyles.radius === "pill") return "ll-radius-pill";
  if (block.customStyles.radius === "md") return "ll-radius-md";
  return "ll-radius-lg";
}

function renderLinkCard(
  block: RenderableBlock,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  isGridItem = false
) {
  if (!block.url) return null;
  const data = block.data as LinkBlockData;
  const openExternal = data.openInNewTab !== false;
  const radiusClass = resolveRadiusClass(block, defaultRadiusClass, isLite);
  const label = block.title || block.url;
  const inlineStyle: CSSProperties | undefined =
    !isLite && block.customStyles
      ? {
          backgroundColor: block.customStyles.backgroundColor,
          color: block.customStyles.textColor,
          borderColor: block.customStyles.borderColor,
        }
      : undefined;

  if (isGridItem && !isLite) {
    return (
      <a
        key={block.id}
        href={block.url}
        target={openExternal ? "_blank" : undefined}
        rel={openExternal ? "noopener noreferrer nofollow" : undefined}
        className={`ll-link-card ll-link-grid-card ${buttonVariantClass} ${radiusClass}`}
        style={inlineStyle}
      >
        {block.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={block.thumbnailUrl} alt="" loading="lazy" className="ll-link-grid-media" />
        ) : (
          <div className="ll-link-grid-fallback" aria-hidden="true">
            {label.slice(0, 1).toUpperCase()}
          </div>
        )}
        <span className="ll-link-grid-body">
          <span className="ll-link-title">{label}</span>
          {data.subtitle ? <span className="ll-link-subtitle">{data.subtitle}</span> : null}
          {data.badge ? <span className="ll-link-badge">{data.badge}</span> : null}
        </span>
      </a>
    );
  }

  if (!isLite && block.layout === "thumbnail_highlight") {
    return (
      <a
        key={block.id}
        href={block.url}
        target={openExternal ? "_blank" : undefined}
        rel={openExternal ? "noopener noreferrer nofollow" : undefined}
        className={`ll-link-card ll-link-highlight ${buttonVariantClass} ${radiusClass}`}
        style={inlineStyle}
      >
        {block.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={block.thumbnailUrl}
            alt=""
            loading="lazy"
            className="ll-link-highlight-img"
          />
        ) : null}
        <span className="ll-link-highlight-body">
          <span className="ll-link-text">
            <span className="ll-link-title">{label}</span>
            {data.subtitle ? <span className="ll-link-subtitle">{data.subtitle}</span> : null}
            {data.badge ? <span className="ll-link-badge">{data.badge}</span> : null}
          </span>
          <span className="ll-link-arrow" aria-hidden="true">
            &rarr;
          </span>
        </span>
      </a>
    );
  }

  if (!isLite && block.layout === "thumbnail_basic") {
    return (
      <a
        key={block.id}
        href={block.url}
        target={openExternal ? "_blank" : undefined}
        rel={openExternal ? "noopener noreferrer nofollow" : undefined}
        className={`ll-link-card ${buttonVariantClass} ${radiusClass}`}
        style={inlineStyle}
      >
        {block.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={block.thumbnailUrl}
            alt=""
            width={48}
            height={48}
            loading="lazy"
            className="ll-link-thumb"
          />
        ) : (
          <span className="ll-link-thumb-placeholder" aria-hidden="true">
            {label.slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="ll-link-text">
          <span className="ll-link-title">{label}</span>
          {data.subtitle ? <span className="ll-link-subtitle">{data.subtitle}</span> : null}
          {data.badge ? <span className="ll-link-badge">{data.badge}</span> : null}
        </span>
        <span className="ll-link-arrow" aria-hidden="true">
          &rarr;
        </span>
      </a>
    );
  }

  return (
    <a
      key={block.id}
      href={block.url}
      target={openExternal ? "_blank" : undefined}
      rel={openExternal ? "noopener noreferrer nofollow" : undefined}
      className={`ll-link-card ${buttonVariantClass} ${radiusClass}`}
      style={inlineStyle}
    >
      <span className="ll-link-text">
        <span className="ll-link-title">{label}</span>
        {data.subtitle ? <span className="ll-link-subtitle">{data.subtitle}</span> : null}
        {!isLite && data.badge ? <span className="ll-link-badge">{data.badge}</span> : null}
      </span>
      <span className="ll-link-arrow" aria-hidden="true">
        &rarr;
      </span>
    </a>
  );
}

function renderNode(
  node: RenderNode,
  index: number,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean
) {
  if (node.kind === "grid") {
    return (
      <div
        key={`grid-${index}-${node.items[0]?.id ?? index}`}
        className={`ll-link-grid ll-link-grid-${node.columns}`}
      >
        {node.items.map((item) =>
          renderLinkCard(item, buttonVariantClass, defaultRadiusClass, isLite, true)
        )}
      </div>
    );
  }

  if (node.kind === "folder") {
    const data = node.block.data as FolderBlockData;
    return (
      <details key={node.block.id} className="ll-folder" open={data.defaultOpen}>
        <summary className="ll-folder-summary">
          <span>
            {node.block.title || "Collection"}
            {data.description ? (
              <span className="ll-folder-desc">{data.description}</span>
            ) : null}
          </span>
          <span className="ll-folder-chevron" aria-hidden="true">
            &#9662;
          </span>
        </summary>
        <div className="ll-folder-body">
          {node.children.length === 0 ? (
            <p className="ll-bio-empty">Empty folder</p>
          ) : (
            node.children.map((child, childIdx) =>
              renderNode(child, childIdx, buttonVariantClass, defaultRadiusClass, isLite)
            )
          )}
        </div>
      </details>
    );
  }

  const block = node.block;
  if (block.type === "LINK") {
    return renderLinkCard(block, buttonVariantClass, defaultRadiusClass, isLite, false);
  }

  if (block.type === "SOCIALS") {
    const data = block.data as SocialsBlockData;
    if (!data.items || data.items.length === 0) return null;
    return (
      <nav key={block.id} className="ll-socials-row" aria-label="Social links">
        {data.items.map((item, idx) => (
          <a
            key={`${item.platform}-${idx}`}
            href={item.url}
            target={item.url.startsWith("mailto:") ? undefined : "_blank"}
            rel={
              item.url.startsWith("mailto:") ? undefined : "noopener noreferrer nofollow"
            }
            className="ll-social-pill"
          >
            {item.label || SOCIAL_LABELS[item.platform] || item.platform}
          </a>
        ))}
      </nav>
    );
  }

  if (block.type === "TEXT") {
    const data = block.data as TextBlockData;
    const inlineStyle: CSSProperties | undefined =
      !isLite && block.customStyles
        ? {
            backgroundColor: block.customStyles.backgroundColor,
            color: block.customStyles.textColor,
            borderColor: block.customStyles.borderColor,
          }
        : undefined;
    return (
      <article
        key={block.id}
        className={`ll-text-card ${data.align === "center" ? "ll-text-center" : ""}`}
        style={inlineStyle}
      >
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <p className="ll-text-body">{data.body}</p>
      </article>
    );
  }

  if (block.type === "DIVIDER") {
    const data = block.data as DividerBlockData;
    if (data.style === "space") {
      return <div key={block.id} className="ll-divider-space" aria-hidden="true" />;
    }
    return (
      <div key={block.id} className="ll-divider-line" role="separator">
        {data.label ? <span>{data.label}</span> : null}
      </div>
    );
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
    return (
      <div key={block.id} className="ll-media-card">
        {block.title ? <div className="ll-media-title">{block.title}</div> : null}
        <iframe
          src={data.embedUrl}
          title={block.title || spec.label}
          className={`ll-media-frame ${ratioClass}`}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox={spec.sandbox}
          allow="encrypted-media; picture-in-picture"
        />
      </div>
    );
  }

  return null;
}

export function ProfileRenderer(props: ProfileRendererProps) {
  const { profile, appName, mode, isPreview = false } = props;
  const vm = buildProfileViewModel(props);
  const themeVars = buildThemeCssVarsMap(profile.theme, mode) as CSSProperties;

  const Container = isPreview ? "div" : "main";

  return (
    <div
      className={`ll-bio-shell ${vm.isLite ? "ll-mode-lite" : "ll-mode-full"}`}
      style={themeVars}
    >
      <Container className="ll-bio-container">
        <header
          className={
            vm.headerLayout === "banner" ? "ll-bio-header ll-header-banner" : "ll-bio-header"
          }
        >
          {vm.headerLayout === "banner" ? (
            <div className="ll-banner-cover" aria-hidden="true" />
          ) : null}

          {profile.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={profile.avatarUrl}
              alt={profile.displayName}
              width={96}
              height={96}
              className="ll-bio-avatar"
            />
          ) : (
            <div className="ll-bio-avatar ll-bio-avatar-fallback" aria-hidden="true">
              {vm.initials}
            </div>
          )}

          <h1 className="ll-bio-name">{profile.displayName}</h1>
          <p className="ll-bio-handle">@{profile.slug}</p>
          {profile.bio ? <p className="ll-bio-tagline">{profile.bio}</p> : null}

          {profile.showShareButton && !isPreview ? (
            <button
              type="button"
              className="ll-share-pill"
              data-ll-share="true"
              aria-label="Copy profile link"
            >
              Share
            </button>
          ) : null}
        </header>

        <section className="ll-bio-blocks" aria-label="Profile content">
          {vm.renderNodes.length === 0 ? (
            <p className="ll-bio-empty">No links published yet.</p>
          ) : (
            vm.renderNodes.map((node, index) =>
              renderNode(node, index, vm.buttonVariantClass, vm.radiusClass, vm.isLite)
            )
          )}
        </section>

        <footer className="ll-bio-footer">
          {vm.isLite ? (
            <a href={vm.signupRefUrl} className="ll-lite-badge" data-ll-lite-badge="true">
              <span className="ll-lite-dot" aria-hidden="true" />
              <span>Made with {appName}</span>
            </a>
          ) : null}

          {profile.showReportLink && !isPreview ? (
            <a href={vm.reportUrl} className="ll-report-link">
              Report
            </a>
          ) : null}
        </footer>
      </Container>
    </div>
  );
}
