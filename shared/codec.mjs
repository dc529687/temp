/* shared/codec.mjs
 * Universal UTF-8 base64 codec + SVG sanitizer shared by browser and Node.js.
 * Always base64-encodes stored code/assets/messages so Amplify edge WAF rules
 * never block valid game code or sprites, with backward-compatible decoding.
 */

export const MAX_CONTENT_LEN = 60_000;

const HAS_BUFFER = typeof Buffer !== "undefined" && typeof Buffer.from === "function";

export function toBase64Utf8(str) {
  const s = String(str ?? "");
  if (HAS_BUFFER) return Buffer.from(s, "utf8").toString("base64");
  const bytes = new TextEncoder().encode(s);
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(parts.join(""));
}

export function fromBase64Utf8(b64) {
  const s = String(b64 ?? "");
  if (HAS_BUFFER) return Buffer.from(s, "base64").toString("utf8");
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const SVG_B64_PREFIX = "data:image/svg+xml;base64,";
const SVG_RAW_PREFIX = "data:image/svg+xml,";

export function sanitizeSvg(raw) {
  let s = String(raw || "").trim();
  if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s)) return "";
  s = s
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object\b[\s\S]*?<\/object>/gi, "")
    .replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*\/?>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, (m) =>
      m.replace(/@import[^;]*;?/gi, "").replace(/url\s*\(\s*['"]?\s*(?!#)[^)]*\)/gi, "none")
    )
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /\s(?:xlink:)?href\s*=\s*(?:"\s*(?!#)[^"]*"|'\s*(?!#)[^']*')/gi,
      ""
    )
    .replace(/\b(?:javascript|vbscript)\s*:/gi, "")
    .replace(/data\s*:\s*text\/html/gi, "");
  return /^<svg[\s>]/i.test(s.trim()) ? s.trim() : "";
}

export function encodeStored(kind, content) {
  const raw = String(content ?? "");
  if (!raw) return "";
  if (kind === "sprite") {
    const t = raw.trim();
    if (RASTER_DATA_URI_RE.test(t)) return t;
    let svgText = "";
    if (t.startsWith(SVG_B64_PREFIX)) {
      try {
        svgText = fromBase64Utf8(t.slice(SVG_B64_PREFIX.length));
      } catch {
        return "";
      }
    } else if (t.toLowerCase().startsWith(SVG_RAW_PREFIX)) {
      try {
        svgText = decodeURIComponent(t.slice(SVG_RAW_PREFIX.length));
      } catch {
        return "";
      }
    } else if (/^<svg[\s>]/i.test(t)) {
      svgText = t;
    }
    const clean = sanitizeSvg(svgText);
    return clean ? SVG_B64_PREFIX + toBase64Utf8(clean) : "";
  }
  return "b64:" + toBase64Utf8(raw);
}

export function decodeStored(kind, content) {
  const raw = String(content ?? "");
  if (!raw) return "";
  if (kind === "sprite" && raw.startsWith(SVG_B64_PREFIX)) {
    try {
      return fromBase64Utf8(raw.slice(SVG_B64_PREFIX.length));
    } catch {
      return raw;
    }
  }
  if (raw.startsWith("b64:")) {
    try {
      return fromBase64Utf8(raw.slice(4));
    } catch {
      return raw;
    }
  }
  return raw;
}

export function toSpriteUrl(raw) {
  const t = String(raw || "").trim();
  if (!t) return "";
  if (RASTER_DATA_URI_RE.test(t)) return t;
  if (t.startsWith(SVG_B64_PREFIX)) {
    try {
      const clean = sanitizeSvg(fromBase64Utf8(t.slice(SVG_B64_PREFIX.length)));
      return clean ? SVG_B64_PREFIX + toBase64Utf8(clean) : "";
    } catch {
      return "";
    }
  }
  if (/^<svg[\s>]/i.test(t)) {
    const clean = sanitizeSvg(t);
    return clean ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(clean) : "";
  }
  return "";
}
