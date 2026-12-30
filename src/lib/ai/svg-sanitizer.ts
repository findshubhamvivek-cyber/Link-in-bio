const DEFAULT_MAX_SVG_BYTES = 16384;

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

const CANONICAL_ALLOWED_TAGS: Record<string, string> = {
  svg: "svg",
  g: "g",
  path: "path",
  rect: "rect",
  circle: "circle",
  ellipse: "ellipse",
  line: "line",
  polyline: "polyline",
  polygon: "polygon",
  text: "text",
  tspan: "tspan",
  defs: "defs",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  stop: "stop",
  title: "title",
};

const VISIBLE_DRAWING_TAGS = new Set([
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
]);

const CANONICAL_ALLOWED_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  width: "width",
  height: "height",
  xmlns: "xmlns",
  fill: "fill",
  stroke: "stroke",
  "stroke-width": "stroke-width",
  "stroke-linecap": "stroke-linecap",
  "stroke-linejoin": "stroke-linejoin",
  "stroke-dasharray": "stroke-dasharray",
  opacity: "opacity",
  "fill-opacity": "fill-opacity",
  "stroke-opacity": "stroke-opacity",
  d: "d",
  x: "x",
  y: "y",
  x1: "x1",
  y1: "y1",
  x2: "x2",
  y2: "y2",
  cx: "cx",
  cy: "cy",
  r: "r",
  rx: "rx",
  ry: "ry",
  points: "points",
  transform: "transform",
  "font-family": "font-family",
  "font-size": "font-size",
  "font-weight": "font-weight",
  "letter-spacing": "letter-spacing",
  "text-anchor": "text-anchor",
  "dominant-baseline": "dominant-baseline",
  offset: "offset",
  "stop-color": "stop-color",
  "stop-opacity": "stop-opacity",
  id: "id",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  role: "role",
  "aria-label": "aria-label",
};

const FORBIDDEN_PATTERN =
  /<!DOCTYPE|<!ENTITY|<\?xml|<!\[CDATA\[|<script\b|<style\b|<foreignObject\b|<iframe\b|<object\b|<embed\b|<image\b|<use\b|<a\b|<animate|<set\b|<feImage\b|<audio\b|<video\b|javascript:|vbscript:|data:|expression\s*\(|@import|\bon[a-z]+\s*=/i;

const SAFE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const SAFE_NUMBER_OR_PERCENT_RE = /^-?\d+(?:\.\d+)?(?:%|px|em|rem)?$/;
const SAFE_VIEWBOX_RE = /^\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*$/;
const SAFE_COLOR_RE =
  /^(?:none|currentColor|transparent|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/;
const SAFE_LOCAL_URL_RE = /^url\(\s*#([a-zA-Z][a-zA-Z0-9_-]{0,39})\s*\)$/;
const SAFE_PATH_D_RE = /^[mMlLhHvVcCsSqQtTaAzZ0-9.,+\-\s]+$/;
const SAFE_POINTS_RE = /^[0-9.,+\-\s]+$/;
const SAFE_DASHARRAY_RE = /^(?:none|[0-9.,\s]+)$/;
const SAFE_FONT_FAMILY_RE = /^[a-zA-Z0-9\s,\-_]{1,120}$/;
const SAFE_FONT_WEIGHT_RE = /^(?:normal|bold|[1-9]00)$/;
const SAFE_TEXT_ANCHOR_RE = /^(?:start|middle|end)$/;
const SAFE_BASELINE_RE = /^(?:auto|middle|central|hanging|alphabetic|ideographic|mathematical)$/;
const SAFE_LINECAP_RE = /^(?:butt|round|square)$/;
const SAFE_LINEJOIN_RE = /^(?:miter|round|bevel)$/;
const SAFE_GRADIENT_UNITS_RE = /^(?:userSpaceOnUse|objectBoundingBox)$/;
const SAFE_TRANSFORM_RE =
  /^(?:\s*(?:translate|scale|rotate|skewX|skewY|matrix)\(\s*-?\d+(?:\.\d+)?(?:\s*[,\s]\s*-?\d+(?:\.\d+)?){0,5}\s*\)\s*)+$/;

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function decodeBasicEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseAttributes(rawAttrChunk: string): Array<[string, string]> | null {
  const attrs: Array<[string, string]> = [];
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  let lastIndex = 0;

  while ((match = attrRe.exec(rawAttrChunk)) !== null) {
    const gap = rawAttrChunk.slice(lastIndex, match.index).trim();
    if (gap.length > 0) {
      return null;
    }
    attrs.push([match[1], decodeBasicEntities(match[2] ?? match[3] ?? "")]);
    lastIndex = attrRe.lastIndex;
  }

  if (rawAttrChunk.slice(lastIndex).trim().length > 0) {
    return null;
  }
  return attrs;
}

function sanitizeAttributeValue(
  canonicalTag: string,
  canonicalAttr: string,
  rawValue: string,
  declaredGradientIds: Set<string>
): string | null {
  const val = rawValue.trim();
  if (!val) return null;

  switch (canonicalAttr) {
    case "xmlns":
      return val === "http://www.w3.org/2000/svg" ? val : null;
    case "viewBox": {
      const m = SAFE_VIEWBOX_RE.exec(val);
      if (!m) return null;
      const w = Number(m[3]);
      const h = Number(m[4]);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 || w > 2000 || h > 800) {
        return null;
      }
      return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
    }
    case "fill":
    case "stroke":
    case "stop-color": {
      if (SAFE_COLOR_RE.test(val)) return val;
      if (canonicalAttr !== "stop-color") {
        const ref = SAFE_LOCAL_URL_RE.exec(val);
        if (ref && declaredGradientIds.has(ref[1])) {
          return `url(#${ref[1]})`;
        }
      }
      return null;
    }
    case "id":
      if (
        (canonicalTag === "linearGradient" || canonicalTag === "radialGradient") &&
        SAFE_ID_RE.test(val)
      ) {
        return val;
      }
      return null;
    case "d":
      return SAFE_PATH_D_RE.test(val) ? val : null;
    case "points":
      return SAFE_POINTS_RE.test(val) ? val : null;
    case "transform":
    case "gradientTransform":
      return SAFE_TRANSFORM_RE.test(val) ? val : null;
    case "stroke-dasharray":
      return SAFE_DASHARRAY_RE.test(val) ? val : null;
    case "stroke-linecap":
      return SAFE_LINECAP_RE.test(val) ? val : null;
    case "stroke-linejoin":
      return SAFE_LINEJOIN_RE.test(val) ? val : null;
    case "font-family":
      return SAFE_FONT_FAMILY_RE.test(val) ? val : null;
    case "font-weight":
      return SAFE_FONT_WEIGHT_RE.test(val) ? val : null;
    case "text-anchor":
      return SAFE_TEXT_ANCHOR_RE.test(val) ? val : null;
    case "dominant-baseline":
      return SAFE_BASELINE_RE.test(val) ? val : null;
    case "gradientUnits":
      return SAFE_GRADIENT_UNITS_RE.test(val) ? val : null;
    case "role":
      return val === "img" ? "img" : null;
    case "aria-label":
      return val.slice(0, 100);
    case "width":
    case "height":
    case "x":
    case "y":
    case "x1":
    case "y1":
    case "x2":
    case "y2":
    case "cx":
    case "cy":
    case "r":
    case "rx":
    case "ry":
    case "stroke-width":
    case "opacity":
    case "fill-opacity":
    case "stroke-opacity":
    case "font-size":
    case "letter-spacing":
    case "offset":
    case "stop-opacity":
      return SAFE_NUMBER_OR_PERCENT_RE.test(val) ? val : null;
    default:
      return null;
  }
}

export type SanitizeSvgResult =
  | { ok: true; svg: string }
  | { ok: false; reason: string };

/**
 * Strict allowlist SVG sanitizer for AI-generated wordmarks.
 * Rejects scripts, foreignObject, styles, external URLs, data URIs, event handlers,
 * XXE/DOCTYPE, animation elements, and unbalanced markup, then re-serializes a canonical safe SVG.
 */
export function sanitizeWordmarkSvg(
  rawInput: string,
  options: { maxBytes?: number; fallbackLabel?: string } = {}
): SanitizeSvgResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SVG_BYTES;
  const trimmed = rawInput.trim();
  const fenced = /```(?:svg|xml)?\s*([\s\S]*?)```/i.exec(trimmed);
  const unwrapped = (fenced?.[1] ?? trimmed).trim();

  if (utf8ByteLength(unwrapped) > maxBytes) {
    return {
      ok: false,
      reason: `SVG wordmark exceeds the ${Math.round(maxBytes / 1024)} KB size limit.`,
    };
  }

  if (FORBIDDEN_PATTERN.test(unwrapped)) {
    return {
      ok: false,
      reason: "SVG contains disallowed elements, event handlers, or active URI schemes.",
    };
  }

  const startIdx = unwrapped.search(/<svg\b/i);
  const endMatch = /<\/svg\s*>/gi;
  let lastEndIdx = -1;
  let endExec: RegExpExecArray | null;
  while ((endExec = endMatch.exec(unwrapped)) !== null) {
    lastEndIdx = endExec.index + endExec[0].length;
  }

  if (startIdx === -1 || lastEndIdx === -1 || lastEndIdx <= startIdx) {
    return { ok: false, reason: "Input does not contain a valid <svg>...</svg> element." };
  }

  const svgSource = unwrapped.slice(startIdx, lastEndIdx).replace(/<!--[\s\S]*?-->/g, "");

  // First pass: discover valid gradient IDs declared inside the SVG
  const declaredGradientIds = new Set<string>();
  const gradientOpenRe = /<(linearGradient|radialGradient)\b([^>]*)>/gi;
  let gradMatch: RegExpExecArray | null;
  while ((gradMatch = gradientOpenRe.exec(svgSource)) !== null) {
    const attrs = parseAttributes(gradMatch[2].replace(/\/$/, ""));
    if (!attrs) continue;
    for (const [k, v] of attrs) {
      if (k.toLowerCase() === "id" && SAFE_ID_RE.test(v.trim())) {
        declaredGradientIds.add(v.trim());
      }
    }
  }

  // Second pass: strict token-by-token allowlist re-serialization
  const tokenRe = /<\/?[^>]+>|[^<]+/g;
  const tokens = svgSource.match(tokenRe);
  if (!tokens || tokens.length === 0) {
    return { ok: false, reason: "SVG could not be parsed." };
  }

  const stack: string[] = [];
  const out: string[] = [];
  let rootSeen = false;
  let rootClosed = false;
  let hasVisibleShape = false;
  let elementCount = 0;

  for (const token of tokens) {
    if (token.startsWith("<")) {
      if (rootClosed) {
        return { ok: false, reason: "Unexpected markup after closing </svg> tag." };
      }

      const closeMatch = /^<\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>$/.exec(token);
      if (closeMatch) {
        const canonical = CANONICAL_ALLOWED_TAGS[closeMatch[1].toLowerCase()];
        if (!canonical || stack.length === 0 || stack[stack.length - 1] !== canonical) {
          return { ok: false, reason: `Unbalanced or disallowed closing tag </${closeMatch[1]}>.` };
        }
        stack.pop();
        out.push(`</${canonical}>`);
        if (canonical === "svg" && stack.length === 0) {
          rootClosed = true;
        }
        continue;
      }

      const openMatch = /^<\s*([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*?)(\/?)>$/.exec(token);
      if (!openMatch) {
        return { ok: false, reason: "Malformed XML tag inside SVG." };
      }

      const rawTag = openMatch[1];
      const rawAttrs = openMatch[2];
      const selfClosing = openMatch[3] === "/";
      const canonical = CANONICAL_ALLOWED_TAGS[rawTag.toLowerCase()];
      if (!canonical) {
        return { ok: false, reason: `Disallowed SVG tag <${rawTag}>.` };
      }

      elementCount += 1;
      if (elementCount > 150) {
        return { ok: false, reason: "SVG exceeds maximum complexity (150 elements)." };
      }

      if (!rootSeen) {
        if (canonical !== "svg" || selfClosing) {
          return { ok: false, reason: "Root element must be a non-empty <svg> tag." };
        }
        rootSeen = true;
      } else if (canonical === "svg") {
        return { ok: false, reason: "Nested <svg> elements are not allowed." };
      }

      const parsedAttrs = parseAttributes(rawAttrs);
      if (!parsedAttrs) {
        return { ok: false, reason: `Malformed attributes on <${canonical}>.` };
      }

      const safeAttrs = new Map<string, string>();
      for (const [attrName, attrVal] of parsedAttrs) {
        const lowerAttr = attrName.toLowerCase();
        if (
          lowerAttr.startsWith("on") ||
          lowerAttr === "href" ||
          lowerAttr === "xlink:href" ||
          lowerAttr === "style"
        ) {
          return { ok: false, reason: `Disallowed attribute "${attrName}" on <${canonical}>.` };
        }
        if (/url\s*\(/i.test(attrVal)) {
          const ref = SAFE_LOCAL_URL_RE.exec(attrVal.trim());
          if (!ref || !declaredGradientIds.has(ref[1])) {
            return {
              ok: false,
              reason: `External or undeclared url(...) reference is disallowed on "${attrName}".`,
            };
          }
        }
        const canonicalAttr = CANONICAL_ALLOWED_ATTRS[lowerAttr];
        if (!canonicalAttr) {
          continue;
        }
        const cleanVal = sanitizeAttributeValue(
          canonical,
          canonicalAttr,
          attrVal,
          declaredGradientIds
        );
        if (cleanVal !== null) {
          safeAttrs.set(canonicalAttr, cleanVal);
        }
      }

      if (canonical === "svg") {
        safeAttrs.set("xmlns", "http://www.w3.org/2000/svg");
        if (!safeAttrs.has("viewBox")) {
          safeAttrs.set("viewBox", "0 0 320 72");
        }
        safeAttrs.delete("width");
        safeAttrs.delete("height");
        safeAttrs.set("role", "img");
        if (!safeAttrs.has("aria-label") && options.fallbackLabel) {
          safeAttrs.set("aria-label", options.fallbackLabel.trim().slice(0, 100));
        }
      }

      if (VISIBLE_DRAWING_TAGS.has(canonical)) {
        hasVisibleShape = true;
      }

      const attrStr = Array.from(safeAttrs.entries())
        .map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`)
        .join("");

      if (selfClosing) {
        out.push(`<${canonical}${attrStr}/>`);
      } else {
        stack.push(canonical);
        out.push(`<${canonical}${attrStr}>`);
      }
    } else {
      const parent = stack[stack.length - 1];
      if (parent === "text" || parent === "tspan" || parent === "title") {
        const cleanText = escapeXmlText(decodeBasicEntities(token));
        out.push(cleanText);
      } else if (token.trim().length > 0) {
        return { ok: false, reason: `Unexpected text content inside <${parent ?? "root"}>.` };
      }
    }
  }

  if (!rootSeen || !rootClosed || stack.length > 0) {
    return { ok: false, reason: "SVG markup has unclosed elements." };
  }

  if (!hasVisibleShape) {
    return { ok: false, reason: "SVG does not contain any visible shapes or typography." };
  }

  const finalSvg = out.join("");
  if (utf8ByteLength(finalSvg) > maxBytes) {
    return {
      ok: false,
      reason: `Sanitized SVG exceeds the ${Math.round(maxBytes / 1024)} KB size limit.`,
    };
  }

  return { ok: true, svg: finalSvg };
}
