import { readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const backendUrl = process.env.AMPLIFY_BACKEND_URL || "";
const backendKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";

await Promise.all([
  build({
    entryPoints: ["src/platform.js"],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    external: ["./backend.js", "./builder.js"],
    outfile: "public/platform.js",
  }),
  build({
    entryPoints: ["src/backend.js"],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    outfile: "public/backend.js",
    define: {
      __BACKEND_URL__: JSON.stringify(backendUrl),
      __BACKEND_KEY__: JSON.stringify(backendKey),
    },
  }),
  build({
    entryPoints: ["public/builder.js"],
    minify: true,
    format: "esm",
    allowOverwrite: true,
    target: "es2022",
    outfile: "public/builder.js",
  }),
  build({
    entryPoints: ["public/styles.css"],
    minify: true,
    allowOverwrite: true,
    outfile: "public/styles.css",
  }),
  build({
    entryPoints: ["public/studio.css"],
    minify: true,
    allowOverwrite: true,
    outfile: "public/studio.css",
  }),
  (async () => {
    const html = await readFile("public/index.html", "utf8");
    const min = html.replace(/<!--[\s\S]*?-->/g, "").replace(/\r?\n\s*/g, "").trim();
    await writeFile("public/index.html", min, "utf8");
  })(),
]);
