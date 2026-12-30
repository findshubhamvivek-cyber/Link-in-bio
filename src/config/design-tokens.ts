/**
 * Canonical Airbnb-inspired design tokens (warm terracotta accent).
 * Single source of truth shared across Zod theme defaults, plain-HTML public renderer,
 * and transactional HTML emails (mirrors CSS custom properties in src/app/globals.css).
 */
export const DESIGN_TOKENS = {
  canvas: "#FFFFFF",
  surface: "#F7F7F7",
  surfaceHover: "#F2F2F2",
  ink: "#222222",
  inkSecondary: "#6A6A6A",
  inkTertiary: "#717171",
  border: "#EBEBEB",
  borderStrong: "#DDDDDD",
  borderHover: "#CCCCCC",
  brand: "#E05A47",
  brandHover: "#C94A38",
  brandActive: "#B43E2D",
  brandTint: "#FDF2F0",
  fontSans:
    "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  fontEditorial: "Georgia, 'Times New Roman', serif",
  fontMono: "ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

export const THEME_DEFAULTS = {
  imageScrimOpacity: 0.35,
  imageScrimBottomDeltaPct: 12,
  imageScrimMaxPct: 92,
  splitHorizonPct: 38,
  defaultGradientAngle: 160,
  defaultAnimatedPresetId: "mesh_gradient",
} as const;
