"use client";

import { Check, Copy, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type { UtmPresetsCatalog } from "@/lib/tools/catalog";
import { buildUtmUrl } from "@/lib/tools/utm";

export function UtmToolClient({
  utmCatalog,
  defaultUrl,
}: {
  utmCatalog: UtmPresetsCatalog;
  defaultUrl: string;
}) {
  const firstPreset = utmCatalog.presets[0];
  const [baseUrl, setBaseUrl] = useState(defaultUrl);
  const [source, setSource] = useState(firstPreset?.source ?? "instagram");
  const [medium, setMedium] = useState(firstPreset?.medium ?? "social_bio");
  const [campaign, setCampaign] = useState(firstPreset?.campaign ?? "profile_link");
  const [term, setTerm] = useState("");
  const [content, setContent] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [lowercase, setLowercase] = useState(true);
  const [replaceSpaces, setReplaceSpaces] = useState(true);
  const [copied, setCopied] = useState(false);

  const built = buildUtmUrl({
    baseUrl,
    source,
    medium,
    campaign,
    term,
    content,
    id: campaignId,
    lowercase,
    replaceSpacesWithUnderscores: replaceSpaces,
  });

  function applyPreset(presetId: string) {
    const found = utmCatalog.presets.find((p) => p.id === presetId);
    if (!found) return;
    setSource(found.source);
    setMedium(found.medium);
    setCampaign(found.campaign);
    setCopied(false);
  }

  function handleReset() {
    setSource("");
    setMedium("");
    setCampaign("");
    setTerm("");
    setContent("");
    setCampaignId("");
    setCopied(false);
  }

  async function handleCopy() {
    if (!built.ok) return;
    try {
      await navigator.clipboard.writeText(built.finalUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-12">
      <Card className="space-y-5 p-6 sm:p-7 lg:col-span-7">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
            Creator channel presets
          </p>
          <div className="flex flex-wrap gap-2">
            {utmCatalog.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset.id)}
                className="cursor-pointer rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--color-ink)] transition-colors hover:border-[var(--color-brand)] hover:bg-[var(--color-brand-tint)] hover:text-[var(--color-brand-active)]"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            htmlFor="utm-base-url"
            className="mb-1.5 block text-sm font-semibold text-[var(--color-ink)]"
          >
            Destination URL
          </label>
          <Input
            id="utm-base-url"
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              setCopied(false);
            }}
            placeholder={defaultUrl}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="utm-source"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Campaign Source (utm_source)
            </label>
            <Input
              id="utm-source"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setCopied(false);
              }}
              list="utm-common-sources"
              placeholder="instagram"
            />
            <datalist id="utm-common-sources">
              {utmCatalog.commonSources.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>

          <div>
            <label
              htmlFor="utm-medium"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Campaign Medium (utm_medium)
            </label>
            <Input
              id="utm-medium"
              value={medium}
              onChange={(e) => {
                setMedium(e.target.value);
                setCopied(false);
              }}
              list="utm-common-mediums"
              placeholder="social_bio"
            />
            <datalist id="utm-common-mediums">
              {utmCatalog.commonMediums.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>

          <div>
            <label
              htmlFor="utm-campaign"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Campaign Name (utm_campaign)
            </label>
            <Input
              id="utm-campaign"
              value={campaign}
              onChange={(e) => {
                setCampaign(e.target.value);
                setCopied(false);
              }}
              placeholder="spring_launch"
            />
          </div>

          <div>
            <label
              htmlFor="utm-content"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Content Variant (utm_content)
            </label>
            <Input
              id="utm-content"
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setCopied(false);
              }}
              placeholder="hero_button"
            />
          </div>

          <div>
            <label
              htmlFor="utm-term"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Keyword Term (utm_term)
            </label>
            <Input
              id="utm-term"
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setCopied(false);
              }}
              placeholder="optional keyword"
            />
          </div>

          <div>
            <label
              htmlFor="utm-id"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Campaign ID (utm_id)
            </label>
            <Input
              id="utm-id"
              value={campaignId}
              onChange={(e) => {
                setCampaignId(e.target.value);
                setCopied(false);
              }}
              placeholder="optional id"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--color-border)] pt-4">
          <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-[var(--color-ink-secondary)]">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={lowercase}
                onChange={(e) => setLowercase(e.target.checked)}
              />
              Force lowercase
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={replaceSpaces}
                onChange={(e) => setReplaceSpaces(e.target.checked)}
              />
              Replace spaces with underscores
            </label>
          </div>

          <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
            <RotateCcw className="h-3.5 w-3.5" />
            Clear fields
          </Button>
        </div>
      </Card>

      <Card className="flex flex-col justify-between gap-5 p-6 sm:p-7 lg:col-span-5">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-[var(--color-ink)]">Generated UTM URL</span>
            {built.ok ? (
              <PillBadge tone="success">{built.utmParams.length} UTM tags</PillBadge>
            ) : (
              <PillBadge tone="warning">Check URL</PillBadge>
            )}
          </div>

          {built.ok ? (
            <>
              <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
                <p
                  data-testid="utm-final-url"
                  className="break-all font-mono text-xs leading-relaxed text-[var(--color-ink)]"
                >
                  {built.finalUrl}
                </p>
              </div>

              <Button type="button" className="w-full" onClick={handleCopy}>
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? "Copied UTM URL" : "Copy campaign URL"}
              </Button>

              {built.utmParams.length > 0 ? (
                <div className="space-y-2 pt-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
                    Parameter breakdown
                  </p>
                  <div className="divide-y divide-[var(--color-border)] rounded-[var(--radius-md)] border border-[var(--color-border)]">
                    {built.utmParams.map((entry) => (
                      <div
                        key={entry.key}
                        className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                      >
                        <span className="font-mono font-semibold text-[var(--color-ink-secondary)]">
                          {entry.key}
                        </span>
                        <span className="truncate font-mono text-[var(--color-ink)]">
                          {entry.value}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {built.preservedParams.length > 0 || built.hash ? (
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  Preserved {built.preservedParams.length} existing query parameter
                  {built.preservedParams.length === 1 ? "" : "s"}
                  {built.hash ? ` and fragment ${built.hash}` : ""}.
                </p>
              ) : null}
            </>
          ) : (
            <p
              role="alert"
              className="rounded-[var(--radius-md)] bg-[var(--color-warning-tint)] px-4 py-3 text-sm font-medium text-[var(--color-warning)]"
            >
              {built.error}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
