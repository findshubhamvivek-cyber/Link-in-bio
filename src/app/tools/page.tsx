import {
  ArrowRight,
  AtSign,
  Contact,
  Link2,
  QrCode,
  ShieldCheck,
} from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { ToolsShell } from "@/components/tools/tools-shell";
import { Card, PillBadge } from "@/components/ui/primitives";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import {
  buildToolsHubJsonLd,
  getSeoToolsCatalog,
  serializeJsonLd,
  type SeoToolEntry,
} from "@/lib/tools/catalog";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  await headers();
  const env = getEnv();
  const canonicalUrl = `${env.PUBLIC_URL.replace(/\/$/, "")}/tools`;
  const baseTitle = "Free Creator Tools";
  const socialTitle = `${baseTitle} | ${env.APP_NAME}`;
  const description =
    "Free zero-sign-up creator tools: custom QR code generator, UTM campaign builder, bio link & Open Graph checker, digital business card (.vcf) generator, and handle availability checker.";

  return {
    title: baseTitle,
    description,
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: socialTitle,
      description,
      url: canonicalUrl,
      type: "website",
      siteName: env.APP_NAME,
    },
    twitter: {
      card: "summary",
      title: socialTitle,
      description,
    },
  };
}

function renderToolIcon(icon: SeoToolEntry["icon"]) {
  switch (icon) {
    case "qr-code":
      return <QrCode className="h-5 w-5 text-[var(--color-brand)]" />;
    case "link-2":
      return <Link2 className="h-5 w-5 text-[var(--color-brand)]" />;
    case "shield-check":
      return <ShieldCheck className="h-5 w-5 text-[var(--color-brand)]" />;
    case "contact":
      return <Contact className="h-5 w-5 text-[var(--color-brand)]" />;
    case "at-sign":
      return <AtSign className="h-5 w-5 text-[var(--color-brand)]" />;
  }
}

export default async function ToolsHubPage() {
  const reqHeaders = await headers();
  const env = getEnv();
  const tools = getSeoToolsCatalog();

  let signedIn = false;
  try {
    const session = await getAuth().api.getSession({ headers: reqHeaders });
    signedIn = Boolean(session?.user?.id);
  } catch {
    signedIn = false;
  }

  const jsonLd = serializeJsonLd(
    buildToolsHubJsonLd({
      publicBaseUrl: env.PUBLIC_URL,
      appName: env.APP_NAME,
    })
  );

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

      <div className="mx-auto max-w-3xl text-center space-y-4">
        <PillBadge tone="brand">Free Creator Utilities &middot; No Sign-Up Required</PillBadge>
        <h1 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl lg:text-[42px] lg:leading-[1.12]">
          Practical tools to launch, test, and grow your creator links.
        </h1>
        <p className="text-base leading-relaxed text-[var(--color-ink-secondary)]">
          Every utility below works immediately with zero account required, clean exports, and no
          watermarks.
        </p>
      </div>

      <section
        aria-label="Free creator tools"
        className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3"
      >
        {tools.map((tool) => (
          <Link
            key={tool.id}
            href={`/tools/${tool.slug}`}
            className="group block focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-brand)] rounded-[var(--radius-lg)]"
          >
            <Card className="flex h-full flex-col justify-between gap-5 p-6 transition-all duration-150 group-hover:-translate-y-0.5 group-hover:border-[var(--color-border-strong)] group-hover:shadow-[var(--shadow-elevated)]">
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="grid h-10 w-10 place-items-center rounded-[var(--radius-md)] bg-[var(--color-brand-tint)]">
                    {renderToolIcon(tool.icon)}
                  </div>
                  <PillBadge tone="neutral">{tool.category}</PillBadge>
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-lg font-bold tracking-[-0.02em] text-[var(--color-ink)] group-hover:text-[var(--color-brand-active)]">
                    {tool.name}
                  </h2>
                  <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
                    {tool.tagline}
                  </p>
                </div>
              </div>

              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--color-brand)]">
                Open tool
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </Card>
          </Link>
        ))}
      </section>

      <Card className="mt-14 flex flex-col items-start justify-between gap-6 bg-[var(--color-surface)] p-7 sm:flex-row sm:items-center sm:p-9">
        <div className="max-w-xl space-y-1.5">
          <h2 className="text-xl font-bold tracking-[-0.02em]">
            Want all of these wired into one calm bio page?
          </h2>
          <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
            Start your {env.TRIAL_DURATION_DAYS}-day free trial on {env.APP_NAME} for dynamic QR
            codes, branded short links, hosted vCards, custom domains, and instant edge HTML.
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
    </ToolsShell>
  );
}
