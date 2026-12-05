import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { LEGAL_APP_NAME, LEGAL_DOCS, LEGAL_EFFECTIVE_DATE, LEGAL_SITE_URL, LEGAL_VERSION } from "../shared/legal.mjs";

const backendUrl = process.env.AMPLIFY_BACKEND_URL || "";
const backendKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";
let backendOrigin = "";
if (backendUrl) { try { backendOrigin = new URL(backendUrl).origin; } catch (_) {} }

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });

const gzLen = (buf) => gzipSync(buf, { level: 9 }).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const base = { bundle: true, minify: true, legalComments: "none", target: "es2022" };

async function hashRename(file) {
  const buf = await readFile(`dist/${file}`);
  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 8);
  const dot = file.lastIndexOf(".");
  const hashed = `${file.slice(0, dot)}.${hash}${file.slice(dot)}`;
  await rename(`dist/${file}`, `dist/${hashed}`);
  return { file: hashed, raw: buf.length, gz: gzLen(buf) };
}

// 1. Standalone cached iframe runtime, Studio-only Unity viewport plugin, and CSS bundles
const [stylesRes] = await Promise.all([
  build({ entryPoints: ["public/styles.css"], minify: true, write: false }),
  build({ ...base, entryPoints: ["src/runtime.js"], format: "iife", globalName: "__R", outfile: "dist/runtime.js" }),
  build({ ...base, entryPoints: ["src/viewport.js"], format: "iife", globalName: "__VP", outfile: "dist/viewport.js" }),
  build({ entryPoints: ["public/player.css"], minify: true, outfile: "dist/player.css" }),
  build({ entryPoints: ["public/profile.css"], minify: true, outfile: "dist/profile.css" }),
  build({ entryPoints: ["public/studio.css"], minify: true, outfile: "dist/studio.css" }),
]);
const [runtimeAsset, viewportAsset, playerCss, profileCss, studioCss] = await Promise.all(
  ["runtime.js", "viewport.js", "player.css", "profile.css", "studio.css"].map(hashRename)
);

// 2. Code-split ESM app bundle (deduplicates shared UI & engine chunks across lazy routes)
const appRes = await build({
  ...base,
  entryPoints: ["src/platform.js"],
  format: "esm",
  splitting: true,
  outdir: "dist",
  entryNames: "[name].[hash]",
  chunkNames: "[name].[hash]",
  metafile: true,
  define: {
    __BACKEND_URL__: JSON.stringify(backendUrl),
    __BACKEND_KEY__: JSON.stringify(backendKey),
    __LEGAL_VERSION__: JSON.stringify(LEGAL_VERSION),
    __PROFILE_CSS_PATH__: JSON.stringify(`/${profileCss.file}`),
    __PLAYER_CSS_PATH__: JSON.stringify(`/${playerCss.file}`),
    __STUDIO_CSS_PATH__: JSON.stringify(`/${studioCss.file}`),
    __RUNTIME_URL__: JSON.stringify(`/${runtimeAsset.file}`),
    __VIEWPORT_URL__: JSON.stringify(`/${viewportAsset.file}`),
  },
});

const jsAssets = [];
let platformOut = "";
for (const [outPath, info] of Object.entries(appRes.metafile.outputs)) {
  const file = outPath.replace(/^dist\//, "");
  const buf = await readFile(outPath);
  const entry = { file, raw: buf.length, gz: gzLen(buf), entryPoint: info.entryPoint || "", imports: info.imports || [] };
  jsAssets.push(entry);
  if (info.entryPoint === "src/platform.js") platformOut = outPath;
}
const platformAsset = jsAssets.find((a) => `dist/${a.file}` === platformOut);
const initialStaticFiles = [
  platformAsset.file,
  ...platformAsset.imports
    .filter((i) => i.kind === "import-statement")
    .map((i) => i.path.replace(/^dist\//, "")),
];
const initialStaticSet = new Set(initialStaticFiles);

// 3. Emit zero-render-blocking index.html (inlined critical CSS + parallel modulepreloads + preconnect)
const coreCss = stylesRes.outputFiles[0].text.trim();
const preconnectTag = backendOrigin ? `<link rel="preconnect" href="${backendOrigin}" crossorigin/>` : "";
const preloadTags = initialStaticFiles.map((f) => `<link rel="modulepreload" href="/${f}"/>`).join("");
const html = await readFile("public/index.html", "utf8");
const outHtml = html
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/>\s*\r?\n\s*</g, "><")
  .replace('<link rel="stylesheet" href="/styles.css" />', `<style>${coreCss}</style>`)
  .replace("</head>", `${preconnectTag}${preloadTags}</head>`)
  .replace('src="/platform.js"', `src="/${platformAsset.file}"`)
  .trim();
await writeFile("dist/index.html", outHtml, "utf8");

// 4. Emit standalone zero-JS crawlable /terms and /privacy pages (OAuth verification + direct links)
const escHtml = (s) =>
  String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const linkifyLegal = (s) =>
  escHtml(s).replaceAll(escHtml(LEGAL_SITE_URL), `<a href="${escHtml(LEGAL_SITE_URL)}">${escHtml(LEGAL_SITE_URL)}</a>`);

const LEGAL_PAGE_CSS =
  ":root{color-scheme:dark;--chrome:#14171d;--stage:#0b0d11;--elevated:#1b1f28;--line:#232834;--line-strong:#394154;--text:#eef2f8;--muted:#9aa5b8;--accent:#4f8cff}" +
  "*{box-sizing:border-box}html,body{margin:0;padding:0;min-height:100%;background:var(--stage);color:var(--text);font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased}" +
  "a{color:inherit;text-decoration:none}:is(a,button):focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
  ".bar{position:sticky;top:0;z-index:10;height:56px;padding:0 18px;background:rgba(20,23,29,.92);backdrop-filter:blur(12px);border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:12px}" +
  ".home{width:32px;height:32px;border-radius:8px;display:grid;place-items:center;color:var(--muted)}.home:hover{color:var(--text);background:var(--elevated)}" +
  ".tabs{display:inline-flex;padding:2px;border-radius:8px;background:var(--stage);border:1px solid var(--line)}" +
  ".tab{padding:5px 12px;border-radius:6px;font-size:12.5px;font-weight:500;color:var(--muted)}.tab:hover{color:var(--text)}.tab.on{background:var(--elevated);color:var(--text)}" +
  ".wrap{max-width:720px;margin:0 auto;padding:32px 20px 64px}h1{margin:0 0 6px;font-size:24px;font-weight:700;letter-spacing:-.02em}" +
  ".meta{margin:0 0 12px;font-size:12.5px;color:var(--muted)}.sum{margin:0 0 28px;color:var(--muted)}" +
  "section{margin:0 0 24px}h2{margin:0 0 8px;font-size:15.5px;font-weight:600;color:var(--text)}p{margin:0 0 10px;color:var(--muted)}p:last-child{margin-bottom:0}" +
  "ul{margin:6px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:8px;color:var(--muted)}main a{color:var(--text);text-decoration:underline;text-underline-offset:2px}main a:hover{color:#fff}" +
  ".ft{border-top:1px solid var(--line);padding:16px 20px;text-align:center;font-size:12px;color:var(--muted);display:flex;justify-content:center;gap:10px}.ft a:hover{color:var(--text);text-decoration:underline}";

function renderLegalHtml(doc) {
  const isTerms = doc.slug === "terms";
  const body = doc.sections
    .map((sec) => {
      const ps = (sec.paragraphs || []).map((p) => `<p>${linkifyLegal(p)}</p>`).join("");
      const ul = sec.bullets?.length ? `<ul>${sec.bullets.map((b) => `<li>${linkifyLegal(b)}</li>`).join("")}</ul>` : "";
      return `<section><h2>${escHtml(sec.heading)}</h2>${ps}${ul}</section>`;
    })
    .join("");
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>` +
    `<meta name="theme-color" content="#14171d"/><meta name="description" content="${escHtml(doc.summary)}"/>` +
    `<title>${escHtml(doc.title)} · ${escHtml(LEGAL_APP_NAME)}</title><style>${LEGAL_PAGE_CSS}</style></head><body>` +
    `<header class="bar"><a href="/" class="home" aria-label="Home"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 7.2L8 2.5L13.5 7.2V13C13.5 13.4 13.2 13.7 12.8 13.7H9.8V10.2C9.8 9.8 9.5 9.5 9.1 9.5H6.9C6.5 9.5 6.2 9.8 6.2 10.2V13.7H3.2C2.8 13.7 2.5 13.4 2.5 13V7.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg></a>` +
    `<nav class="tabs" aria-label="Legal"><a href="/terms" class="tab${isTerms ? " on" : ""}"${isTerms ? ' aria-current="page"' : ""}>Terms</a><a href="/privacy" class="tab${!isTerms ? " on" : ""}"${!isTerms ? ' aria-current="page"' : ""}>Privacy</a></nav>` +
    `<span style="width:32px" aria-hidden="true"></span></header>` +
    `<main class="wrap"><article><h1>${escHtml(doc.title)}</h1><p class="meta">Effective ${escHtml(LEGAL_EFFECTIVE_DATE)} · Version ${escHtml(LEGAL_VERSION)}</p><p class="sum">${escHtml(doc.summary)}</p>${body}</article></main>` +
    `<footer class="ft"><a href="/">Home</a><span aria-hidden="true">·</span><a href="/terms">Terms</a><span aria-hidden="true">·</span><a href="/privacy">Privacy</a></footer></body></html>`
  );
}

const termsHtml = renderLegalHtml(LEGAL_DOCS.terms);
const privacyHtml = renderLegalHtml(LEGAL_DOCS.privacy);
await Promise.all([
  writeFile("dist/terms.html", termsHtml, "utf8"),
  writeFile("dist/privacy.html", privacyHtml, "utf8"),
]);
const termsBuf = Buffer.from(termsHtml, "utf8");
const privacyBuf = Buffer.from(privacyHtml, "utf8");

const htmlBuf = Buffer.from(outHtml, "utf8");
const htmlGz = gzLen(htmlBuf);
const initialJsGz = jsAssets.filter((a) => initialStaticSet.has(a.file)).reduce((s, a) => s + a.gz, 0);
const firstLoadGz = htmlGz + initialJsGz;

const row = (name, a, tag = "") => `  ${name.padEnd(22)} ${kb(a.raw).padStart(7)} (${kb(a.gz).padStart(6)} gz)${tag ? ` [${tag}]` : ""}`;
console.log(
  [
    "Built dist/:",
    `  ${"index.html (+css)".padEnd(22)} ${kb(htmlBuf.length).padStart(7)} (${kb(htmlGz).padStart(6)} gz) [inlined critical CSS]`,
    ...jsAssets.sort((a, b) => a.file.localeCompare(b.file)).map((a) => row(a.file, a, initialStaticSet.has(a.file) ? "initial" : "lazy")),
    row(profileCss.file, profileCss, "lazy /profile"),
    row(playerCss.file, playerCss, "lazy /play"),
    row(runtimeAsset.file, runtimeAsset, "lazy runtime"),
    row(studioCss.file, studioCss, "lazy /studio"),
    row(viewportAsset.file, viewportAsset, "lazy /studio viewport"),
    `  ${"terms.html".padEnd(22)} ${kb(termsBuf.length).padStart(7)} (${kb(gzLen(termsBuf)).padStart(6)} gz) [static /terms]`,
    `  ${"privacy.html".padEnd(22)} ${kb(privacyBuf.length).padStart(7)} (${kb(gzLen(privacyBuf)).padStart(6)} gz) [static /privacy]`,
    `  Initial homepage total (HTML+CSS+JS): ${kb(firstLoadGz)} gz (budget: 15.0 KB)`,
  ].join("\n")
);
if (firstLoadGz > 15_360) console.warn(`Warning: initial homepage total (${kb(firstLoadGz)}) exceeds 15 KB target.`);
