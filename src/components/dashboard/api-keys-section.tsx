"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type { ApiScope } from "@/lib/api/scopes";
import { useTRPC } from "@/trpc/client";

interface ApiKeysSectionProps {
  isProPlan: boolean;
  isLiteMode: boolean;
  enabled: boolean;
  onOpenBilling: () => void;
}

export function ApiKeysSection({
  isProPlan,
  isLiteMode,
  enabled,
  onOpenBilling,
}: ApiKeysSectionProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [name, setName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<ApiScope[]>([
    "workspace:read",
    "profiles:read",
    "blocks:read",
  ]);
  const [expiryMode, setExpiryMode] = useState<"never" | "days">("never");
  const [expiryDays, setExpiryDays] = useState("90");
  const [revealedSecret, setRevealedSecret] = useState<{
    name: string;
    rawKey: string;
    action: "created" | "rotated";
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );
  const [confirmAction, setConfirmAction] = useState<{
    keyId: string;
    type: "rotate" | "revoke";
  } | null>(null);

  const listQuery = useQuery({
    ...trpc.apiKey.list.queryOptions(),
    enabled,
  });

  const createMutation = useMutation(
    trpc.apiKey.create.mutationOptions({
      onSuccess: async (res) => {
        setRevealedSecret({
          name: res.apiKey.name,
          rawKey: res.rawKey,
          action: "created",
        });
        setName("");
        setFeedback({ tone: "success", text: `Created API key "${res.apiKey.name}".` });
        await queryClient.invalidateQueries({ queryKey: trpc.apiKey.list.queryKey() });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const rotateMutation = useMutation(
    trpc.apiKey.rotate.mutationOptions({
      onSuccess: async (res) => {
        setConfirmAction(null);
        setRevealedSecret({
          name: res.apiKey.name,
          rawKey: res.rawKey,
          action: "rotated",
        });
        setFeedback({
          tone: "success",
          text: `Rotated "${res.apiKey.name}". Previous key was immediately revoked.`,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.apiKey.list.queryKey() });
      },
      onError: (err) => {
        setConfirmAction(null);
        setFeedback({ tone: "error", text: err.message });
      },
    })
  );

  const revokeMutation = useMutation(
    trpc.apiKey.revoke.mutationOptions({
      onSuccess: async (res) => {
        setConfirmAction(null);
        setFeedback({ tone: "success", text: `Revoked API key "${res.name}".` });
        await queryClient.invalidateQueries({ queryKey: trpc.apiKey.list.queryKey() });
      },
      onError: (err) => {
        setConfirmAction(null);
        setFeedback({ tone: "error", text: err.message });
      },
    })
  );

  const data = listQuery.data;
  const effectivePro = data?.isProPlan ?? isProPlan;
  const effectiveLite = data?.isLiteMode ?? isLiteMode;
  const canManageKeys = data?.canManageKeys ?? true;
  const scopesCatalog = data?.scopesCatalog ?? [];
  const savedKeys = data?.apiKeys ?? [];
  const activeCount = savedKeys.filter((k) => k.status === "ACTIVE").length;
  const maxApiKeys = data?.maxApiKeys;
  const minExpiryDays = data?.minExpiryDays;
  const maxExpiryDays = data?.maxExpiryDays;
  const apiBaseUrl = data?.apiBaseUrl ?? "";
  const rateLimitPerWindow = data?.rateLimitPerWindow;
  const rateLimitWindowSeconds = data?.rateLimitWindowSeconds;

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

  function toggleScope(scopeId: ApiScope) {
    setSelectedScopes((prev) =>
      prev.includes(scopeId) ? prev.filter((item) => item !== scopeId) : [...prev, scopeId]
    );
  }

  function selectScopesByAccess(mode: "read" | "all") {
    const matching = scopesCatalog
      .filter((s) => (mode === "all" ? true : s.access === "read"))
      .map((s) => s.id as ApiScope);
    if (matching.length > 0) {
      setSelectedScopes(matching);
    }
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);

    const trimmed = name.trim();
    if (!trimmed) {
      setFeedback({ tone: "error", text: "Enter a descriptive name for this API key." });
      return;
    }
    if (selectedScopes.length === 0) {
      setFeedback({ tone: "error", text: "Select at least one permission scope." });
      return;
    }

    let expiresInDays: number | null = null;
    if (expiryMode === "days") {
      const parsedDays = Number.parseInt(expiryDays, 10);
      if (!Number.isInteger(parsedDays)) {
        setFeedback({ tone: "error", text: "Enter a valid number of expiration days." });
        return;
      }
      expiresInDays = parsedDays;
    }

    createMutation.mutate({
      name: trimmed,
      scopes: selectedScopes,
      expiresInDays,
    });
  }

  const curlExample = apiBaseUrl
    ? `curl -H "Authorization: Bearer ${revealedSecret?.rawKey ?? "<YOUR_API_KEY>"}" "${apiBaseUrl}/api/v1/workspace"`
    : "";

  return (
    <div className="space-y-6">
      {!effectivePro ? (
        <Card className="p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-[var(--color-brand)]" />
                <h3 className="text-base font-bold text-[var(--color-ink)]">
                  Public REST API &amp; Scoped Keys require Pro
                </h3>
                <PillBadge tone="brand">Pro plan</PillBadge>
              </div>
              <p className="max-w-2xl text-sm text-[var(--color-ink-secondary)]">
                Automate bio updates, sync shortlinks, read timezone-aware analytics, and export
                captured leads via scoped Bearer keys on <code>/api/v1/*</code>.
              </p>
            </div>
            <Button type="button" onClick={onOpenBilling} className="shrink-0">
              Upgrade to Pro
            </Button>
          </div>
        </Card>
      ) : null}

      {effectivePro && effectiveLite ? (
        <Card className="border-[var(--color-warning)]/30 bg-[var(--color-warning-tint)] p-4">
          <p className="text-sm font-medium text-[var(--color-warning)]">
            Your workspace is in Lite mode. Existing read-only API scopes stay active (with Lite
            analytics masking), while write endpoints and creating or rotating keys are paused until
            you reactivate. You can still revoke any key below.
          </p>
        </Card>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className={`rounded-[var(--radius-md)] border px-4 py-3 text-sm ${
            feedback.tone === "error"
              ? "border-[var(--color-danger)]/30 bg-[var(--color-danger-tint)] text-[var(--color-danger)]"
              : "border-[var(--color-success)]/30 bg-[var(--color-success-tint)] text-[var(--color-success)]"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {revealedSecret ? (
        <Card className="border-[var(--color-brand-border)] bg-[var(--color-brand-tint)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--color-brand)]" />
              <p className="text-sm font-bold text-[var(--color-ink)]">
                {revealedSecret.action === "rotated" ? "Rotated" : "New"} API key:{" "}
                {revealedSecret.name}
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
            Copy and store this secret token securely now. For your security, it will never be
            displayed again.
          </p>
          <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 py-2.5">
            <code className="flex-1 break-all font-mono text-xs text-[var(--color-ink)]">
              {revealedSecret.rawKey}
            </code>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleCopy("revealed-key", revealedSecret.rawKey)}
            >
              {copiedId === "revealed-key" ? (
                <>
                  <Check className="mr-1.5 h-3.5 w-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                  Copy key
                </>
              )}
            </Button>
          </div>
        </Card>
      ) : null}

      {effectivePro ? (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Create Key Card */}
          <Card className="p-6 lg:col-span-7 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--color-ink)]">
                  Create scoped API key
                </h3>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  Grant only the minimum scopes each integration or script needs.
                </p>
              </div>
              {typeof maxApiKeys === "number" ? (
                <PillBadge tone={activeCount >= maxApiKeys ? "warning" : "neutral"}>
                  {activeCount} / {maxApiKeys} active
                </PillBadge>
              ) : null}
            </div>

            <form onSubmit={handleCreate} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="api-key-name"
                    className="block text-xs font-semibold text-[var(--color-ink)]"
                  >
                    Key label
                  </label>
                  <Input
                    id="api-key-name"
                    type="text"
                    maxLength={80}
                    placeholder="e.g. Zapier Lead Sync"
                    value={name}
                    disabled={effectiveLite || !canManageKeys || createMutation.isPending}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="api-key-expiry-mode"
                    className="block text-xs font-semibold text-[var(--color-ink)]"
                  >
                    Expiration
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      id="api-key-expiry-mode"
                      value={expiryMode}
                      disabled={effectiveLite || !canManageKeys || createMutation.isPending}
                      onChange={(e) => setExpiryMode(e.target.value as "never" | "days")}
                      className="h-11 flex-1 rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
                    >
                      <option value="never">No expiration</option>
                      <option value="days">Expire after days</option>
                    </select>
                    {expiryMode === "days" ? (
                      <Input
                        type="number"
                        aria-label="Expiration days"
                        min={minExpiryDays}
                        max={maxExpiryDays}
                        value={expiryDays}
                        disabled={effectiveLite || !canManageKeys || createMutation.isPending}
                        onChange={(e) => setExpiryDays(e.target.value)}
                        className="w-24"
                      />
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--color-ink)]">
                    Permissions ({selectedScopes.length} selected)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={effectiveLite || !canManageKeys}
                      onClick={() => selectScopesByAccess("read")}
                      className="text-xs font-semibold text-[var(--color-ink-secondary)] underline-offset-2 hover:text-[var(--color-ink)] hover:underline disabled:opacity-50"
                    >
                      Read-only
                    </button>
                    <span className="text-xs text-[var(--color-border-strong)]">|</span>
                    <button
                      type="button"
                      disabled={effectiveLite || !canManageKeys}
                      onClick={() => selectScopesByAccess("all")}
                      className="text-xs font-semibold text-[var(--color-ink-secondary)] underline-offset-2 hover:text-[var(--color-ink)] hover:underline disabled:opacity-50"
                    >
                      Select all
                    </button>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  {scopesCatalog.map((scope) => {
                    const checked = selectedScopes.includes(scope.id as ApiScope);
                    return (
                      <label
                        key={scope.id}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-sm)] border p-3 transition-colors ${
                          checked
                            ? "border-[var(--color-ink)] bg-[var(--color-surface)]"
                            : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:border-[var(--color-border-strong)]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={effectiveLite || !canManageKeys || createMutation.isPending}
                          onChange={() => toggleScope(scope.id as ApiScope)}
                          className="mt-0.5 h-4 w-4 accent-[var(--color-brand)]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-[var(--color-ink)]">
                              {scope.label}
                            </span>
                            <code className="rounded bg-[var(--color-surface-hover)] px-1 py-0.5 font-mono text-[10px] text-[var(--color-ink-secondary)]">
                              {scope.id}
                            </code>
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[var(--color-ink-secondary)]">
                            {scope.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-end">
                <Button
                  type="submit"
                  disabled={
                    effectiveLite ||
                    !canManageKeys ||
                    createMutation.isPending ||
                    (typeof maxApiKeys === "number" && activeCount >= maxApiKeys)
                  }
                >
                  <KeyRound className="mr-2 h-4 w-4" />
                  {createMutation.isPending ? "Creating..." : "Create API key"}
                </Button>
              </div>
            </form>
          </Card>

          {/* Developer Quickstart Card */}
          <Card className="p-6 lg:col-span-5 space-y-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[var(--color-brand)]" />
              <h3 className="text-base font-bold text-[var(--color-ink)]">REST API v1 Reference</h3>
            </div>
            <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">
              Authenticate requests with <code>Authorization: Bearer &lt;key&gt;</code>. All
              endpoints enforce your workspace&apos;s plan entitlements, Trust &amp; Safety URL
              scanning, and sliding-window rate limits.
            </p>

            {typeof rateLimitPerWindow === "number" &&
            typeof rateLimitWindowSeconds === "number" ? (
              <div className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs text-[var(--color-ink-secondary)]">
                Rate limit:{" "}
                <strong className="text-[var(--color-ink)]">
                  {rateLimitPerWindow} requests / {rateLimitWindowSeconds}s
                </strong>{" "}
                per key.
              </div>
            ) : null}

            {curlExample ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--color-ink)]">
                    Quick test (cURL)
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleCopy("curl-snippet", curlExample)}
                  >
                    {copiedId === "curl-snippet" ? "Copied" : "Copy"}
                  </Button>
                </div>
                <pre className="overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 font-mono text-[11px] leading-relaxed text-[var(--color-ink)]">
                  {curlExample}
                </pre>
              </div>
            ) : null}

            {apiBaseUrl ? (
              <a
                href={`${apiBaseUrl}/api/v1/openapi.json`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--color-brand)] hover:underline"
              >
                View OpenAPI 3.1 JSON specification
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : null}
          </Card>
        </div>
      ) : null}

      {/* Existing Keys List (always shown if any exist so downgraded users can revoke old keys) */}
      {(effectivePro || savedKeys.length > 0) ? (
        <Card className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-[var(--color-ink)]">Workspace API keys</h3>
            {listQuery.isLoading ? (
              <span className="text-xs text-[var(--color-ink-tertiary)]">Loading...</span>
            ) : null}
          </div>

          {listQuery.isError ? (
            <p className="text-sm text-[var(--color-danger)]">{listQuery.error.message}</p>
          ) : savedKeys.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-secondary)]">
              No API keys created yet. Generate your first scoped key above to connect scripts or
              automations.
            </p>
          ) : (
            <div className="space-y-3">
              {savedKeys.map((keyItem) => {
                const isActive = keyItem.status === "ACTIVE";
                const isConfirmingRotate =
                  confirmAction?.keyId === keyItem.id && confirmAction.type === "rotate";
                const isConfirmingRevoke =
                  confirmAction?.keyId === keyItem.id && confirmAction.type === "revoke";

                return (
                  <div
                    key={keyItem.id}
                    className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[var(--color-ink)]">
                            {keyItem.name}
                          </span>
                          <PillBadge
                            tone={
                              keyItem.status === "ACTIVE"
                                ? "success"
                                : keyItem.status === "EXPIRED"
                                  ? "warning"
                                  : "neutral"
                            }
                          >
                            {keyItem.status}
                          </PillBadge>
                        </div>
                        <p className="font-mono text-xs text-[var(--color-ink-secondary)]">
                          {keyItem.keyPrefix}_••••••••••••••••
                        </p>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--color-ink-tertiary)]">
                          <span>Created {new Date(keyItem.createdAt).toLocaleDateString()}</span>
                          <span>
                            Last used:{" "}
                            {keyItem.lastUsedAt
                              ? new Date(keyItem.lastUsedAt).toLocaleString()
                              : "Never"}
                          </span>
                          {keyItem.expiresAt ? (
                            <span>
                              Expires {new Date(keyItem.expiresAt).toLocaleDateString()}
                            </span>
                          ) : (
                            <span>No expiration</span>
                          )}
                        </div>
                      </div>

                      {canManageKeys && keyItem.status !== "REVOKED" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {effectivePro && !effectiveLite && isActive ? (
                            isConfirmingRotate ? (
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={rotateMutation.isPending}
                                  onClick={() => rotateMutation.mutate({ keyId: keyItem.id })}
                                >
                                  Confirm rotate
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setConfirmAction(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() =>
                                  setConfirmAction({ keyId: keyItem.id, type: "rotate" })
                                }
                              >
                                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                                Rotate
                              </Button>
                            )
                          ) : null}

                          {isConfirmingRevoke ? (
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                disabled={revokeMutation.isPending}
                                onClick={() => revokeMutation.mutate({ keyId: keyItem.id })}
                              >
                                Confirm revoke
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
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
                                setConfirmAction({ keyId: keyItem.id, type: "revoke" })
                              }
                            >
                              <Trash2 className="mr-1.5 h-3.5 w-3.5 text-[var(--color-danger)]" />
                              Revoke
                            </Button>
                          )}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {keyItem.scopes.map((scope) => (
                        <code
                          key={scope}
                          className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--color-ink-secondary)]"
                        >
                          {scope}
                        </code>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
