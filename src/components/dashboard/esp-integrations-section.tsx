"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Lock,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type {
  BeehiivConfig,
  EspConnectionConfig,
  EspProviderId,
  KitConfig,
  MailchimpConfig,
  WebhookConfig,
} from "@/lib/esp/providers";
import { useTRPC } from "@/trpc/client";
import type { GrowthToolsProfileSummary } from "./growth-tools-panel";

interface EspIntegrationsSectionProps {
  profiles: GrowthToolsProfileSummary[];
  isLiteMode: boolean;
  enabled: boolean;
  onOpenBilling: () => void;
}

function summarizeConfig(provider: EspProviderId, config: EspConnectionConfig): string {
  switch (provider) {
    case "MAILCHIMP": {
      const cfg = config as MailchimpConfig;
      const extras = [
        cfg.doubleOptIn ? "Double opt-in" : "Direct subscribe",
        cfg.tag ? `Tag: ${cfg.tag}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      return `DC ${cfg.datacenter} · Audience ${cfg.listId} · ${extras}`;
    }
    case "KIT": {
      const cfg = config as KitConfig;
      const parts = [
        cfg.formId ? `Form ${cfg.formId}` : null,
        cfg.tagId ? `Tag ${cfg.tagId}` : null,
      ].filter(Boolean);
      return parts.length > 0 ? parts.join(" · ") : "Subscribers list (no form/tag filter)";
    }
    case "BEEHIIV": {
      const cfg = config as BeehiivConfig;
      const extras = [
        cfg.sendWelcomeEmail ? "Welcome email on" : "Silent subscribe",
        cfg.utmSource ? `UTM: ${cfg.utmSource}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      return `Publication ${cfg.publicationId} · ${extras}`;
    }
    case "WEBHOOK": {
      const cfg = config as WebhookConfig;
      return cfg.targetUrl;
    }
  }
}

function deliveryStatusTone(
  status: "PENDING" | "DELIVERED" | "FAILED" | "SKIPPED"
): "success" | "danger" | "warning" | "neutral" {
  switch (status) {
    case "DELIVERED":
      return "success";
    case "FAILED":
      return "danger";
    case "PENDING":
      return "warning";
    case "SKIPPED":
      return "neutral";
  }
}

function ConnectionLogsPanel({ connectionId }: { connectionId: string }) {
  const trpc = useTRPC();
  const logsQuery = useQuery(trpc.esp.logs.queryOptions({ connectionId }));

  if (logsQuery.isLoading) {
    return (
      <p className="pt-3 text-xs text-[var(--color-ink-secondary)]">Loading recent delivery logs...</p>
    );
  }

  if (logsQuery.isError) {
    return (
      <p className="pt-3 text-xs text-[var(--color-danger)]">
        Could not load delivery logs: {logsQuery.error.message}
      </p>
    );
  }

  const logs = logsQuery.data ?? [];
  if (logs.length === 0) {
    return (
      <p className="pt-3 text-xs text-[var(--color-ink-secondary)]">
        No deliveries recorded yet. Capture a form lead or click &ldquo;Send test&rdquo;.
      </p>
    );
  }

  return (
    <div className="mt-3 space-y-2 border-t border-[var(--color-border)] pt-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-[var(--color-ink-secondary)]">
          Recent delivery logs ({logs.length})
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void logsQuery.refetch()}
          disabled={logsQuery.isFetching}
        >
          <RefreshCw className={`h-3 w-3 ${logsQuery.isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>
      <div className="space-y-1.5">
        {logs.map((log) => (
          <div
            key={log.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-canvas)] px-3 py-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <PillBadge tone={deliveryStatusTone(log.status)}>{log.status}</PillBadge>
              <span className="font-mono text-[11px] text-[var(--color-ink-secondary)]">
                {log.submissionId ? "Lead sync" : "Test ping"}
              </span>
              {log.httpStatus !== null ? (
                <span className="font-mono text-[11px] text-[var(--color-ink-secondary)]">
                  HTTP {log.httpStatus}
                </span>
              ) : null}
              <span className="text-[11px] text-[var(--color-ink-tertiary)]">
                {log.attempts} {log.attempts === 1 ? "attempt" : "attempts"}
              </span>
            </div>
            <span className="text-[11px] text-[var(--color-ink-tertiary)]">
              {new Date(log.createdAt).toLocaleString()}
            </span>
            {log.errorMessage ? (
              <p className="w-full break-words text-[11px] text-[var(--color-danger)]">
                {log.errorMessage}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export function EspIntegrationsSection({
  profiles,
  isLiteMode,
  enabled,
  onOpenBilling,
}: EspIntegrationsSectionProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [provider, setProvider] = useState<EspProviderId>("MAILCHIMP");
  const [label, setLabel] = useState("");
  const [profileId, setProfileId] = useState<string>("");
  const [secret, setSecret] = useState("");
  const [syncFormSubmissions, setSyncFormSubmissions] = useState(true);
  const [syncLeadGates, setSyncLeadGates] = useState(true);

  // Provider-specific fields
  const [mailchimpDc, setMailchimpDc] = useState("");
  const [mailchimpListId, setMailchimpListId] = useState("");
  const [mailchimpDoubleOptIn, setMailchimpDoubleOptIn] = useState(false);
  const [mailchimpTag, setMailchimpTag] = useState("");
  const [kitFormId, setKitFormId] = useState("");
  const [kitTagId, setKitTagId] = useState("");
  const [beehiivPublicationId, setBeehiivPublicationId] = useState("");
  const [beehiivWelcomeEmail, setBeehiivWelcomeEmail] = useState(false);
  const [beehiivUtmSource, setBeehiivUtmSource] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");

  const [revealedSecret, setRevealedSecret] = useState<{
    label: string;
    signingSecret: string;
    action: "created" | "rotated";
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const [confirmAction, setConfirmAction] = useState<{
    connectionId: string;
    type: "rotate" | "delete";
  } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const listQuery = useQuery({
    ...trpc.esp.list.queryOptions(),
    enabled,
  });

  const createMutation = useMutation(
    trpc.esp.create.mutationOptions({
      onSuccess: async (res) => {
        if (res.generatedSigningSecret) {
          setRevealedSecret({
            label: res.connection.label,
            signingSecret: res.generatedSigningSecret,
            action: "created",
          });
        }
        setLabel("");
        setSecret("");
        setMailchimpDc("");
        setMailchimpListId("");
        setMailchimpTag("");
        setKitFormId("");
        setKitTagId("");
        setBeehiivPublicationId("");
        setBeehiivUtmSource("");
        setWebhookUrl("");
        setFeedback({
          tone: "success",
          text: `Connected "${res.connection.label}". New leads will sync automatically.`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.esp.list.queryKey() });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const updateMutation = useMutation(
    trpc.esp.update.mutationOptions({
      onSuccess: async (res) => {
        setFeedback({
          tone: "success",
          text: res.isEnabled
            ? `Resumed "${res.label}" and reset failure counter.`
            : `Paused "${res.label}".`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.esp.list.queryKey() });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const rotateMutation = useMutation(
    trpc.esp.rotateSecret.mutationOptions({
      onSuccess: async (res) => {
        setConfirmAction(null);
        setRevealedSecret({
          label: res.connection.label,
          signingSecret: res.signingSecret,
          action: "rotated",
        });
        setFeedback({
          tone: "success",
          text: `Rotated signing secret for "${res.connection.label}". Update your webhook verifier now.`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.esp.list.queryKey() });
      },
      onError: (err) => {
        setConfirmAction(null);
        setFeedback({ tone: "error", text: err.message });
      },
    })
  );

  const deleteMutation = useMutation(
    trpc.esp.delete.mutationOptions({
      onSuccess: async () => {
        setConfirmAction(null);
        setFeedback({ tone: "success", text: "Removed ESP integration." });
        await queryClient.invalidateQueries({ queryKey: trpc.esp.list.queryKey() });
      },
      onError: (err) => {
        setConfirmAction(null);
        setFeedback({ tone: "error", text: err.message });
      },
    })
  );

  const testMutation = useMutation(
    trpc.esp.test.mutationOptions({
      onSuccess: async (res, variables) => {
        setTestingId(null);
        setFeedback({
          tone: res.ok ? "success" : "error",
          text: res.message,
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.esp.list.queryKey() }),
          queryClient.invalidateQueries({
            queryKey: trpc.esp.logs.queryKey({ connectionId: variables.connectionId }),
          }),
        ]);
      },
      onError: (err) => {
        setTestingId(null);
        setFeedback({ tone: "error", text: err.message });
      },
    })
  );

  const data = listQuery.data;
  const effectiveLite = data?.isLiteMode ?? isLiteMode;
  const encryptionConfigured = data?.encryptionConfigured ?? true;
  const canManage = data?.canManage ?? true;
  const providersCatalog = data?.providersCatalog ?? [];
  const connections = data?.connections ?? [];
  const maxConnections = data?.maxConnections;
  const autoDisableThreshold = data?.autoDisableThreshold;
  const logRetentionDays = data?.logRetentionDays;
  const maxAttempts = data?.maxAttempts;
  const activeProviderMeta =
    providersCatalog.find((item) => item.id === provider) ?? providersCatalog[0] ?? null;

  async function handleCopy(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 1800);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  }

  function buildConfigPayload(): Record<string, unknown> {
    switch (provider) {
      case "MAILCHIMP":
        return {
          datacenter: mailchimpDc.trim().toLowerCase(),
          listId: mailchimpListId.trim(),
          doubleOptIn: mailchimpDoubleOptIn,
          tag: mailchimpTag.trim() || undefined,
        };
      case "KIT":
        return {
          formId: kitFormId.trim() || undefined,
          tagId: kitTagId.trim() || undefined,
        };
      case "BEEHIIV":
        return {
          publicationId: beehiivPublicationId.trim(),
          sendWelcomeEmail: beehiivWelcomeEmail,
          utmSource: beehiivUtmSource.trim() || undefined,
        };
      case "WEBHOOK":
        return {
          targetUrl: webhookUrl.trim(),
        };
    }
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);

    if (!label.trim()) {
      setFeedback({ tone: "error", text: "Enter a label for this integration." });
      return;
    }

    if (!syncFormSubmissions && !syncLeadGates) {
      setFeedback({
        tone: "error",
        text: "Enable at least one lead source (Lead Forms or Lead Gates).",
      });
      return;
    }

    createMutation.mutate({
      provider,
      label: label.trim(),
      profileId: profileId || null,
      secret: secret.trim() || undefined,
      config: buildConfigPayload(),
      syncFormSubmissions,
      syncLeadGates,
    });
  }

  const atLimit = maxConnections !== undefined && connections.length >= maxConnections;
  const formDisabled =
    effectiveLite || !encryptionConfigured || !canManage || atLimit || createMutation.isPending;

  return (
    <div className="space-y-6">
      {/* Summary Header */}
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Webhook className="h-4 w-4 text-[var(--color-brand)]" />
              <h2 className="text-base font-bold">Email Service Providers &amp; Lead Webhooks</h2>
              <PillBadge tone="brand">Automated Sync</PillBadge>
            </div>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Forward captured Lead Form and Lead Gate submissions asynchronously to Mailchimp, Kit,
              Beehiiv, or any HTTPS webhook signed with Standard Webhooks HMAC-SHA-256.
              {maxAttempts !== undefined && autoDisableThreshold !== undefined
                ? ` Transient errors retry up to ${maxAttempts} times with exponential backoff; connections auto-pause after ${autoDisableThreshold} consecutive failures.`
                : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-ink-secondary)]">
            {maxConnections !== undefined ? (
              <PillBadge tone={atLimit ? "warning" : "neutral"}>
                {connections.length} / {maxConnections} connected
              </PillBadge>
            ) : null}
            {logRetentionDays !== undefined ? (
              <PillBadge tone="neutral">{logRetentionDays}d log retention</PillBadge>
            ) : null}
          </div>
        </div>
      </Card>

      {/* Missing Encryption Key Operator Banner */}
      {!encryptionConfigured ? (
        <Card className="flex items-start gap-3 border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)] p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-danger)]" />
          <div>
            <p className="text-sm font-bold text-[var(--color-ink)]">
              Credential encryption key not configured
            </p>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Set <code className="font-mono">TOKEN_ENCRYPTION_KEY</code> (32-byte hex or base64) in
              your server environment so API keys and webhook secrets can be encrypted with
              AES-256-GCM at rest.
            </p>
          </div>
        </Card>
      ) : null}

      {/* Lite Mode Read-Only Banner */}
      {effectiveLite ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-[var(--color-brand)]/30 bg-[var(--color-brand-tint)] p-4">
          <div className="flex items-start gap-3">
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-brand)]" />
            <div>
              <p className="text-sm font-bold">Automated lead sync is paused in Lite mode</p>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Your saved connections stay intact (and you can still delete them). Reactivate your
                subscription to resume automatic lead syncing and manage integrations.
              </p>
            </div>
          </div>
          <Button type="button" size="sm" onClick={onOpenBilling}>
            Reactivate plan
          </Button>
        </Card>
      ) : null}

      {/* One-Time Signing Secret Reveal */}
      {revealedSecret ? (
        <Card className="space-y-3 border-[var(--color-brand)]/40 bg-[var(--color-brand-tint)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--color-brand)]" />
              <p className="text-sm font-bold">
                {revealedSecret.action === "created"
                  ? `Webhook signing secret generated for "${revealedSecret.label}"`
                  : `New webhook signing secret for "${revealedSecret.label}"`}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRevealedSecret(null)}
            >
              Dismiss
            </Button>
          </div>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            Copy this signing secret now — it is encrypted at rest and will not be shown again.
            Verify incoming requests using Standard Webhooks headers{" "}
            <code className="font-mono">webhook-id</code>,{" "}
            <code className="font-mono">webhook-timestamp</code>, and{" "}
            <code className="font-mono">webhook-signature</code>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 break-all rounded-lg border border-[var(--color-border)] bg-[var(--color-canvas)] px-3 py-2 font-mono text-xs">
              {revealedSecret.signingSecret}
            </code>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void handleCopy("revealed-secret", revealedSecret.signingSecret)}
            >
              {copiedId === "revealed-secret" ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy secret
                </>
              )}
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Feedback Banner */}
      {feedback ? (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.tone === "error"
              ? "border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)] text-[var(--color-danger)]"
              : "border-[var(--color-success)]/30 bg-[var(--color-success-soft)] text-[var(--color-success)]"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Create Connection Form */}
      <Card className="p-5">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Connect a provider</h3>
            {!canManage ? (
              <PillBadge tone="neutral">Owner / Admin required</PillBadge>
            ) : null}
          </div>

          {/* Dynamic Provider Selector */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {providersCatalog.map((item) => {
              const selected = provider === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setProvider(item.id);
                    setFeedback(null);
                  }}
                  className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
                    selected
                      ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)]"
                      : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:border-[var(--color-ink-tertiary)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold leading-snug text-[var(--color-ink)]">
                      {item.name}
                    </span>
                    <PillBadge
                      tone={item.requiresEmail ? "neutral" : "brand"}
                      className="shrink-0 whitespace-nowrap"
                    >
                      {item.requiresEmail ? "Email" : "All fields"}
                    </PillBadge>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">
                    {item.description}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="esp-label"
                className="block text-xs font-semibold text-[var(--color-ink)]"
              >
                Connection label
              </label>
              <Input
                id="esp-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Main Newsletter Audience"
                maxLength={80}
                disabled={formDisabled}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="esp-profile-scope"
                className="block text-xs font-semibold text-[var(--color-ink)]"
              >
                Profile scope
              </label>
              <select
                id="esp-profile-scope"
                value={profileId}
                onChange={(e) => setProfileId(e.target.value)}
                disabled={formDisabled}
                className="h-10 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)] focus:border-[var(--color-brand)] focus:outline-none"
              >
                <option value="">All workspace profiles</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    @{p.slug} — {p.displayName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Provider-Specific Fields */}
          {provider === "MAILCHIMP" ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-mc-dc"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  Datacenter prefix
                </label>
                <Input
                  id="esp-mc-dc"
                  value={mailchimpDc}
                  onChange={(e) => setMailchimpDc(e.target.value)}
                  placeholder="us21"
                  disabled={formDisabled}
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-mc-list"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  Audience / List ID
                </label>
                <Input
                  id="esp-mc-list"
                  value={mailchimpListId}
                  onChange={(e) => setMailchimpListId(e.target.value)}
                  placeholder="a1b2c3d4e5"
                  disabled={formDisabled}
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-mc-tag"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  Tag (optional)
                </label>
                <Input
                  id="esp-mc-tag"
                  value={mailchimpTag}
                  onChange={(e) => setMailchimpTag(e.target.value)}
                  placeholder="bio-lead"
                  maxLength={64}
                  disabled={formDisabled}
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--color-ink-secondary)] md:col-span-3">
                <input
                  type="checkbox"
                  checked={mailchimpDoubleOptIn}
                  onChange={(e) => setMailchimpDoubleOptIn(e.target.checked)}
                  disabled={formDisabled}
                  className="h-4 w-4 rounded border-[var(--color-border)]"
                />
                Require double opt-in confirmation email (sets new subscribers to pending)
              </label>
            </div>
          ) : null}

          {provider === "KIT" ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-kit-form"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  Kit Form ID (optional)
                </label>
                <Input
                  id="esp-kit-form"
                  value={kitFormId}
                  onChange={(e) => setKitFormId(e.target.value)}
                  placeholder="1234567"
                  disabled={formDisabled}
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-kit-tag"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  Kit Tag ID (optional)
                </label>
                <Input
                  id="esp-kit-tag"
                  value={kitTagId}
                  onChange={(e) => setKitTagId(e.target.value)}
                  placeholder="7654321"
                  disabled={formDisabled}
                />
              </div>
            </div>
          ) : null}

          {provider === "BEEHIIV" ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-bh-pub"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  Publication ID
                </label>
                <Input
                  id="esp-bh-pub"
                  value={beehiivPublicationId}
                  onChange={(e) => setBeehiivPublicationId(e.target.value)}
                  placeholder="pub_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  disabled={formDisabled}
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="esp-bh-utm"
                  className="block text-xs font-semibold text-[var(--color-ink)]"
                >
                  UTM Source (optional)
                </label>
                <Input
                  id="esp-bh-utm"
                  value={beehiivUtmSource}
                  onChange={(e) => setBeehiivUtmSource(e.target.value)}
                  placeholder="link-in-bio"
                  maxLength={80}
                  disabled={formDisabled}
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--color-ink-secondary)] md:col-span-2">
                <input
                  type="checkbox"
                  checked={beehiivWelcomeEmail}
                  onChange={(e) => setBeehiivWelcomeEmail(e.target.checked)}
                  disabled={formDisabled}
                  className="h-4 w-4 rounded border-[var(--color-border)]"
                />
                Send Beehiiv welcome email to newly subscribed leads
              </label>
            </div>
          ) : null}

          {provider === "WEBHOOK" ? (
            <div className="space-y-1.5">
              <label
                htmlFor="esp-webhook-url"
                className="block text-xs font-semibold text-[var(--color-ink)]"
              >
                Target HTTPS URL
              </label>
              <Input
                id="esp-webhook-url"
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.example.com/leads"
                disabled={formDisabled}
              />
              <p className="text-[11px] text-[var(--color-ink-tertiary)]">
                HTTPS on port 443 only. Private/local IPs and HTTP 3xx redirects are blocked
                automatically.
              </p>
            </div>
          ) : null}

          {/* Credential Field */}
          <div className="space-y-1.5">
            <label
              htmlFor="esp-secret"
              className="block text-xs font-semibold text-[var(--color-ink)]"
            >
              {activeProviderMeta?.secretLabel ?? "API key / Secret"}
            </label>
            <Input
              id="esp-secret"
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={activeProviderMeta?.secretPlaceholder ?? "Enter credential"}
              disabled={formDisabled}
            />
          </div>

          {/* Source Toggles & Submit */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--color-border)] pt-3">
            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--color-ink-secondary)]">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={syncFormSubmissions}
                  onChange={(e) => setSyncFormSubmissions(e.target.checked)}
                  disabled={formDisabled}
                  className="h-4 w-4 rounded border-[var(--color-border)]"
                />
                Sync Lead Forms
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={syncLeadGates}
                  onChange={(e) => setSyncLeadGates(e.target.checked)}
                  disabled={formDisabled}
                  className="h-4 w-4 rounded border-[var(--color-border)]"
                />
                Sync Lead Gates
              </label>
            </div>

            <Button type="submit" size="sm" disabled={formDisabled}>
              {createMutation.isPending ? "Connecting..." : "Connect integration"}
            </Button>
          </div>
        </form>
      </Card>

      {/* Saved Connections */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold">Connected integrations</h3>

        {listQuery.isLoading ? (
          <Card className="p-6 text-center text-xs text-[var(--color-ink-secondary)]">
            Loading ESP integrations...
          </Card>
        ) : connections.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[var(--color-ink-secondary)]">
            No ESP or webhook integrations connected yet. Connect one above to sync captured leads
            automatically.
          </Card>
        ) : (
          connections.map((conn) => {
            const isAutoPaused = !conn.isEnabled && conn.consecutiveFailures > 0;
            const statusBadge = conn.isEnabled
              ? { label: "Active", tone: "success" as const }
              : isAutoPaused
                ? { label: "Auto-paused", tone: "danger" as const }
                : { label: "Paused", tone: "warning" as const };
            const logsOpen = Boolean(expandedLogIds[conn.id]);
            const providerLabel =
              providersCatalog.find((p) => p.id === conn.provider)?.name ?? conn.provider;

            return (
              <Card key={conn.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[var(--color-ink)]">
                        {conn.label}
                      </span>
                      <PillBadge tone="brand">{providerLabel}</PillBadge>
                      <PillBadge tone={statusBadge.tone}>{statusBadge.label}</PillBadge>
                      <PillBadge tone="neutral">
                        {conn.profileSlug ? `@${conn.profileSlug}` : "All profiles"}
                      </PillBadge>
                    </div>
                    <p className="break-all text-xs text-[var(--color-ink-secondary)]">
                      {summarizeConfig(conn.provider, conn.config)}
                    </p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--color-ink-tertiary)]">
                      <span className="font-mono">Secret: {conn.secretHint}</span>
                      <span>
                        Sources:{" "}
                        {[
                          conn.syncFormSubmissions ? "Lead Forms" : null,
                          conn.syncLeadGates ? "Lead Gates" : null,
                        ]
                          .filter(Boolean)
                          .join(" + ") || "None"}
                      </span>
                      <span>
                        Last synced:{" "}
                        {conn.lastSyncedAt ? new Date(conn.lastSyncedAt).toLocaleString() : "Never"}
                      </span>
                      {conn.consecutiveFailures > 0 ? (
                        <span className="text-[var(--color-danger)]">
                          Consecutive failures: {conn.consecutiveFailures}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canManage && !effectiveLite ? (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={testingId === conn.id}
                          onClick={() => {
                            setFeedback(null);
                            setTestingId(conn.id);
                            testMutation.mutate({ connectionId: conn.id });
                          }}
                        >
                          <Send className="h-3.5 w-3.5" />
                          {testingId === conn.id ? "Testing..." : "Send test"}
                        </Button>

                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={updateMutation.isPending}
                          onClick={() => {
                            setFeedback(null);
                            updateMutation.mutate({
                              connectionId: conn.id,
                              isEnabled: !conn.isEnabled,
                            });
                          }}
                        >
                          {conn.isEnabled ? (
                            <>
                              <PauseCircle className="h-3.5 w-3.5" />
                              Pause
                            </>
                          ) : (
                            <>
                              <PlayCircle className="h-3.5 w-3.5" />
                              Resume
                            </>
                          )}
                        </Button>

                        {conn.provider === "WEBHOOK" ? (
                          confirmAction?.connectionId === conn.id &&
                          confirmAction.type === "rotate" ? (
                            <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1">
                              <span className="text-[11px] font-medium">Rotate secret?</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="primary"
                                disabled={rotateMutation.isPending}
                                onClick={() =>
                                  rotateMutation.mutate({ connectionId: conn.id })
                                }
                              >
                                Confirm
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setConfirmAction(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setConfirmAction({ connectionId: conn.id, type: "rotate" })
                              }
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              Rotate secret
                            </Button>
                          )
                        ) : null}
                      </>
                    ) : null}

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setExpandedLogIds((prev) => ({
                          ...prev,
                          [conn.id]: !prev[conn.id],
                        }))
                      }
                    >
                      {logsOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                      Logs
                    </Button>

                    {canManage ? (
                      confirmAction?.connectionId === conn.id &&
                      confirmAction.type === "delete" ? (
                        <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)] px-2 py-1">
                          <span className="text-[11px] font-medium text-[var(--color-danger)]">
                            Remove?
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            disabled={deleteMutation.isPending}
                            onClick={() => deleteMutation.mutate({ connectionId: conn.id })}
                          >
                            Delete
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmAction(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setConfirmAction({ connectionId: conn.id, type: "delete" })
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[var(--color-danger)]" />
                        </Button>
                      )
                    ) : null}
                  </div>
                </div>

                {conn.lastError ? (
                  <div className="mt-3 rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)] px-3 py-2 text-xs text-[var(--color-danger)]">
                    <strong>Last error:</strong> {conn.lastError}
                  </div>
                ) : null}

                {logsOpen ? <ConnectionLogsPanel connectionId={conn.id} /> : null}
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
