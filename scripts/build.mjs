import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const backendUrl = process.env.AMPLIFY_BACKEND_URL || "";
const backendKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";

let backendOrigin = "";
if (backendUrl) {
  try {
    backendOrigin = new URL(backendUrl).origin;
  } catch (_) {}
}

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });

async function hashRename(file) {
  const buf = await readFile(`dist/${file}`);
  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 8);
  const dot = file.lastIndexOf(".");
  const hashed = `${file.slice(0, dot)}.${hash}${file.slice(dot)}`;
  await rename(`dist/${file}`, `dist/${hashed}`);
  return hashed;
}

// 1. Minify the standalone iframe game runtime into an in-memory string.
const runtimeOut = await build({
  entryPoints: ["src/runtime.js"],
  bundle: true,
  minify: true,
  format: "iife",
  globalName: "__R",
  target: "es2022",
  write: false,
});
const runtimeJs = runtimeOut.outputFiles[0].text;

// 2. Build lazy chunks and stylesheets in parallel.
await Promise.all([
  build({
    entryPoints: ["src/backend.js"],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    outfile: "dist/backend.js",
    define: {
      __BACKEND_URL__: JSON.stringify(backendUrl),
      __BACKEND_KEY__: JSON.stringify(backendKey),
    },
  }),
  build({
    entryPoints: ["src/builder.js"],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    outfile: "dist/builder.js",
    define: {
      __GAME_RUNTIME__: JSON.stringify(runtimeJs),
    },
  }),
  build({
    entryPoints: ["public/styles.css"],
    minify: true,
    outfile: "dist/styles.css",
  }),
  build({
    entryPoints: ["public/studio.css"],
    minify: true,
    outfile: "dist/studio.css",
  }),
]);

const [backendFile, builderFile, stylesFile, studioFile] = await Promise.all([
  hashRename("backend.js"),
  hashRename("builder.js"),
  hashRename("styles.css"),
  hashRename("studio.css"),
]);

// 3. Build main platform shell and rewrite hashed lazy imports.
await build({
  entryPoints: ["src/platform.js"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  external: ["/backend.js", "/builder.js"],
  outfile: "dist/platform.js",
});

let platformJs = await readFile("dist/platform.js", "utf8");
platformJs = platformJs
  .replace(/(['"])\/backend\.js\1/g, `$1/${backendFile}$1`)
  .replace(/(['"])\/builder\.js\1/g, `$1/${builderFile}$1`)
  .replace(/(['"])\/studio\.css\1/g, `$1/${studioFile}$1`);
await writeFile("dist/platform.js", platformJs, "utf8");
const platformFile = await hashRename("platform.js");

// 4. Emit lean index.html with resource hints and whitespace-safe minification.
const preconnectTag = backendOrigin
  ? `<link rel="preconnect" href="${backendOrigin}" crossorigin />`
  : "";
const preloadTag = `<link rel="modulepreload" href="/${platformFile}" />`;

const html = await readFile("public/index.html", "utf8");
const min = html
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/>\s*\r?\n\s*</g, "><")
  .replace(/\r?\n\s*/g, " ")
  .replace(/\s{2,}/g, " ")
  .replace("</head>", `${preconnectTag}${preloadTag}</head>`)
  .replace("/styles.css", `/${stylesFile}`)
  .replace("/platform.js", `/${platformFile}`)
  .trim();
await writeFile("dist/index.html", min, "utf8");
