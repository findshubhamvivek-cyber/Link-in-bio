import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { ClaimFlowClient } from "@/components/claim/claim-flow-client";
import { Button, Card } from "@/components/ui/primitives";
import { getEnv } from "@/config/env";
import { getAuth } from "@/lib/auth";
import { inspectClaimToken } from "@/lib/growth/claim-service";

export const metadata: Metadata = {
  title: "Claim your page",
  robots: { index: false, follow: false },
};

export default async function ClaimPage(props: {
  params: Promise<{ token: string }>;
}) {
  const reqHeaders = await headers();
  const env = getEnv();
  const { token } = await props.params;

  const [inspection, session] = await Promise.all([
    inspectClaimToken(token),
    getAuth().api.getSession({ headers: reqHeaders }),
  ]);

  if (inspection.state === "DEAD_END") {
    const headline =
      inspection.reason === "USED"
        ? "This page has already been claimed"
        : inspection.reason === "OPTED_OUT"
          ? "This preview was removed"
          : "This claim link is no longer available";

    return (
      <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em] text-[var(--color-ink)]"
        >
          <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
          <span>{env.APP_NAME}</span>
        </Link>

        <Card className="w-full max-w-[460px] p-8 text-center shadow-[var(--shadow-elevated)] space-y-5">
          <div className="space-y-2">
            <h1 className="text-2xl font-bold tracking-[-0.025em]">{headline}</h1>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              Preview links expire automatically or close once claimed or removed. You can
              always start fresh with your own handle.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3">
            <Link href="/signup">
              <Button size="lg">
                Create your own page
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link href="/login">
              <Button variant="secondary" size="lg">
                Sign in
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <ClaimFlowClient
      token={token}
      appName={env.APP_NAME}
      slug={inspection.slug}
      displayName={inspection.displayName}
      bio={inspection.bio}
      grantPlan={inspection.grantPlan}
      grantDays={inspection.grantDays}
      minPasswordLength={env.AUTH_MIN_PASSWORD_LENGTH}
      authenticatedUser={
        session?.user?.id
          ? {
              id: session.user.id,
              email: session.user.email,
              name: session.user.name,
            }
          : null
      }
    />
  );
}
