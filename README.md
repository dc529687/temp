# temp

Minimal, browser-first 2D and 3D game engine and platform on AWS Amplify Gen 3. Build games directly in Studio with an interactive Unity-style Scene Viewport, or connect your own AI subscription (Claude Code, Antigravity, Codex, Grok Build) over MCP.

## Structure

- `public/` — Minimal HTML shell (`index.html`, inlined critical `styles.css`, lazy `player.css`, `profile.css`, `studio.css`)
- `src/` — Lean client shell (`platform.js`, `ui.js`) + lazy chunks (`auth.js`, `profile.js`, `player.js`, `builder.js`, `viewport.js`, `engine.js`, `runtime.js`, `audio.js`, `backend.js`)
- `shared/` — UTF-8 base64 codec, SVG sanitizer, and `svg_spec` compiler (`codec.mjs`)
- `server/` — Node.js `/api` routes (`index.mjs`, `mcp.mjs` Streamable HTTP MCP server, `auth.mjs` revocable PATs, `workspace.mjs`, `rate-limit.mjs`)
- `scripts/` — Content-hashed static & iframe runtime bundler (`build.mjs`)
- `migrations/` — PostgreSQL schema, RLS policies, and RPC migrations

## Deploy

Configured via `amplify.jsonc` for AWS Amplify Gen 3 (`aws amplifygen3 deploy`).
