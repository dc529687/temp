# temp

Ultra-lean, browser-first 2D and 3D AI game engine and social platform built on AWS Amplify Gen 3.

## Structure

- `public/` — HTML shell (`index.html`) and stylesheets (`styles.css`, lazy-loaded `studio.css`)
- `src/` — Client modules (`platform.js`, lazy-loaded `backend.js`, `builder.js`, `engine.js`)
- `server/` — Node.js `/api` routes (`index.mjs` username moderation & auth checks, `agent.mjs` streaming Amazon Bedrock Ergo agent)
- `scripts/` — Content-hashed static asset builder (`build.mjs`)
- `migrations/` — PostgreSQL schema & Row Level Security migrations

## Deploy

Configured via `amplify.jsonc` for AWS Amplify Gen 3 (`aws amplifygen3 deploy`).
