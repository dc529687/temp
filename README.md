# temp

> **Status: On Hold** — Development is paused while waiting for AWS to grant Amazon Bedrock model access on this AWS project.

Ultra-lean, browser-first 2D and 3D AI game engine and social platform built on AWS Amplify Gen 3.

## Structure

- `public/` — Lean HTML shell (`index.html`) and stylesheets (`styles.css`, lazy-loaded `studio.css`)
- `src/` — Client modules (`platform.js`, lazy-loaded `backend.js`, `builder.js`, `engine.js`, `runtime.js`, `audio.js`)
- `shared/` — Universal UTF-8 base64 codec and SVG sanitizer (`codec.mjs`)
- `server/` — Node.js `/api` routes (`index.mjs` username moderation & auth checks, `agent.mjs` streaming Amazon Bedrock agent, `rate-limit.mjs`)
- `scripts/` — Content-hashed asset & minified iframe runtime builder (`build.mjs`)
- `migrations/` — PostgreSQL schema, RLS policies, and RPC migrations

## Deploy

Configured via `amplify.jsonc` for AWS Amplify Gen 3 (`aws amplifygen3 deploy`).
