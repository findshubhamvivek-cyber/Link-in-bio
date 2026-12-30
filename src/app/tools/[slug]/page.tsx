import { ArrowLeft, ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LinkCheckerClient } from "@/components/tools/link-checker-client";
import { QrToolClient } from "@/components/tools/qr-tool-client";
import { ToolsShell } from "@/components/tools/tools-shell";
import { UsernameCheckerClient } from "@/components/tools/username-checker-client";
import { UtmToolClient } from "@/components/tools/utm-tool-client";
import { VcardToolClient } from "@/components/tools/vcard-tool-client";
import { Card, PillBadge } from "@/components/ui/primitives";
import { clientEnv } from "@/config/client-env";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import { buildQrSvg, evaluateQrContrast } from "@/lib/qr/generator";
import { getQrStyleCatalog, migrateQrDesign } from "@/lib/schemas/growth-tools";
import {
  buildToolPageJsonLd,
  getSeoToolBySlug,
  getSeoToolsCatalog,
  getUtmPresetsCatalog,
  serializeJsonLd,
} from "@/lib/tools/catalog";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  await headers();
  const { slug } = await params;
  const tool = getSeoToolBySlug(slug);
  if (!tool) {
    return { title: "Tool not found" };
  }

  const env = getEnv();
  const canonicalUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/tools/${encodeURIComponent(tool.slug)}`;
  const socialTitle = `${tool.seoTitle} | ${env.APP_NAME}`;

  return {
    title: tool.seoTitle,
    description: tool.seoDescription,
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: socialTitle,
      description: tool.seoDescription,
      url: canonicalUrl,
      type: "website",
      siteName: env.APP_NAME,
    },
    twitter: {
      card: "summary",
      title: socialTitle,
      description: tool.seoDescription,
    },
  };
}

export default async function SingleToolPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const reqHeaders = await headers();
  const { slug } = await params;
  const tool = getSeoToolBySlug(slug);
  if (!tool) {
    notFound();
  }

  const env = getEnv();
  const publicBaseUrl = env.PUBLIC_URL.replace(/\/$/, "");

  let signedIn = false;
  try {
    const session = await getAuth().api.getSession({ headers: reqHeaders });
    signedIn = Boolean(session?.user?.id);
  } catch {
    signedIn = false;
  }

  const jsonLd = serializeJsonLd(
    buildToolPageJsonLd({
      tool,
      publicBaseUrl,
      appName: env.APP_NAME,
    })
  );

  const otherTools = getSeoToolsCatalog().filter((item) => item.id !== tool.id);

  let toolBody = null;
  if (tool.id === "qr-code-generator") {
    const qrCatalog = getQrStyleCatalog();
    const defaultDesign = migrateQrDesign(qrCatalog.defaults);
    const initialSvg = buildQrSvg(publicBaseUrl, defaultDesign);
    const initialContrast = evaluateQrContrast(defaultDesign);
    toolBody = (
      <QrToolClient
        qrStyleCatalog={qrCatalog}
        initialContent={publicBaseUrl}
        initialSvg={initialSvg}
        initialContrast={initialContrast}
        maxContentChars={env.TOOLS_QR_MAX_CONTENT_CHARS}
      />
    );
  } else if (tool.id === "utm-builder") {
    toolBody = (
      <UtmToolClient
        utmCatalog={getUtmPresetsCatalog()}
        defaultUrl={publicBaseUrl}
      />
    );
  } else if (tool.id === "bio-link-checker") {
    toolBody = (
      <LinkCheckerClient
        turnstileSiteKey={clientEnv.turnstileSiteKey}
        turnstileScriptUrl={env.TURNSTILE_SCRIPT_URL}
        placeholderUrl={publicBaseUrl}
      />
    );
  } else if (tool.id === "vcard-generator") {
    toolBody = <VcardToolClient publicBaseUrl={publicBaseUrl} />;
  } else if (tool.id === "username-checker") {
    toolBody = (
      <UsernameCheckerClient
        publicBaseUrl={publicBaseUrl}
        slugMinLength={env.SLUG_MIN_LENGTH}
        slugMaxLength={env.SLUG_MAX_LENGTH}
      />
    );
  }

  return (
    <ToolsShell
      appName={env.APP_NAME}
      legalEntityName={env.LEGAL_ENTITY_NAME}
      signedIn={signedIn}
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd }}
      />

      <div className="mb-8 space-y-4">
        <Link
          href="/tools"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
        >
          <ArrowLeft className="h-4 w-4" />
          All free creator tools
        </Link>

        <div className="space-y-2.5">
          <PillBadge tone="brand">{tool.category}</PillBadge>
          <h1 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">{tool.name}</h1>
          <p className="max-w-2xl text-base leading-relaxed text-[var(--color-ink-secondary)]">
            {tool.tagline}
          </p>
        </div>
      </div>

      {toolBody}

      <section aria-label="Frequently asked questions" className="mt-14 space-y-4">
        <h2 className="text-xl font-bold tracking-[-0.02em]">Frequently asked questions</h2>
        <div className="grid gap-4 md:grid-cols-3">
          {tool.faqs.map((faq) => (
            <Card key={faq.question} className="space-y-2 p-5">
              <h3 className="text-sm font-bold text-[var(--color-ink)]">{faq.question}</h3>
              <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
                {faq.answer}
              </p>
            </Card>
          ))}
        </div>
      </section>

      <Card className="mt-12 flex flex-col items-start justify-between gap-6 bg-[var(--color-surface)] p-7 sm:flex-row sm:items-center">
        <div className="max-w-xl space-y-1.5">
          <h2 className="text-lg font-bold tracking-[-0.015em]">{tool.ctaHeading}</h2>
          <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
            {tool.ctaBody}
          </p>
        </div>
        <Link
          href={signedIn ? "/dashboard" : "/signup"}
          className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-[var(--color-brand)] px-6 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-brand-hover)]"
        >
          {signedIn ? "Open studio" : `Start ${env.TRIAL_DURATION_DAYS}-day free trial`}
          <ArrowRight className="h-4 w-4" />
        </Link>
      </Card>

      <section aria-label="More free tools" className="mt-12 space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
          More free creator tools
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {otherTools.map((other) => (
            <Link
              key={other.id}
              href={`/tools/${other.slug}`}
              className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] px-4 py-3 text-sm font-semibold text-[var(--color-ink)] transition-colors hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface)]"
            >
              {other.shortName} &rarr;
            </Link>
          ))}
        </div>
      </section>
    </ToolsShell>
  );
}
