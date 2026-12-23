"use client";

import { CheckCircle2, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Card } from "@/components/ui/primitives";

interface ClaimRemoveClientProps {
  token: string;
  appName: string;
  slug: string;
}

export function ClaimRemoveClient({ token, appName, slug }: ClaimRemoveClientProps) {
  const [removed, setRemoved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirmRemove() {
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/claim/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = (await response.json()) as { removed?: boolean; error?: string };
      if (!response.ok) {
        setError(data.error ?? "Could not remove this preview.");
        return;
      }
      setRemoved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error. Please retry.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
      <Link
        href="/"
        className="mb-8 inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.03em] text-[var(--color-ink)]"
      >
        <span className="h-3 w-3 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
        <span>{appName}</span>
      </Link>

      <Card className="w-full max-w-[460px] p-8 shadow-[var(--shadow-elevated)]">
        {removed ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-success-tint)] text-[var(--color-success)]">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold tracking-[-0.02em]">
              Preview deleted &amp; opted out
            </h1>
            <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
              The preview page for @{slug} has been permanently deleted, the handle has been
              released, and your handle has been added to our opt-out list so no future preview
              will be created.
            </p>
            <Link href="/" className="inline-block pt-2">
              <Button variant="secondary" size="md">
                Return home
              </Button>
            </Link>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              <h1 className="text-2xl font-bold tracking-[-0.025em]">
                Remove preview for @{slug}?
              </h1>
              <p className="text-sm leading-relaxed text-[var(--color-ink-secondary)]">
                Confirming will immediately delete this private preview page, release the
                handle, and add a hashed opt-out entry so {appName} never builds a preview for
                you again.
              </p>
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm text-[var(--color-danger)]"
              >
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="danger"
                size="lg"
                disabled={submitting}
                onClick={() => void handleConfirmRemove()}
              >
                <Trash2 className="h-4 w-4" />
                {submitting ? "Removing..." : "Remove preview & opt out"}
              </Button>
              <Link href={`/claim/${token}`}>
                <Button type="button" variant="secondary" size="lg">
                  Cancel
                </Button>
              </Link>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
