/* src/runtime.js
 * Lean 2D (Canvas) & 3D (Three.js r170) sandboxed game runtime shared by Studio & /play/:slug.
 * Automatically activates optional Unity Scene Viewport plugin (__VP) when running inside Studio.
 */
import { toSpriteUrl } from "../shared/codec.mjs";
import { playWebAudioSpec } from "./audio.js";

export default async function boot(THREE) {
  let consoleBurst = 0, consoleWindowStart = 0;
  const post = (type, extra = {}) => { try { window.parent.postMessage({ __studio: true, type, ...extra }, "*"); } catch (_) {} };
  const postConsole = (level, text) => {
    const now = performance.now();
    if (now - consoleWindowStart > 1000) { consoleWindowStart = now; consoleBurst = 0; }
    if (++consoleBurst <= 40) post("console", { level, text: String(text || "").slice(0, 800) });
  };

  const errLine = (err) => {
    const m = String(err?.stack || "").match(/(?:<anonymous>|Function):(\d+):(\d+)/);
    return m ? ` (line ${Math.max(1, Number(m[1]) - 3)})` : "";
  };
  const fmt = (args) =>
    args.map((v) => {
      if (v instanceof Error) return `${v.message}${errLine(v)}`;
      if (typeof v === "object" && v !== null) { try { return JSON.stringify(v); } catch { return String(v); } }
      return String(v);
    }).join(" ");

  for (const lvl of ["log", "warn", "error"]) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...args) => { orig(...args); postConsole(lvl, fmt(args)); };
  }

  const data = JSON.parse(document.getElementById("__game_data")?.textContent || "{}");
  const canvas = document.getElementById("stage");
  const hudL = document.getElementById("hud-l");
  const hudR = document.getElementById("hud-r");
  const errBox = document.getElementById("err-overlay");
  const errTitle = document.getElementById("err-title");
  const errMsg = document.getElementById("err-msg");
  const errRetry = document.getElementById("err-retry");

  const showErr = (title, detail) => {
    if (!errBox) return;
    errTitle.textContent = title || "Runtime Error";
    errMsg.textContent = detail || "Something went wrong.";
    errBox.classList.add("is-open");
  };
  const clearErr = () => errBox?.classList.remove("is-open");

  window.addEventListener("error", (e) => postConsole("error", `${e.message || "Runtime error"}${e.lineno ? ` (line ${e.lineno})` : ""}`));
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    postConsole("error", r instanceof Error ? `${r.message}${errLine(r)}` : String(r || "Unhandled rejection"));
  });

  if (data.dimension === "3d" && !THREE) {
    const msg = "Could not load Three.js 3D engine (check your internet connection).";
    postConsole("error", msg);
    showErr("3D Engine Unavailable", msg);
    post("ready");
    return;
  }

  const sprites = new Map(), textures = new Map(), assetRaw = new Map(), soundSpecs = new Map();
  const jsonData = new Map(), materialsSpec = new Map(), scriptsCode = new Map(), scriptCache = new Map();
  const scriptLoading = new Set(), sceneMap = new Map();
  const saveStore = Object.assign(Object.create(null), data.saved || {});

  let audioCtx = null, masterGain = null, isMuted = Boolean(data.muted);
  function ensureAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      audioCtx = new AC();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = isMuted ? 0 : 1;
      masterGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  function setMuted(next) {
    isMuted = Boolean(next);
    if (masterGain && audioCtx) masterGain.gain.setValueAtTime(isMuted ? 0 : 1, audioCtx.currentTime);
  }
  function playSfx(spec, opts = {}) {
    if (isMuted || !spec || (g.isEditing && g.paused)) return;
    const ac = ensureAudio();
    if (!ac || !masterGain) return;
    const run = () => playWebAudioSpec(ac, spec, { ...opts, dest: masterGain });
    ac.state === "suspended" ? ac.resume().then(run).catch(() => {}) : run();
  }

  let shakeTime = 0, shakeDur = 0, shakeMag = 0, pixelMode = false;
  let dpr = Math.min(2, window.devicePixelRatio || 1);
  let lastHudL = "", lastHudR = "";
  let rectLeft = 0, rectTop = 0;
  let hasPressed = false, hasReleased = false;
  let lastScoreSentAt = -Infinity, bestScoreSent = -Infinity, pendingScore = -Infinity, scoreFlushTimer = 0;
  const SCORE_KEY_RE = /^(?:best|high_?score|best_?score|top_?score|record)$/i;

  function flushPendingScore() {
    if (scoreFlushTimer) { clearTimeout(scoreFlushTimer); scoreFlushTimer = 0; }
    if (pendingScore > bestScoreSent) {
      const s = pendingScore;
      bestScoreSent = s;
      pendingScore = -Infinity;
      lastScoreSentAt = performance.now();
      post("score", { score: s });
    }
  }

  const initBest = data.bestScore !== null && data.bestScore !== undefined && Number.isFinite(Number(data.bestScore)) ? Number(data.bestScore) : null;

  const g = {
    dimension: data.dimension === "3d" ? "3d" : "2d",
    isEditing: Boolean(data.editor && data.view === "scene"),
    bestScore: initBest,
    canvas,
    ctx: data.dimension === "3d" ? null : canvas.getContext("2d"),
    THREE: THREE || null,
    scene: null,
    camera: null,
    renderer: null,
    lights: { hemi: null, dir: null },
    w: Math.max(1, window.innerWidth),
    h: Math.max(1, window.innerHeight),
    time: 0,
    dt: 0,
    paused: Boolean(data.paused),
    sceneName: "",
    state: {},
    keys: Object.create(null),
    pressed: Object.create(null),
    released: Object.create(null),
    mouse: { x: 0, y: 0, down: false, right: false, clicked: false, dx: 0, dy: 0, wheel: 0 },
    touches: [],
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    lerp: (a, b, t) => a + (b - a) * t,
    rand: (lo = 0, hi = 1) => lo + Math.random() * (hi - lo),
    randInt: (lo, hi) => Math.floor(lo + Math.random() * (hi - lo + 1)),
    choose: (arr) => (Array.isArray(arr) && arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined),
    dist: (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1),
    hit: (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y,
    hitCircle(a, b) {
      const dx = a.x - b.x, dy = a.y - b.y, r = a.r + b.r;
      return r > 0 && dx * dx + dy * dy < r * r;
    },
    shake(intensity = 6, duration = 0.2) {
      shakeMag = Math.max(shakeMag, Number(intensity) || 0);
      shakeDur = Math.max(0.02, Number(duration) || 0.2);
      shakeTime = Math.max(shakeTime, shakeDur);
    },
    sprite: (name) => (g.dimension === "3d" ? textures.get(name) || null : sprites.get(name) || null),
    sfx: (name, opts) => playSfx(soundSpecs.get(name), opts),
    tone: (spec, opts) => playSfx(spec, opts),
    data: (name) => {
      const val = jsonData.get(name);
      if (val === undefined) return undefined;
      try { return structuredClone(val); } catch { return JSON.parse(JSON.stringify(val)); }
    },
    save(key, val) {
      const k = String(key || "").slice(0, 64);
      if (!k) return;
      saveStore[k] = val;
      post("save", { key: k, value: val });
      if (SCORE_KEY_RE.test(k) && val !== null && val !== "" && Number.isFinite(Number(val))) {
        g.submitScore(Number(val));
      }
    },
    load(key, fb = null) {
      const k = String(key || "").slice(0, 64);
      const has = Object.prototype.hasOwnProperty.call(saveStore, k);
      const local = has ? saveStore[k] : fb;
      if (SCORE_KEY_RE.test(k) && g.bestScore != null) {
        const num = local !== null && local !== "" ? Number(local) : NaN;
        return Number.isFinite(num) ? Math.max(num, g.bestScore) : g.bestScore;
      }
      return local;
    },
    submitScore(score) {
      const n = Number(score);
      if (!Number.isFinite(n)) return;
      const clamped = Math.max(-1e12, Math.min(1e12, Math.round(n * 100) / 100));
      if (g.bestScore == null || clamped > g.bestScore) g.bestScore = clamped;
      const now = performance.now();
      if (clamped <= bestScoreSent && bestScoreSent !== -Infinity) return;
      if (now - lastScoreSentAt >= 600) {
        if (scoreFlushTimer) { clearTimeout(scoreFlushTimer); scoreFlushTimer = 0; }
        pendingScore = -Infinity;
        bestScoreSent = clamped;
        lastScoreSentAt = now;
        post("score", { score: clamped });
      } else {
        if (clamped > pendingScore) pendingScore = clamped;
        if (!scoreFlushTimer) scoreFlushTimer = setTimeout(flushPendingScore, 650);
      }
    },
    setHud(l = "", r = "") {
      const sl = String(l), sr = String(r);
      if (sl !== lastHudL) { lastHudL = sl; hudL.textContent = sl; }
      if (sr !== lastHudR) { lastHudR = sr; hudR.textContent = sr; }
    },
    log: (...args) => console.log(...args),
    pixelArt(on = true) { pixelMode = Boolean(on); if (g.ctx) g.ctx.imageSmoothingEnabled = !pixelMode; },
    use(name) {
      if (scriptCache.has(name)) return scriptCache.get(name);
      if (scriptLoading.has(name)) { postConsole("error", `Circular script import detected: '${name}'`); return null; }
      const code = scriptsCode.get(name);
      if (code == null) return null;
      scriptLoading.add(name);
      try {
        const exp = new Function("g", `"use strict";\n${code}`)(g);
        scriptCache.set(name, exp);
        return exp;
      } catch (err) {
        postConsole("error", `Script '${name}' error: ${err.message}${errLine(err)}`);
        return null;
      } finally {
        scriptLoading.delete(name);
      }
    },
    material(name) {
      if (!THREE) return null;
      const s = materialsSpec.get(name) || {};
      const opts = {
        color: s.color ?? "#ffffff",
        roughness: s.roughness ?? 0.5,
        metalness: s.metalness ?? 0.1,
        wireframe: Boolean(s.wireframe),
        flatShading: Boolean(s.flatShading),
      };
      if (s.emissive) opts.emissive = s.emissive;
      if (s.emissiveIntensity != null) opts.emissiveIntensity = Number(s.emissiveIntensity);
      if (s.doubleSide) opts.side = THREE.DoubleSide;
      if (s.opacity != null && s.opacity < 1) { opts.transparent = true; opts.opacity = Number(s.opacity); }
      if (s.sprite && textures.has(s.sprite)) {
        const tex = textures.get(s.sprite);
        if (s.pixelated) { tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; tex.needsUpdate = true; }
        opts.map = tex;
      }
      return new THREE.MeshStandardMaterial(opts);
    },
    clear(color = "#080a0e") {
      if (!g.ctx) return;
      g.ctx.fillStyle = color;
      if (g.isEditing) g.ctx.fillRect(0, 0, g.w, g.h);
      else g.ctx.fillRect(-32, -32, g.w + 64, g.h + 64);
    },
    rect(x, y, w, h, fill = "#e8ecf4") { if (g.ctx) { g.ctx.fillStyle = fill; g.ctx.fillRect(x, y, w, h); } },
    strokeRect(x, y, w, h, stroke = "#e8ecf4", lw = 2) { if (g.ctx) { g.ctx.strokeStyle = stroke; g.ctx.lineWidth = lw; g.ctx.strokeRect(x, y, w, h); } },
    roundRect(x, y, w, h, r = 6, fill = "#e8ecf4") {
      if (!g.ctx) return;
      g.ctx.fillStyle = fill;
      g.ctx.beginPath();
      typeof g.ctx.roundRect === "function" ? g.ctx.roundRect(x, y, w, h, r) : g.ctx.rect(x, y, w, h);
      g.ctx.fill();
    },
    circle(x, y, r, fill = "#e8ecf4") {
      if (!g.ctx) return;
      g.ctx.fillStyle = fill;
      g.ctx.beginPath();
      g.ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2);
      g.ctx.fill();
    },
    line(x1, y1, x2, y2, stroke = "#e8ecf4", lw = 2) {
      if (!g.ctx) return;
      g.ctx.strokeStyle = stroke;
      g.ctx.lineWidth = lw;
      g.ctx.beginPath();
      g.ctx.moveTo(x1, y1);
      g.ctx.lineTo(x2, y2);
      g.ctx.stroke();
    },
    text(str, x, y, opts = {}) {
      if (!g.ctx) return;
      const size = opts.size || 16;
      g.ctx.font = `${opts.weight || "600"} ${size}px ${opts.font || '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif'}`;
      g.ctx.textAlign = opts.align || "left";
      g.ctx.textBaseline = opts.baseline || "top";
      g.ctx.fillStyle = opts.color || "#e8ecf4";
      if (opts.stroke) {
        g.ctx.strokeStyle = opts.stroke;
        g.ctx.lineWidth = opts.strokeWidth || 3;
        g.ctx.lineJoin = "round";
      }
      const raw = String(str ?? "");
      const mw = opts.maxWidth;
      if (raw.indexOf("\n") === -1) {
        if (opts.stroke) mw ? g.ctx.strokeText(raw, x, y, mw) : g.ctx.strokeText(raw, x, y);
        mw ? g.ctx.fillText(raw, x, y, mw) : g.ctx.fillText(raw, x, y);
        return;
      }
      const lines = raw.split("\n");
      const lh = opts.lineHeight || size * 1.3;
      for (let i = 0; i < lines.length; i++) {
        const ly = y + i * lh;
        if (opts.stroke) mw ? g.ctx.strokeText(lines[i], x, ly, mw) : g.ctx.strokeText(lines[i], x, ly);
        mw ? g.ctx.fillText(lines[i], x, ly, mw) : g.ctx.fillText(lines[i], x, ly);
      }
    },
    drawSprite(name, x, y, w, h, rotOrOpts = 0) {
      const img = sprites.get(name);
      if (!g.ctx || !img) return false;
      if (!rotOrOpts) {
        g.ctx.drawImage(img, x, y, w, h);
        return true;
      }
      const isObj = typeof rotOrOpts === "object";
      const rot = isObj ? Number(rotOrOpts.rot) || 0 : Number(rotOrOpts) || 0;
      const flipX = isObj && Boolean(rotOrOpts.flipX);
      const flipY = isObj && Boolean(rotOrOpts.flipY);
      const hasAlpha = isObj && rotOrOpts.alpha != null;
      const hasCrop = isObj && Boolean(rotOrOpts.sw && rotOrOpts.sh);
      if (!rot && !flipX && !flipY && !hasAlpha) {
        if (hasCrop) g.ctx.drawImage(img, rotOrOpts.sx || 0, rotOrOpts.sy || 0, rotOrOpts.sw, rotOrOpts.sh, x, y, w, h);
        else g.ctx.drawImage(img, x, y, w, h);
        return true;
      }
      g.ctx.save();
      if (hasAlpha) g.ctx.globalAlpha *= Number(rotOrOpts.alpha);
      g.ctx.translate(x + w / 2, y + h / 2);
      if (rot) g.ctx.rotate(rot);
      if (flipX || flipY) g.ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
      if (hasCrop) g.ctx.drawImage(img, rotOrOpts.sx || 0, rotOrOpts.sy || 0, rotOrOpts.sw, rotOrOpts.sh, -w / 2, -h / 2, w, h);
      else g.ctx.drawImage(img, -w / 2, -h / 2, w, h);
      g.ctx.restore();
      return true;
    },
    goto: () => {},
    restart: () => {},
  };

  let assetSyncGen = 0, disposed = false;

  const dropSprite = (name) => {
    sprites.delete(name);
    textures.get(name)?.dispose();
    textures.delete(name);
  };

  function syncAssets(assetList) {
    const gen = ++assetSyncGen;
    const loads = [], seen = new Set();
    soundSpecs.clear(); jsonData.clear(); materialsSpec.clear(); scriptsCode.clear(); scriptCache.clear();

    for (const a of assetList || []) {
      if (a.kind === "sprite") {
        seen.add(a.name);
        const raw = String(a.content || "");
        if (assetRaw.get(a.name) === raw && sprites.has(a.name)) continue;
        assetRaw.set(a.name, raw);
        const url = toSpriteUrl(raw);
        if (!url) { dropSprite(a.name); continue; }
        loads.push(new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            if (disposed || gen !== assetSyncGen) return resolve();
            sprites.set(a.name, img);
            if (THREE) {
              textures.get(a.name)?.dispose();
              const tex = new THREE.Texture(img);
              tex.colorSpace = THREE.SRGBColorSpace;
              tex.needsUpdate = true;
              textures.set(a.name, tex);
            }
            resolve();
          };
          img.onerror = () => {
            if (!disposed && gen === assetSyncGen) { dropSprite(a.name); postConsole("warn", `Sprite '${a.name}' failed to decode.`); }
            resolve();
          };
          img.src = url;
        }));
      } else if (a.kind === "script") {
        scriptsCode.set(a.name, a.content || "");
      } else {
        const trimmed = String(a.content || "").trim();
        if (!trimmed && a.kind === "sound") continue;
        try {
          const parsed = JSON.parse(trimmed || "{}");
          if (a.kind === "sound") soundSpecs.set(a.name, parsed);
          else if (a.kind === "data") jsonData.set(a.name, parsed);
          else if (a.kind === "material") materialsSpec.set(a.name, parsed);
        } catch (err) {
          postConsole("error", `Invalid JSON in ${a.kind} '${a.name}': ${err.message}`);
        }
      }
    }
    for (const name of Array.from(assetRaw.keys())) {
      if (!seen.has(name)) { assetRaw.delete(name); dropSprite(name); }
    }
    return Promise.all(loads);
  }

  function syncScenes(list) {
    sceneMap.clear();
    for (const s of list || []) sceneMap.set(s.name, s);
  }

  function disposeSceneObjects(scene) {
    if (!scene) return;
    const shared = new Set(textures.values());
    if (scene.environment?.dispose) scene.environment.dispose();
    const texKeys = ["map", "emissiveMap", "normalMap", "roughnessMap", "metalnessMap", "alphaMap", "aoMap", "bumpMap", "envMap"];
    scene.traverse((obj) => {
      if (obj.userData?.__editorShared) return;
      obj.shadow?.map?.dispose?.();
      obj.geometry?.dispose?.();
      for (const m of (Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [])) {
        if (!m) continue;
        for (const k of texKeys) if (m[k]?.dispose && !shared.has(m[k])) m[k].dispose();
        m.dispose?.();
      }
    });
  }

  function setup3DScene() {
    if (g.scene) disposeSceneObjects(g.scene);
    g.scene = new THREE.Scene();
    g.scene.background = new THREE.Color("#080a0e");
    const hemi = new THREE.HemisphereLight(0xdce6ff, 0x1b1f28, 0.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.15);
    dir.position.set(8, 16, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    Object.assign(dir.shadow.camera, { near: 0.5, far: 60, left: -20, right: 20, top: 20, bottom: -20 });
    dir.shadow.bias = -0.0005;
    g.scene.add(hemi, dir);
    g.lights = { hemi, dir };
    g.camera = new THREE.PerspectiveCamera(60, Math.max(1, g.w) / Math.max(1, g.h), 0.1, 1000);
    g.camera.position.set(0, 1.8, 5);
    g.camera.lookAt(0, 1, 0);
  }

  if (THREE) {
    g.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    g.renderer.shadowMap.enabled = true;
    g.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    g.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    g.renderer.toneMappingExposure = 1.05;
  }

  let rafId = 0, activeHooks = null, resizeObs = null;
  let lastW = 0, lastH = 0, lastDpr = 0;

  const vp =
    data.editor && typeof globalThis.__VP?.default === "function"
      ? globalThis.__VP.default({ g, THREE, canvas, requestRender: () => renderOneFrame(), getDpr: () => dpr, isDisposed: () => disposed })
      : null;

  function drawGame2D() {
    if (!g.ctx || typeof activeHooks?.draw !== "function") return;
    g.ctx.imageSmoothingEnabled = !pixelMode;
    try { activeHooks.draw(g); } catch (err) {
      activeHooks = null;
      const msg = `${err.message}${errLine(err)}`;
      postConsole("error", `Scene '${g.sceneName}' draw error: ${msg}`);
      showErr(`Error in ${g.sceneName}`, msg);
    }
  }

  function renderOneFrame() {
    if (disposed) return;
    if (vp?.active) return void vp.render(drawGame2D);
    if (!activeHooks) return;
    if (THREE && g.renderer && g.scene && g.camera) {
      let sx = 0, sy = 0;
      if (shakeTime > 0) {
        const amp = shakeMag * (shakeTime / Math.max(0.02, shakeDur)) * 0.04;
        sx = (Math.random() * 2 - 1) * amp;
        sy = (Math.random() * 2 - 1) * amp;
        g.camera.position.x += sx;
        g.camera.position.y += sy;
      }
      g.renderer.render(g.scene, g.camera);
      if (sx || sy) { g.camera.position.x -= sx; g.camera.position.y -= sy; }
    } else if (g.ctx) {
      g.ctx.save();
      g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (shakeTime > 0) {
        const amp = shakeMag * (shakeTime / Math.max(0.02, shakeDur));
        g.ctx.translate((Math.random() * 2 - 1) * amp, (Math.random() * 2 - 1) * amp);
      }
      drawGame2D();
      g.ctx.restore();
    }
  }

  function resize(force = false) {
    if (disposed) return;
    const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!force && w === lastW && h === lastH && dpr === lastDpr) return;
    lastW = w; lastH = h; lastDpr = dpr;
    g.w = w; g.h = h;
    const rect = canvas.getBoundingClientRect();
    rectLeft = rect.left; rectTop = rect.top;

    if (THREE && g.renderer) {
      g.renderer.setPixelRatio(dpr);
      g.renderer.setSize(w, h, false);
      if (g.camera) { g.camera.aspect = w / h; g.camera.updateProjectionMatrix(); }
    } else if (g.ctx) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.ctx.imageSmoothingEnabled = !pixelMode;
    }
    vp?.onResize();
    if (typeof activeHooks?.resize === "function") {
      try { activeHooks.resize(g, w, h); } catch (err) { postConsole("error", `Scene '${g.sceneName}' resize error: ${err.message}${errLine(err)}`); }
    }
    if (g.paused || vp?.active) renderOneFrame();
  }

  function clearInputs() {
    for (const k in g.keys) g.keys[k] = false;
    if (hasPressed) { for (const k in g.pressed) delete g.pressed[k]; hasPressed = false; }
    if (hasReleased) { for (const k in g.released) delete g.released[k]; hasReleased = false; }
    activePointers.clear();
    syncTouches();
    g.mouse.right = false;
  }

  // ---------- Input ----------
  const blockKeys = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", " "]);
  const activePointers = new Map();
  let hasPointerPos = false;
  const syncTouches = () => {
    const out = [];
    for (const [id, p] of activePointers) out.push({ id, x: p.x, y: p.y });
    g.touches = out;
    g.mouse.down = out.length > 0;
  };

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") post("escape");
    if (vp?.active) return;
    ensureAudio();
    if (blockKeys.has(e.key) || blockKeys.has(e.code)) e.preventDefault();
    const lk = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!g.keys[e.code]) { g.pressed[e.code] = true; hasPressed = true; }
    if (!g.keys[lk]) { g.pressed[lk] = true; hasPressed = true; }
    g.keys[e.code] = g.keys[lk] = g.keys[e.key] = true;
  });
  window.addEventListener("keyup", (e) => {
    if (vp?.active) return;
    const lk = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    g.keys[e.code] = g.keys[lk] = g.keys[e.key] = g.keys[e.key.toUpperCase()] = false;
    g.released[e.code] = g.released[lk] = true;
    hasReleased = true;
  });
  window.addEventListener("blur", clearInputs);
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("pointerdown", (e) => {
    if (vp?.active) return;
    ensureAudio();
    canvas.focus();
    const x = e.clientX - rectLeft, y = e.clientY - rectTop;
    hasPointerPos = true; g.mouse.x = x; g.mouse.y = y;
    if (e.button === 2) g.mouse.right = true;
    else { activePointers.set(e.pointerId, { x, y }); syncTouches(); g.mouse.clicked = true; }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });
  canvas.addEventListener("pointermove", (e) => {
    if (vp?.active) return;
    const nx = e.clientX - rectLeft, ny = e.clientY - rectTop;
    if (hasPointerPos) { g.mouse.dx += nx - g.mouse.x; g.mouse.dy += ny - g.mouse.y; }
    else hasPointerPos = true;
    g.mouse.x = nx; g.mouse.y = ny;
    const ptr = activePointers.get(e.pointerId);
    if (ptr) { ptr.x = nx; ptr.y = ny; syncTouches(); }
  });
  const endPointer = (e) => {
    if (e.button === 2) g.mouse.right = false;
    if (activePointers.delete(e.pointerId)) syncTouches();
  };
  window.addEventListener("pointerup", endPointer);
  window.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("wheel", (e) => {
    if (vp?.active) return;
    e.preventDefault();
    g.mouse.wheel += e.deltaY;
  }, { passive: false });

  function disposeAll() {
    if (disposed) return;
    flushPendingScore();
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    resizeObs?.disconnect();
    resizeObs = null;
    try { activeHooks?.cleanup?.(g); } catch (_) {}
    activeHooks = null;
    vp?.dispose();
    if (THREE) {
      if (g.scene) disposeSceneObjects(g.scene);
      for (const tex of textures.values()) tex.dispose();
      textures.clear();
      if (g.renderer) { g.renderer.dispose(); try { g.renderer.forceContextLoss(); } catch (_) {} }
    }
    if (audioCtx && audioCtx.state !== "closed") audioCtx.close().catch(() => {});
  }
  window.addEventListener("pagehide", disposeAll);

  // ---------- Scene Lifecycle & Game Loop ----------
  let currentScenes = Array.isArray(data.scenes) ? data.scenes : [];
  let entrySceneName = data.previewSceneName || "";
  let lastTick = performance.now();

  const resolveScene = (list, pref) =>
    (pref && sceneMap.has(pref) ? sceneMap.get(pref) : (list || []).find((s) => s.is_entry) || (list || [])[0] || null);

  function scheduleLoop() {
    if (!rafId && activeHooks && !disposed && !g.paused) {
      lastTick = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    rafId = 0;
    if (disposed || !activeHooks || g.paused) return;
    if (g.w <= 1 || g.h <= 1) resize(false);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
    lastTick = now;
    g.dt = dt;
    g.time += dt;
    if (shakeTime > 0) { shakeTime = Math.max(0, shakeTime - dt); if (shakeTime === 0) shakeMag = 0; }
    try {
      activeHooks.update?.(g, dt);
      renderOneFrame();
    } catch (err) {
      activeHooks = null;
      const msg = `${err.message}${errLine(err)}`;
      postConsole("error", `Scene '${g.sceneName}' runtime error: ${msg}`);
      showErr(`Error in ${g.sceneName}`, msg);
      return;
    }
    if (hasPressed) { for (const k in g.pressed) delete g.pressed[k]; hasPressed = false; }
    if (hasReleased) { for (const k in g.released) delete g.released[k]; hasReleased = false; }
    g.mouse.clicked = false; g.mouse.dx = 0; g.mouse.dy = 0; g.mouse.wheel = 0;
    rafId = requestAnimationFrame(tick);
  }

  function loadScene(name, payload) {
    clearErr();
    const rec = sceneMap.get(name);
    if (!rec) {
      if (THREE) setup3DScene();
      else g.clear("#080a0e");
      activeHooks = null;
      vp?.onSceneBuilt();
      renderOneFrame();
      return;
    }
    try { activeHooks?.cleanup?.(g); } catch (err) { postConsole("error", `Scene cleanup error: ${err.message}${errLine(err)}`); }
    g.setHud("", "");
    if (THREE) setup3DScene();
    else if (g.ctx) { g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0); g.clear("#080a0e"); }
    g.sceneName = rec.name;
    try {
      const factory = new Function(
        "g",
        `"use strict";\n${rec.code}\n;return { init: typeof init==='function'?init:null, update: typeof update==='function'?update:null, draw: typeof draw==='function'?draw:null, resize: typeof resize==='function'?resize:null, cleanup: typeof cleanup==='function'?cleanup:null };`
      );
      activeHooks = factory(g) || {};
      activeHooks.init?.(g, payload);
      vp?.onSceneBuilt();
      renderOneFrame();
      scheduleLoop();
    } catch (err) {
      activeHooks = null;
      const msg = `${err.message}${errLine(err)}`;
      postConsole("error", `Scene '${rec.name}' error: ${msg}`);
      showErr(`Error in ${rec.name}`, msg);
    }
  }

  function restartGame(preferredName = entrySceneName) {
    flushPendingScore();
    g.time = 0; g.dt = 0; g.state = {};
    shakeTime = 0; shakeMag = 0;
    bestScoreSent = -Infinity; pendingScore = -Infinity; lastScoreSentAt = -Infinity;
    clearInputs();
    const target = resolveScene(currentScenes, preferredName);
    loadScene(target ? target.name : "");
  }

  function captureThumbnail() {
    try {
      if (vp) vp.captureClean(drawGame2D);
      else if (THREE && g.renderer && g.scene && g.camera) g.renderer.render(g.scene, g.camera);
      const tw = 480, th = 270;
      const off = document.createElement("canvas");
      off.width = tw; off.height = th;
      const oc = off.getContext("2d");
      const sw = canvas.width || tw, sh = canvas.height || th;
      const srcRatio = sw / sh, dstRatio = tw / th;
      let sx = 0, sy = 0, cw = sw, ch = sh;
      if (srcRatio > dstRatio) { cw = sh * dstRatio; sx = (sw - cw) / 2; }
      else { ch = sw / dstRatio; sy = (sh - ch) / 2; }
      oc.drawImage(canvas, sx, sy, cw, ch, 0, 0, tw, th);
      let url = off.toDataURL("image/webp", 0.76);
      if (!url.startsWith("data:image/webp")) url = off.toDataURL("image/jpeg", 0.78);
      if (vp?.active) renderOneFrame();
      post("captured", { dataUrl: url });
    } catch {
      post("captured", { dataUrl: "" });
    }
  }

  g.goto = loadScene;
  g.restart = () => restartGame("");
  errRetry?.addEventListener("click", () => { restartGame(entrySceneName); canvas.focus(); });

  let updateSeq = 0;
  window.addEventListener("message", async (e) => {
    if (e.source !== window.parent || !e.data?.__studioHost) return;
    const msg = e.data;
    if (msg.type === "dispose") return disposeAll();
    if (msg.type === "mute") return setMuted(msg.muted);
    if (msg.type === "focus") return canvas.focus();
    if (msg.type === "resetView") return vp?.reset();
    if (msg.type === "capture") return captureThumbnail();
    if (msg.type === "bestScore") {
      const s = Number(msg.score);
      if (msg.score !== null && Number.isFinite(s) && (g.bestScore == null || s > g.bestScore)) g.bestScore = s;
      return;
    }
    if (msg.type === "scoreErr") {
      bestScoreSent = -Infinity;
      lastScoreSentAt = -Infinity;
      return;
    }
    if (msg.type === "pause") {
      g.paused = Boolean(msg.paused);
      if (!g.paused) scheduleLoop();
      return;
    }
    if (msg.type === "view" && vp) {
      clearInputs();
      vp.setActive(msg.view === "scene");
      if (msg.view === "game" && !g.paused) canvas.focus();
      return;
    }
    if (msg.type === "stop") {
      g.paused = true;
      if (vp) vp.setActive(msg.view !== "game");
      restartGame(msg.previewSceneName ?? entrySceneName);
      return;
    }
    if (msg.type === "restart") {
      g.paused = false;
      if (vp && msg.view) vp.setActive(msg.view === "scene");
      restartGame(msg.previewSceneName ?? "");
      if (!vp?.active) canvas.focus();
      return;
    }
    if (msg.type === "update" && !disposed) {
      const seq = ++updateSeq;
      currentScenes = Array.isArray(msg.scenes) ? msg.scenes : [];
      entrySceneName = String(msg.previewSceneName || "");
      syncScenes(currentScenes);
      await syncAssets(msg.assets);
      if (seq !== updateSeq || disposed) return;
      restartGame(vp?.active ? entrySceneName : "");
    }
  });

  syncScenes(currentScenes);
  await syncAssets(data.assets);
  if (disposed) return;

  resize(true);
  window.addEventListener("resize", () => resize(false));
  if (typeof ResizeObserver === "function") {
    resizeObs = new ResizeObserver(() => resize(false));
    resizeObs.observe(document.body);
  }

  restartGame(vp?.active ? entrySceneName : "");
  post("ready");
}
