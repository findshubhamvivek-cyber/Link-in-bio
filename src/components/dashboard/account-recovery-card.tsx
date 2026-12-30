"use client";

import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, LogOut, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card } from "@/components/ui/primitives";
import { authClient } from "@/lib/auth-client";
import { useTRPC } from "@/trpc/client";

interface AccountRecoveryCardProps {
  appName: string;
  email: string;
  purgeScheduledIso: string;
  graceDays: number;
}

export function AccountRecoveryCard({
  appName,
  email,
  purgeScheduledIso,
  graceDays,
}: AccountRecoveryCardProps) {
  const router = useRouter();
  const trpc = useTRPC();
  const [error, setError] = useState<string | null>(null);

  const restoreMutation = useMutation(
    trpc.account.restoreAccount.mutationOptions({
      onSuccess: () => {
        router.refresh();
      },
      onError: (err) => setError(err.message),
    })
  );

  async function handleSignOut() {
    await authClient.signOut();
    router.push("/login");
    router.refresh();
  }

  const purgeDateLabel = new Date(purgeScheduledIso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <div className="min-h-screen bg-[var(--color-surface)] px-4 py-12 flex flex-col items-center justify-center">
      <Card className="w-full max-w-[480px] space-y-5 p-8 shadow-[var(--shadow-elevated)]">
        <div className="flex items-start gap-3">
          <div className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--color-warning-tint)] text-[var(--color-warning)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-[-0.025em]">
              Your account is scheduled for deletion
            </h1>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Signed in as <strong>{email}</strong> on {appName}.
            </p>
          </div>
        </div>

        <p className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-sm leading-relaxed text-[var(--color-ink-secondary)]">
          Your pages are currently offline and all account records are scheduled for permanent
          removal on <strong>{purgeDateLabel}</strong> ({graceDays}-day recovery window). You can
          cancel deletion now to bring your workspace and pages back online immediately.
        </p>

        {error ? (
          <p role="alert" className="text-sm font-medium text-[var(--color-danger)]">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            type="button"
            disabled={restoreMutation.isPending}
            onClick={() => {
              setError(null);
              restoreMutation.mutate();
            }}
          >
            <RotateCcw className="h-4 w-4" />
            {restoreMutation.isPending
              ? "Restoring account..."
              : "Cancel deletion & restore account"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => void handleSignOut()}>
            <LogOut className="h-4 w-4" />
            Sign out
          </Button>
        </div>
      </Card>
    </div>
  );
}
