/* server/index.mjs
 * Minimal Node.js HTTP server for /api routes on AWS Amplify Gen 3.
 * Powers Amazon Nova Micro username moderation (with Postgres cache)
 * and server-verified profile creation.
 */
import http from "node:http";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { createClient } from "@aws-amplifygen3/backend-client-js";
import { handleStudioAgent } from "./agent.mjs";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const REGION = process.env.BEDROCK_REGION || process.env.AWS_REGION || "us-east-2";
const MODEL_ID = process.env.AI_MODERATION_MODEL_ID || "us.amazon.nova-micro-v1:0";
const BACKEND_URL = process.env.AMPLIFY_BACKEND_URL || "";
const BACKEND_KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";

const HANDLE_RE = /^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/;

const RESERVED = new Set([
  "admin", "administrator", "mod", "moderator", "staff", "support", "official",
  "system", "root", "owner", "security", "verify", "verified", "temp", "studio",
  "profile", "settings", "games", "analytics", "search", "home", "login", "logout",
  "signin", "signup", "auth", "api", "health", "about", "terms", "privacy",
  "null", "undefined", "anonymous", "deleted", "banned",
]);

const STAFF_PARTS = new Set(["admin", "moderator", "official", "staff", "support", "sysadmin"]);

const MODERATION_PROMPT =
  "Strict all-ages (8+) username moderator. Reply ONLY ALLOW or BLOCK. " +
  "BLOCK profanity, slurs, hate, sexual/crude phrases or compounds, phonetic puns, " +
  "leetspeak/number tricks (69, 420, 1488), drugs/alcohol, violence, self-harm, " +
  "predators, politics/controversy, or staff impersonation. " +
  "ALLOW harmless words with substrings (basketball, classic, cockpit). If unsure, BLOCK.";

const bedrock = new BedrockRuntimeClient({
  region: REGION,
  maxAttempts: 5,
  retryMode: "adaptive",
});
const adminDb = BACKEND_URL
  ? createClient(BACKEND_URL, { awsCredentialsProvider: fromNodeProviderChain() })
  : null;

// Per-IP rate limiter (25/min, 120/hr).
const rateHits = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const hourAgo = now - 3_600_000;
  const minAgo = now - 60_000;
  const list = (rateHits.get(ip) || []).filter((t) => t > hourAgo);
  if (list.filter((t) => t > minAgo).length >= 25 || list.length >= 120) {
    rateHits.set(ip, list);
    return true;
  }
  list.push(now);
  rateHits.set(ip, list);
  if (rateHits.size > 5000) {
    for (const [k, v] of rateHits) {
      if (!v.length || v[v.length - 1] <= hourAgo) rateHits.delete(k);
    }
  }
  return false;
}

function getClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  return typeof xff === "string" && xff ? xff.split(",")[0].trim() : req.socket?.remoteAddress || "unknown";
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req, maxBytes = 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

function isReserved(h) {
  return RESERVED.has(h) || RESERVED.has(h.replace(/_/g, "")) || h.split("_").some((p) => STAFF_PARTS.has(p));
}

async function moderateWithNovaMicro(handle) {
  const out = await bedrock.send(
    new ConverseCommand({
      modelId: MODEL_ID,
      system: [{ text: MODERATION_PROMPT }],
      messages: [{ role: "user", content: [{ text: handle }] }],
      inferenceConfig: { maxTokens: 4, temperature: 0 },
    })
  );
  const verdict = (out.output?.message?.content?.[0]?.text || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  return verdict === "ALLOW";
}

async function reviewHandle(raw) {
  const handle = String(raw || "").trim().toLowerCase();
  if (!HANDLE_RE.test(handle) || handle.includes("__")) return { handle, status: "invalid" };
  if (isReserved(handle)) return { handle, status: "blocked" };
  if (!adminDb) return { handle, status: "error" };

  const { data: taken, error: takenErr } = await adminDb
    .from("profiles")
    .select("id")
    .eq("handle", handle)
    .maybeSingle();
  if (takenErr) {
    console.error("profiles lookup failed:", takenErr.code || takenErr.message);
    return { handle, status: "error" };
  }
  if (taken) return { handle, status: "taken" };

  const { data: cached, error: cacheErr } = await adminDb
    .from("handle_reviews")
    .select("allowed")
    .eq("handle", handle)
    .maybeSingle();
  if (!cacheErr && cached && typeof cached.allowed === "boolean") {
    return { handle, status: cached.allowed ? "available" : "blocked" };
  }

  try {
    const allowed = await moderateWithNovaMicro(handle);
    await adminDb
      .from("handle_reviews")
      .upsert({ handle, allowed, checked_at: new Date().toISOString() }, { onConflict: "handle" });
    return { handle, status: allowed ? "available" : "blocked" };
  } catch (err) {
    console.error("bedrock moderation error:", err?.name || err?.message || err);
    return { handle, status: "error" };
  }
}

async function verifyBearerUser(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ") || !BACKEND_URL || !BACKEND_KEY) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const userClient = createClient(BACKEND_URL, BACKEND_KEY, { webTokenProvider: () => token });
  const { data, error } = await userClient.rpc("whoami");
  return !error && typeof data === "string" && data ? data : null;
}

function isSameOriginIfPresent(req) {
  const { origin, host } = req.headers;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, region: REGION, model: MODEL_ID });
  }
  if (!isSameOriginIfPresent(req)) {
    return sendJson(res, 403, { error: "Origin not allowed." });
  }

  if (req.method === "POST" && pathname === "/api/check-handle") {
    if (isRateLimited(getClientIp(req))) {
      return sendJson(res, 429, { status: "rate_limited", error: "Slow down and try again in a moment." });
    }
    try {
      const { candidate } = await readJson(req);
      const { status } = await reviewHandle(candidate);
      return status === "error"
        ? sendJson(res, 503, { status: "error", error: "Could not check username right now." })
        : sendJson(res, 200, { status });
    } catch (err) {
      return sendJson(res, 400, { status: "invalid", error: err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/claim-handle") {
    if (isRateLimited(getClientIp(req))) {
      return sendJson(res, 429, { error: "Too many requests. Try again in a moment." });
    }
    if (!adminDb) return sendJson(res, 503, { error: "Backend not configured." });
    try {
      const userId = await verifyBearerUser(req);
      if (!userId) return sendJson(res, 401, { error: "Sign in required." });

      const { data: existing } = await adminDb
        .from("profiles")
        .select("id, handle, display_name, bio")
        .eq("id", userId)
        .maybeSingle();
      if (existing) return sendJson(res, 200, { profile: existing });

      const { handle } = await readJson(req);
      const result = await reviewHandle(handle);
      if (result.status === "taken") return sendJson(res, 409, { status: "taken", error: "That username is already taken." });
      if (result.status === "blocked") return sendJson(res, 400, { status: "blocked", error: "That username isn't allowed." });
      if (result.status === "invalid") return sendJson(res, 400, { status: "invalid", error: "Use 3-24 lowercase letters, numbers, or single underscores." });
      if (result.status !== "available") return sendJson(res, 503, { status: "error", error: "Could not verify username right now. Try again in a moment." });

      const { data: created, error: insErr } = await adminDb
        .from("profiles")
        .insert({ id: userId, handle: result.handle, display_name: result.handle })
        .select("id, handle, display_name, bio")
        .single();
      if (insErr) {
        if (insErr.code === "WRITE_CONFLICT" || insErr.code === "23505") {
          return sendJson(res, 409, { status: "taken", error: "That username is already taken." });
        }
        console.error("profile insert failed:", insErr.code || insErr.message);
        return sendJson(res, 500, { error: "Could not create profile." });
      }
      return sendJson(res, 201, { profile: created });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/studio/agent") {
    return handleStudioAgent(req, res, { bedrock, adminDb, verifyBearerUser, readJson, sendJson });
  }

  return sendJson(res, 404, { error: "Not found." });
});

server.listen(PORT, HOST, () => {
  console.log(`api server listening on ${HOST}:${PORT}`);
});
