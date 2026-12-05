/* shared/decode.mjs
 * Minimal UTF-8 base64 decoder shared by /play, /studio, and server routes
 * without pulling SVG sanitization or encoding into the public player chunk.
 */
const HAS_BUF = typeof Buffer !== "undefined" && typeof Buffer.from === "function";
const TEXT_DEC = HAS_BUF ? null : new TextDecoder();
const SVG_B64_RE = /^data:image\/svg\+xml;base64,/i;

export function fromBase64Utf8(b64) {
  const s = String(b64 ?? "");
  if (HAS_BUF) return Buffer.from(s, "base64").toString("utf8");
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return TEXT_DEC.decode(bytes);
}

export function decodeStored(kind, content) {
  const raw = String(content ?? "");
  if (!raw) return "";
  try {
    if (kind === "sprite" && SVG_B64_RE.test(raw)) return fromBase64Utf8(raw.replace(SVG_B64_RE, ""));
    if (raw.startsWith("b64:")) return fromBase64Utf8(raw.slice(4));
  } catch {}
  return raw;
}
