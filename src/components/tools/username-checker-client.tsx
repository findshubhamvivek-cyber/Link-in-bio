"use client";

import { ArrowRight, CheckCircle2, Search, XCircle } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type { UsernameAvailabilityResponse } from "@/lib/tools/username-checker";

export function UsernameCheckerClient({
  publicBaseUrl,
  slugMinLength,
  slugMaxLength,
}: {
  publicBaseUrl: string;
  slugMinLength: number;
  slugMaxLength: number;
}) {
  const [handleInput, setHandleInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UsernameAvailabilityResponse | null>(null);

  const displayOrigin = publicBaseUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");

  async function runCheck(rawHandle: string) {
    setError(null);
    const trimmed = rawHandle.trim();
    if (!trimmed) {
      setError("Enter a handle to check availability.");
      return;
    }

    setLoading(true);
    try {
      const response = await fetch("/api/tools/username-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: trimmed }),
      });
      const data = (await response.json().catch(() => ({}))) as UsernameAvailabilityResponse & {
        error?: string;
      };
      if (!response.ok || typeof data.available !== "boolean") {
        setResult(null);
        setError(data.error ?? "Could not check handle availability right now.");
        return;
      }
      setResult(data);
    } catch {
      setResult(null);
      setError("Network error while checking handle availability.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await runCheck(handleInput);
  }

  return (
    <div className="space-y-6">
      <Card className="p-6 sm:p-7">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="username-checker-input"
              className="mb-1.5 block text-sm font-semibold text-[var(--color-ink)]"
            >
              Desired handle
            </label>
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="flex flex-1 items-center rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] focus-within:border-[var(--color-border-focus)]">
                <span className="select-none border-r border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-sm font-medium text-[var(--color-ink-secondary)]">
                  {displayOrigin}/
                </span>
                <Input
                  id="username-checker-input"
                  value={handleInput}
                  onChange={(e) => setHandleInput(e.target.value)}
                  maxLength={slugMaxLength + 4}
                  placeholder="your-handle"
                  className="border-0 focus:border-0"
                  required
                />
              </div>
              <Button type="submit" disabled={loading} className="shrink-0">
                <Search className="h-4 w-4" />
                {loading ? "Checking..." : "Check availability"}
              </Button>
            </div>
            <p className="mt-1.5 text-xs text-[var(--color-ink-tertiary)]">
              {slugMinLength}–{slugMaxLength} characters using lowercase letters, numbers, hyphens,
              or underscores.
            </p>
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-4 py-3 text-sm font-medium text-[var(--color-danger)]"
            >
              {error}
            </p>
          ) : null}
        </form>
      </Card>

      {result ? (
        <Card className="space-y-5 p-6 sm:p-7" data-testid="username-result-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {result.available ? (
                <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" />
              ) : (
                <XCircle className="h-6 w-6 text-[var(--color-danger)]" />
              )}
              <div>
                <p className="text-base font-bold text-[var(--color-ink)]">
                  @{result.normalized || result.input}
                </p>
                <p className="text-sm text-[var(--color-ink-secondary)]">{result.message}</p>
              </div>
            </div>

            <PillBadge tone={result.available ? "success" : "danger"}>
              {result.available ? "Available" : result.code.replaceAll("_", " ")}
            </PillBadge>
          </div>

          {result.available && result.previewUrl ? (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
                  Your future bio URL
                </p>
                <p className="font-mono text-sm font-semibold text-[var(--color-ink)]">
                  {result.previewUrl}
                </p>
              </div>
              <Link
                href={result.claimPath ?? "/signup"}
                className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--color-brand)] px-5 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-brand-hover)]"
              >
                Claim @{result.normalized}
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          ) : null}

          {!result.available && result.suggestions.length > 0 ? (
            <div className="space-y-2.5 border-t border-[var(--color-border)] pt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
                Available alternatives
              </p>
              <div className="flex flex-wrap gap-2">
                {result.suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => {
                      setHandleInput(suggestion);
                      void runCheck(suggestion);
                    }}
                    className="cursor-pointer rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3.5 py-1.5 font-mono text-xs font-semibold text-[var(--color-ink)] transition-colors hover:border-[var(--color-brand)] hover:bg-[var(--color-brand-tint)] hover:text-[var(--color-brand-active)]"
                  >
                    @{suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
