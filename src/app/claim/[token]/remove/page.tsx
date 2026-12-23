import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { ClaimRemoveClient } from "@/components/claim/claim-remove-client";
import { Button, Card } from "@/components/ui/primitives";
import { getEnv } from "@/config/env";
import { inspectClaimToken } from "@/lib/growth/claim-service";

export const metadata: Metadata = {
  title: "Remove preview",
  robots: { index: false, follow: false },
};

export default async function ClaimRemovePage(props: {
  params: Promise<{ token: string }>;
}) {
  await headers();
  const env = getEnv();
  const { token } = await props.params;
  const inspection = await inspectClaimToken(token);

  if (inspection.state === "DEAD_END") {
    return (
      <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
        <Card className="w-full max-w-[440px] p-8 text-center space-y-4">
          <h1 className="text-xl font-bold tracking-[-0.02em]">
            Nothing left to remove
          </h1>
          <p className="text-sm text-[var(--color-ink-secondary)]">
            This preview link has already been removed, expired, or claimed.
          </p>
          <Link href="/" className="inline-block">
            <Button variant="secondary" size="md">
              Return home
            </Button>
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <ClaimRemoveClient
      token={token}
      appName={env.APP_NAME}
      slug={inspection.slug}
    />
  );
}
