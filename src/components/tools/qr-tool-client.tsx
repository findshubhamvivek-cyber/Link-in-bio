"use client";

import { AlertTriangle, CheckCircle2, Download, RefreshCw } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import type { QrContrastEvaluation } from "@/lib/qr/generator";
import type { QrDesignConfig, QrStyleCatalog } from "@/lib/schemas/growth-tools";

interface QrToolClientProps {
  qrStyleCatalog: QrStyleCatalog;
  initialContent: string;
  initialSvg: string;
  initialContrast: QrContrastEvaluation;
  maxContentChars: number;
}

export function QrToolClient({
  qrStyleCatalog,
  initialContent,
  initialSvg,
  initialContrast,
  maxContentChars,
}: QrToolClientProps) {
  const [content, setContent] = useState(initialContent);
  const [fgColor, setFgColor] = useState(qrStyleCatalog.defaults.fgColor);
  const [useGradient, setUseGradient] = useState(false);
  const [fgGradientEnd, setFgGradientEnd] = useState(qrStyleCatalog.defaults.fgColor);
  const [bgColor, setBgColor] = useState(qrStyleCatalog.defaults.bgColor);
  const [moduleShape, setModuleShape] = useState<QrDesignConfig["moduleShape"]>(
    qrStyleCatalog.defaults.moduleShape
  );
  const [eyeFrameShape, setEyeFrameShape] = useState<QrDesignConfig["eyeFrameShape"]>(
    qrStyleCatalog.defaults.eyeFrameShape
  );
  const [eyePupilShape, setEyePupilShape] = useState<QrDesignConfig["eyePupilShape"]>(
    qrStyleCatalog.defaults.eyePupilShape
  );
  const [frameStyle, setFrameStyle] = useState<QrDesignConfig["frameStyle"]>(
    qrStyleCatalog.defaults.frameStyle
  );
  const [frameLabel, setFrameLabel] = useState(qrStyleCatalog.defaults.frameLabel);
  const [pngWidth, setPngWidth] = useState(qrStyleCatalog.pngExport.defaultWidth);

  const [svgMarkup, setSvgMarkup] = useState(initialSvg);
  const [contrast, setContrast] = useState<QrContrastEvaluation>(initialContrast);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildCurrentDesign = (): QrDesignConfig => ({
    v: 1,
    fgColor,
    fgGradientEnd: useGradient ? fgGradientEnd : null,
    bgColor,
    moduleShape,
    eyeFrameShape,
    eyePupilShape,
    frameStyle,
    frameLabel: frameLabel.trim() || qrStyleCatalog.defaults.frameLabel,
    logoUploadId: null,
  });

  const pngSizeOptions = Array.from(
    new Set([
      qrStyleCatalog.pngExport.minWidth,
      qrStyleCatalog.pngExport.defaultWidth,
      qrStyleCatalog.pngExport.maxWidth,
    ])
  ).sort((a, b) => a - b);

  async function refreshPreview(event?: FormEvent) {
    event?.preventDefault();
    setError(null);
    const trimmed = content.trim();
    if (!trimmed) {
      setError("Enter a URL or text to generate a QR code.");
      return;
    }

    setLoadingPreview(true);
    try {
      const response = await fetch("/api/tools/qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: trimmed,
          format: "svg",
          design: buildCurrentDesign(),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        svg?: string;
        contrast?: QrContrastEvaluation;
        error?: string;
      };
      if (!response.ok || !data.svg) {
        setError(data.error ?? "Could not generate QR code preview.");
        return;
      }
      setSvgMarkup(data.svg);
      if (data.contrast) setContrast(data.contrast);
    } catch {
      setError("Network error while generating QR preview. Please retry.");
    } finally {
      setLoadingPreview(false);
    }
  }

  function handleDownloadSvg() {
    const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "qr-code.svg";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadPng() {
    setError(null);
    const trimmed = content.trim();
    if (!trimmed) {
      setError("Enter a URL or text before downloading PNG.");
      return;
    }

    setDownloadingPng(true);
    try {
      const response = await fetch("/api/tools/qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: trimmed,
          format: "png",
          width: pngWidth,
          design: buildCurrentDesign(),
        }),
      });
      if (!response.ok) {
        const errBody = (await response.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error ?? "Could not render PNG export.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `qr-code-${pngWidth}px.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError("Network error while downloading PNG.");
    } finally {
      setDownloadingPng(false);
    }
  }

  const svgPreviewSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

  return (
    <div className="grid gap-8 lg:grid-cols-12">
      <Card className="p-6 sm:p-7 lg:col-span-7">
        <form onSubmit={refreshPreview} className="space-y-5">
          <div>
            <label
              htmlFor="qr-content-input"
              className="mb-1.5 block text-sm font-semibold text-[var(--color-ink)]"
            >
              Destination URL or text
            </label>
            <Input
              id="qr-content-input"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={maxContentChars}
              placeholder={initialContent}
              required
            />
            <p className="mt-1 text-xs text-[var(--color-ink-tertiary)]">
              Up to {maxContentChars} characters. Standard web links, social profiles, or plain text.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="qr-module-shape"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Module shape
              </label>
              <select
                id="qr-module-shape"
                value={moduleShape}
                onChange={(e) =>
                  setModuleShape(e.target.value as QrDesignConfig["moduleShape"])
                }
                className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
              >
                {qrStyleCatalog.moduleShapes.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="qr-frame-style"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Frame style
              </label>
              <select
                id="qr-frame-style"
                value={frameStyle}
                onChange={(e) =>
                  setFrameStyle(e.target.value as QrDesignConfig["frameStyle"])
                }
                className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
              >
                {qrStyleCatalog.frameStyles.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="qr-eye-frame"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Corner frame
              </label>
              <select
                id="qr-eye-frame"
                value={eyeFrameShape}
                onChange={(e) =>
                  setEyeFrameShape(e.target.value as QrDesignConfig["eyeFrameShape"])
                }
                className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
              >
                {qrStyleCatalog.eyeFrameShapes.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="qr-eye-pupil"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Corner dot
              </label>
              <select
                id="qr-eye-pupil"
                value={eyePupilShape}
                onChange={(e) =>
                  setEyePupilShape(e.target.value as QrDesignConfig["eyePupilShape"])
                }
                className="h-11 w-full rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm text-[var(--color-ink)]"
              >
                {qrStyleCatalog.eyePupilShapes.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {frameStyle !== "none" ? (
            <div>
              <label
                htmlFor="qr-frame-label"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Frame caption
              </label>
              <Input
                id="qr-frame-label"
                value={frameLabel}
                onChange={(e) => setFrameLabel(e.target.value)}
                maxLength={32}
                placeholder={qrStyleCatalog.defaults.frameLabel}
              />
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="qr-fg-color"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Foreground
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="qr-fg-color"
                  type="color"
                  value={fgColor}
                  onChange={(e) => setFgColor(e.target.value)}
                  className="h-10 w-12 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-transparent p-1"
                />
                <span className="font-mono text-xs text-[var(--color-ink-secondary)]">
                  {fgColor}
                </span>
              </div>
            </div>

            <div>
              <label
                htmlFor="qr-bg-color"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
              >
                Background
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="qr-bg-color"
                  type="color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value)}
                  className="h-10 w-12 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-transparent p-1"
                />
                <span className="font-mono text-xs text-[var(--color-ink-secondary)]">
                  {bgColor}
                </span>
              </div>
            </div>

            <div>
              <label className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]">
                <input
                  type="checkbox"
                  checked={useGradient}
                  onChange={(e) => setUseGradient(e.target.checked)}
                />
                Gradient end
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Gradient end color"
                  disabled={!useGradient}
                  value={fgGradientEnd}
                  onChange={(e) => setFgGradientEnd(e.target.value)}
                  className="h-10 w-12 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-transparent p-1 disabled:opacity-40"
                />
                <span className="font-mono text-xs text-[var(--color-ink-secondary)]">
                  {useGradient ? fgGradientEnd : "Off"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-4">
            <div className="flex items-center gap-2">
              <label
                htmlFor="qr-png-size"
                className="text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                PNG size
              </label>
              <select
                id="qr-png-size"
                value={pngWidth}
                onChange={(e) => setPngWidth(Number(e.target.value))}
                className="h-9 rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2.5 text-xs text-[var(--color-ink)]"
              >
                {pngSizeOptions.map((presetWidth) => (
                  <option key={presetWidth} value={presetWidth}>
                    {presetWidth} &times; {presetWidth} px
                  </option>
                ))}
              </select>
            </div>

            <Button type="submit" disabled={loadingPreview}>
              <RefreshCw className={`h-4 w-4 ${loadingPreview ? "animate-spin" : ""}`} />
              {loadingPreview ? "Updating..." : "Update QR preview"}
            </Button>
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-[var(--radius-md)] bg-[var(--color-danger-tint)] px-3.5 py-2.5 text-sm font-medium text-[var(--color-danger)]"
            >
              {error}
            </p>
          ) : null}
        </form>
      </Card>

      <Card className="flex flex-col items-center justify-between gap-6 p-6 sm:p-7 lg:col-span-5">
        <div className="flex w-full items-center justify-between">
          <span className="text-sm font-semibold text-[var(--color-ink)]">Live QR Preview</span>
          <PillBadge tone={contrast.scannable ? "success" : "warning"}>
            {contrast.scannable ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            Contrast {contrast.ratio.toFixed(1)}:1
          </PillBadge>
        </div>

        <div className="flex w-full items-center justify-center rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={svgPreviewSrc}
            alt="Generated QR code preview"
            className="h-60 w-60 max-w-full object-contain"
          />
        </div>

        {contrast.warning ? (
          <p className="w-full rounded-[var(--radius-md)] bg-[var(--color-warning-tint)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-warning)]">
            {contrast.warning}
          </p>
        ) : null}

        <div className="grid w-full grid-cols-2 gap-3">
          <Button type="button" variant="secondary" onClick={handleDownloadSvg}>
            <Download className="h-4 w-4" />
            Download SVG
          </Button>
          <Button type="button" onClick={handleDownloadPng} disabled={downloadingPng}>
            <Download className="h-4 w-4" />
            {downloadingPng ? "Exporting..." : "Download PNG"}
          </Button>
        </div>
      </Card>
    </div>
  );
}
