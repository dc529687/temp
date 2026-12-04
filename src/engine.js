/* src/engine.js
 * Lean game iframe HTML builder + Studio sound preview helper.
 * Bundled only into the lazy-loaded Studio module — 0 bytes on homepage/profile.
 */
import { playWebAudioSpec } from "./audio.js";
export { decodeStored, encodeStored, MAX_CONTENT_LEN, toBase64Utf8, toSpriteUrl } from "../shared/codec.mjs";

const RUNTIME_JS = (typeof __GAME_RUNTIME__ === "string" ? __GAME_RUNTIME__ : "").replace(
  /<\/script/gi,
  "<\\/script"
);

const IFRAME_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net/npm/three@0.170.0/build/; " +
  "style-src 'unsafe-inline'; " +
  "img-src data: blob:; " +
  "media-src data: blob:; " +
  "connect-src 'none';";

let previewAudioCtx = null;

export function playSynthPreview(content) {
  const raw = String(content || "").trim();
  if (!raw) return;
  if (raw.startsWith("data:audio/")) {
    new Audio(raw).play().catch(() => {});
    return;
  }
  let spec;
  try {
    spec = JSON.parse(raw);
  } catch {
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!previewAudioCtx) previewAudioCtx = new AC();
  if (previewAudioCtx.state === "suspended") previewAudioCtx.resume().catch(() => {});
  playWebAudioSpec(previewAudioCtx, spec);
}

export function buildGameHtml({ project, scenes, assets, mode = "play", previewSceneName = "" }) {
  const isEdit = mode === "edit";
  const is3d = project?.dimension === "3d";
  // Scenes & assets in Studio memory are already decoded — never double-decode here.
  const payload = JSON.stringify({
    dimension: is3d ? "3d" : "2d",
    mode: isEdit ? "edit" : "play",
    previewSceneName: String(previewSceneName || ""),
    scenes: (scenes || []).map((s) => ({
      name: s.name,
      is_entry: Boolean(s.is_entry),
      code: String(s.code ?? ""),
    })),
    assets: (assets || []).map((a) => ({
      name: a.name,
      kind: a.kind,
      content: String(a.content ?? ""),
    })),
  }).replace(/<\//g, "<\\/");

  const bootCall = is3d
    ? 'import * as T from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";__R.default(T);'
    : "__R.default(null);";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta http-equiv="Content-Security-Policy" content="${IFRAME_CSP}"/>
<style>*{box-sizing:border-box}html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#080a0e;color:#e8ecf4;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;user-select:none}#stage{display:block;width:100%;height:100%;outline:none}#hud{position:fixed;z-index:10;top:10px;left:12px;right:12px;display:flex;justify-content:space-between;pointer-events:none;font-size:13px;font-weight:600;text-shadow:0 1px 4px rgba(0,0,0,.85)}</style>
</head>
<body>
<canvas id="stage" tabindex="0"></canvas>
<div id="hud"><span id="hud-l"></span><span id="hud-r"></span></div>
<script id="__game_data" type="application/json">${payload}</script>
<script>${RUNTIME_JS}</script>
<script type="module">${bootCall}</script>
</body>
</html>`;
}
