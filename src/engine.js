/* src/engine.js
 * Shared sandboxed game iframe builder, cached runtime & optional Unity viewport loaders,
 * Three.js preconnect, graceful WebGL disposal, and save store.
 */
export { decodeStored } from "../shared/decode.mjs";

const RUNTIME_URL = typeof __RUNTIME_URL__ === "string" && __RUNTIME_URL__ ? __RUNTIME_URL__ : "/runtime.js";
const VIEWPORT_URL = typeof __VIEWPORT_URL__ === "string" && __VIEWPORT_URL__ ? __VIEWPORT_URL__ : "/viewport.js";
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";

const IFRAME_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net/npm/three@0.170.0/build/; " +
  "style-src 'unsafe-inline'; " +
  "img-src data: blob:; " +
  "media-src data: blob:; " +
  "connect-src 'none';";

const textCache = (globalThis.__sc ||= new Map());
function fetchCachedScript(url) {
  if (!textCache.has(url)) {
    textCache.set(
      url,
      fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`Failed to load ${url} (${res.status})`);
          return res.text();
        })
        .then((txt) => txt.replace(/<\/script/gi, "<\\/script"))
        .catch((err) => {
          textCache.delete(url);
          throw err;
        })
    );
  }
  return textCache.get(url);
}

export const loadRuntimeJs = () => fetchCachedScript(RUNTIME_URL);
export const loadViewportJs = () => fetchCachedScript(VIEWPORT_URL);

let threePreconnected = false;
export function preconnectThree() {
  if (threePreconnected) return;
  threePreconnected = true;
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = "https://cdn.jsdelivr.net";
  link.crossOrigin = "";
  document.head.appendChild(link);
}

const saveKey = (slug, scope = "play") => `temp_${scope}_save_${slug}`;

export function loadGameSave(slug, scope = "play") {
  if (!slug) return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(saveKey(slug, scope)) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function persistGameSave(slug, key, value, scope = "play") {
  if (!slug || !key) return;
  try {
    const cur = loadGameSave(slug, scope);
    cur[key] = value;
    localStorage.setItem(saveKey(slug, scope), JSON.stringify(cur));
  } catch (_) {}
}

export async function buildGameHtml({
  project,
  scenes,
  assets,
  previewSceneName = "",
  paused = false,
  muted = false,
  saved = {},
  bestScore = null,
  editor = false,
  view = "game",
}) {
  const is3d = project?.dimension === "3d";
  if (is3d) preconnectThree();
  const [runtimeJs, viewportJs] = await Promise.all([
    loadRuntimeJs(),
    editor ? loadViewportJs() : Promise.resolve(""),
  ]);

  const parsedBest = bestScore !== null && bestScore !== undefined && Number.isFinite(Number(bestScore)) ? Number(bestScore) : null;
  const payload = JSON.stringify({
    dimension: is3d ? "3d" : "2d",
    editor: Boolean(editor),
    view: editor && view === "scene" ? "scene" : "game",
    previewSceneName: String(previewSceneName || ""),
    paused: Boolean(paused),
    muted: Boolean(muted),
    saved: saved && typeof saved === "object" ? saved : {},
    bestScore: parsedBest,
    scenes: (scenes || []).map((s) => ({ name: s.name, is_entry: Boolean(s.is_entry), code: String(s.code ?? "") })),
    assets: (assets || []).map((a) => ({ name: a.name, kind: a.kind, content: String(a.content ?? "") })),
  }).replace(/<\//g, "<\\/");

  const threeHint = is3d ? `<link rel="modulepreload" href="${THREE_URL}" crossorigin/>` : "";
  const vpTag = viewportJs ? `<script>${viewportJs}</script>` : "";
  const bootCall = is3d
    ? `import("${THREE_URL}").then((T)=>__R.default(T)).catch(()=>__R.default(null));`
    : "__R.default(null);";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/><meta http-equiv="Content-Security-Policy" content="${IFRAME_CSP}"/>${threeHint}<style>*{box-sizing:border-box}html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;touch-action:none;background:#080a0e;color:#e8ecf4;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;user-select:none;-webkit-user-select:none}#stage{display:block;width:100%;height:100%;outline:none;touch-action:none}#hud{position:fixed;z-index:10;top:12px;left:14px;right:14px;display:flex;justify-content:space-between;pointer-events:none;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;text-shadow:0 1px 6px rgba(0,0,0,.9)}#err-overlay{position:fixed;inset:0;z-index:20;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(8,10,14,.86);backdrop-filter:blur(6px)}#err-overlay.is-open{display:flex}.err-card{max-width:440px;width:100%;padding:18px 20px;border-radius:12px;background:#14171d;border:1px solid rgba(239,68,68,.45);box-shadow:0 18px 44px rgba(0,0,0,.6)}.err-head{font-size:14px;font-weight:600;color:#fca5a5;margin:0 0 8px}.err-body{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.5;color:#e8ecf4;white-space:pre-wrap;word-break:break-word;margin:0 0 14px}#err-retry{height:32px;padding:0 14px;border:1px solid #e8ecf4;border-radius:8px;background:#e8ecf4;color:#0b0d11;font:inherit;font-size:12px;font-weight:600;cursor:pointer}</style></head><body><canvas id="stage" tabindex="0"></canvas><div id="hud"><span id="hud-l"></span><span id="hud-r"></span></div><div id="err-overlay" role="alert"><div class="err-card"><h3 id="err-title" class="err-head"></h3><pre id="err-msg" class="err-body"></pre><button id="err-retry" type="button">Retry</button></div></div><script id="__game_data" type="application/json">${payload}</script>${vpTag}<script>${runtimeJs}</script><script type="module">${bootCall}</script></body></html>`;
}

export function createGameIframe(html, title) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const frame = document.createElement("iframe");
  frame.className = "game-frame";
  frame.setAttribute("sandbox", "allow-scripts allow-pointer-lock");
  frame.title = title;
  let revoked = false;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
  };
  frame.addEventListener("load", revoke, { once: true });
  frame.__revokeBlob = revoke;
  frame.src = url;
  return frame;
}

export function destroyGameIframe(frame) {
  if (!frame) return;
  try { frame.contentWindow?.postMessage({ __studioHost: true, type: "dispose" }, "*"); } catch (_) {}
  frame.__revokeBlob?.();
  frame.style.display = "none";
  setTimeout(() => { if (frame.isConnected) frame.remove(); }, 60);
}
