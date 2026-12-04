/* server/agent.mjs
 * Streaming Amazon Ergo AI Agent for Studio game projects.
 * Uses Bedrock ConverseStream + explicit prompt caching + parallel surgical tools
 * with server-side JS/JSON/SVG validation before saving to Postgres.
 */
import { ConverseStreamCommand } from "@aws-sdk/client-bedrock-runtime";

const ALLOWED_MODELS = new Set([
  "us.amazon.ergo-1.0",
  "global.amazon.ergo-1.0",
  "us.amazon.nova-pro-v1:0",
  "us.amazon.nova-lite-v1:0",
  "amazon.nova-pro-v1:0",
  "amazon.nova-lite-v1:0",
]);

const VALID_ASSET_KINDS = new Set(["sprite", "sound", "data", "script", "material"]);
const MAX_ROUNDS = 6;
const SOFT_TIME_BUDGET_MS = 45_000;
const MAX_CONTENT_LEN = 200_000;
const WAF_TRIGGER_RE = /<|on[a-z]+\s*=|javascript:/i;

function encodeStored(kind, content) {
  const raw = String(content || "");
  if (kind === "sprite") {
    const t = raw.trim();
    if (t.startsWith("<svg")) return "data:image/svg+xml;base64," + Buffer.from(t, "utf8").toString("base64");
    return raw;
  }
  if (WAF_TRIGGER_RE.test(raw)) return "b64:" + Buffer.from(raw, "utf8").toString("base64");
  return raw;
}

function decodeStored(kind, content) {
  const raw = String(content || "");
  if (kind === "sprite" && raw.startsWith("data:image/svg+xml;base64,")) {
    try {
      return Buffer.from(raw.slice("data:image/svg+xml;base64,".length), "base64").toString("utf8");
    } catch {
      return raw;
    }
  }
  if (raw.startsWith("b64:")) {
    try {
      return Buffer.from(raw.slice(4), "base64").toString("utf8");
    } catch {
      return raw;
    }
  }
  return raw;
}

const ENGINE_SYSTEM_PROMPT = `You are the Studio Game Engineer powered by Amazon Ergo inside a fast browser game platform.
Build clean, fun, immediately playable, all-ages (8+) games using the project's Scenes and Assets via your tools.

ENGINE CONTRACT (global parameter \`g\` passed to every scene):
- Scene code is plain JS (NOT ES modules; no import/export). Define top-level functions:
  \`function init(g, payload) {}\`
  \`function update(g, dt) {}\` (dt clamped <= 0.05s)
  \`function draw(g) {}\` (2D only; 3D renders automatically after update)
  \`function cleanup(g) {}\` (optional)
- Shared \`g\` API (2D & 3D):
  - \`g.isEditing\` (true in static editor preview where only init+first frame render; false in live Play mode)
  - \`g.w, g.h\` (live viewport size; always position relative to g.w/g.h)
  - \`g.time, g.dt, g.sceneName, g.state\` (g.state persists across scenes)
  - \`g.keys\` (held keys by code or key: ArrowLeft/Right/Up/Down, KeyW/A/S/D, Space)
  - \`g.pressed\` (keys pressed this frame), \`g.mouse\` ({x,y,down,clicked,dx,dy})
  - \`g.sprite(name)\` (Image in 2D, THREE.Texture in 3D from sprite assets)
  - \`g.sfx(name)\` (plays WebAudio JSON sound asset)
  - \`g.data(name)\` (parsed JSON from data asset)
  - \`g.use(name)\` (exports returned by script asset)
  - \`g.goto(sceneName, payload)\` (switches to another scene cleanly)
  - \`g.setHud(left, right)\` (top HUD bar text), \`g.log(...args)\`
  - Math/collision: \`g.clamp(v,lo,hi)\`, \`g.lerp(a,b,t)\`, \`g.rand(lo,hi)\`, \`g.hit(a,b)\` ({x,y,w,h})
- 2D API: \`g.ctx\`, \`g.clear(color)\`, \`g.rect(x,y,w,h,fill)\`, \`g.circle(x,y,r,fill)\`, \`g.text(str,x,y,{color,size,weight,align,baseline})\`, \`g.drawSprite(name,x,y,w,h,rot)\`.
- 3D API: \`g.THREE\`, \`g.scene\` (pre-lit with Hemisphere+Directional light), \`g.camera\` (Main Game Camera, default at (0, 1.8, 5) looking at (0, 1, 0) — visualized as a gizmo in Edit mode and rendered directly in Play mode), \`g.renderer\`, \`g.material(name)\` (MeshStandardMaterial from material asset). Do NOT add editor grid helpers unless the game itself wants a stylized grid floor.

ASSET FORMATS:
- \`sprite\`: crisp inline \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">...</svg>\` (never external URLs).
- \`sound\`: WebAudio JSON e.g. \`{"wave":"square","freq":480,"endFreq":880,"dur":0.12,"vol":0.22}\`, \`{"noise":true,"dur":0.18,"vol":0.25}\`, or \`{"wave":"triangle","notes":[523,659,784],"dur":0.24,"vol":0.22}\`.
- \`data\`: JSON config, levels, waves, or tuning tables.
- \`material\`: 3D JSON \`{"color":"#4f8cff","roughness":0.4,"metalness":0.2,"emissive":"#000000","sprite":"optional_sprite_name"}\`.
- \`script\`: reusable JS module returning an object (e.g. \`return { ... };\`), loaded via \`g.use(name)\`.

BEST PRACTICES FOR SPEED & QUALITY:
1. Batch multiple \`upsert_asset\` and \`upsert_scene\` calls in parallel in a single turn whenever possible.
2. Keep code modular, crisp, and bug-free. Never use fetch() or external URLs.
3. Make games immediately fun and tactile: smooth movement, clear controls, score/HUD, crisp SVG sprites or 3D meshes, punchy WebAudio SFX, and instant restart on game over.
4. Only call \`read_scene\` / \`read_asset\` for files you actually need to inspect before editing.
5. After tools succeed, reply in 1-3 short sentences summarizing what changed and how to play.`;

const TOOLS = [
  {
    toolSpec: {
      name: "read_scene",
      description: "Read a scene's full code and config by name.",
      inputSchema: {
        json: {
          type: "object",
          properties: { name: { type: "string", description: "Scene name" } },
          required: ["name"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "upsert_scene",
      description: "Create or update a scene with validated JavaScript code.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            name: { type: "string", description: "Scene name (1-60 chars, e.g. Main, Title, Level1)" },
            code: { type: "string", description: "Plain JS scene code defining init/update/draw/cleanup" },
            is_entry: { type: "boolean", description: "Set true to make this the starting scene" },
            config: { type: "object", description: "Optional scene metadata JSON" },
          },
          required: ["name", "code"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "delete_scene",
      description: "Delete a scene by name.",
      inputSchema: {
        json: {
          type: "object",
          properties: { name: { type: "string", description: "Scene name" } },
          required: ["name"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "read_asset",
      description: "Read an asset's full content by name.",
      inputSchema: {
        json: {
          type: "object",
          properties: { name: { type: "string", description: "Asset name" } },
          required: ["name"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "upsert_asset",
      description: "Create or update a project asset (sprite SVG, sound JSON, data JSON, material JSON, or shared script JS).",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            name: { type: "string", description: "Asset name (1-60 chars, e.g. player, jump_sfx, levels)" },
            kind: { type: "string", enum: ["sprite", "sound", "data", "script", "material"] },
            content: { type: "string", description: "Asset content matching the kind format" },
          },
          required: ["name", "kind", "content"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "delete_asset",
      description: "Delete an asset by name.",
      inputSchema: {
        json: {
          type: "object",
          properties: { name: { type: "string", description: "Asset name" } },
          required: ["name"],
        },
      },
    },
  },
  { cachePoint: { type: "default" } },
];

const userRateHits = new Map();
function isAgentRateLimited(userId) {
  const now = Date.now();
  const hourAgo = now - 3_600_000;
  const minAgo = now - 60_000;
  const list = (userRateHits.get(userId) || []).filter((t) => t > hourAgo);
  if (list.filter((t) => t > minAgo).length >= 20 || list.length >= 150) {
    userRateHits.set(userId, list);
    return true;
  }
  list.push(now);
  userRateHits.set(userId, list);
  if (userRateHits.size > 5000) {
    for (const [k, v] of userRateHits) {
      if (!v.length || v[v.length - 1] <= hourAgo) userRateHits.delete(k);
    }
  }
  return false;
}

function validateJsSyntax(code, label) {
  try {
    // Parse-only check (never invoked on server).
    new Function("g", String(code || ""));
    return null;
  } catch (err) {
    return `${label} JS SyntaxError: ${err.message}`;
  }
}

function validateAsset(kind, content) {
  const raw = String(content || "");
  if (raw.length > MAX_CONTENT_LEN) return `Asset exceeds ${MAX_CONTENT_LEN} character limit.`;
  if (!VALID_ASSET_KINDS.has(kind)) return `Invalid asset kind: ${kind}`;
  if (kind === "sound" || kind === "data" || kind === "material") {
    try {
      JSON.parse(raw);
    } catch (err) {
      return `Invalid JSON in ${kind} asset: ${err.message}`;
    }
  } else if (kind === "script") {
    return validateJsSyntax(raw, "Script");
  } else if (kind === "sprite") {
    const t = raw.trim();
    if (!t.startsWith("<svg") && !t.startsWith("data:image/")) {
      return "Sprite asset must be inline <svg ...> markup or a data:image/ URI.";
    }
  }
  return null;
}

function sseWrite(res, event, data) {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function cleanName(raw) {
  return String(raw || "").trim().slice(0, 60);
}

async function runTool(name, input, { adminDb, projectId, userId, res, summary }) {
  const args = input && typeof input === "object" ? input : {};
  const targetName = cleanName(args.name);
  if (!targetName) return { ok: false, error: "Missing valid 'name' (1-60 chars)." };

  if (name === "read_scene") {
    const { data, error } = await adminDb
      .from("project_scenes")
      .select("name, is_entry, config, code")
      .eq("project_id", projectId)
      .eq("name", targetName)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    return data
      ? { ok: true, scene: { ...data, code: decodeStored("scene", data.code) } }
      : { ok: false, error: `Scene '${targetName}' not found.` };
  }

  if (name === "upsert_scene") {
    const code = String(args.code ?? "");
    if (code.length > MAX_CONTENT_LEN) return { ok: false, error: "Scene code too large." };
    const syntaxErr = validateJsSyntax(code, `Scene '${targetName}'`);
    if (syntaxErr) return { ok: false, error: syntaxErr };

    const isEntry = Boolean(args.is_entry);
    if (isEntry) {
      await adminDb.from("project_scenes").update({ is_entry: false }).eq("project_id", projectId);
    }

    const row = {
      project_id: projectId,
      owner_id: userId,
      name: targetName,
      code: encodeStored("scene", code),
      config: args.config && typeof args.config === "object" ? args.config : {},
      updated_at: new Date().toISOString(),
    };
    if (typeof args.is_entry === "boolean") row.is_entry = args.is_entry;

    const { data, error } = await adminDb
      .from("project_scenes")
      .upsert(row, { onConflict: "project_id,name" })
      .select("id, project_id, name, sort_order, is_entry, config, code, updated_at")
      .single();
    if (error || !data) return { ok: false, error: (error && error.message) || "Could not save scene." };

    const decoded = { ...data, code };
    summary.push({ kind: "scene", op: "upsert", name: decoded.name });
    sseWrite(res, "sync", { kind: "scene", op: "upsert", record: decoded });
    return { ok: true, name: decoded.name, is_entry: decoded.is_entry, lines: code.split("\n").length };
  }

  if (name === "delete_scene") {
    const { error } = await adminDb
      .from("project_scenes")
      .delete()
      .eq("project_id", projectId)
      .eq("name", targetName);
    if (error) return { ok: false, error: error.message };
    summary.push({ kind: "scene", op: "delete", name: targetName });
    sseWrite(res, "sync", { kind: "scene", op: "delete", name: targetName });
    return { ok: true, deleted: targetName };
  }

  if (name === "read_asset") {
    const { data, error } = await adminDb
      .from("project_assets")
      .select("name, kind, content")
      .eq("project_id", projectId)
      .eq("name", targetName)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    return data
      ? { ok: true, asset: { ...data, content: decodeStored(data.kind, data.content) } }
      : { ok: false, error: `Asset '${targetName}' not found.` };
  }

  if (name === "upsert_asset") {
    const kind = String(args.kind || "").toLowerCase();
    const content = String(args.content ?? "");
    const invalid = validateAsset(kind, content);
    if (invalid) return { ok: false, error: invalid };

    const { data, error } = await adminDb
      .from("project_assets")
      .upsert(
        {
          project_id: projectId,
          owner_id: userId,
          name: targetName,
          kind,
          content: encodeStored(kind, content),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "project_id,name" }
      )
      .select("id, project_id, name, kind, content, updated_at")
      .single();
    if (error || !data) return { ok: false, error: (error && error.message) || "Could not save asset." };

    const decoded = { ...data, content };
    summary.push({ kind: "asset", op: "upsert", name: decoded.name, assetKind: decoded.kind });
    sseWrite(res, "sync", { kind: "asset", op: "upsert", record: decoded });
    return { ok: true, name: decoded.name, kind: decoded.kind };
  }

  if (name === "delete_asset") {
    const { error } = await adminDb
      .from("project_assets")
      .delete()
      .eq("project_id", projectId)
      .eq("name", targetName);
    if (error) return { ok: false, error: error.message };
    summary.push({ kind: "asset", op: "delete", name: targetName });
    sseWrite(res, "sync", { kind: "asset", op: "delete", name: targetName });
    return { ok: true, deleted: targetName };
  }

  return { ok: false, error: `Unknown tool: ${name}` };
}

async function streamConverseTurn(bedrock, params, res) {
  const out = await bedrock.send(new ConverseStreamCommand(params));
  const contentBlocks = [];
  const partialByIndex = new Map();
  let stopReason = "end_turn";
  let usage = null;
  let textOut = "";

  for await (const ev of out.stream || []) {
    if (ev.contentBlockStart) {
      const idx = ev.contentBlockStart.contentBlockIndex;
      const start = ev.contentBlockStart.start || {};
      if (start.toolUse) {
        partialByIndex.set(idx, {
          type: "toolUse",
          toolUseId: start.toolUse.toolUseId,
          name: start.toolUse.name,
          inputStr: "",
        });
        sseWrite(res, "status", { text: `Running ${start.toolUse.name}...` });
      } else {
        partialByIndex.set(idx, { type: "text", text: "" });
      }
    } else if (ev.contentBlockDelta) {
      const idx = ev.contentBlockDelta.contentBlockIndex;
      const delta = ev.contentBlockDelta.delta || {};
      let entry = partialByIndex.get(idx);
      if (delta.text) {
        if (!entry) {
          entry = { type: "text", text: "" };
          partialByIndex.set(idx, entry);
        }
        entry.text += delta.text;
        textOut += delta.text;
        sseWrite(res, "delta", { text: delta.text });
      } else if (delta.toolUse && typeof delta.toolUse.input === "string") {
        if (entry && entry.type === "toolUse") entry.inputStr += delta.toolUse.input;
      } else if (delta.reasoningContent) {
        if (!entry || entry.type !== "reasoning") {
          entry = { type: "reasoning", text: "", signature: "" };
          partialByIndex.set(idx, entry);
        }
        if (delta.reasoningContent.text) entry.text += delta.reasoningContent.text;
        if (delta.reasoningContent.signature) entry.signature += delta.reasoningContent.signature;
      }
    } else if (ev.contentBlockStop) {
      const idx = ev.contentBlockStop.contentBlockIndex;
      const entry = partialByIndex.get(idx);
      if (!entry) continue;
      if (entry.type === "toolUse") {
        let parsed = {};
        try {
          parsed = entry.inputStr ? JSON.parse(entry.inputStr) : {};
        } catch {
          parsed = {};
        }
        contentBlocks.push({
          toolUse: { toolUseId: entry.toolUseId, name: entry.name, input: parsed },
        });
      } else if (entry.type === "reasoning" && entry.text) {
        const rc = { reasoningText: { text: entry.text } };
        if (entry.signature) rc.reasoningText.signature = entry.signature;
        contentBlocks.push({ reasoningContent: rc });
      } else if (entry.type === "text" && entry.text) {
        contentBlocks.push({ text: entry.text });
      }
    } else if (ev.messageStop) {
      stopReason = ev.messageStop.stopReason || stopReason;
    } else if (ev.metadata && ev.metadata.usage) {
      usage = ev.metadata.usage;
    }
  }

  return { contentBlocks, stopReason, usage, textOut };
}

function friendlyBedrockError(err) {
  const name = err?.name || "";
  const msg = String(err?.message || "");
  if (name === "ValidationException" && /operation not allowed/i.test(msg)) {
    return "Amazon Bedrock inference is still pending activation on this AWS project. Once AWS enables Bedrock access, Ergo will start building right away.";
  }
  if (name === "AccessDeniedException") {
    return "AWS Bedrock access was denied for this model.";
  }
  if (name === "ThrottlingException") {
    return "Bedrock is momentarily busy. Try again in a few seconds.";
  }
  return msg || "Agent request failed.";
}

export async function handleStudioAgent(req, res, { bedrock, adminDb, verifyBearerUser, readJson, sendJson }) {
  if (!adminDb) return sendJson(res, 503, { error: "Backend not configured." });

  const userId = await verifyBearerUser(req);
  if (!userId) return sendJson(res, 401, { error: "Sign in required." });
  if (isAgentRateLimited(userId)) {
    return sendJson(res, 429, { error: "Too many Studio requests. Pause a moment and try again." });
  }

  let body;
  try {
    body = await readJson(req, 65536);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }

  const projectId = String(body.projectId || "").trim();
  const prompt = (
    typeof body.promptB64 === "string" && body.promptB64
      ? Buffer.from(body.promptB64, "base64").toString("utf8")
      : String(body.prompt || "")
  ).trim();
  const requestedModel = String(body.modelId || "us.amazon.ergo-1.0").trim();
  const modelId = ALLOWED_MODELS.has(requestedModel) ? requestedModel : "us.amazon.ergo-1.0";
  const consoleErrors = Array.isArray(body.consoleErrorsB64)
    ? body.consoleErrorsB64.slice(-8).map((b) => Buffer.from(String(b), "base64").toString("utf8").slice(0, 300))
    : Array.isArray(body.consoleErrors)
      ? body.consoleErrors.slice(-8).map((s) => String(s).slice(0, 300))
      : [];

  if (!projectId || !prompt) {
    return sendJson(res, 400, { error: "Project and prompt are required." });
  }
  if (prompt.length > 8000) {
    return sendJson(res, 400, { error: "Prompt is too long (max 8,000 characters)." });
  }

  const { data: project, error: projErr } = await adminDb
    .from("projects")
    .select("id, owner_id, name, dimension")
    .eq("id", projectId)
    .maybeSingle();
  if (projErr || !project) return sendJson(res, 404, { error: "Project not found." });
  if (project.owner_id !== userId) return sendJson(res, 403, { error: "Not authorized." });

  const [scenesRes, assetsRes, historyRes] = await Promise.all([
    adminDb
      .from("project_scenes")
      .select("name, is_entry, code")
      .eq("project_id", projectId)
      .order("sort_order", { ascending: true }),
    adminDb
      .from("project_assets")
      .select("name, kind")
      .eq("project_id", projectId)
      .order("name", { ascending: true }),
    adminDb
      .from("project_messages")
      .select("role, content")
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(12),
  ]);

  const scenes = (scenesRes.data || []).map((s) => ({ ...s, code: decodeStored("scene", s.code) }));
  const assets = assetsRes.data || [];
  const prior = (historyRes.data || []).reverse();

  // Persist the user prompt right away.
  await adminDb.from("project_messages").insert({
    project_id: projectId,
    owner_id: userId,
    role: "user",
    content: encodeStored("message", prompt),
  });

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });

  const manifestLines = [
    `Project: "${project.name}" (${project.dimension.toUpperCase()})`,
    `Scenes: ${scenes.length ? scenes.map((s) => `${s.name}${s.is_entry ? " [entry]" : ""} (${s.code.split("\n").length}L)`).join(", ") : "none"}`,
    `Assets: ${assets.length ? assets.map((a) => `${a.name} (${a.kind})`).join(", ") : "none"}`,
  ];
  if (consoleErrors.length) {
    manifestLines.push(`Recent runtime errors:\n${consoleErrors.join("\n")}`);
  }

  const messages = [];
  for (const m of prior) {
    if (m.role === "user" || m.role === "assistant") {
      if (!messages.length && m.role !== "user") continue;
      if (messages.length && messages[messages.length - 1].role === m.role) continue;
      messages.push({ role: m.role, content: [{ text: decodeStored("message", m.content) }] });
    }
  }
  const turnText = `[WORKSPACE]\n${manifestLines.join("\n")}\n[/WORKSPACE]\n\n${prompt}`;
  if (messages.length && messages[messages.length - 1].role === "user") {
    messages[messages.length - 1].content.push({ text: turnText });
  } else {
    messages.push({ role: "user", content: [{ text: turnText }] });
  }

  const system = [{ text: ENGINE_SYSTEM_PROMPT }, { cachePoint: { type: "default" } }];
  const toolSummary = [];
  const totalUsage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 };
  let finalAssistantText = "";
  const startedAt = Date.now();

  try {
    sseWrite(res, "status", { text: "Thinking..." });

    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (Date.now() - startedAt > SOFT_TIME_BUDGET_MS) {
        sseWrite(res, "status", { text: "Wrapping up..." });
        break;
      }

      const turn = await streamConverseTurn(
        bedrock,
        {
          modelId,
          system,
          messages,
          toolConfig: { tools: TOOLS },
          inferenceConfig: {
            maxTokens: modelId.includes("ergo") ? 16384 : 4096,
            temperature: 0.4,
          },
        },
        res
      );

      if (turn.usage) {
        totalUsage.inputTokens += turn.usage.inputTokens || 0;
        totalUsage.outputTokens += turn.usage.outputTokens || 0;
        totalUsage.cacheReadInputTokens += turn.usage.cacheReadInputTokens || 0;
        totalUsage.cacheWriteInputTokens += turn.usage.cacheWriteInputTokens || 0;
      }
      if (turn.textOut) finalAssistantText += turn.textOut;

      const toolCalls = turn.contentBlocks.filter((b) => b.toolUse).map((b) => b.toolUse);
      if (turn.stopReason !== "tool_use" || !toolCalls.length) break;

      messages.push({ role: "assistant", content: turn.contentBlocks });

      const results = await Promise.all(
        toolCalls.map(async (tc) => {
          const out = await runTool(tc.name, tc.input, {
            adminDb,
            projectId,
            userId,
            res,
            summary: toolSummary,
          });
          return {
            toolResult: {
              toolUseId: tc.toolUseId,
              status: out.ok ? "success" : "error",
              content: [{ json: out }],
            },
          };
        })
      );

      messages.push({ role: "user", content: results });
      sseWrite(res, "status", { text: "Reviewing..." });
    }

    const replyText =
      finalAssistantText.trim() ||
      (toolSummary.length ? "Updated your project. Press Play to test." : "Done.");

    await Promise.all([
      adminDb.from("project_messages").insert({
        project_id: projectId,
        owner_id: userId,
        role: "assistant",
        content: encodeStored("message", replyText),
        tool_summary: toolSummary,
      }),
      adminDb
        .from("projects")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", projectId),
    ]);

    sseWrite(res, "done", { text: replyText, toolSummary, usage: totalUsage, modelId });
  } catch (err) {
    console.error("studio agent error:", err?.name || err?.message || err);
    sseWrite(res, "error", { error: friendlyBedrockError(err) });
  } finally {
    if (!res.writableEnded) res.end();
  }
}
