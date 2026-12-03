/* server/index.mjs
 * Minimal Node.js HTTP server for /api routes on AWS Amplify Gen 3.
 * Powers AI-backed kid-safe username moderation (Amazon Nova Micro + Postgres cache)
 * and verified profile claiming (cannot be bypassed from the browser).
 */
import http from "node:http";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { createClient } from "@aws-amplifygen3/backend-client-js";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const REGION = process.env.BEDROCK_REGION || process.env.AWS_REGION || "us-east-2";
const MODEL_ID = process.env.AI_MODERATION_MODEL_ID || "us.amazon.nova-micro-v1:0";
const BACKEND_URL = process.env.AMPLIFY_BACKEND_URL || "";
const BACKEND_KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || "";

const HANDLE_RE = /^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/;

const RESERVED = new Set([
  "admin", "administrator", "admins", "mod", "moderator", "moderators",
  "staff", "support", "help", "helpdesk", "official", "system", "root", "sysadmin",
  "owner", "founder", "team", "security", "abuse", "trust", "safety", "verify", "verified",
  "temp", "amplify", "aws", "amazon", "google", "github", "twitter", "openai", "anthropic",
  "studio", "profile", "profiles", "user", "users", "account", "accounts", "settings",
  "follows", "follower", "followers", "following", "game", "games", "play", "analytics",
  "explore", "discover", "trending", "search", "home", "feed", "notifications", "messages",
  "login", "logout", "signin", "signout", "signup", "register", "auth", "oauth", "callback",
  "api", "rest", "rpc", "health", "status", "docs", "blog", "about", "terms", "privacy",
  "legal", "dmca", "copyright", "report", "null", "undefined", "none", "anonymous", "guest",
  "deleted", "banned", "suspended", "everyone", "here", "all",
]);

const MODERATION_PROMPT = [
  "You are a strict username moderator for an all-ages, kid-friendly (ages 8+) gaming platform.",
  "Inspect the candidate username carefully for ANY inappropriate, controversial, or unsafe meaning, including:",
  "- profanity, vulgarity, slurs, hate speech, insults, or harassment",
  "- sexual, anatomical, or crude phrases or compounds without spaces (e.g. suckmyballs, lickmytoes, eatmybutt, sendnudes, deeznuts, bigboobs)",
  "- disguised phonetic puns, leetspeak, letter swaps, or interleaved digits (e.g. bendover, mikehunt, hughjass, nickgurr, moelester, ligma, f1u2c3k, n1gg3r, niqqa, 69, 420, 1488)",
  "- drugs, alcohol, vaping, self-harm, suicide, violence, gore, predators, grooming, or illegal acts",
  "- controversial political figures, elections, ideologies, wars, extremist groups, or divisive slogans",
  "- impersonation of staff, moderators, or platform brands",
  "Allow ordinary kid-friendly, creative, or gaming usernames even when a harmless English word accidentally contains letters from another word (e.g. basketball_pro, butterfly_dev, button_mash, skilled_gamer, classic_gamer, cockpit_sim, trumpet_hero, grape_soda, document_dev, bob1969).",
  "When in doubt, choose BLOCK.",
  "Reply with ONLY a single word: ALLOW or BLOCK.",
].join("\n");

// Clients initialized once outside request handlers for container reuse.
const bedrock = new BedrockRuntimeClient({ region: REGION });
const adminDb = BACKEND_URL
  ? createClient(BACKEND_URL, { awsCredentialsProvider: fromNodeProviderChain() })
  : null;

// Simple in-memory per-IP rate limiter (25/min, 120/hr).
const rateHits = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const hourAgo = now - 3_600_000;
  const minAgo = now - 60_000;
  const list = (rateHits.get(ip) || []).filter((t) => t > hourAgo);
  const recentMin = list.filter((t) => t > minAgo).length;
  if (recentMin >= 25 || list.length >= 120) {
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
  if (typeof xff === "string" && xff.length > 0) return xff.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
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

function normalizeHandle(raw) {
  return String(raw || "").trim().toLowerCase();
}

function isShapeValid(h) {
  return HANDLE_RE.test(h) && !h.includes("__");
}

function isReserved(h) {
  const stripped = h.replace(/_/g, "");
  if (RESERVED.has(h) || RESERVED.has(stripped)) return true;
  for (const part of h.split("_")) {
    if (part === "admin" || part === "moderator" || part === "official" || part === "staff" || part === "support" || part === "sysadmin") {
      return true;
    }
  }
  return false;
}

async function moderateWithNovaMicro(handle) {
  const out = await bedrock.send(
    new ConverseCommand({
      modelId: MODEL_ID,
      system: [{ text: MODERATION_PROMPT }],
      messages: [
        {
          role: "user",
          content: [{ text: `Candidate username: ${handle}` }],
        },
      ],
      inferenceConfig: {
        maxTokens: 4,
        temperature: 0,
      },
    })
  );
  const raw = out.output?.message?.content?.[0]?.text || "";
  const verdict = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  // Fail-closed: only exact ALLOW passes.
  return verdict === "ALLOW";
}

async function reviewHandle(raw) {
  const handle = normalizeHandle(raw);
  if (!isShapeValid(handle)) return { handle, status: "invalid" };
  if (isReserved(handle)) return { handle, status: "blocked" };
  if (!adminDb) return { handle, status: "error" };

  // 1. Check availability in profiles first (free, fast)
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

  // 2. Check cached AI moderation verdict (free, fast)
  const { data: cached, error: cacheErr } = await adminDb
    .from("handle_reviews")
    .select("allowed")
    .eq("handle", handle)
    .maybeSingle();
  if (!cacheErr && cached && typeof cached.allowed === "boolean") {
    return { handle, status: cached.allowed ? "available" : "blocked" };
  }

  // 3. Call Amazon Nova Micro and cache the verdict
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

  const userClient = createClient(BACKEND_URL, BACKEND_KEY, {
    webTokenProvider: () => token,
  });
  const { data, error } = await userClient.rpc("whoami");
  if (error || typeof data !== "string" || !data) return null;
  return data;
}

function isSameOriginIfPresent(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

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
      const body = await readJson(req);
      const result = await reviewHandle(body.candidate);
      if (result.status === "error") {
        return sendJson(res, 503, { status: "error", error: "Could not check username right now." });
      }
      return sendJson(res, 200, { status: result.status });
    } catch (err) {
      return sendJson(res, 400, { status: "invalid", error: err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/claim-handle") {
    if (isRateLimited(getClientIp(req))) {
      return sendJson(res, 429, { error: "Too many requests. Try again in a moment." });
    }
    if (!adminDb) {
      return sendJson(res, 503, { error: "Backend not configured." });
    }
    try {
      const userId = await verifyBearerUser(req);
      if (!userId) {
        return sendJson(res, 401, { error: "Sign in required." });
      }

      const { data: existing } = await adminDb
        .from("profiles")
        .select("id, handle, display_name, bio")
        .eq("id", userId)
        .maybeSingle();
      if (existing) {
        return sendJson(res, 200, { profile: existing });
      }

      const body = await readJson(req);
      const result = await reviewHandle(body.handle);
      if (result.status === "taken") {
        return sendJson(res, 409, { status: "taken", error: "That username is already taken." });
      }
      if (result.status === "blocked") {
        return sendJson(res, 400, { status: "blocked", error: "That username isn't allowed." });
      }
      if (result.status === "invalid") {
        return sendJson(res, 400, { status: "invalid", error: "Use 3-24 lowercase letters, numbers, or single underscores." });
      }
      if (result.status !== "available") {
        return sendJson(res, 503, { status: "error", error: "Could not verify username right now. Try again in a moment." });
      }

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

  return sendJson(res, 404, { error: "Not found." });
});

server.listen(PORT, HOST, () => {
  console.log(`api server listening on ${HOST}:${PORT}`);
});
