/* shared/codec.mjs
 * Universal UTF-8 base64 codec, hardened SVG sanitizer, and WAF-safe svg_spec compiler.
 */
import { decodeStored, fromBase64Utf8 } from "./decode.mjs";
export { decodeStored, fromBase64Utf8 };

export const MAX_CONTENT_LEN = 60_000;
export const MAX_STORED_BYTES = 85_000;
export const SVG_B64_PREFIX = "data:image/svg+xml;base64,";

const HAS_BUF = typeof Buffer !== "undefined" && typeof Buffer.from === "function";
const TEXT_ENC = HAS_BUF ? null : new TextEncoder();
const RASTER_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const SVG_B64_RE = /^data:image\/svg\+xml;base64,/i;
const SVG_RAW_RE = /^data:image\/svg\+xml(?:;charset=[^,]+)?,/i;
const BAD_TAGS = "script|foreignObject|iframe|object|embed|handler|animate|set|animateTransform|animateMotion|audio|video|image";
const PAIRED_RE = new RegExp(`<(${BAD_TAGS})\\b[\\s\\S]*?<\\/\\1\\s*>`, "gi");
const STRAY_RE = new RegExp(`<\\/?(${BAD_TAGS})\\b[^>]*>`, "gi");

export function utf8ByteLength(str) {
  const s = String(str ?? "");
  return HAS_BUF ? Buffer.byteLength(s, "utf8") : TEXT_ENC.encode(s).length;
}

export function toBase64Utf8(str) {
  const s = String(str ?? "");
  if (HAS_BUF) return Buffer.from(s, "utf8").toString("base64");
  const bytes = TEXT_ENC.encode(s);
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return btoa(parts.join(""));
}

export function sanitizeSvg(raw) {
  let s = String(raw || "").trim();
  if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s)) return "";

  for (let i = 0; i < 8; i++) {
    const next = s.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, "").replace(PAIRED_RE, "");
    if (next === s) break;
    s = next;
  }
  for (let i = 0; i < 8; i++) {
    const next = s.replace(STRAY_RE, "");
    if (next === s) break;
    s = next;
  }

  s = s
    .replace(/<style\b[\s\S]*?<\/style>/gi, (m) =>
      m.replace(/@import[^;]*;?/gi, "").replace(/expression\s*\(/gi, "").replace(/url\s*\(\s*['"]?\s*(?!#)[^)]*\)/gi, "none")
    )
    .replace(/[\s/]on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, " ")
    .replace(/[\s/](?:xlink:)?href\s*=\s*(?:"\s*(?!#)[^"]*"|'\s*(?!#)[^']*'|(?![#'"])[^\s>]+)/gi, " ")
    .replace(/\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi, (_, _q, d, sq) => {
      const val = (d ?? sq ?? "").replace(/url\s*\(\s*['"]?\s*(?!#)[^)]*\)/gi, "none").replace(/expression\s*\(/gi, "");
      return `style="${val.replace(/"/g, "'")}"`;
    });

  const decoded = s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16) || 0))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(parseInt(d, 10) || 0));
  if (/(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i.test(decoded)) return "";

  const out = s.trim();
  return /^<svg[\s>]/i.test(out) && /<\/svg>$/i.test(out) ? out : "";
}

function extractSvg(raw) {
  const t = String(raw || "").trim();
  if (!t) return "";
  try {
    if (SVG_B64_RE.test(t)) return fromBase64Utf8(t.replace(SVG_B64_RE, ""));
    if (SVG_RAW_RE.test(t)) return decodeURIComponent(t.replace(SVG_RAW_RE, ""));
  } catch { return ""; }
  return /^<svg[\s>]/i.test(t) ? t : "";
}

const SPEC_TAGS = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "g", "defs", "linearGradient", "radialGradient", "stop", "text"]);
const SPEC_ATTRS = new Set([
  "id", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "d", "points",
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "opacity", "transform", "offset", "stop-color", "stop-opacity", "gradientUnits",
  "fx", "fy", "font-size", "font-weight", "font-family", "text-anchor", "dominant-baseline", "letter-spacing",
]);
const escXml = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function renderNode(node, depth = 0) {
  if (depth > 8 || !node || typeof node !== "object" || Array.isArray(node)) return "";
  const tag = String(node.tag || "").trim();
  if (!SPEC_TAGS.has(tag)) return "";
  const attrs = [];
  for (const [k, v] of Object.entries(node)) {
    if (k === "tag" || k === "children" || k === "text") continue;
    let key = SPEC_ATTRS.has(k) ? k : "";
    if (!key) {
      const kebab = k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      if (SPEC_ATTRS.has(kebab)) key = kebab;
    }
    const s = String(v ?? "").trim();
    if (!key || !s || s.length > 4000 || /(?:javascript|vbscript|data)\s*:/i.test(s) || /url\s*\(\s*['"]?\s*(?!#)/i.test(s)) continue;
    if (key === "id" && !/^[A-Za-z_][A-Za-z0-9_-]{0,48}$/.test(s)) continue;
    attrs.push(`${key}="${escXml(v)}"`);
  }
  const attrStr = attrs.length ? " " + attrs.join(" ") : "";
  const children = Array.isArray(node.children) ? node.children.slice(0, 120).map((c) => renderNode(c, depth + 1)).filter(Boolean).join("") : "";
  if (tag === "text") return `<text${attrStr}>${escXml(String(node.text ?? "").slice(0, 200))}${children}</text>`;
  return children ? `<${tag}${attrStr}>${children}</${tag}>` : `<${tag}${attrStr}/>`;
}

export function compileSvgSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return "";
  const vb = typeof spec.viewBox === "string" && /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/.test(spec.viewBox.trim()) ? spec.viewBox.trim() : "0 0 64 64";
  const elems = Array.isArray(spec.elements) ? spec.elements : Array.isArray(spec.children) ? spec.children : [];
  const body = elems.slice(0, 200).map((n) => renderNode(n, 0)).filter(Boolean).join("");
  if (!body) return "";
  const bg = typeof spec.background === "string" && /^[#A-Za-z0-9(),.\s%-]{1,40}$/.test(spec.background) ? `<rect width="100%" height="100%" fill="${escXml(spec.background)}"/>` : "";
  return sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${bg}${body}</svg>`);
}

export function encodeStored(kind, content) {
  const raw = String(content ?? "");
  if (!raw) return "";
  if (kind === "sprite") {
    const t = raw.trim();
    if (RASTER_RE.test(t)) return t;
    const clean = sanitizeSvg(extractSvg(t));
    return clean ? SVG_B64_PREFIX + toBase64Utf8(clean) : "";
  }
  return "b64:" + toBase64Utf8(raw);
}

export function toSpriteUrl(raw) {
  const t = String(raw || "").trim();
  if (!t) return "";
  if (RASTER_RE.test(t)) return t;
  const clean = sanitizeSvg(extractSvg(t));
  return clean ? SVG_B64_PREFIX + toBase64Utf8(clean) : "";
}
