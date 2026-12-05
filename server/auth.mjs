/* server/auth.mjs — Session JWT verification + revocable SHA-256 Personal Access Tokens (tmp_...) */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createClient } from "@aws-amplifygen3/backend-client-js";
import { createRateLimiter } from "./rate-limit.mjs";

const TOKEN_PREFIX = "tmp_";
const MAX_ACTIVE_TOKENS = 10;
const LAST_USED_THROTTLE_MS = 5 * 60_000;
const isTokenCrudLimited = createRateLimiter({ perMin: 12, perHour: 60 });
const isAuthFailLimited = createRateLimiter({ perMin: 20, perHour: 100 });

export const hashApiToken = (token) => createHash("sha256").update(String(token || ""), "utf8").digest("hex");

function safeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try { return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex")); } catch { return false; }
}

export async function verifySessionJwt(req, { backendUrl, backendKey }) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ") || !backendUrl || !backendKey) return null;
  const token = auth.slice(7).trim();
  if (!token || token.startsWith(TOKEN_PREFIX) || token.length > 4096) return null;
  const { data, error } = await createClient(backendUrl, backendKey, { webTokenProvider: () => token }).rpc("whoami");
  return !error && typeof data === "string" && data ? data : null;
}

export async function verifyApiToken(req, { adminDb, clientIp }) {
  if (!adminDb) return { error: "Backend not configured.", status: 503 };
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return { error: "Missing Authorization: Bearer <tmp_...> API key.", status: 401 };
  const raw = auth.slice(7).trim();
  if (!raw.startsWith(TOKEN_PREFIX) || raw.length < 32 || raw.length > 128) {
    return isAuthFailLimited(clientIp) ? { error: "Too many failed auth attempts.", status: 429 } : { error: "Invalid API key format. Keys start with tmp_.", status: 401 };
  }

  const digest = hashApiToken(raw);
  const { data, error } = await adminDb.from("api_tokens").select("id, owner_id, token_hash, last_used_at").eq("token_hash", digest).is("revoked_at", null).maybeSingle();
  if (error) return { error: "Could not verify API key right now.", status: 503 };
  if (!data || !safeHexEqual(data.token_hash, digest)) {
    return isAuthFailLimited(clientIp) ? { error: "Too many failed auth attempts.", status: 429 } : { error: "API key is invalid or revoked.", status: 401 };
  }

  const lastMs = data.last_used_at ? Date.parse(data.last_used_at) : 0;
  if (!lastMs || Date.now() - lastMs > LAST_USED_THROTTLE_MS) {
    adminDb.from("api_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id).then(() => {}, () => {});
  }
  return { userId: data.owner_id, tokenId: data.id };
}

export async function handleTokensRoute(req, res, pathname, { adminDb, backendUrl, backendKey, readJson, sendJson }) {
  if (!adminDb) return sendJson(res, 503, { error: "Backend not configured." });
  const userId = await verifySessionJwt(req, { backendUrl, backendKey });
  if (!userId) return sendJson(res, 401, { error: "Sign in required." });
  if (isTokenCrudLimited(userId)) return sendJson(res, 429, { error: "Too many key requests." });

  if (req.method === "GET" && pathname === "/api/tokens") {
    const { data, error } = await adminDb.from("api_tokens").select("id, name, token_prefix, created_at, last_used_at").eq("owner_id", userId).is("revoked_at", null).order("created_at", { ascending: false }).limit(MAX_ACTIVE_TOKENS);
    return error ? sendJson(res, 500, { error: "Could not load API keys." }) : sendJson(res, 200, { tokens: data || [] });
  }

  if (req.method === "POST" && pathname === "/api/tokens") {
    let body;
    try { body = await readJson(req, 1024); } catch (err) { return sendJson(res, err.status || 400, { error: err.message }); }
    const [profRes, existingRes] = await Promise.all([
      adminDb.from("profiles").select("id").eq("id", userId).maybeSingle(),
      adminDb.from("api_tokens").select("id").eq("owner_id", userId).is("revoked_at", null),
    ]);
    if (profRes.error || !profRes.data) return sendJson(res, 403, { error: "Claim a username before creating API keys." });
    if (existingRes.error) return sendJson(res, 500, { error: "Could not check existing API keys." });
    if ((existingRes.data || []).length >= MAX_ACTIVE_TOKENS) return sendJson(res, 400, { error: `Maximum of ${MAX_ACTIVE_TOKENS} active API keys reached.` });

    const plaintext = TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const { data: created, error } = await adminDb
      .from("api_tokens")
      .insert({ owner_id: userId, name: String(body.name || "Agent key").trim().slice(0, 60) || "Agent key", token_prefix: plaintext.slice(0, 12), token_hash: hashApiToken(plaintext) })
      .select("id, name, token_prefix, created_at, last_used_at")
      .single();
    return error || !created ? sendJson(res, 500, { error: "Could not create API key." }) : sendJson(res, 201, { token: plaintext, key: created });
  }

  const m = req.method === "DELETE" ? pathname.match(/^\/api\/tokens\/([0-9a-f-]{36})$/i) : null;
  if (m) {
    const { data, error } = await adminDb.from("api_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", m[1]).eq("owner_id", userId).is("revoked_at", null).select("id").maybeSingle();
    if (error) return sendJson(res, 500, { error: "Could not revoke API key." });
    return data ? sendJson(res, 200, { revoked: true, id: m[1] }) : sendJson(res, 404, { error: "API key not found." });
  }
  return sendJson(res, 404, { error: "Not found." });
}
