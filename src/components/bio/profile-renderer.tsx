"use client";

import { useState, type CSSProperties } from "react";
import { getEmbedProviderSpec, resolveEmbedRenderSrc } from "@/lib/renderer/embeds";
import { buildThemeCssVarsMap } from "@/lib/renderer/html";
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
  TimelineBlockData,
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

function getBlockInlineStyle(block: RenderableBlock, isLite: boolean): CSSProperties | undefined {
  if (isLite || !block.customStyles) return undefined;
  return {
    backgroundColor: block.customStyles.backgroundColor,
    color: block.customStyles.textColor,
    borderColor: block.customStyles.borderColor,
  };
}

function formatPreviewGateLabel(gate: NonNullable<RenderableBlock["gate"]>): string {
  if (gate.type === "password") return "Password";
  if (gate.type === "age") return `${gate.minAge ?? 18}+`;
  if (gate.type === "confirmation") return "Confirm";
  return "Email unlock";
}

function renderLinkCard(
  block: RenderableBlock,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  isPreview: boolean,
  isGridItem = false
) {
  const gate = !isLite ? (block.gate ?? null) : null;
  if (!gate && !block.url) return null;
  const data = block.data as LinkBlockData;
  const openExternal = data.openInNewTab !== false;
  const radiusClass = resolveRadiusClass(block, defaultRadiusClass, isLite);
  const label = block.title || block.url || "Protected link";
  const inlineStyle = getBlockInlineStyle(block, isLite);
  const hasSchedule = isPreview && Boolean(block.publishAt || block.unpublishAt);
  const gateBadges = (
    <>
      {!isLite && data.badge ? <span className="ll-link-badge">{data.badge}</span> : null}
      {gate ? <span className="ll-gate-pill">{formatPreviewGateLabel(gate)}</span> : null}
      {hasSchedule ? <span className="ll-sched-pill">Scheduled</span> : null}
    </>
  );

  if (isGridItem && !isLite) {
    return (
      <a
        key={block.id}
        href={block.url ?? "#"}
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
          {gateBadges}
        </span>
      </a>
    );
  }

  if (!isLite && block.layout === "button_image") {
    return (
      <a
        key={block.id}
        href={block.url ?? "#"}
        target={openExternal ? "_blank" : undefined}
        rel={openExternal ? "noopener noreferrer nofollow" : undefined}
        className={`ll-link-card ll-link-image-btn ${buttonVariantClass} ${radiusClass}`}
        style={inlineStyle}
      >
        {block.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={block.thumbnailUrl} alt="" loading="lazy" className="ll-link-image-bg" />
        ) : null}
        <span className="ll-link-image-scrim" aria-hidden="true" />
        <span className="ll-link-text">
          <span className="ll-link-title">{label}</span>
          {data.subtitle ? <span className="ll-link-subtitle">{data.subtitle}</span> : null}
          {gateBadges}
        </span>
        <span className="ll-link-arrow" aria-hidden="true">
          &rarr;
        </span>
      </a>
    );
  }

  if (!isLite && block.layout === "thumbnail_highlight") {
    return (
      <a
        key={block.id}
        href={block.url ?? "#"}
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
            {gateBadges}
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
        href={block.url ?? "#"}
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
          {gateBadges}
        </span>
        <span className="ll-link-arrow" aria-hidden="true">
          &rarr;
        </span>
      </a>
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

  return (
    <a
      key={block.id}
      href={block.url ?? "#"}
      target={openExternal ? "_blank" : undefined}
      rel={openExternal ? "noopener noreferrer nofollow" : undefined}
      className={`ll-link-card${layoutVariantClass} ${buttonVariantClass} ${radiusClass}`}
      style={inlineStyle}
    >
      <span className="ll-link-text">
        <span className="ll-link-title">{label}</span>
        {data.subtitle ? <span className="ll-link-subtitle">{data.subtitle}</span> : null}
        {gateBadges}
      </span>
      {!isLite && block.layout === "caption_centered" ? null : (
        <span className="ll-link-arrow" aria-hidden="true">
          &rarr;
        </span>
      )}
    </a>
  );
}

function renderSocials(block: RenderableBlock) {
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

function renderNode(
  node: RenderNode,
  index: number,
  buttonVariantClass: string,
  defaultRadiusClass: string,
  isLite: boolean,
  isPreview: boolean,
  publicBaseUrl: string
) {
  if (node.kind === "grid") {
    return (
      <div
        key={`grid-${index}-${node.items[0]?.id ?? index}`}
        className={`ll-link-grid ll-link-grid-${node.columns}`}
      >
        {node.items.map((item) =>
          renderLinkCard(item, buttonVariantClass, defaultRadiusClass, isLite, isPreview, true)
        )}
      </div>
    );
  }

  if (node.kind === "carousel") {
    return (
      <div
        key={`carousel-${index}-${node.items[0]?.id ?? index}`}
        className="ll-carousel"
      >
        {node.items.map((item) =>
          renderLinkCard(item, buttonVariantClass, defaultRadiusClass, isLite, isPreview, true)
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
              renderNode(
                child,
                childIdx,
                buttonVariantClass,
                defaultRadiusClass,
                isLite,
                isPreview,
                publicBaseUrl
              )
            )
          )}
        </div>
      </details>
    );
  }

  const block = node.block;
  const inlineStyle = getBlockInlineStyle(block, isLite);

  if (block.type === "LINK") {
    return renderLinkCard(block, buttonVariantClass, defaultRadiusClass, isLite, isPreview, false);
  }

  if (block.type === "SOCIALS") {
    return renderSocials(block);
  }

  if (block.type === "TEXT") {
    const data = block.data as TextBlockData;
    return (
      <article
        key={block.id}
        className={`ll-card-block ${data.align === "center" ? "ll-text-center" : ""}`}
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
    const src = resolveEmbedRenderSrc(data.provider, data.embedUrl, publicBaseUrl);
    return (
      <div key={block.id} className="ll-media-card">
        {block.title ? <div className="ll-media-title">{block.title}</div> : null}
        <iframe
          src={src}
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

  if (block.type === "FORM") {
    const data = block.data as FormBlockData;
    return (
      <section key={block.id} className="ll-card-block" style={inlineStyle}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        {data.description ? <p className="ll-text-body">{data.description}</p> : null}
        <div className="ll-form">
          {data.fields.map((field) => {
            if (field.type === "textarea") {
              return (
                <div key={field.id} className="ll-form-field">
                  <span>{field.label}</span>
                  <textarea
                    rows={3}
                    placeholder={field.placeholder ?? field.label}
                    disabled
                    className="ll-form-input"
                  />
                </div>
              );
            }
            if (field.type === "select") {
              return (
                <div key={field.id} className="ll-form-field">
                  <span>{field.label}</span>
                  <select disabled className="ll-form-input" defaultValue="">
                    <option value="">Select...</option>
                    {(field.options ?? []).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }
            if (field.type === "checkbox") {
              return (
                <label
                  key={field.id}
                  style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}
                >
                  <input type="checkbox" disabled />
                  <span>{field.label}</span>
                </label>
              );
            }
            return (
              <div key={field.id} className="ll-form-field">
                <span>{field.label}</span>
                <input
                  type={field.type === "email" ? "email" : "text"}
                  placeholder={field.placeholder ?? field.label}
                  disabled
                  className="ll-form-input"
                />
              </div>
            );
          })}
          {data.consentText ? (
            <p className="ll-link-subtitle" style={{ margin: 0 }}>
              {data.consentText}
            </p>
          ) : null}
          <button type="button" disabled className="ll-form-btn">
            {data.submitLabel}
          </button>
        </div>
      </section>
    );
  }

  if (block.type === "COUNTDOWN") {
    const data = block.data as CountdownBlockData;
    const formattedTarget = data.targetIso.slice(0, 16).replace("T", " ");
    return (
      <section key={block.id} className="ll-card-block ll-text-center" style={inlineStyle}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        {data.subtitle ? <p className="ll-text-body">{data.subtitle}</p> : null}
        <div className="ll-countdown-grid">
          {[
            { n: "00", l: "Days" },
            { n: "12", l: "Hrs" },
            { n: "30", l: "Min" },
            { n: "00", l: "Sec" },
          ].map((cell) => (
            <div key={cell.l} className="ll-countdown-cell">
              <span className="ll-countdown-num">{cell.n}</span>
              <span className="ll-countdown-lbl">{cell.l}</span>
            </div>
          ))}
        </div>
        <p className="ll-link-subtitle" style={{ marginTop: 8 }}>
          Target: {formattedTarget} UTC
        </p>
        {data.ctaLabel && data.ctaUrl ? (
          <div style={{ marginTop: 12 }}>
            <a
              href={data.ctaUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="ll-share-pill ll-share-pill-accent"
            >
              {data.ctaLabel}
            </a>
          </div>
        ) : null}
      </section>
    );
  }

  if (block.type === "FILE_DOWNLOAD") {
    const data = block.data as FileDownloadBlockData;
    const fileName = block.fileMeta?.filename || data.fileName || "Downloadable file";
    const sizeText = formatFileSize(block.fileMeta?.size ?? data.fileSizeBytes);
    const metaLine = [fileName, sizeText].filter(Boolean).join(" · ");
    const gate = !isLite ? (block.gate ?? null) : null;
    const hasSchedule = isPreview && Boolean(block.publishAt || block.unpublishAt);
    return (
      <div
        key={block.id}
        className={`ll-link-card ${buttonVariantClass} ${resolveRadiusClass(block, defaultRadiusClass, isLite)}`}
        style={inlineStyle}
      >
        <span className="ll-link-text">
          <span className="ll-link-title">{block.title || data.buttonLabel}</span>
          {data.description ? <span className="ll-link-subtitle">{data.description}</span> : null}
          <span className="ll-link-badge">{metaLine}</span>
          {gate ? <span className="ll-gate-pill">{formatPreviewGateLabel(gate)}</span> : null}
          {hasSchedule ? <span className="ll-sched-pill">Scheduled</span> : null}
        </span>
        <span className="ll-link-arrow" aria-hidden="true">
          &darr;
        </span>
      </div>
    );
  }

  if (block.type === "ANNOUNCE") {
    const data = block.data as AnnounceBlockData;
    const ctaLink =
      data.ctaLabel && data.ctaUrl ? (
        <a href={data.ctaUrl} target="_blank" rel="noopener noreferrer nofollow">
          {data.ctaLabel} &rarr;
        </a>
      ) : null;
    if (data.style === "banner") {
      return (
        <aside key={block.id} className="ll-announce-banner">
          <span>
            {data.badge ? `[${data.badge}] ` : ""}
            {data.body}
          </span>
          {ctaLink}
        </aside>
      );
    }
    return (
      <aside key={block.id} className="ll-card-block ll-link-callout" style={inlineStyle}>
        {data.badge ? <span className="ll-link-badge">{data.badge}</span> : null}
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <p className="ll-text-body">{data.body}</p>
        {ctaLink ? <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600 }}>{ctaLink}</div> : null}
      </aside>
    );
  }

  if (block.type === "FAQ") {
    const data = block.data as FaqBlockData;
    return (
      <section key={block.id} className="ll-faq-list">
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        {data.items.map((item, idx) => (
          <details key={`${block.id}-faq-${idx}`} className="ll-faq-item">
            <summary className="ll-faq-q">
              <span>{item.question}</span>
              <span aria-hidden="true">+</span>
            </summary>
            <div className="ll-faq-a">{item.answer}</div>
          </details>
        ))}
      </section>
    );
  }

  if (block.type === "TESTIMONIALS") {
    const data = block.data as TestimonialsBlockData;
    return (
      <section key={block.id} className="ll-card-block" style={inlineStyle}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <div className="ll-item-list">
          {data.items.map((item, idx) => (
            <div key={`${block.id}-t-${idx}`} className="ll-item-row">
              <div>
                {item.rating ? <div className="ll-stars">{"★".repeat(item.rating)}</div> : null}
                <p className="ll-text-body">&ldquo;{item.quote}&rdquo;</p>
                <p className="ll-link-subtitle">
                  {item.author}
                  {item.role ? ` · ${item.role}` : ""}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (block.type === "TIMELINE") {
    const data = block.data as TimelineBlockData;
    return (
      <section key={block.id} className="ll-card-block" style={inlineStyle}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <div className="ll-timeline">
          {data.items.map((item, idx) => (
            <div key={`${block.id}-tl-${idx}`}>
              <span className="ll-timeline-date">{item.dateLabel}</span>
              <div className="ll-link-title">{item.title}</div>
              {item.description ? <p className="ll-text-body">{item.description}</p> : null}
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (block.type === "RESUME") {
    const data = block.data as ResumeBlockData;
    return (
      <section key={block.id} className="ll-card-block" style={inlineStyle}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <div className="ll-item-list">
          {data.items.map((item, idx) => (
            <div key={`${block.id}-r-${idx}`} className="ll-item-row">
              <div>
                <div className="ll-link-title">{item.role}</div>
                <div className="ll-link-subtitle">{item.organization}</div>
                {item.summary ? <p className="ll-text-body">{item.summary}</p> : null}
              </div>
              <span className="ll-link-badge">{item.period}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (block.type === "CALENDAR") {
    const data = block.data as CalendarBlockData;
    return (
      <section key={block.id} className="ll-card-block" style={inlineStyle}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <div className="ll-item-list">
          {data.items.map((item, idx) => (
            <div key={`${block.id}-c-${idx}`} className="ll-item-row">
              <div style={{ flex: 1 }}>
                <span className="ll-timeline-date">{item.dateLabel}</span>
                <div className="ll-link-title">{item.title}</div>
                {item.location ? <div className="ll-link-subtitle">{item.location}</div> : null}
              </div>
              {item.url ? (
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="ll-share-pill"
                >
                  Details
                </a>
              ) : null}
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (block.type === "QUOTE") {
    const data = block.data as QuoteBlockData;
    const citeParts = [data.author, data.source].filter(Boolean).join(" — ");
    return (
      <article key={block.id} className="ll-card-block" style={inlineStyle}>
        <blockquote className="ll-quote">
          <p className="ll-quote-text">&ldquo;{data.text}&rdquo;</p>
          {citeParts ? <cite className="ll-quote-cite">{citeParts}</cite> : null}
        </blockquote>
      </article>
    );
  }

  if (block.type === "MARQUEE") {
    const data = block.data as MarqueeBlockData;
    const speedClass =
      data.speed === "slow"
        ? " ll-marquee-slow"
        : data.speed === "fast"
          ? " ll-marquee-fast"
          : "";
    const renderChunk = (prefix: string) =>
      data.items.flatMap((item, idx) => [
        <span key={`${prefix}-${idx}`}>{item}</span>,
        idx < data.items.length - 1 ? (
          <span key={`${prefix}-sep-${idx}`} aria-hidden="true">
            &middot;
          </span>
        ) : null,
      ]);
    return (
      <div key={block.id} className={`ll-marquee${speedClass}`}>
        <div className="ll-marquee-track">
          {renderChunk(`${block.id}-a`)}
          <span aria-hidden="true">&middot;</span>
          {renderChunk(`${block.id}-b`)}
        </div>
      </div>
    );
  }

  if (block.type === "INSTAGRAM") {
    const data = block.data as InstagramBlockData;
    if (!data.items || data.items.length === 0) return null;
    return (
      <section key={block.id}>
        {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
        <div className={`ll-link-grid ll-link-grid-${data.columns}`}>
          {data.items.map((item) => (
            <a
              key={item.id}
              href={item.extractedUrl || item.permalink}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className={`ll-link-card ll-link-grid-card ${buttonVariantClass} ${defaultRadiusClass}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.mediaUrl}
                alt={item.caption?.slice(0, 60) || "Instagram post"}
                className="ll-link-grid-media"
              />
            </a>
          ))}
        </div>
      </section>
    );
  }

  return null;
}

export function ProfileRenderer(props: ProfileRendererProps) {
  const { profile, appName, mode, publicBaseUrl, isPreview = false } = props;
  const [selectedTabSlug, setSelectedTabSlug] = useState<string | null>(null);
  const [dismissedPopupId, setDismissedPopupId] = useState<string | null>(null);
  const vm = buildProfileViewModel({
    ...props,
    activeTabSlug: selectedTabSlug ?? props.activeTabSlug,
  });
  const themeVars = buildThemeCssVarsMap(profile.theme, mode) as CSSProperties;

  const Container = isPreview ? "div" : "main";
  const isAnimatedBg = !vm.isLite && profile.theme.backgroundMode === "animated";
  const popupBlock =
    vm.popupBlock && dismissedPopupId !== vm.popupBlock.id ? vm.popupBlock : null;

  const avatarEl = profile.avatarUrl ? (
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
  );

  const actionsEl =
    vm.vcardEnabled || (profile.showShareButton && !isPreview) ? (
      <div className="ll-header-actions">
        {vm.vcardEnabled ? (
          <span className="ll-share-pill ll-share-pill-accent">Save contact</span>
        ) : null}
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
      </div>
    ) : null;

  const titleHeadingEl = vm.activeWordmarkSvg ? (
    <h1 className="ll-bio-name" style={{ width: "100%", maxWidth: 260 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(
          vm.activeWordmarkSvg.replaceAll("currentColor", profile.theme.textColor)
        )}`}
        alt={profile.displayName}
        style={{ width: "100%", height: "auto", maxHeight: 56, display: "block", margin: "0 auto" }}
      />
    </h1>
  ) : (
    <h1 className="ll-bio-name">{profile.displayName}</h1>
  );

  return (
    <div
      className={`ll-bio-shell ${vm.isLite ? "ll-mode-lite" : "ll-mode-full"}${isAnimatedBg ? " ll-bg-animated" : ""}`}
      style={themeVars}
    >
      <Container className={`ll-bio-container${vm.enableSheet ? " ll-sheet" : ""}`}>
        {vm.headerLayout === "business" ? (
          <header className="ll-bio-header ll-header-business">
            {avatarEl}
            <div className="ll-header-business-body">
              {titleHeadingEl}
              <p className="ll-bio-handle">@{profile.slug}</p>
              {profile.bio ? <p className="ll-bio-tagline">{profile.bio}</p> : null}
              {actionsEl}
            </div>
          </header>
        ) : vm.headerLayout === "headshot" ? (
          <header className="ll-bio-header ll-header-headshot">
            {profile.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={profile.avatarUrl}
                alt={profile.displayName}
                className="ll-headshot-bg"
              />
            ) : null}
            <span className="ll-headshot-scrim" aria-hidden="true" />
            {titleHeadingEl}
            <p className="ll-bio-handle">@{profile.slug}</p>
            {profile.bio ? <p className="ll-bio-tagline">{profile.bio}</p> : null}
            {actionsEl}
          </header>
        ) : (
          <header
            className={
              vm.headerLayout === "banner" ? "ll-bio-header ll-header-banner" : "ll-bio-header"
            }
          >
            {vm.headerLayout === "banner" ? (
              <div className="ll-banner-cover" aria-hidden="true" />
            ) : null}
            {avatarEl}
            {titleHeadingEl}
            <p className="ll-bio-handle">@{profile.slug}</p>
            {profile.bio ? <p className="ll-bio-tagline">{profile.bio}</p> : null}
            {actionsEl}
          </header>
        )}

        {vm.socialsPosition === "top" && vm.pinnedSocialsBlock
          ? renderSocials(vm.pinnedSocialsBlock)
          : null}

        {vm.hasTabs ? (
          <nav className="ll-tab-bar" role="tablist" aria-label="Profile sections">
            {vm.tabSections.map((sec) => (
              <button
                key={sec.tab.id}
                type="button"
                role="tab"
                aria-selected={sec.isActive}
                onClick={() => setSelectedTabSlug(sec.tab.slug)}
                className="ll-tab-pill"
              >
                {sec.tab.label}
              </button>
            ))}
          </nav>
        ) : null}

        <section className="ll-bio-blocks" aria-label="Profile content">
          {vm.renderNodes.length === 0 ? (
            <p className="ll-bio-empty">No links published yet.</p>
          ) : (
            vm.renderNodes.map((node, index) =>
              renderNode(
                node,
                index,
                vm.buttonVariantClass,
                vm.radiusClass,
                vm.isLite,
                isPreview,
                publicBaseUrl
              )
            )
          )}
        </section>

        {vm.socialsPosition === "bottom" && vm.pinnedSocialsBlock
          ? renderSocials(vm.pinnedSocialsBlock)
          : null}

        {popupBlock ? (
          (() => {
            const pData = popupBlock.data as AnnounceBlockData;
            return (
              <aside
                className="ll-card-block ll-link-callout"
                style={{
                  position: isPreview ? "sticky" : "fixed",
                  bottom: 12,
                  zIndex: 10,
                }}
                role="dialog"
                aria-label={popupBlock.title || "Announcement"}
              >
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                  {pData.badge ? <span className="ll-link-badge">{pData.badge}</span> : null}
                  {isPreview ? <span className="ll-sched-pill">Popup preview</span> : null}
                </div>
                {popupBlock.title ? <h2 className="ll-text-heading">{popupBlock.title}</h2> : null}
                <p className="ll-text-body">{pData.body}</p>
                <div
                  className="ll-header-actions"
                  style={{ justifyContent: "flex-start", marginTop: 12 }}
                >
                  {pData.ctaLabel && pData.ctaUrl ? (
                    <a
                      href={pData.ctaUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="ll-share-pill ll-share-pill-accent"
                    >
                      {pData.ctaLabel}
                    </a>
                  ) : null}
                  {pData.dismissible ? (
                    <button
                      type="button"
                      className="ll-share-pill"
                      onClick={() => setDismissedPopupId(popupBlock.id)}
                    >
                      Dismiss
                    </button>
                  ) : null}
                </div>
              </aside>
            );
          })()
        ) : null}

        {vm.hasAiChat ? (
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
            <span className="ll-share-pill ll-share-pill-accent">
              Ask AI &middot; Chat enabled
            </span>
          </div>
        ) : null}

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
