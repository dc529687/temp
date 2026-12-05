import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { brotliCompressSync, constants as zlibConst, gzipSync } from "node:zlib";
import { build, transform } from "esbuild";
import { LEGAL_APP_NAME, LEGAL_DOCS, LEGAL_EFFECTIVE_DATE, LEGAL_SITE_URL, LEGAL_VERSION } from "../shared/legal.mjs";

const backendUrl = process.env.AMPLIFY_BACKEND_URL || "";
const backendKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";
let backendOrigin = "";
if (backendUrl) { try { backendOrigin = new URL(backendUrl).origin; } catch (_) {} }

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });

const gzLen = (buf) => gzipSync(buf, { level: 9 }).length;
const brLen = (buf) => brotliCompressSync(buf, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: 11 } }).length;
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
const [stylesRes, lazyCssRes] = await Promise.all([
  build({ entryPoints: ["public/styles.css"], minify: true, write: false }),
  build({ entryPoints: ["public/lazy.css"], minify: true, write: false }),
  build({ ...base, entryPoints: ["src/runtime.js"], format: "iife", globalName: "__R", outfile: "dist/runtime.js" }),
  build({ ...base, entryPoints: ["src/viewport.js"], format: "iife", globalName: "__VP", outfile: "dist/viewport.js" }),
  build({ entryPoints: ["public/player.css"], minify: true, outfile: "dist/player.css" }),
  build({ entryPoints: ["public/profile.css"], minify: true, outfile: "dist/profile.css" }),
  build({ entryPoints: ["public/studio.css"], minify: true, outfile: "dist/studio.css" }),
]);
const [runtimeAsset, viewportAsset, playerCss, profileCss, studioCss] = await Promise.all(
  ["runtime.js", "viewport.js", "player.css", "profile.css", "studio.css"].map(hashRename)
);
const coreCss = stylesRes.outputFiles[0].text.trim();
const lazyCss = lazyCssRes.outputFiles[0].text.trim();

const sharedDefines = {
  __BACKEND_URL__: JSON.stringify(backendUrl),
  __BACKEND_KEY__: JSON.stringify(backendKey),
  __LEGAL_VERSION__: JSON.stringify(LEGAL_VERSION),
  __LAZY_CSS__: JSON.stringify(lazyCss),
  __PROFILE_CSS_PATH__: JSON.stringify(`/${profileCss.file}`),
  __PLAYER_CSS_PATH__: JSON.stringify(`/${playerCss.file}`),
  __STUDIO_CSS_PATH__: JSON.stringify(`/${studioCss.file}`),
  __RUNTIME_URL__: JSON.stringify(`/${runtimeAsset.file}`),
  __VIEWPORT_URL__: JSON.stringify(`/${viewportAsset.file}`),
};

// Discover src/ui.js exports so lazy chunks share the inlined initial UI primitives with zero duplication
const uiSrc = await readFile("src/ui.js", "utf8");
const uiExports = [...uiSrc.matchAll(/export\s+(?:const|let|var|function)\s+([A-Za-z0-9_$]+)/g)].map((m) => m[1]);
if (!uiExports.length) throw new Error("Failed to discover exports from src/ui.js");

// 2. Pass 1: Code-split lazy route ESM bundles (auth, profile, player, builder, backend)
const LAZY_ENTRIES = ["src/auth.js", "src/profile.js", "src/player.js", "src/builder.js", "src/backend.js"];
const virtualUiPlugin = {
  name: "virtual-ui",
  setup(b) {
    b.onResolve({ filter: /(?:^|\/)ui\.js$/ }, (args) => {
      if (args.importer.replace(/\\/g, "/").includes("/src/")) {
        return { path: "virtual:ui", namespace: "virtual-ui" };
      }
    });
    b.onLoad({ filter: /.*/, namespace: "virtual-ui" }, () => ({
      contents: `const U=globalThis.__UI;export const {${uiExports.join(",")}}=U;`,
      loader: "js",
    }));
  },
};

const lazyRes = await build({
  ...base,
  entryPoints: LAZY_ENTRIES,
  format: "esm",
  splitting: true,
  outdir: "dist",
  entryNames: "[name].[hash]",
  chunkNames: "chunk.[hash]",
  metafile: true,
  define: sharedDefines,
  plugins: [virtualUiPlugin],
});

const jsAssets = [];
const entryMap = {};
const staticImportsOf = new Map();
for (const [outPath, info] of Object.entries(lazyRes.metafile.outputs)) {
  const file = outPath.replace(/^dist\//, "");
  const buf = await readFile(outPath);
  jsAssets.push({ file, raw: buf.length, gz: gzLen(buf) });
  if (info.entryPoint) entryMap[info.entryPoint] = file;
  staticImportsOf.set(
    file,
    (info.imports || []).filter((i) => i.kind === "import-statement").map((i) => i.path.replace(/^dist\//, ""))
  );
}

function collectPreloads(entryFiles) {
  const seen = new Set();
  const stack = [...entryFiles];
  while (stack.length) {
    const f = stack.pop();
    if (!f || seen.has(f)) continue;
    seen.add(f);
    for (const dep of staticImportsOf.get(f) || []) stack.push(dep);
  }
  return Array.from(seen, (f) => `/${f}`);
}

// 3. Pass 2: Initial shell bundle (platform.js + ui.js) inlined directly into dist/index.html (zero JS RTT!)
const LAZY_BY_SPEC = {
  "./auth.js": `/${entryMap["src/auth.js"]}`,
  "./profile.js": `/${entryMap["src/profile.js"]}`,
  "./player.js": `/${entryMap["src/player.js"]}`,
  "./builder.js": `/${entryMap["src/builder.js"]}`,
  "./backend.js": `/${entryMap["src/backend.js"]}`,
};

const inlineBootPlugin = {
  name: "inline-boot",
  setup(b) {
    b.onResolve({ filter: /^\.\/(auth|profile|player|builder|backend)\.js$/ }, (args) => {
      const target = LAZY_BY_SPEC[args.path];
      if (target && args.importer.replace(/\\/g, "/").endsWith("/src/platform.js")) {
        return { path: target, external: true };
      }
    });
    b.onLoad({ filter: /\/src\/ui\.js$/ }, () => ({
      contents: `${uiSrc}\nglobalThis.__UI={${uiExports.join(",")}};\n`,
      loader: "js",
    }));
  },
};

const bootRes = await build({
  ...base,
  entryPoints: ["src/platform.js"],
  format: "esm",
  splitting: false,
  write: false,
  define: sharedDefines,
  plugins: [inlineBootPlugin],
});
const bootJs = bootRes.outputFiles[0].text.trim().replace(/<\/script/gi, "<\\/script");

// 4. Route-aware <head> parallel preloader (collapses deep-link waterfalls from 4-5 RTTs to 2 RTTs)
const bootManifest = {
  rt: `/${runtimeAsset.file}`,
  vp: `/${viewportAsset.file}`,
  play: { c: `/${playerCss.file}`, j: collectPreloads([entryMap["src/player.js"]]) },
  prof: { c: `/${profileCss.file}`, j: collectPreloads([entryMap["src/profile.js"]]) },
  st: { c: `/${studioCss.file}`, j: collectPreloads([entryMap["src/builder.js"], entryMap["src/backend.js"]]) },
};

const headPreloadRaw = `
try {
  if (localStorage.getItem("has_session") === "1") document.documentElement.classList.add("has-session");
  const p = location.pathname.replace(/\\/+$/, "") || "/";
  const q = (new URLSearchParams(location.search).get("q") || "").trim();
  const h = document.head;
  const M = ${JSON.stringify(bootManifest)};
  const add = (rel, href, as) => {
    const l = document.createElement("link");
    l.rel = rel;
    l.href = href;
    if (as) l.as = as;
    h.appendChild(l);
  };
  const warm = (u) => {
    const c = (window.__sc = window.__sc || new Map());
    if (!c.has(u)) {
      c.set(
        u,
        fetch(u)
          .then((r) => { if (!r.ok) throw 0; return r.text(); })
          .then((t) => t.replace(/<\\/script/gi, "<\\\\/script"))
          .catch((e) => { c.delete(u); throw e; })
      );
    }
  };
  const boot = (cfg) => {
    if (cfg.c) add("preload", cfg.c, "style");
    for (let i = 0; i < cfg.j.length; i++) add("modulepreload", cfg.j[i]);
  };
  const preJson = (k, url) => {
    window.__pre = { k, p: fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null) };
  };
  if (p === "/" && !sessionStorage.getItem("temp_pending_path")) {
    preJson("cat:" + q, "/api/catalog" + (q ? "?q=" + encodeURIComponent(q) : ""));
  } else if (/^\\/play\\/[^/]+$/.test(p)) {
    const s = p.slice(6);
    preJson("play:" + decodeURIComponent(s).toLowerCase(), "/api/play/" + s);
    boot(M.play);
    warm(M.rt);
  } else if (/^\\/profile\\/[^/]+$/.test(p)) {
    const u = p.slice(9);
    preJson("prof:" + decodeURIComponent(u).toLowerCase(), "/api/profile/" + u);
    boot(M.prof);
  } else if ((p === "/studio" || /^\\/studio\\/[^/]+$/.test(p)) && !matchMedia("(max-width:767px)").matches) {
    boot(M.st);
    if (p.length > 7) { warm(M.rt); warm(M.vp); }
  }
} catch (_) {}
`;
const headPreloadJs = (await transform(headPreloadRaw, { minify: true, target: "es2022" })).code.trim().replace(/<\/script/gi, "<\\/script");

// 5. Emit single-RTT dist/index.html (inlined critical CSS + inlined initial JS boot + route preloader)
const preconnectTag = backendOrigin ? `<link rel="preconnect" href="${backendOrigin}" crossorigin/>` : "";
const html = await readFile("public/index.html", "utf8");
const hasBootPre = /<script id="boot-pre">[\s\S]*?<\/script>/.test(html);
const hasStylesLink = html.includes('<link rel="stylesheet" href="/styles.css" />');
const hasPlatformTag = html.includes('<script type="module" src="/platform.js"></script>');
if (!hasBootPre || !hasStylesLink || !hasPlatformTag) {
  throw new Error("public/index.html is missing expected build injection markers.");
}

const outHtml = html
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/>\s*\r?\n\s*</g, "><")
  .replace(/<script id="boot-pre">[\s\S]*?<\/script>/, `<script>${headPreloadJs}</script>`)
  .replace('<link rel="stylesheet" href="/styles.css" />', `<style>${coreCss}</style>${preconnectTag}`)
  .replace('<script type="module" src="/platform.js"></script>', `<script type="module">${bootJs}</script>`)
  .trim();
await writeFile("dist/index.html", outHtml, "utf8");

// 6. Emit standalone zero-JS crawlable /terms and /privacy pages (OAuth verification + direct links)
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
const htmlBr = brLen(htmlBuf);

const row = (name, a, tag = "") => `  ${name.padEnd(22)} ${kb(a.raw).padStart(7)} (${kb(a.gz).padStart(6)} gz)${tag ? ` [${tag}]` : ""}`;
console.log(
  [
    "Built dist/:",
    `  ${"index.html (+css+js)".padEnd(22)} ${kb(htmlBuf.length).padStart(7)} (${kb(htmlGz).padStart(6)} gz / ${kb(htmlBr).padStart(6)} br) [single-RTT initial boot]`,
    ...jsAssets.sort((a, b) => a.file.localeCompare(b.file)).map((a) => row(a.file, a, "lazy")),
    row(profileCss.file, profileCss, "lazy /profile"),
    row(playerCss.file, playerCss, "lazy /play"),
    row(runtimeAsset.file, runtimeAsset, "lazy runtime"),
    row(studioCss.file, studioCss, "lazy /studio"),
    row(viewportAsset.file, viewportAsset, "lazy /studio viewport"),
    `  ${"terms.html".padEnd(22)} ${kb(termsBuf.length).padStart(7)} (${kb(gzLen(termsBuf)).padStart(6)} gz) [static /terms]`,
    `  ${"privacy.html".padEnd(22)} ${kb(privacyBuf.length).padStart(7)} (${kb(gzLen(privacyBuf)).padStart(6)} gz) [static /privacy]`,
    `  Initial homepage total (1 HTTP request, HTML+CSS+JS): ${kb(htmlGz)} gz / ${kb(htmlBr)} br (budget: 14.0 KB IW10)`,
  ].join("\n")
);
if (htmlGz > 14_336) console.warn(`Warning: initial index.html (${kb(htmlGz)} gz) exceeds 14 KB IW10 target.`);
