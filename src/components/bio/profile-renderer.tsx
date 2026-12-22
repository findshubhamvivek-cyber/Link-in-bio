import {
  buildProfileViewModel,
  SOCIAL_LABELS,
  type ProfileRenderModelInput,
} from "@/lib/renderer/view-model";
import type {
  LinkBlockData,
  SocialsBlockData,
  TextBlockData,
} from "@/lib/schemas/bio";

export type ProfileRendererProps = ProfileRenderModelInput;

export function ProfileRenderer(props: ProfileRendererProps) {
  const { profile, appName, isPreview = false } = props;
  const vm = buildProfileViewModel(props);

  return (
    <div className={`ll-bio-shell ${vm.isLite ? "ll-mode-lite" : "ll-mode-full"}`}>
      <main className="ll-bio-container">
        <header className="ll-bio-header">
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
          {vm.visibleBlocks.length === 0 ? (
            <p className="ll-bio-empty">No links published yet.</p>
          ) : (
            vm.visibleBlocks.map((block) => {
              if (block.type === "LINK" && block.url) {
                const data = block.data as LinkBlockData;
                const openExternal = data.openInNewTab !== false;
                const inlineStyle =
                  !vm.isLite && block.customStyles
                    ? {
                        backgroundColor: block.customStyles.backgroundColor,
                        color: block.customStyles.textColor,
                        borderColor: block.customStyles.borderColor,
                      }
                    : undefined;

                return (
                  <a
                    key={block.id}
                    href={block.url}
                    target={openExternal ? "_blank" : undefined}
                    rel={openExternal ? "noopener noreferrer nofollow" : undefined}
                    className={`ll-link-card ${vm.buttonVariantClass} ${vm.radiusClass}`}
                    style={inlineStyle}
                  >
                    <span className="ll-link-text">
                      <span className="ll-link-title">{block.title || block.url}</span>
                      {data.subtitle ? (
                        <span className="ll-link-subtitle">{data.subtitle}</span>
                      ) : null}
                    </span>
                    <span className="ll-link-arrow" aria-hidden="true">
                      &rarr;
                    </span>
                  </a>
                );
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
                          item.url.startsWith("mailto:")
                            ? undefined
                            : "noopener noreferrer nofollow"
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
                return (
                  <article
                    key={block.id}
                    className={`ll-text-card ${data.align === "center" ? "ll-text-center" : ""}`}
                  >
                    {block.title ? <h2 className="ll-text-heading">{block.title}</h2> : null}
                    <p className="ll-text-body">{data.body}</p>
                  </article>
                );
              }

              return null;
            })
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
      </main>
    </div>
  );
}
