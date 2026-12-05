/* server/workspace.mjs
 * Engine contract, validation, WAF-safe encoding, and owner-scoped CRUD for /api/mcp and /api/v1/*.
 */
import { compileSvgSpec, decodeStored, encodeStored, MAX_CONTENT_LEN, MAX_STORED_BYTES, sanitizeSvg, SVG_B64_PREFIX, toBase64Utf8, utf8ByteLength } from "../shared/codec.mjs";

export const VALID_ASSET_KINDS = new Set(["sprite", "sound", "data", "script", "material"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THUMB_RE = /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=\s]+$/i;
const LIMITS = { batch: 25, projects: 50, scenes: 30, assets: 100 };

export const ENGINE_GUIDE_MD = `# Game Engine Contract

Build fast, tactile, family-friendly browser games in 2D (HTML5 Canvas) or 3D (Three.js r170).
Games run inside a sandboxed iframe with zero external network access.

## Scene Lifecycle
Plain strict-mode JS (NO import/export, NO top-level return). Define top-level functions:
\`\`\`js
function init(g, payload) {} // Build scene objects here so they appear in Studio's interactive Scene Viewport!
function update(g, dt) {}    // dt clamped <= 0.05s (paused in Scene Viewport while building)
function draw(g) {}          // 2D only (3D renders g.scene automatically)
function resize(g, w, h) {}  // optional
function cleanup(g) {}       // optional
\`\`\`

## Shared \`g\` API (2D & 3D)
- Viewport & timing: \`g.w\`, \`g.h\`, \`g.time\`, \`g.dt\`, \`g.sceneName\`, \`g.dimension\`, \`g.isEditing\`
- Persistent cross-scene state: \`g.state\` · Save/load: \`g.save(key, val)\`, \`g.load(key)\` · High score & leaderboard: \`g.bestScore\`, \`g.submitScore(score)\`
- Input: \`g.keys\`, \`g.pressed\`, \`g.released\`, \`g.mouse\` ({x,y,down,right,clicked,dx,dy,wheel}), \`g.touches\` ([{id,x,y}])
- Assets: \`g.sprite(name)\`, \`g.sfx(name, {vol,rate})\`, \`g.tone(spec)\`, \`g.data(name)\`, \`g.use(name)\`
- Flow: \`g.goto(sceneName, payload)\`, \`g.restart()\`, \`g.setHud(left, right)\`, \`g.log(...args)\`
- Math & Juice: \`g.clamp\`, \`g.lerp\`, \`g.rand\`, \`g.randInt\`, \`g.choose\`, \`g.dist\`, \`g.hit\`, \`g.hitCircle\`, \`g.shake(mag, dur)\`

## 2D Canvas API
- \`g.ctx\`, \`g.pixelArt(true)\`, \`g.clear(color)\`, \`g.rect\`, \`g.strokeRect\`, \`g.roundRect\`, \`g.circle\`, \`g.line\`
- \`g.text(str, x, y, {color, size, weight, font, align, baseline, maxWidth, stroke, strokeWidth})\`
- \`g.drawSprite(name, x, y, w, h, rotOrOpts)\`

## 3D Three.js API (r170)
- \`g.THREE\`, \`g.scene\`, \`g.camera\`, \`g.renderer\`, \`g.lights\` ({hemi, dir}), \`g.material(name)\`

## Asset Formats
- \`sprite\`: Prefer \`svg_spec\` JSON ({ viewBox: "0 0 64 64", elements: [{ tag: "circle", cx: 32, cy: 32, r: 20, fill: "#4f8cff" }] }).
- \`sound\`: WebAudio JSON (e.g. \`{"wave":"triangle","notes":[523,659,0,784],"dur":0.3,"vol":0.22}\` or \`{"noise":true,"filter":"lowpass","freq":700,"dur":0.25,"vol":0.25}\`).
- \`data\`: JSON config/levels. \`material\`: 3D material JSON. \`script\`: JS returning an object (\`return { ... };\`).

## Best Practices
1. Prefer \`batch_upsert\` to update scenes and assets in a single call.
2. Construct meshes/entities in \`init(g)\` and draw initial state in \`draw(g)\` so creators can orbit/pan around the level in Studio's Scene Viewport as you build.
3. Support both keyboard (WASD/Arrows/Space) and pointer/touch (\`g.mouse\` / \`g.touches\`).
4. Call \`g.submitScore(score)\` on every game over / level clear (the platform saves the user's highest score to their account and to the game's leaderboard when enabled).
5. Never use \`fetch()\`, external URLs, or \`localStorage\`. Use \`code_b64\`/\`content_b64\` if a call ever hits 403.
`;

export const buildSkillMd = (origin) => `---
name: game-studio-builder
description: Build and publish 2D and 3D browser games directly into a creator's studio via MCP or REST.
---

# MCP Endpoint
\`${String(origin || "").replace(/\/+$/, "")}/api/mcp\` (\`Authorization: Bearer <API_KEY>\`)

1. Call \`get_engine_guide\` once.
2. Call \`list_projects\` or \`create_project\`.
3. Call \`batch_upsert\` with scenes and \`svg_spec\` sprites / WebAudio sounds.
4. Call \`publish_project\` when ready.

${ENGINE_GUIDE_MD}`;

export const cleanName = (raw) => String(raw || "").trim().slice(0, 60);

const projectUrls = (origin, slug) => {
  const b = String(origin || "").replace(/\/+$/, "");
  return { studio_url: b ? `${b}/studio/${slug}` : `/studio/${slug}`, play_url: b ? `${b}/play/${slug}` : `/play/${slug}` };
};

const bumpProject = (db, userId, projectId, now = new Date().toISOString()) =>
  db.from("projects").update({ updated_at: now }).eq("id", projectId).eq("owner_id", userId);

function validateJs(code, label) {
  const raw = String(code ?? "");
  if (raw.length > MAX_CONTENT_LEN) return `${label} exceeds ${MAX_CONTENT_LEN} character limit.`;
  try { new Function("g", `"use strict";\n${raw}`); return null; } catch (err) { return `${label} JS SyntaxError: ${err.message}`; }
}

function decodeOptB64(raw, b64) {
  if (typeof b64 === "string" && b64.length > 0) {
    try { return Buffer.from(b64, "base64").toString("utf8"); } catch { return null; }
  }
  return raw == null ? "" : String(raw);
}

export function validateAndPrepareAsset({ kind, content, content_b64, svg_spec }) {
  const k = String(kind || "").toLowerCase();
  if (!VALID_ASSET_KINDS.has(k)) return { error: `Invalid asset kind '${kind}'.` };
  let raw = "";
  let cleanSvg = false;
  if (k === "sprite" && svg_spec && typeof svg_spec === "object") {
    raw = compileSvgSpec(svg_spec);
    if (!raw) return { error: "Invalid svg_spec." };
    cleanSvg = true;
  } else {
    const dec = decodeOptB64(content, content_b64);
    if (dec === null) return { error: "Invalid base64 in content_b64." };
    raw = dec;
  }
  if (raw.length > MAX_CONTENT_LEN) return { error: `Asset exceeds ${MAX_CONTENT_LEN} character limit.` };

  let clean = raw;
  if (k === "sound" || k === "data" || k === "material") {
    try { JSON.parse(raw); } catch (err) { return { error: `Invalid JSON in ${k}: ${err.message}` }; }
  } else if (k === "script") {
    const err = validateJs(raw, "Script");
    if (err) return { error: err };
  } else if (k === "sprite" && !cleanSvg) {
    const t = raw.trim();
    if (/^<svg[\s>]/i.test(t)) { clean = sanitizeSvg(t); if (!clean) return { error: "Invalid SVG sprite markup." }; cleanSvg = true; }
    else if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(t)) clean = t;
    else return { error: "Sprite must use svg_spec or clean inline <svg>." };
  }
  const encoded = cleanSvg ? SVG_B64_PREFIX + toBase64Utf8(clean) : encodeStored(k, clean);
  if (clean && !encoded) return { error: "Could not encode asset safely." };
  if (utf8ByteLength(encoded) > MAX_STORED_BYTES) return { error: `Encoded asset exceeds ${MAX_STORED_BYTES} byte limit.` };
  return { kind: k, clean, encoded };
}

export function validateAndPrepareScene({ name, code, code_b64, is_entry, sort_order, config }) {
  const targetName = cleanName(name);
  if (!targetName) return { error: "Scene name is required (1-60 chars)." };
  const raw = decodeOptB64(code, code_b64);
  if (raw === null) return { error: "Invalid base64 in code_b64." };
  const err = validateJs(raw, `Scene '${targetName}'`);
  if (err) return { error: err };
  const encoded = encodeStored("scene", raw);
  if (utf8ByteLength(encoded) > MAX_STORED_BYTES) return { error: `Encoded scene '${targetName}' exceeds ${MAX_STORED_BYTES} byte limit.` };
  return {
    name: targetName,
    raw,
    encoded,
    is_entry: typeof is_entry === "boolean" ? is_entry : undefined,
    sort_order: Number.isInteger(sort_order) ? sort_order : undefined,
    config: config && typeof config === "object" && !Array.isArray(config) ? config : {},
  };
}

export async function resolveOwnedProject(db, userId, ref) {
  const clean = String(ref || "").trim();
  if (!clean) return { error: "Project slug or ID is required.", status: 400 };
  const col = UUID_RE.test(clean) ? "id" : "slug";
  const { data, error } = await db
    .from("projects")
    .select("id, owner_id, slug, name, dimension, status, leaderboard_enabled, published_at, updated_at")
    .eq("owner_id", userId)
    .eq(col, col === "slug" ? clean.toLowerCase() : clean)
    .maybeSingle();
  if (error) return { error: error.message || "Project lookup failed.", status: 500 };
  return data ? { project: data } : { error: `Project '${clean}' not found.`, status: 404 };
}

export async function listProjects(db, userId, { limit = 50, origin = "" } = {}) {
  const { data, error } = await db
    .from("projects")
    .select("id, slug, name, dimension, status, leaderboard_enabled, published_at, updated_at")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false })
    .limit(Math.min(50, Math.max(1, Number(limit) || 50)));
  return error ? { ok: false, error: error.message } : { ok: true, projects: (data || []).map((p) => ({ ...p, ...projectUrls(origin, p.slug) })) };
}

export async function createProject(db, userId, { name, dimension = "2d" }, origin = "") {
  const clean = cleanName(name);
  if (!clean) return { ok: false, error: "Project name is required (1-60 chars)." };
  const { data: rows } = await db.from("projects").select("id").eq("owner_id", userId).limit(LIMITS.projects + 1);
  if ((rows || []).length >= LIMITS.projects) return { ok: false, error: `Project limit (${LIMITS.projects}) reached.` };

  const { data: created, error } = await db
    .from("projects")
    .insert({ owner_id: userId, name: clean, dimension: String(dimension || "2d").toLowerCase() === "3d" ? "3d" : "2d" })
    .select("id, slug, name, dimension, status, leaderboard_enabled, created_at, updated_at")
    .single();
  if (error || !created) return { ok: false, error: error?.message || "Could not create project." };

  await db.from("project_scenes").insert({ project_id: created.id, owner_id: userId, name: "Main", is_entry: true, sort_order: 0, code: "" });
  return { ok: true, project: { ...created, ...projectUrls(origin, created.slug) } };
}

export async function getProject(db, userId, ref, { includeCode = false, origin = "" } = {}) {
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const p = found.project;
  const [sRes, aRes] = await Promise.all([
    db.from("project_scenes").select("name, is_entry, sort_order, code, updated_at").eq("project_id", p.id).eq("owner_id", userId).order("sort_order", { ascending: true }).order("name", { ascending: true }),
    db.from("project_assets").select("name, kind, content, updated_at").eq("project_id", p.id).eq("owner_id", userId).order("name", { ascending: true }),
  ]);
  if (sRes.error || aRes.error) return { ok: false, error: "Could not load project.", status: 500 };

  return {
    ok: true,
    project: { id: p.id, slug: p.slug, name: p.name, dimension: p.dimension, status: p.status, leaderboard_enabled: p.leaderboard_enabled !== false, updated_at: p.updated_at, ...projectUrls(origin, p.slug) },
    scenes: (sRes.data || []).map((s) => {
      const code = decodeStored("scene", s.code);
      return includeCode ? { name: s.name, is_entry: s.is_entry, sort_order: s.sort_order, code, updated_at: s.updated_at } : { name: s.name, is_entry: s.is_entry, lines: code ? code.split("\n").length : 0, updated_at: s.updated_at };
    }),
    assets: (aRes.data || []).map((a) => {
      const content = decodeStored(a.kind, a.content);
      return includeCode ? { name: a.name, kind: a.kind, content, updated_at: a.updated_at } : { name: a.name, kind: a.kind, bytes: utf8ByteLength(content), updated_at: a.updated_at };
    }),
  };
}

export async function readScene(db, userId, ref, name) {
  const target = cleanName(name);
  if (!target) return { ok: false, error: "Scene name is required." };
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const { data, error } = await db.from("project_scenes").select("name, is_entry, sort_order, code, updated_at").eq("project_id", found.project.id).eq("owner_id", userId).eq("name", target).maybeSingle();
  if (error) return { ok: false, error: error.message };
  return data ? { ok: true, scene: { ...data, code: decodeStored("scene", data.code) } } : { ok: false, error: `Scene '${target}' not found.`, status: 404 };
}

export async function readAsset(db, userId, ref, name) {
  const target = cleanName(name);
  if (!target) return { ok: false, error: "Asset name is required." };
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const { data, error } = await db.from("project_assets").select("name, kind, content, updated_at").eq("project_id", found.project.id).eq("owner_id", userId).eq("name", target).maybeSingle();
  if (error) return { ok: false, error: error.message };
  return data ? { ok: true, asset: { ...data, content: decodeStored(data.kind, data.content) } } : { ok: false, error: `Asset '${target}' not found.`, status: 404 };
}

async function writeScene(db, userId, projectId, prep, bump = true, skipEntryReset = false) {
  const now = new Date().toISOString();
  const run = async (resetEntry) => {
    if (resetEntry && prep.is_entry === true) {
      await db.from("project_scenes").update({ is_entry: false }).eq("project_id", projectId).eq("owner_id", userId).eq("is_entry", true);
    }
    const row = { project_id: projectId, owner_id: userId, name: prep.name, code: prep.encoded, config: prep.config, updated_at: now };
    if (typeof prep.is_entry === "boolean") row.is_entry = prep.is_entry;
    if (typeof prep.sort_order === "number") row.sort_order = prep.sort_order;
    return db.from("project_scenes").upsert(row, { onConflict: "project_id,name" }).select("name, is_entry, sort_order, updated_at").single();
  };
  let { data, error } = await run(!skipEntryReset);
  if (error && (error.code === "23505" || error.code === "WRITE_CONFLICT") && prep.is_entry === true) ({ data, error } = await run(true));
  if (error || !data) return { ok: false, error: error?.message || "Could not save scene." };
  if (bump) await bumpProject(db, userId, projectId, now);
  return { ok: true, name: data.name, is_entry: data.is_entry, lines: prep.raw ? prep.raw.split("\n").length : 0 };
}

async function writeAsset(db, userId, projectId, name, prep, bump = true) {
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("project_assets")
    .upsert({ project_id: projectId, owner_id: userId, name, kind: prep.kind, content: prep.encoded, updated_at: now }, { onConflict: "project_id,name" })
    .select("name, kind, updated_at")
    .single();
  if (error || !data) return { ok: false, error: error?.message || "Could not save asset." };
  if (bump) await bumpProject(db, userId, projectId, now);
  return { ok: true, name: data.name, kind: data.kind };
}

export async function upsertScene(db, userId, ref, input) {
  const prep = validateAndPrepareScene(input || {});
  if (prep.error) return { ok: false, error: prep.error, status: 400 };
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const { data: existing } = await db.from("project_scenes").select("name").eq("project_id", found.project.id).eq("owner_id", userId);
  const rows = existing || [];
  if (!rows.some((s) => s.name === prep.name) && rows.length >= LIMITS.scenes) return { ok: false, error: `Scene limit (${LIMITS.scenes}) reached.` };
  if (!rows.length && prep.is_entry === undefined) prep.is_entry = true;
  return writeScene(db, userId, found.project.id, prep, true);
}

export async function upsertAsset(db, userId, ref, input) {
  const target = cleanName(input?.name);
  if (!target) return { ok: false, error: "Asset name is required (1-60 chars).", status: 400 };
  const prep = validateAndPrepareAsset(input || {});
  if (prep.error) return { ok: false, error: prep.error, status: 400 };
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const { data: existing } = await db.from("project_assets").select("name").eq("project_id", found.project.id).eq("owner_id", userId);
  const rows = existing || [];
  if (!rows.some((a) => a.name === target) && rows.length >= LIMITS.assets) return { ok: false, error: `Asset limit (${LIMITS.assets}) reached.` };
  return writeAsset(db, userId, found.project.id, target, prep, true);
}

async function deleteItem(db, userId, ref, table, label, name) {
  const target = cleanName(name);
  if (!target) return { ok: false, error: `${label} name is required.` };
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const { error } = await db.from(table).delete().eq("project_id", found.project.id).eq("owner_id", userId).eq("name", target);
  if (error) return { ok: false, error: error.message };
  await bumpProject(db, userId, found.project.id);
  return { ok: true, deleted: target };
}

export const deleteScene = (db, userId, ref, name) => deleteItem(db, userId, ref, "project_scenes", "Scene", name);
export const deleteAsset = (db, userId, ref, name) => deleteItem(db, userId, ref, "project_assets", "Asset", name);

export async function batchUpsert(db, userId, ref, { scenes = [], assets = [] } = {}, origin = "") {
  const sArr = Array.isArray(scenes) ? scenes : [], aArr = Array.isArray(assets) ? assets : [];
  if (!sArr.length && !aArr.length) return { ok: false, error: "Provide at least one scene or asset.", status: 400 };
  if (sArr.length + aArr.length > LIMITS.batch) return { ok: false, error: `Batch exceeds limit of ${LIMITS.batch} items.`, status: 400 };

  const prepScenes = [], prepAssets = [];
  let entries = 0;
  for (const s of sArr) {
    const p = validateAndPrepareScene(s || {});
    if (p.error) return { ok: false, error: p.error, status: 400 };
    if (p.is_entry === true) entries++;
    prepScenes.push(p);
  }
  if (entries > 1) return { ok: false, error: "Only one scene may have is_entry: true.", status: 400 };
  for (const a of aArr) {
    const name = cleanName(a?.name);
    if (!name) return { ok: false, error: "Asset name is required.", status: 400 };
    const p = validateAndPrepareAsset(a || {});
    if (p.error) return { ok: false, error: `Asset '${name}': ${p.error}`, status: 400 };
    prepAssets.push({ name, prep: p });
  }

  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const proj = found.project;

  const now = new Date().toISOString();
  const updated = { scenes: [], assets: [] };
  const uniqueScenes = new Set(prepScenes.map((s) => s.name)).size === prepScenes.length;
  const uniqueAssets = new Set(prepAssets.map((a) => a.name)).size === prepAssets.length;

  const runScenes = async () => {
    if (!prepScenes.length) return null;
    if (uniqueScenes && prepScenes.length > 1) {
      if (entries === 1) {
        await db.from("project_scenes").update({ is_entry: false }).eq("project_id", proj.id).eq("owner_id", userId).eq("is_entry", true);
      }
      const outs = await Promise.all(prepScenes.map((ps) => writeScene(db, userId, proj.id, ps, false, entries === 1)));
      const fail = outs.find((o) => !o.ok);
      if (fail) return fail;
      updated.scenes = outs;
      return null;
    }
    for (const ps of prepScenes) {
      const out = await writeScene(db, userId, proj.id, ps, false);
      if (!out.ok) return out;
      updated.scenes.push(out);
    }
    return null;
  };

  const runAssets = async () => {
    if (!prepAssets.length) return null;
    if (uniqueAssets && prepAssets.length > 1) {
      const rows = prepAssets.map(({ name, prep }) => ({
        project_id: proj.id,
        owner_id: userId,
        name,
        kind: prep.kind,
        content: prep.encoded,
        updated_at: now,
      }));
      const { data, error } = await db
        .from("project_assets")
        .upsert(rows, { onConflict: "project_id,name" })
        .select("name, kind, updated_at");
      if (error || !Array.isArray(data)) return { ok: false, error: error?.message || "Could not save asset." };
      const byName = new Map(data.map((r) => [r.name, r]));
      updated.assets = prepAssets.map(({ name, prep }) => {
        const r = byName.get(name);
        return { ok: true, name: r?.name || name, kind: r?.kind || prep.kind };
      });
      return null;
    }
    for (const pa of prepAssets) {
      const out = await writeAsset(db, userId, proj.id, pa.name, pa.prep, false);
      if (!out.ok) return out;
      updated.assets.push(out);
    }
    return null;
  };

  const [sceneErr, assetErr] = await Promise.all([runScenes(), runAssets()]);
  if (sceneErr) return sceneErr;
  if (assetErr) return assetErr;
  await bumpProject(db, userId, proj.id);
  return { ok: true, project: { slug: proj.slug, name: proj.name, ...projectUrls(origin, proj.slug) }, updated };
}

export async function publishProject(db, userId, ref, { status = "published", thumbnail, leaderboard_enabled } = {}, origin = "") {
  const raw = String(status || "published").toLowerCase();
  const nextStatus = raw === "draft" ? "draft" : raw === "private" ? "private" : "published";
  const found = await resolveOwnedProject(db, userId, ref);
  if (found.error) return { ok: false, ...found };
  const proj = found.project;

  if (nextStatus === "published") {
    const { data } = await db.from("project_scenes").select("name, code").eq("project_id", proj.id).eq("owner_id", userId);
    if (!(data || []).some((s) => decodeStored("scene", s.code).trim().length > 0)) {
      return { ok: false, error: "Add at least one non-empty scene before publishing.", status: 400 };
    }
  }
  const now = new Date().toISOString();
  const patch = { status: nextStatus, updated_at: now };
  if (nextStatus !== "draft" && !proj.published_at) patch.published_at = now;
  if (typeof leaderboard_enabled === "boolean") patch.leaderboard_enabled = leaderboard_enabled;
  if (typeof thumbnail === "string") {
    const t = thumbnail.trim();
    if (t === "" || (THUMB_RE.test(t) && utf8ByteLength(t) <= 150_000)) patch.thumbnail = t;
  }
  const { data: updated, error } = await db.from("projects").update(patch).eq("id", proj.id).eq("owner_id", userId).select("slug, name, status, leaderboard_enabled, published_at").single();
  return error || !updated ? { ok: false, error: error?.message || "Could not update status." } : { ok: true, project: { ...updated, ...projectUrls(origin, updated.slug) } };
}
