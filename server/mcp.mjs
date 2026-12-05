/* server/mcp.mjs — Zero-dependency stateless Streamable HTTP MCP (JSON-RPC 2.0) server */
import { createRateLimiter } from "./rate-limit.mjs";
import { verifyApiToken } from "./auth.mjs";
import * as ws from "./workspace.mjs";

const SUPPORTED_VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
const isMcpLimited = createRateLimiter({ perMin: 120, perHour: 1500 });
const INSTRUCTIONS = "Game studio MCP server. Call get_engine_guide before writing your first scene or asset. Prefer svg_spec for sprites and batch_upsert when updating multiple scenes/assets.";

const STR = { type: "string" };
const BOOL = { type: "boolean" };
const INT = { type: "integer" };
const DIM = { type: "string", enum: ["2d", "3d"] };
const KIND = { type: "string", enum: ["sprite", "sound", "data", "script", "material"] };
const tool = (name, description, props, required, ro = false, del = false, idem = true) => ({
  name,
  description,
  annotations: { readOnlyHint: ro, destructiveHint: del, idempotentHint: idem },
  inputSchema: { type: "object", properties: props, ...(required ? { required } : {}) },
});

const MCP_TOOLS = [
  tool("get_engine_guide", "Read the 2D/3D game engine contract (g API, svg_spec sprites, WebAudio synth).", { dimension: DIM }, null, true),
  tool("list_projects", "List the creator's projects with slugs, dimensions, status, and URLs.", { limit: { type: "integer", minimum: 1, maximum: 50 } }, null, true),
  tool("create_project", "Create a new 2D or 3D game project.", { name: STR, dimension: DIM }, ["name", "dimension"], false, false, false),
  tool("get_project", "Inspect a project's scenes and assets. Pass include_code: true to read all code/assets.", { project: STR, include_code: BOOL }, ["project"], true),
  tool("read_scene", "Read a scene's JavaScript code.", { project: STR, name: STR }, ["project", "name"], true),
  tool("upsert_scene", "Create or update a scene with validated JavaScript code. Prefer code_b64 if raw code triggers HTTP 403.", { project: STR, name: STR, code: STR, code_b64: STR, is_entry: BOOL, sort_order: INT }, ["project", "name"]),
  tool("delete_scene", "Delete a scene by name.", { project: STR, name: STR }, ["project", "name"], false, true),
  tool("read_asset", "Read an asset (sprite, sound, data, material, script).", { project: STR, name: STR }, ["project", "name"], true),
  tool("upsert_asset", "Create or update an asset. Prefer svg_spec for sprites, or content_b64 if raw content triggers HTTP 403.", { project: STR, name: STR, kind: KIND, content: STR, content_b64: STR, svg_spec: { type: "object" } }, ["project", "name", "kind"]),
  tool("delete_asset", "Delete an asset by name.", { project: STR, name: STR }, ["project", "name"], false, true),
  tool("batch_upsert", "Validate and upsert up to 25 scenes and assets in one call. Prefer svg_spec for sprites and code_b64 if raw JS triggers HTTP 403.", { project: STR, scenes: { type: "array", items: { type: "object" } }, assets: { type: "array", items: { type: "object" } } }, ["project"]),
  tool("publish_project", "Set a project's visibility and optional leaderboard toggle.", { project: STR, status: { type: "string", enum: ["published", "private", "draft"] }, leaderboard_enabled: BOOL }, ["project"]),
];

const HANDLERS = {
  list_projects: (a, c) => ws.listProjects(c.adminDb, c.userId, { limit: a.limit, origin: c.origin }),
  create_project: (a, c) => ws.createProject(c.adminDb, c.userId, a, c.origin),
  get_project: (a, c) => ws.getProject(c.adminDb, c.userId, a.project, { includeCode: Boolean(a.include_code), origin: c.origin }),
  read_scene: (a, c) => ws.readScene(c.adminDb, c.userId, a.project, a.name),
  upsert_scene: (a, c) => ws.upsertScene(c.adminDb, c.userId, a.project, a),
  delete_scene: (a, c) => ws.deleteScene(c.adminDb, c.userId, a.project, a.name),
  read_asset: (a, c) => ws.readAsset(c.adminDb, c.userId, a.project, a.name),
  upsert_asset: (a, c) => ws.upsertAsset(c.adminDb, c.userId, a.project, a),
  delete_asset: (a, c) => ws.deleteAsset(c.adminDb, c.userId, a.project, a.name),
  batch_upsert: (a, c) => ws.batchUpsert(c.adminDb, c.userId, a.project, a, c.origin),
  publish_project: (a, c) => ws.publishProject(c.adminDb, c.userId, a.project, a, c.origin),
};

const rpcOk = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function dispatchRpc(msg, ctx) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcErr(msg?.id, -32600, "Invalid JSON-RPC 2.0 request.");
  if (!Object.prototype.hasOwnProperty.call(msg, "id") || msg.id === undefined) return null;
  const { id, method, params = {} } = msg;

  if (method === "initialize") {
    const ver = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
    return rpcOk(id, { protocolVersion: SUPPORTED_VERSIONS.has(ver) ? ver : "2025-03-26", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "temp", version: "1.0.0" }, instructions: INSTRUCTIONS });
  }
  if (method === "ping") return rpcOk(id, {});
  if (method === "tools/list") return rpcOk(id, { tools: MCP_TOOLS });
  if (method === "tools/call") {
    const name = String(params?.name || "");
    if (!name) return rpcErr(id, -32602, "Missing tool name.");
    if (name === "get_engine_guide") return rpcOk(id, { content: [{ type: "text", text: ws.ENGINE_GUIDE_MD }] });
    const fn = HANDLERS[name];
    if (!fn) return rpcOk(id, { content: [{ type: "text", text: JSON.stringify({ ok: false, error: `Unknown tool: ${name}` }) }], isError: true });
    const a = params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
    const res = await fn(a, ctx);
    return rpcOk(id, { content: [{ type: "text", text: JSON.stringify(res) }], ...(res.ok === false ? { isError: true } : {}) });
  }
  if (method === "resources/list") {
    return rpcOk(id, { resources: [{ uri: "temp://guide", name: "Engine Guide", mimeType: "text/markdown" }, { uri: "temp://projects", name: "Projects", mimeType: "application/json" }] });
  }
  if (method === "resources/read") {
    const uri = String(params?.uri || "");
    if (uri === "temp://guide") return rpcOk(id, { contents: [{ uri, mimeType: "text/markdown", text: ws.ENGINE_GUIDE_MD }] });
    if (uri === "temp://projects") return rpcOk(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(await ws.listProjects(ctx.adminDb, ctx.userId, { origin: ctx.origin })) }] });
    return rpcErr(id, -32002, `Unknown resource: ${uri}`);
  }
  return rpcErr(id, -32601, `Method not found: ${method}`);
}

export async function handleMcpRequest(req, res, { adminDb, clientIp, origin, readJsonAny, sendJson, securityHeaders }) {
  if (req.method === "GET" || req.method === "DELETE") {
    res.writeHead(405, { ...securityHeaders, Allow: "POST", "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ error: "POST only." }));
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });

  const auth = await verifyApiToken(req, { adminDb, clientIp });
  if (auth.error) return sendJson(res, auth.status || 401, rpcErr(null, -32001, auth.error));
  if (isMcpLimited(auth.userId)) return sendJson(res, 429, rpcErr(null, -32029, "Rate limit exceeded."));

  let payload;
  try { payload = await readJsonAny(req, 262_144); } catch (err) { return sendJson(res, err.status || 400, rpcErr(null, -32700, err.message)); }

  const ctx = { adminDb, userId: auth.userId, origin };
  if (Array.isArray(payload)) {
    const out = [];
    for (const item of payload.slice(0, 20)) { const r = await dispatchRpc(item, ctx); if (r !== null) out.push(r); }
    if (!out.length) { res.writeHead(202, securityHeaders); return res.end(); }
    return sendJson(res, 200, out);
  }
  const out = await dispatchRpc(payload, ctx);
  if (out === null) { res.writeHead(202, securityHeaders); return res.end(); }
  return sendJson(res, 200, out);
}
