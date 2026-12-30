"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, RefreshCw, Unlink } from "lucide-react";
import { useState } from "react";
import { Button, Card, PillBadge } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

interface InstagramSyncCardProps {
  profileId: string;
  isLiteMode: boolean;
}

export function InstagramSyncCard({ profileId, isLiteMode }: InstagramSyncCardProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );

  const statusQuery = useQuery(trpc.instagram.status.queryOptions({ profileId }));

  const beginConnectMutation = useMutation(
    trpc.instagram.beginConnect.mutationOptions({
      onSuccess: ({ authorizeUrl }) => {
        window.location.assign(authorizeUrl);
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const syncNowMutation = useMutation(
    trpc.instagram.syncNow.mutationOptions({
      onSuccess: async (res) => {
        setFeedback({
          tone: "success",
          text: res.skipped
            ? `Sync skipped (${res.reason ?? "inactive"}).`
            : `Synced ${res.syncedCount} Instagram post(s) with mirrored thumbnails.`,
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.instagram.status.queryKey({ profileId }),
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.profile.byId.queryKey({ profileId }),
        });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const updateSettingsMutation = useMutation(
    trpc.instagram.updateSettings.mutationOptions({
      onSuccess: async () => {
        setFeedback({ tone: "success", text: "Auto-sync preference saved." });
        await queryClient.invalidateQueries({
          queryKey: trpc.instagram.status.queryKey({ profileId }),
        });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const disconnectMutation = useMutation(
    trpc.instagram.disconnect.mutationOptions({
      onSuccess: async () => {
        setFeedback({ tone: "success", text: "Disconnected Instagram Business account." });
        await queryClient.invalidateQueries({
          queryKey: trpc.instagram.status.queryKey({ profileId }),
        });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const data = statusQuery.data;
  if (statusQuery.isLoading || !data) {
    return null;
  }

  return (
    <Card className={`space-y-4 p-6 ${isLiteMode ? "opacity-65" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-bold tracking-[-0.02em]">
              Instagram Business auto-sync
            </h3>
            {!data.featureEnabled ? (
              <PillBadge tone="neutral">Feature gated</PillBadge>
            ) : data.connection ? (
              <PillBadge tone="success">Connected &middot; @{data.connection.igUsername}</PillBadge>
            ) : (
              <PillBadge tone="brand">Ready</PillBadge>
            )}
          </div>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            Automatically sync recent posts into an Instagram Grid block, mirror thumbnails into
            WebP on CDN so images never expire, and extract caption links through Web Risk.
          </p>
        </div>
      </div>

      {!data.featureEnabled ? (
        <p className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-xs text-[var(--color-ink-secondary)]">
          Instagram Business auto-sync activates once enabled via the{" "}
          <code className="font-mono">instagram_sync_enabled</code> feature flag after Meta App
          Review approval.
        </p>
      ) : data.connection ? (
        <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-ink-secondary)]">
            <span>
              Last synced:{" "}
              <strong className="text-[var(--color-ink)]">
                {data.connection.lastSyncedAt
                  ? new Date(data.connection.lastSyncedAt).toLocaleString()
                  : "Never"}
              </strong>
            </span>
            <span>
              Token valid until:{" "}
              <strong className="text-[var(--color-ink)]">
                {new Date(data.connection.tokenExpiresAt).toLocaleDateString()}
              </strong>
            </span>
          </div>

          {data.connection.lastError ? (
            <p className="text-xs font-medium text-[var(--color-danger)]">
              Last sync error: {data.connection.lastError}
            </p>
          ) : null}

          <label className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] bg-[var(--color-canvas)] px-3 py-2 text-xs font-semibold">
            <span>
              Auto-sync posts{" "}
              {data.syncIntervalSeconds >= 3600
                ? `every ${Math.round(data.syncIntervalSeconds / 3600)} hours`
                : `every ${Math.max(1, Math.round(data.syncIntervalSeconds / 60))} minutes`}
            </span>
            <input
              type="checkbox"
              checked={data.connection.autoSyncEnabled}
              disabled={isLiteMode || updateSettingsMutation.isPending}
              onChange={(e) =>
                updateSettingsMutation.mutate({
                  profileId,
                  autoSyncEnabled: e.target.checked,
                })
              }
              className="h-4 w-4 accent-[var(--color-brand)]"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isLiteMode || syncNowMutation.isPending}
              onClick={() => syncNowMutation.mutate({ profileId })}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {syncNowMutation.isPending ? "Syncing..." : "Sync now"}
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={isLiteMode || disconnectMutation.isPending}
              onClick={() => disconnectMutation.mutate({ profileId })}
            >
              <Unlink className="h-3.5 w-3.5" />
              Disconnect
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={isLiteMode || !data.oauthConfigured || beginConnectMutation.isPending}
            onClick={() => beginConnectMutation.mutate({ profileId })}
          >
            <Camera className="h-4 w-4" />
            {beginConnectMutation.isPending
              ? "Redirecting..."
              : "Connect Instagram Business"}
          </Button>
          {!data.oauthConfigured ? (
            <span className="text-xs text-[var(--color-ink-secondary)]">
              Configure Meta app credentials and token encryption key to connect.
            </span>
          ) : null}
        </div>
      )}

      {feedback ? (
        <p
          className={`text-xs font-medium ${
            feedback.tone === "error"
              ? "text-[var(--color-danger)]"
              : "text-[var(--color-success)]"
          }`}
        >
          {feedback.text}
        </p>
      ) : null}
    </Card>
  );
}
