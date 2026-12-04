/* server/index.mjs
 * Hardened Node.js HTTP server for /api routes on AWS Amplify Gen 3.
 * Powers username moderation (Llama 3.1 8B Fast / Nova Micro with Postgres cache),
 * server-verified profile creation, and the Studio Ergo AI agent.
 */
import http from "node:http";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { createClient } from "@aws-amplifygen3/backend-client-js";
import { handleStudioAgent } from "./agent.mjs";
import { createRateLimiter } from "./rate-limit.mjs";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const REGION = process.env.BEDROCK_REGION || process.env.AWS_REGION || "us-east-2";
const MODEL_ID = process.env.AI_MODERATION_MODEL_ID || "us.amazon.nova-micro-v1:0";
const MODERATION_API_URL = String(process.env.LLM_BASE_URL || "").trim().replace(/\/+$/, "");
const MODERATION_API_KEY = String(process.env.LLM_API_KEY || "").trim();
const MODERATION_API_MODEL = String(
  process.env.LLM_MODERATION_MODEL || "@cf/meta/llama-3.1-8b-instruct-fast"
).trim();
const MODERATION_CACHE_SINCE = Date.parse("2026-12-04T23:15:30Z");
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
  "All-ages username filter for a game platform. Reply with ONLY one word: ALLOW or BLOCK.\n" +
  "ALLOW normal names (first/last names, ordinary words, gamer tags, numbers) and harmless words that happen to contain substrings (like basketball, classic, cockpit, grape).\n" +
  "BLOCK profanity/swears, slurs, hate/Nazi terms, explicit sexual terms or crude puns (69, porn, genitals, phonetic dirty puns), illegal drugs (420, meth, cocaine, weed), violence/self-harm, or predators.\n" +
  "When a username looks like a normal person's name or benign tag, reply ALLOW.";

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

const bedrock = new BedrockRuntimeClient({
  region: REGION,
  maxAttempts: 4,
  retryMode: "adaptive",
});
const adminDb = BACKEND_URL
  ? createClient(BACKEND_URL, { awsCredentialsProvider: fromNodeProviderChain() })
  : null;

const isRateLimited = createRateLimiter({ perMin: 25, perHour: 120, maxEntries: 5000 });

function stripPort(addr) {
  const s = String(addr || "").trim();
  if (!s) return "";
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    return end > 1 ? s.slice(1, end) : s;
  }
  const parts = s.split(":");
  return parts.length === 2 ? parts[0] : s;
}

function getClientIp(req) {
  const cfViewer = req.headers["cloudfront-viewer-address"];
  if (typeof cfViewer === "string" && cfViewer.trim()) {
    return stripPort(cfViewer);
  }
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    // CloudFront appends the trusted viewer IP on the right; avoid trusting spoofed leftmost entries.
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length >= 2) return hops[hops.length - 2];
    if (hops.length === 1) return hops[0];
  }
  return req.socket?.remoteAddress || "unknown";
}

function sendJson(res, status, data) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function makeHttpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function readJson(req, maxBytes = 2048) {
  return new Promise((resolve, reject) => {
    if (req.readableEnded) return resolve({});
    const chunks = [];
    let size = 0;
    let settled = false;
    let tooLarge = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        req.resume();
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      if (tooLarge) return fail(makeHttpError("Request body too large.", 413));
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        const parsed = text ? JSON.parse(text) : {};
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return fail(makeHttpError("JSON body must be an object.", 400));
        }
        settled = true;
        resolve(parsed);
      } catch {
        fail(makeHttpError("Invalid JSON body.", 400));
      }
    });

    req.on("error", () => fail(makeHttpError("Request stream error.", 400)));
  });
}

function isReserved(h) {
  return RESERVED.has(h) || RESERVED.has(h.replace(/_/g, "")) || h.split("_").some((p) => STAFF_PARTS.has(p));
}

async function moderateWithAi(handle) {
  if (MODERATION_API_URL && MODERATION_API_KEY) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`${MODERATION_API_URL}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${MODERATION_API_KEY}`,
        },
        body: JSON.stringify({
          model: MODERATION_API_MODEL,
          messages: [
            { role: "system", content: MODERATION_PROMPT },
            { role: "user", content: `Username: ${handle}` },
          ],
          max_tokens: 4,
          temperature: 0,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`Moderation HTTP ${res.status}`);
      const data = await res.json();
      const verdict = String(data?.choices?.[0]?.message?.content || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z]/g, "");
      return verdict.startsWith("ALLOW");
    } finally {
      clearTimeout(timer);
    }
  }

  const out = await bedrock.send(
    new ConverseCommand({
      modelId: MODEL_ID,
      system: [{ text: MODERATION_PROMPT }],
      messages: [{ role: "user", content: [{ text: `Username: ${handle}` }] }],
      inferenceConfig: { maxTokens: 4, temperature: 0 },
    })
  );
  const verdict = (out.output?.message?.content?.[0]?.text || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  return verdict.startsWith("ALLOW");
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
    .select("allowed, checked_at")
    .eq("handle", handle)
    .maybeSingle();
  const checkedMs = cached?.checked_at ? Date.parse(cached.checked_at) : 0;
  if (!cacheErr && cached && typeof cached.allowed === "boolean" && checkedMs >= MODERATION_CACHE_SINCE) {
    return { handle, status: cached.allowed ? "available" : "blocked" };
  }

  try {
    const allowed = await moderateWithAi(handle);
    await adminDb
      .from("handle_reviews")
      .upsert({ handle, allowed, checked_at: new Date().toISOString() }, { onConflict: "handle" });
    return { handle, status: allowed ? "available" : "blocked" };
  } catch (err) {
    console.error("ai moderation error:", err?.name || err?.message || err);
    return { handle, status: "error" };
  }
}

async function verifyBearerUser(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ") || !BACKEND_URL || !BACKEND_KEY) return null;
  const token = auth.slice(7).trim();
  if (!token || token.length > 4096) return null;

  const userClient = createClient(BACKEND_URL, BACKEND_KEY, { webTokenProvider: () => token });
  const { data, error } = await userClient.rpc("whoami");
  return !error && typeof data === "string" && data ? data : null;
}

function isSameOriginIfPresent(req) {
  const { origin, host } = req.headers;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host.toLowerCase() === String(host).toLowerCase();
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    let pathname;
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      return sendJson(res, 400, { error: "Invalid request URL." });
    }

    if (req.method === "GET" && pathname === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        region: REGION,
        model: MODERATION_API_URL && MODERATION_API_KEY ? MODERATION_API_MODEL : MODEL_ID,
      });
    }
    if (!isSameOriginIfPresent(req)) {
      return sendJson(res, 403, { error: "Origin not allowed." });
    }

    if (req.method === "POST" && pathname === "/api/check-handle") {
      if (isRateLimited(getClientIp(req))) {
        return sendJson(res, 429, { status: "rate_limited", error: "Slow down and try again in a moment." });
      }
      try {
        const body = await readJson(req, 1024);
        const { status } = await reviewHandle(body.candidate);
        return status === "error"
          ? sendJson(res, 503, { status: "error", error: "Could not check username right now." })
          : sendJson(res, 200, { status });
      } catch (err) {
        return sendJson(res, err.status || 400, { status: "invalid", error: err.message });
      }
    }

    if (req.method === "POST" && pathname === "/api/claim-handle") {
      if (isRateLimited(getClientIp(req))) {
        return sendJson(res, 429, { error: "Too many requests. Try again in a moment." });
      }
      if (!adminDb) return sendJson(res, 503, { error: "Backend not configured." });
      try {
        const body = await readJson(req, 1024);
        const userId = await verifyBearerUser(req);
        if (!userId) return sendJson(res, 401, { error: "Sign in required." });

        const { data: existing } = await adminDb
          .from("profiles")
          .select("id, handle")
          .eq("id", userId)
          .maybeSingle();
        if (existing) return sendJson(res, 200, { profile: existing });

        const result = await reviewHandle(body.handle);
        if (result.status === "taken") return sendJson(res, 409, { status: "taken", error: "That username is already taken." });
        if (result.status === "blocked") return sendJson(res, 400, { status: "blocked", error: "That username isn't allowed." });
        if (result.status === "invalid") return sendJson(res, 400, { status: "invalid", error: "Use 3-24 lowercase letters, numbers, or single underscores." });
        if (result.status !== "available") return sendJson(res, 503, { status: "error", error: "Could not verify username right now. Try again in a moment." });

        const { data: created, error: insErr } = await adminDb
          .from("profiles")
          .insert({ id: userId, handle: result.handle, display_name: result.handle })
          .select("id, handle")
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
        return sendJson(res, err.status || 400, { error: err.message });
      }
    }

    if (req.method === "POST" && pathname === "/api/studio/agent") {
      return await handleStudioAgent(req, res, {
        bedrock,
        adminDb,
        verifyBearerUser,
        readJson,
        sendJson,
        securityHeaders: SECURITY_HEADERS,
      });
    }

    return sendJson(res, 404, { error: "Not found." });
  } catch (err) {
    console.error("unhandled server error:", err?.name || err?.message || err);
    if (!res.headersSent) sendJson(res, 500, { error: "Internal server error." });
    else if (!res.writableEnded) res.end();
  }
});

server.requestTimeout = 60_000;
server.headersTimeout = 15_000;

server.listen(PORT, HOST, () => {
  console.log(`api server listening on ${HOST}:${PORT}`);
});
