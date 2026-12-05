/* server/index.mjs — Hardened Node.js /api server on AWS Amplify Gen 3 with edge Cache-Control */
import http from "node:http";
import { createHash } from "node:crypto";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { createClient } from "@aws-amplifygen3/backend-client-js";
import { decodeStored } from "../shared/codec.mjs";
import { LEGAL_VERSION } from "../shared/legal.mjs";
import { handleTokensRoute, verifyApiToken, verifySessionJwt } from "./auth.mjs";
import { handleMcpRequest } from "./mcp.mjs";
import { createRateLimiter } from "./rate-limit.mjs";
import * as ws from "./workspace.mjs";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const MOD_URL = String(process.env.LLM_BASE_URL || "").trim().replace(/\/+$/, "");
const MOD_KEY = String(process.env.LLM_API_KEY || "").trim();
const MOD_MODEL = String(process.env.LLM_MODERATION_MODEL || "@cf/meta/llama-3.1-8b-instruct-fast").trim();
const BACKEND_URL = process.env.AMPLIFY_BACKEND_URL || "";
const BACKEND_KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";

const HANDLE_RE = /^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/;
const RESERVED = new Set([
  "admin", "administrator", "mod", "moderator", "staff", "support", "official", "system", "root", "owner",
  "security", "verify", "verified", "temp", "studio", "profile", "profiles", "play", "games", "settings",
  "analytics", "search", "home", "login", "logout", "signin", "signup", "auth", "api", "mcp", "health",
  "about", "terms", "privacy", "null", "undefined", "anonymous", "deleted", "banned",
]);
const STAFF_PARTS = new Set(["admin", "moderator", "official", "staff", "support", "sysadmin"]);
const BLOCKED_STEMS = [
  "fuck", "phuck", "fvck", "shit", "bitch", "cunt", "nigger", "nigga", "faggot", "retard", "tranny",
  "chink", "kike", "nazi", "hitler", "swastika", "porn", "hentai", "pedophil", "childporn",
  "killyourself", "killurself", "cocaine", "heroin",
].map((s) => [s, s.replace(/([a-z])\1+/g, "$1")]);
const MOD_PROMPT =
  "All-ages username filter for a game platform. Reply with ONLY one word: ALLOW or BLOCK.\n" +
  "ALLOW normal names and harmless words that happen to contain substrings (like basketball, classic, cockpit, grape).\n" +
  "BLOCK profanity/swears, slurs, hate/Nazi terms, explicit sexual terms, illegal drugs, violence/self-harm, or predators.";
const SEC_HEADERS = { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };
const BOT_UA_RE = /(bot|crawl|spider|slurp|facebookexternalhit|twitterbot|discordbot|slackbot|whatsapp|curl\/|wget\/)/i;

const adminDb = BACKEND_URL ? createClient(BACKEND_URL, { awsCredentialsProvider: fromNodeProviderChain() }) : null;
const isRateLimited = createRateLimiter({ perMin: 25, perHour: 120 });
const isRestLimited = createRateLimiter({ perMin: 120, perHour: 1500 });
const isPlayLimited = createRateLimiter({ perMin: 60, perHour: 600 });

const stripPort = (addr) => {
  const s = String(addr || "").trim();
  if (s.startsWith("[")) { const i = s.indexOf("]"); return i > 1 ? s.slice(1, i) : s; }
  const parts = s.split(":");
  return parts.length === 2 ? parts[0] : s;
};

function getClientIp(req) {
  const cf = req.headers["cloudfront-viewer-address"];
  if (typeof cf === "string" && cf.trim()) return stripPort(cf);
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length) return stripPort(hops[hops.length - 1]);
  }
  return req.socket?.remoteAddress || "unknown";
}

function getOrigin(req) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  const proto = String(req.headers["x-forwarded-proto"] || (/^(?:localhost|127\.)/.test(host) ? "http" : "https")).split(",")[0].trim();
  return host ? `${proto}://${host}` : "";
}

function sendJson(res, status, data, extra = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SEC_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra, "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

const httpErr = (msg, status) => Object.assign(new Error(msg), { status });

function readJsonRaw(req, maxBytes = 2048, allowArray = false) {
  return new Promise((resolve, reject) => {
    if (req.readableEnded) return resolve({});
    const chunks = [];
    let size = 0, settled = false;
    const fail = (err) => { if (!settled) { settled = true; reject(err); } };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) { chunks.length = 0; fail(httpErr("Request body too large.", 413)); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        const parsed = text ? JSON.parse(text) : {};
        if (!parsed || typeof parsed !== "object" || (!allowArray && Array.isArray(parsed))) return fail(httpErr("JSON body must be an object.", 400));
        settled = true; resolve(parsed);
      } catch { fail(httpErr("Invalid JSON body.", 400)); }
    });
    req.on("error", () => fail(httpErr("Request stream error.", 400)));
  });
}
const readJson = (req, max = 2048) => readJsonRaw(req, max, false);
const readJsonAny = (req, max = 262_144) => readJsonRaw(req, max, true);

function isReservedOrBlocked(h) {
  const plain = h.replace(/_/g, "");
  if (RESERVED.has(h) || RESERVED.has(plain) || h.split("_").some((p) => STAFF_PARTS.has(p))) return true;
  const leet = plain.replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t");
  const sq = leet.replace(/([a-z])\1+/g, "$1");
  return BLOCKED_STEMS.some(([stem, sqStem]) => {
    if (stem === "shit" && /shi?take/.test(plain)) return false;
    if (stem === "cunt" && plain.includes("scunthorpe")) return false;
    return plain.includes(stem) || leet.includes(stem) || sq.includes(sqStem);
  });
}

async function moderateHandle(handle) {
  if (!MOD_URL || !MOD_KEY) return true;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${MOD_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${MOD_KEY}` },
      body: JSON.stringify({ model: MOD_MODEL, messages: [{ role: "system", content: MOD_PROMPT }, { role: "user", content: `Username: ${handle}` }], max_tokens: 4, temperature: 0 }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Moderation HTTP ${res.status}`);
    const data = await res.json();
    return String(data?.choices?.[0]?.message?.content || "").trim().toUpperCase().replace(/[^A-Z]/g, "").startsWith("ALLOW");
  } finally { clearTimeout(timer); }
}

async function reviewHandle(raw, ignoreUserId = "") {
  const handle = String(raw || "").trim().toLowerCase();
  if (!HANDLE_RE.test(handle) || handle.includes("__")) return { handle, status: "invalid" };
  if (isReservedOrBlocked(handle)) return { handle, status: "blocked" };
  if (!adminDb) return { handle, status: "available" };

  const [takenRes, cacheRes] = await Promise.all([
    adminDb.from("profiles").select("id").eq("handle", handle).maybeSingle(),
    adminDb.from("handle_reviews").select("allowed").eq("handle", handle).maybeSingle(),
  ]);
  if (takenRes.error) return { handle, status: "error" };
  if (takenRes.data && takenRes.data.id !== ignoreUserId) return { handle, status: "taken" };
  if (!cacheRes.error && typeof cacheRes.data?.allowed === "boolean") return { handle, status: cacheRes.data.allowed ? "available" : "blocked" };

  try {
    const allowed = await moderateHandle(handle);
    await adminDb.from("handle_reviews").upsert({ handle, allowed, checked_at: new Date().toISOString() }, { onConflict: "handle" });
    return { handle, status: allowed ? "available" : "blocked" };
  } catch { return { handle, status: "error" }; }
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  if (!origin || !host) return true;
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}

async function handleRestV1(req, res, pathname) {
  const auth = await verifyApiToken(req, { adminDb, clientIp: getClientIp(req) });
  if (auth.error) return sendJson(res, auth.status || 401, { error: auth.error });
  if (isRestLimited(auth.userId)) return sendJson(res, 429, { error: "Rate limit exceeded." });
  const origin = getOrigin(req), uid = auth.userId;
  const reply = (out, okStatus = 200, errStatus = 400) => sendJson(res, out.ok ? okStatus : out.status || errStatus, out);

  if (req.method === "GET" && pathname === "/api/v1/projects") return reply(await ws.listProjects(adminDb, uid, { origin }), 200, 500);
  if (req.method === "POST" && pathname === "/api/v1/projects") return reply(await ws.createProject(adminDb, uid, await readJson(req, 4096), origin), 201);
  let m;
  if ((m = pathname.match(/^\/api\/v1\/projects\/([^/]+)$/)) && req.method === "GET") return reply(await ws.getProject(adminDb, uid, decodeURIComponent(m[1]), { includeCode: true, origin }), 200, 404);
  if ((m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bundle$/)) && req.method === "PUT") return reply(await ws.batchUpsert(adminDb, uid, decodeURIComponent(m[1]), await readJson(req, 262_144), origin));
  if ((m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/publish$/)) && req.method === "PUT") return reply(await ws.publishProject(adminDb, uid, decodeURIComponent(m[1]), await readJson(req, 180_000), origin));
  if ((m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/(scenes|assets)\/([^/]+)$/))) {
    const proj = decodeURIComponent(m[1]), isScene = m[2] === "scenes", name = decodeURIComponent(m[3]);
    if (req.method === "PUT") return reply(await (isScene ? ws.upsertScene : ws.upsertAsset)(adminDb, uid, proj, { ...(await readJson(req, 131_072)), name }));
    if (req.method === "DELETE") return reply(await (isScene ? ws.deleteScene : ws.deleteAsset)(adminDb, uid, proj, name));
  }
  return sendJson(res, 404, { error: "Not found." });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const { pathname } = url;

    if (req.method === "GET" && pathname === "/api/health") return sendJson(res, 200, { ok: true });
    if (req.method === "GET" && pathname === "/api/skill.md") {
      const md = ws.buildSkillMd(getOrigin(req));
      res.writeHead(200, { ...SEC_HEADERS, "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400", "Access-Control-Allow-Origin": "*", "Content-Length": Buffer.byteLength(md) });
      return res.end(md);
    }

    if (pathname === "/api/mcp") {
      const mcpHeaders = { ...SEC_HEADERS, "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version" };
      if (req.method === "OPTIONS") { res.writeHead(204, mcpHeaders); return res.end(); }
      return await handleMcpRequest(req, res, { adminDb, clientIp: getClientIp(req), origin: getOrigin(req), readJsonAny, sendJson: (r, s, d, ex = {}) => sendJson(r, s, d, { ...mcpHeaders, ...ex }), securityHeaders: mcpHeaders });
    }
    if (pathname.startsWith("/api/v1/")) return await handleRestV1(req, res, pathname);
    if (!isSameOrigin(req)) return sendJson(res, 403, { error: "Origin not allowed." });

    if (req.method === "GET" && pathname === "/api/catalog") {
      if (!adminDb) return sendJson(res, 200, { games: [] });
      const dim = String(url.searchParams.get("dim") || "").trim().toLowerCase();
      const { data, error } = await adminDb.rpc("get_published_games", {
        p_query: String(url.searchParams.get("q") || "").trim().slice(0, 80),
        p_dimension: dim === "2d" || dim === "3d" ? dim : "",
        p_handle: String(url.searchParams.get("handle") || "").trim().toLowerCase(),
        p_limit: Math.min(48, Math.max(1, Number(url.searchParams.get("limit")) || 24)),
        p_offset: Math.max(0, Number(url.searchParams.get("offset")) || 0),
      });
      return sendJson(res, 200, { games: !error && Array.isArray(data) ? data : [] }, { "Cache-Control": "public, max-age=15, s-maxage=60, stale-while-revalidate=300" });
    }

    let m;
    if (req.method === "GET" && (m = pathname.match(/^\/api\/play\/([^/]+)\/social$/))) {
      const slug = decodeURIComponent(m[1]).trim().toLowerCase();
      if (!slug || !adminDb) return sendJson(res, 404, { error: "Not found." });
      const { data: proj } = await adminDb.from("projects").select("id, status, leaderboard_enabled").eq("slug", slug).maybeSingle();
      if (!proj || proj.status !== "published") return sendJson(res, 404, { error: "Not found." });
      const wantBoard = proj.leaderboard_enabled !== false;
      const [cRes, bRes] = await Promise.all([
        adminDb.rpc("get_project_comments", { p_project_id: proj.id, p_limit: 40, p_offset: 0 }),
        wantBoard ? adminDb.rpc("get_project_leaderboard", { p_project_id: proj.id, p_limit: 20 }) : Promise.resolve({ error: null, data: [] }),
      ]);
      return sendJson(res, 200, { comments: !cRes.error && Array.isArray(cRes.data) ? cRes.data : [], leaderboard: wantBoard && !bRes.error && Array.isArray(bRes.data) ? bRes.data : [] }, { "Cache-Control": "public, max-age=0, s-maxage=5, stale-while-revalidate=15" });
    }

    if (req.method === "POST" && (m = pathname.match(/^\/api\/play\/([^/]+)\/view$/))) {
      const slug = decodeURIComponent(m[1]).trim().toLowerCase();
      const ua = String(req.headers["user-agent"] || "").slice(0, 200);
      if (!slug || !adminDb || BOT_UA_RE.test(ua)) return sendJson(res, 200, { counted: false });
      const ip = getClientIp(req);
      if (isPlayLimited(ip)) return sendJson(res, 429, { counted: false });
      const uid = await verifySessionJwt(req, { backendUrl: BACKEND_URL, backendKey: BACKEND_KEY }).catch(() => null);
      const viewerKey = uid ? `u:${uid}` : "a:" + createHash("sha256").update(`${ip}|${ua}|${new Date().toISOString().slice(0, 10)}|${BACKEND_KEY || "temp"}`).digest("hex").slice(0, 48);
      const { data, error } = await adminDb.rpc("record_project_play", { p_slug: slug, p_viewer_key: viewerKey });
      if (error) return sendJson(res, 200, { counted: false });
      const row = Array.isArray(data) ? data[0] : data;
      return sendJson(res, 200, { counted: Boolean(row?.counted), play_count: Number(row?.play_count ?? 0) });
    }

    if (req.method === "GET" && (m = pathname.match(/^\/api\/play\/([^/]+)$/))) {
      const slug = decodeURIComponent(m[1]).trim().toLowerCase();
      if (!slug || !adminDb) return sendJson(res, 404, { error: "Not found." });
      const { data, error } = await adminDb.rpc("get_playable_game", { p_slug: slug });
      if (error || !data || data.status !== "published") return sendJson(res, 404, { error: "Not found." });
      return sendJson(
        res,
        200,
        { game: { ...data, scenes: (data.scenes || []).map((s) => ({ ...s, code: decodeStored("scene", s.code) })), assets: (data.assets || []).map((a) => ({ ...a, content: decodeStored(a.kind, a.content) })) } },
        { "Cache-Control": "public, max-age=15, s-maxage=60, stale-while-revalidate=300" }
      );
    }

    if (req.method === "POST" && pathname === "/api/check-handle") {
      if (isRateLimited(getClientIp(req))) return sendJson(res, 429, { status: "rate_limited" });
      const { status } = await reviewHandle((await readJson(req, 1024)).candidate);
      return sendJson(res, status === "error" ? 503 : 200, { status });
    }

    if (req.method === "POST" && (pathname === "/api/claim-handle" || pathname === "/api/update-handle")) {
      if (isRateLimited(getClientIp(req))) return sendJson(res, 429, { error: "Too many requests." });
      if (!adminDb) return sendJson(res, 503, { error: "Backend not configured." });
      const body = await readJson(req, 1024);
      const uid = await verifySessionJwt(req, { backendUrl: BACKEND_URL, backendKey: BACKEND_KEY });
      if (!uid) return sendJson(res, 401, { error: "Sign in required." });
      const isUpdate = pathname === "/api/update-handle";

      const { data: existing } = await adminDb.from("profiles").select("id, handle, avatar_color").eq("id", uid).maybeSingle();
      if (!isUpdate && existing) return sendJson(res, 200, { profile: existing });

      const result = await reviewHandle(body.handle, isUpdate ? uid : "");
      if (result.status !== "available") return sendJson(res, result.status === "taken" ? 409 : 400, { status: result.status, error: "Not available." });

      if (isUpdate && existing) {
        const patch = { handle: result.handle, display_name: result.handle };
        if (typeof body.avatar_color === "string" && /^[a-z0-9_-]{0,24}$/i.test(body.avatar_color)) patch.avatar_color = body.avatar_color.toLowerCase();
        const { data: updated, error } = await adminDb.from("profiles").update(patch).eq("id", uid).select("id, handle, avatar_color").single();
        return error ? sendJson(res, 409, { error: "Not available." }) : sendJson(res, 200, { profile: updated });
      }
      if (body.acceptedTerms !== true) return sendJson(res, 400, { error: "Accept Terms & Privacy to continue." });
      const docVersion = typeof body.termsVersion === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.termsVersion) ? body.termsVersion : LEGAL_VERSION;
      const { error: consentErr } = await adminDb
        .from("legal_acceptances")
        .upsert({ user_id: uid, doc_version: docVersion, age_confirmed: true, accepted_at: new Date().toISOString() }, { onConflict: "user_id,doc_version" });
      if (consentErr) return sendJson(res, 500, { error: "Could not record consent." });
      const { data: created, error } = await adminDb.from("profiles").insert({ id: uid, handle: result.handle, display_name: result.handle }).select("id, handle, avatar_color").single();
      return error ? sendJson(res, 409, { error: "Not available." }) : sendJson(res, 201, { profile: created });
    }

    if (pathname === "/api/tokens" || pathname.startsWith("/api/tokens/")) {
      return await handleTokensRoute(req, res, pathname, { adminDb, backendUrl: BACKEND_URL, backendKey: BACKEND_KEY, readJson, sendJson });
    }
    return sendJson(res, 404, { error: "Not found." });
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || "Error." });
    else if (!res.writableEnded) res.end();
  }
});

server.requestTimeout = 20_000;
server.headersTimeout = 12_000;
server.listen(PORT, HOST, () => console.log(`api server listening on ${HOST}:${PORT}`));
