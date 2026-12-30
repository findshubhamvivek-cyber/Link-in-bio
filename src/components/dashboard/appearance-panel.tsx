"use client";

import { Check, ImagePlus, RotateCcw, Save } from "lucide-react";
import { useState, type ChangeEvent } from "react";
import { Button, Card, Input } from "@/components/ui/primitives";
import { THEME_DEFAULTS } from "@/config/design-tokens";
import type { ShaderPresetOption, ThemePreset } from "@/lib/renderer/presets";
import type { ThemeConfig } from "@/lib/schemas/bio";
import type { StudioUploadConfig } from "./types";

interface AppearancePanelProps {
  theme: ThemeConfig;
  presets: ThemePreset[];
  shaderPresets: ShaderPresetOption[];
  isDirty: boolean;
  isSaving: boolean;
  message: string | null;
  uploadConfig?: StudioUploadConfig;
  onChange: (next: ThemeConfig) => void;
  onSave: () => void;
  onReset: () => void;
  onUploadImage?: (file: File) => Promise<string>;
}

const GRADIENT_REGEX =
  /^linear-gradient\((\d{1,3})deg,\s*(#[0-9a-fA-F]{6})\s+0%,\s*(#[0-9a-fA-F]{6})\s+100%\)$/;
const HEX_REGEX = /^#[0-9a-fA-F]{6}$/;

function parseGradient(
  value: string,
  fallbackStart: string,
  fallbackEnd: string
): { angle: number; start: string; end: string } {
  const match = GRADIENT_REGEX.exec(value);
  if (match) {
    return {
      angle: Number.parseInt(match[1], 10),
      start: match[2],
      end: match[3],
    };
  }
  return {
    angle: THEME_DEFAULTS.defaultGradientAngle,
    start: HEX_REGEX.test(fallbackStart) ? fallbackStart : fallbackEnd,
    end: HEX_REGEX.test(fallbackEnd) ? fallbackEnd : fallbackStart,
  };
}

function buildGradient(angle: number, start: string, end: string): string {
  const clamped = Math.max(0, Math.min(360, Math.round(angle)));
  return `linear-gradient(${clamped}deg, ${start} 0%, ${end} 100%)`;
}

export function AppearancePanel({
  theme,
  presets,
  shaderPresets,
  isDirty,
  isSaving,
  message,
  uploadConfig,
  onChange,
  onSave,
  onReset,
  onUploadImage,
}: AppearancePanelProps) {
  const [uploadingTarget, setUploadingTarget] = useState<"background" | "banner" | null>(
    null
  );
  const [uploadError, setUploadError] = useState<string | null>(null);

  const parsedGradient = parseGradient(
    theme.backgroundValue,
    theme.surfaceColor,
    theme.borderColor
  );

  function updateField<K extends keyof ThemeConfig>(key: K, value: ThemeConfig[K]) {
    onChange({ ...theme, [key]: value });
  }

  function switchBackgroundMode(mode: ThemeConfig["backgroundMode"]) {
    if (mode === theme.backgroundMode) return;
    if (mode === "solid") {
      const nextColor = HEX_REGEX.test(theme.backgroundValue)
        ? theme.backgroundValue
        : theme.surfaceColor;
      onChange({ ...theme, backgroundMode: "solid", backgroundValue: nextColor });
      return;
    }
    if (mode === "gradient") {
      const nextGrad = GRADIENT_REGEX.test(theme.backgroundValue)
        ? theme.backgroundValue
        : buildGradient(THEME_DEFAULTS.defaultGradientAngle, theme.surfaceColor, theme.borderColor);
      onChange({ ...theme, backgroundMode: "gradient", backgroundValue: nextGrad });
      return;
    }
    if (mode === "split") {
      const nextColor = HEX_REGEX.test(theme.backgroundValue)
        ? theme.backgroundValue
        : theme.borderColor;
      onChange({
        ...theme,
        backgroundMode: "split",
        backgroundValue: nextColor,
        splitSecondaryColor: theme.splitSecondaryColor ?? theme.surfaceColor,
      });
      return;
    }
    if (mode === "animated") {
      const presetId = (
        theme.animatedPreset ??
        shaderPresets[0]?.id ??
        THEME_DEFAULTS.defaultAnimatedPresetId
      ) as ThemeConfig["animatedPreset"];
      onChange({
        ...theme,
        backgroundMode: "animated",
        backgroundValue: presetId ?? THEME_DEFAULTS.defaultAnimatedPresetId,
        animatedPreset: presetId,
      });
      return;
    }
    const nextUrl = theme.backgroundValue.startsWith("http") ? theme.backgroundValue : "";
    onChange({ ...theme, backgroundMode: "image", backgroundValue: nextUrl });
  }

  async function handleImageUpload(
    event: ChangeEvent<HTMLInputElement>,
    target: "background" | "banner"
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadImage) return;

    setUploadingTarget(target);
    setUploadError(null);
    try {
      const publicUrl = await onUploadImage(file);
      if (target === "background") {
        onChange({ ...theme, backgroundMode: "image", backgroundValue: publicUrl });
      } else {
        onChange({ ...theme, bannerImageUrl: publicUrl });
      }
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "Image upload failed.");
    } finally {
      setUploadingTarget(null);
    }
  }

  const imageBackgroundInvalid =
    theme.backgroundMode === "image" &&
    !theme.backgroundValue.startsWith("https://") &&
    !theme.backgroundValue.startsWith("http://");

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-[-0.02em]">
              Theme presets ({presets.length})
            </h2>
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Start from a curated visual palette and customize every token below.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isDirty ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onReset}
                disabled={isSaving}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Revert
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              onClick={onSave}
              disabled={!isDirty || isSaving || imageBackgroundInvalid}
            >
              <Save className="h-3.5 w-3.5" />
              {isSaving ? "Saving..." : "Save theme"}
            </Button>
          </div>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {presets.map((preset) => {
            const isActive =
              preset.theme.backgroundMode === theme.backgroundMode &&
              preset.theme.backgroundValue === theme.backgroundValue &&
              preset.theme.accentColor === theme.accentColor &&
              preset.theme.headerLayout === theme.headerLayout &&
              preset.theme.buttonStyle === theme.buttonStyle;

            const matchedShader =
              preset.theme.backgroundMode === "animated"
                ? shaderPresets.find(
                    (s) =>
                      s.id === (preset.theme.animatedPreset ?? preset.theme.backgroundValue)
                  )
                : null;

            const previewStyle =
              preset.theme.backgroundMode === "gradient"
                ? { backgroundImage: preset.theme.backgroundValue }
                : preset.theme.backgroundMode === "split"
                  ? {
                      backgroundImage: `linear-gradient(180deg, ${preset.theme.backgroundValue} 0%, ${preset.theme.backgroundValue} ${THEME_DEFAULTS.splitHorizonPct}%, ${preset.theme.splitSecondaryColor ?? preset.theme.surfaceColor} ${THEME_DEFAULTS.splitHorizonPct}%)`,
                    }
                  : matchedShader
                    ? {
                        backgroundImage: `linear-gradient(135deg, ${matchedShader.stops[0]} 0%, ${matchedShader.stops[2]} 55%, ${matchedShader.stops[3]} 100%)`,
                      }
                    : { backgroundColor: preset.theme.backgroundValue };

            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChange({ ...preset.theme })}
                className={`group flex flex-col gap-3 rounded-[var(--radius-lg)] border p-3.5 text-left transition-all cursor-pointer ${
                  isActive
                    ? "border-[var(--color-ink)] ring-1 ring-[var(--color-ink)] bg-[var(--color-canvas)]"
                    : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:border-[var(--color-border-strong)] hover:shadow-[var(--shadow-card)]"
                }`}
              >
                <div
                  className="relative flex h-16 w-full flex-col items-center justify-center gap-1.5 overflow-hidden rounded-[var(--radius-md)] border"
                  style={{
                    ...previewStyle,
                    borderColor: preset.theme.borderColor,
                  }}
                >
                  {preset.theme.headerLayout === "banner" ||
                  preset.theme.headerLayout === "headshot" ? (
                    <span
                      className="absolute inset-x-0 top-0 h-4"
                      style={{ backgroundColor: preset.theme.bannerColor }}
                    />
                  ) : null}
                  <span
                    className="h-2.5 w-20 rounded-full"
                    style={{
                      backgroundColor: preset.theme.surfaceColor,
                      border: `1px solid ${preset.theme.borderColor}`,
                    }}
                  />
                  <span
                    className="h-2 w-12 rounded-full"
                    style={{ backgroundColor: preset.theme.accentColor }}
                  />
                </div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">{preset.name}</p>
                    <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                      {preset.description}
                    </p>
                  </div>
                  {isActive ? (
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-ink)] text-white">
                      <Check className="h-3 w-3" />
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="space-y-6 p-6">
        <div>
          <h3 className="text-base font-bold tracking-[-0.02em]">Header &amp; background</h3>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            Changes update the live preview immediately. Click Save theme to publish.
          </p>
        </div>

        <div className="space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            Header layout
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                { id: "classic", label: "Classic" },
                { id: "banner", label: "Cover banner" },
                { id: "business", label: "Business card" },
                { id: "headshot", label: "Hero headshot" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateField("headerLayout", opt.id)}
                className={`rounded-[var(--radius-md)] border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  theme.headerLayout === opt.id
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {theme.headerLayout === "banner" || theme.headerLayout === "headshot" ? (
            <div className="mt-3 grid gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 sm:grid-cols-2">
              <label className="flex items-center justify-between gap-3 text-xs font-medium">
                <span>Hero / banner color</span>
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono text-[11px] text-[var(--color-ink-secondary)]">
                    {theme.bannerColor}
                  </span>
                  <input
                    type="color"
                    aria-label="Banner color"
                    value={theme.bannerColor}
                    onChange={(e) => updateField("bannerColor", e.target.value)}
                    className="h-8 w-10 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                  />
                </span>
              </label>

              {theme.headerLayout === "banner" ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium">Optional banner image URL</span>
                    {uploadConfig?.configured && onUploadImage ? (
                      <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[var(--color-brand)] hover:underline">
                        <ImagePlus className="h-3.5 w-3.5" />
                        <span>{uploadingTarget === "banner" ? "Uploading..." : "Upload"}</span>
                        <input
                          type="file"
                          className="sr-only"
                          accept={uploadConfig.allowedMimeTypes.join(",")}
                          disabled={uploadingTarget !== null}
                          onChange={(e) => handleImageUpload(e, "banner")}
                        />
                      </label>
                    ) : null}
                  </div>
                  <Input
                    type="url"
                    placeholder="https://..."
                    value={theme.bannerImageUrl ?? ""}
                    onChange={(e) =>
                      updateField(
                        "bannerImageUrl",
                        e.target.value.trim() ? e.target.value.trim() : undefined
                      )
                    }
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="space-y-2.5 border-t border-[var(--color-border)] pt-5">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            Background
          </p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {(
              [
                { id: "solid", label: "Solid" },
                { id: "gradient", label: "Gradient" },
                { id: "split", label: "Split" },
                { id: "animated", label: "Animated" },
                { id: "image", label: "Image" },
              ] as const
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => switchBackgroundMode(mode.id)}
                className={`rounded-[var(--radius-md)] border px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  theme.backgroundMode === mode.id
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {theme.backgroundMode === "solid" ? (
            <label className="mt-2 flex items-center justify-between rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs font-medium">
              <span>Canvas background color</span>
              <span className="inline-flex items-center gap-2">
                <span className="font-mono text-[11px] text-[var(--color-ink-secondary)]">
                  {theme.backgroundValue}
                </span>
                <input
                  type="color"
                  aria-label="Canvas background color"
                  value={
                    HEX_REGEX.test(theme.backgroundValue)
                      ? theme.backgroundValue
                      : theme.surfaceColor
                  }
                  onChange={(e) => updateField("backgroundValue", e.target.value)}
                  className="h-8 w-10 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                />
              </span>
            </label>
          ) : null}

          {theme.backgroundMode === "split" ? (
            <div className="mt-2 grid gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 sm:grid-cols-2">
              <label className="flex items-center justify-between gap-2 text-xs font-medium">
                <span>Top horizon color</span>
                <input
                  type="color"
                  aria-label="Split top color"
                  value={
                    HEX_REGEX.test(theme.backgroundValue)
                      ? theme.backgroundValue
                      : theme.surfaceColor
                  }
                  onChange={(e) => updateField("backgroundValue", e.target.value)}
                  className="h-8 w-10 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                />
              </label>
              <label className="flex items-center justify-between gap-2 text-xs font-medium">
                <span>Lower canvas color</span>
                <input
                  type="color"
                  aria-label="Split lower color"
                  value={theme.splitSecondaryColor ?? theme.surfaceColor}
                  onChange={(e) => updateField("splitSecondaryColor", e.target.value)}
                  className="h-8 w-10 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                />
              </label>
            </div>
          ) : null}

          {theme.backgroundMode === "animated" ? (
            <div className="mt-2 grid gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 sm:grid-cols-3">
              {shaderPresets.map((shader) => {
                const selected =
                  (theme.animatedPreset ?? theme.backgroundValue) === shader.id;
                return (
                  <button
                    key={shader.id}
                    type="button"
                    onClick={() =>
                      onChange({
                        ...theme,
                        backgroundMode: "animated",
                        backgroundValue: shader.id,
                        animatedPreset: shader.id as ThemeConfig["animatedPreset"],
                      })
                    }
                    className={`rounded-[var(--radius-md)] border p-2.5 text-left transition-all cursor-pointer ${
                      selected
                        ? "border-[var(--color-ink)] bg-[var(--color-canvas)] ring-1 ring-[var(--color-ink)]"
                        : "border-[var(--color-border)] bg-[var(--color-canvas)]"
                    }`}
                  >
                    <div
                      className="mb-2 h-8 w-full rounded"
                      style={{
                        backgroundImage: `linear-gradient(135deg, ${shader.stops[0]}, ${shader.stops[2]}, ${shader.stops[3]})`,
                      }}
                    />
                    <p className="text-xs font-semibold">{shader.label}</p>
                    <p className="text-[11px] text-[var(--color-ink-secondary)]">
                      {shader.description}
                    </p>
                  </button>
                );
              })}
            </div>
          ) : null}

          {theme.backgroundMode === "gradient" ? (
            <div className="mt-2 grid gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 sm:grid-cols-3">
              <label className="flex items-center justify-between gap-2 text-xs font-medium">
                <span>Start</span>
                <input
                  type="color"
                  aria-label="Gradient start color"
                  value={parsedGradient.start}
                  onChange={(e) =>
                    updateField(
                      "backgroundValue",
                      buildGradient(parsedGradient.angle, e.target.value, parsedGradient.end)
                    )
                  }
                  className="h-8 w-10 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                />
              </label>
              <label className="flex items-center justify-between gap-2 text-xs font-medium">
                <span>End</span>
                <input
                  type="color"
                  aria-label="Gradient end color"
                  value={parsedGradient.end}
                  onChange={(e) =>
                    updateField(
                      "backgroundValue",
                      buildGradient(parsedGradient.angle, parsedGradient.start, e.target.value)
                    )
                  }
                  className="h-8 w-10 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium">
                <span>Angle ({parsedGradient.angle}&deg;)</span>
                <input
                  type="range"
                  min={0}
                  max={360}
                  step={5}
                  value={parsedGradient.angle}
                  onChange={(e) =>
                    updateField(
                      "backgroundValue",
                      buildGradient(
                        Number(e.target.value),
                        parsedGradient.start,
                        parsedGradient.end
                      )
                    )
                  }
                />
              </label>
            </div>
          ) : null}

          {theme.backgroundMode === "image" ? (
            <div className="mt-2 space-y-2.5 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">Background image URL</span>
                {uploadConfig?.configured && onUploadImage ? (
                  <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[var(--color-brand)] hover:underline">
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>{uploadingTarget === "background" ? "Uploading..." : "Upload"}</span>
                    <input
                      type="file"
                      className="sr-only"
                      accept={uploadConfig.allowedMimeTypes.join(",")}
                      disabled={uploadingTarget !== null}
                      onChange={(e) => handleImageUpload(e, "background")}
                    />
                  </label>
                ) : null}
              </div>
              <Input
                type="url"
                placeholder="https://..."
                value={theme.backgroundValue}
                onChange={(e) => updateField("backgroundValue", e.target.value)}
              />
              <label className="flex flex-col gap-1 text-xs font-medium">
                <span>
                  Image scrim opacity (
                  {Math.round((theme.imageScrimOpacity ?? THEME_DEFAULTS.imageScrimOpacity) * 100)}
                  %)
                </span>
                <input
                  type="range"
                  min={0}
                  max={0.9}
                  step={0.05}
                  value={theme.imageScrimOpacity ?? THEME_DEFAULTS.imageScrimOpacity}
                  onChange={(e) => updateField("imageScrimOpacity", Number(e.target.value))}
                />
              </label>
              {imageBackgroundInvalid ? (
                <p className="text-xs text-[var(--color-danger)]">
                  Enter a valid https:// image URL before saving.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="grid gap-3 pt-2 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center justify-between rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium">
              <span>Wrap page in elevated sheet</span>
              <input
                type="checkbox"
                checked={Boolean(theme.enableSheet)}
                onChange={(e) => updateField("enableSheet", e.target.checked)}
                className="h-4 w-4 accent-[var(--color-brand)]"
              />
            </label>
            <label className="flex items-center justify-between rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium">
              <span>Desktop outer canvas</span>
              <span className="inline-flex items-center gap-2">
                {theme.desktopBackgroundColor ? (
                  <button
                    type="button"
                    onClick={() => updateField("desktopBackgroundColor", undefined)}
                    className="text-[11px] text-[var(--color-brand)] hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                ) : null}
                <input
                  type="color"
                  aria-label="Desktop background color"
                  value={theme.desktopBackgroundColor ?? theme.surfaceColor}
                  onChange={(e) => updateField("desktopBackgroundColor", e.target.value)}
                  className="h-7 w-9 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                />
              </span>
            </label>
          </div>
        </div>

        <div className="space-y-4 border-t border-[var(--color-border)] pt-5">
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              Button style
            </p>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
              {(
                [
                  { id: "shadow", label: "Shadow" },
                  { id: "outline", label: "Outline" },
                  { id: "flat", label: "Flat" },
                  { id: "convex", label: "Convex" },
                  { id: "concave", label: "Concave" },
                  { id: "frosted_glass", label: "Glass" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateField("buttonStyle", opt.id)}
                  className={`rounded-[var(--radius-md)] border px-2 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                    theme.buttonStyle === opt.id
                      ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                      : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                Corner radius
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: "md", label: "Crisp" },
                    { id: "lg", label: "Soft" },
                    { id: "pill", label: "Pill" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateField("buttonRadius", opt.id)}
                    className={`rounded-[var(--radius-md)] border px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      theme.buttonRadius === opt.id
                        ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                        : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                Hover / attention effect
              </p>
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { id: "none", label: "None" },
                    { id: "lift", label: "Lift" },
                    { id: "glow", label: "Glow" },
                    { id: "pulse", label: "Pulse" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateField("attentionEffect", opt.id)}
                    className={`rounded-[var(--radius-md)] border px-2 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      (theme.attentionEffect ?? "none") === opt.id
                        ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                        : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center justify-between rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium">
              <span>Solid offset shadow (neo-brutalist)</span>
              <input
                type="checkbox"
                checked={Boolean(theme.buttonHardShadow)}
                onChange={(e) => updateField("buttonHardShadow", e.target.checked)}
                className="h-4 w-4 accent-[var(--color-brand)]"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium">
              <span>Social row placement</span>
              <select
                aria-label="Social row placement"
                value={theme.socialIconsPosition ?? "inline"}
                onChange={(e) =>
                  updateField(
                    "socialIconsPosition",
                    e.target.value as ThemeConfig["socialIconsPosition"]
                  )
                }
                className="rounded border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2 py-1 text-xs"
              >
                <option value="inline">In block order</option>
                <option value="top">Pinned at top</option>
                <option value="bottom">Pinned at bottom</option>
              </select>
            </label>
          </div>
        </div>

        <div className="space-y-2 border-t border-[var(--color-border)] pt-5">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            Typography
          </p>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "jakarta", label: "Jakarta Sans" },
                { id: "editorial", label: "Editorial Serif" },
                { id: "mono", label: "Technical Mono" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateField("fontPair", opt.id)}
                className={`rounded-[var(--radius-md)] border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  theme.fontPair === opt.id
                    ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3 border-t border-[var(--color-border)] pt-5">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            Palette tokens
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {(
              [
                { key: "surfaceColor", label: "Card surface" },
                { key: "textColor", label: "Primary ink" },
                { key: "mutedTextColor", label: "Secondary ink" },
                { key: "accentColor", label: "Accent" },
                { key: "borderColor", label: "Border hairline" },
              ] as const
            ).map((token) => (
              <label
                key={token.key}
                className="flex items-center justify-between rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium"
              >
                <span>{token.label}</span>
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono text-[11px] text-[var(--color-ink-secondary)]">
                    {theme[token.key]}
                  </span>
                  <input
                    type="color"
                    aria-label={token.label}
                    value={theme[token.key]}
                    onChange={(e) => updateField(token.key, e.target.value)}
                    className="h-7 w-9 cursor-pointer rounded border border-[var(--color-border-strong)] bg-transparent p-0.5"
                  />
                </span>
              </label>
            ))}
          </div>
        </div>

        {uploadError ? (
          <p className="text-xs text-[var(--color-danger)]">{uploadError}</p>
        ) : null}

        {message ? (
          <p className="text-xs font-medium text-[var(--color-ink-secondary)]">{message}</p>
        ) : null}
      </Card>
    </div>
  );
}
