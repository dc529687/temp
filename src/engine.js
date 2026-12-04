/* src/engine.js
 * Lean browser game engine runtime generator for 2D (Canvas) and 3D (Three.js).
 * Bundled only into the lazy-loaded Studio module — 0 bytes on homepage.
 */

const WAF_TRIGGER_RE = /<|on[a-z]+\s*=|javascript:/i;

export function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str || ""));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function fromBase64Utf8(b64) {
  const bin = atob(String(b64 || ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeStored(kind, content) {
  const raw = String(content || "");
  if (kind === "sprite") {
    const t = raw.trim();
    if (t.startsWith("<svg")) return "data:image/svg+xml;base64," + toBase64Utf8(t);
    return raw;
  }
  if (WAF_TRIGGER_RE.test(raw)) return "b64:" + toBase64Utf8(raw);
  return raw;
}

export function decodeStored(kind, content) {
  const raw = String(content || "");
  if (kind === "sprite" && raw.startsWith("data:image/svg+xml;base64,")) {
    try {
      return fromBase64Utf8(raw.slice("data:image/svg+xml;base64,".length));
    } catch {
      return raw;
    }
  }
  if (raw.startsWith("b64:")) {
    try {
      return fromBase64Utf8(raw.slice(4));
    } catch {
      return raw;
    }
  }
  return raw;
}

let previewAudioCtx = null;
export function playSynthPreview(content) {
  const raw = String(content || "").trim();
  if (!raw) return;
  if (raw.startsWith("data:audio/")) {
    const a = new Audio(raw);
    a.play().catch(() => {});
    return;
  }
  let spec;
  try {
    spec = JSON.parse(raw);
  } catch {
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!previewAudioCtx) previewAudioCtx = new AC();
  if (previewAudioCtx.state === "suspended") previewAudioCtx.resume().catch(() => {});
  playWebAudioSpec(previewAudioCtx, spec);
}

function playWebAudioSpec(ac, spec) {
  const now = ac.currentTime;
  const vol = Math.min(1, Math.max(0.01, Number(spec.vol ?? 0.25)));
  const dur = Math.min(2, Math.max(0.02, Number(spec.dur ?? 0.15)));
  const notes = Array.isArray(spec.notes) && spec.notes.length ? spec.notes : null;

  if (spec.noise) {
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource();
    src.buffer = buf;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(gain).connect(ac.destination);
    src.start(now);
    return;
  }

  const playTone = (start, f0, f1, d) => {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = ["sine", "square", "sawtooth", "triangle"].includes(spec.wave) ? spec.wave : "triangle";
    osc.frequency.setValueAtTime(Math.max(40, Number(f0) || 440), start);
    if (f1 && f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, Number(f1)), start + d);
    }
    gain.gain.setValueAtTime(vol, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + d);
    osc.connect(gain).connect(ac.destination);
    osc.start(start);
    osc.stop(start + d + 0.01);
  };

  if (notes) {
    const step = dur / notes.length;
    notes.forEach((n, idx) => playTone(now + idx * step, n, n, step * 0.95));
  } else {
    playTone(now, spec.freq ?? 440, spec.endFreq ?? spec.freq ?? 440, dur);
  }
}

export function buildGameHtml({ project, scenes, assets, mode = "play", previewSceneName = "" }) {
  const isEdit = mode === "edit";
  const payload = JSON.stringify({
    dimension: project?.dimension === "3d" ? "3d" : "2d",
    mode: isEdit ? "edit" : "play",
    previewSceneName: String(previewSceneName || ""),
    scenes: (scenes || []).map((s) => ({
      name: s.name,
      is_entry: Boolean(s.is_entry),
      config: s.config || {},
      code: decodeStored("scene", s.code || ""),
    })),
    assets: (assets || []).map((a) => ({
      name: a.name,
      kind: a.kind,
      content: decodeStored(a.kind, a.content || ""),
    })),
  }).replace(/<\//g, "<\\/");

  const is3d = project?.dimension === "3d";
  const threeImport = is3d
    ? `import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";`
    : `const THREE = null;`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
*{box-sizing:border-box}
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#080a0e;color:#e8ecf4;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;user-select:none}
#stage{display:block;width:100%;height:100%;outline:none}
#hud{position:fixed;z-index:10;top:10px;left:12px;right:12px;display:flex;justify-content:space-between;pointer-events:none;font-size:13px;font-weight:600;text-shadow:0 1px 4px rgba(0,0,0,.85)}
</style>
</head>
<body>
<canvas id="stage" tabindex="0"></canvas>
<div id="hud"><span id="hud-l"></span><span id="hud-r"></span></div>
<script id="__game_data" type="application/json">${payload}</script>
<script type="module">
${threeImport}

const post = (type, extra = {}) => {
  try { window.parent.postMessage({ __studio: true, type, ...extra }, "*"); } catch (_) {}
};
const fmt = (a) => a.map((v) => {
  if (v instanceof Error) return v.message;
  if (typeof v === "object" && v !== null) { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}).join(" ");

["log", "warn", "error"].forEach((lvl) => {
  const orig = console[lvl].bind(console);
  console[lvl] = (...args) => { orig(...args); post("console", { level: lvl, text: fmt(args) }); };
});
window.addEventListener("error", (e) => post("console", { level: "error", text: e.message || "Runtime error" }));
window.addEventListener("unhandledrejection", (e) => post("console", { level: "error", text: String(e.reason?.message || e.reason || "Unhandled error") }));

const data = JSON.parse(document.getElementById("__game_data").textContent || "{}");
const canvas = document.getElementById("stage");
const hudL = document.getElementById("hud-l");
const hudR = document.getElementById("hud-r");

const sprites = new Map();
const textures = new Map();
const sounds = new Map();
const jsonData = new Map();
const materialsSpec = new Map();
const scriptsCode = new Map();
const scriptCache = new Map();
const sceneMap = new Map();

for (const s of data.scenes || []) sceneMap.set(s.name, s);

function toSpriteUrl(raw) {
  const t = String(raw || "").trim();
  if (!t) return "";
  if (t.startsWith("data:image/")) return t;
  if (t.startsWith("<svg")) return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(t);
  return "";
}

const spriteLoads = [];
for (const a of data.assets || []) {
  if (a.kind === "sprite") {
    const url = toSpriteUrl(a.content);
    if (url) {
      spriteLoads.push(new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          sprites.set(a.name, img);
          if (THREE) {
            const tex = new THREE.Texture(img);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.needsUpdate = true;
            textures.set(a.name, tex);
          }
          resolve();
        };
        img.onerror = resolve;
        img.src = url;
      }));
    }
  } else if (a.kind === "sound") {
    sounds.set(a.name, a.content);
  } else if (a.kind === "data") {
    try { jsonData.set(a.name, JSON.parse(a.content || "{}")); } catch (err) {
      post("console", { level: "error", text: "Invalid JSON in data asset '" + a.name + "': " + err.message });
    }
  } else if (a.kind === "material") {
    try { materialsSpec.set(a.name, JSON.parse(a.content || "{}")); } catch (err) {
      post("console", { level: "error", text: "Invalid JSON in material '" + a.name + "': " + err.message });
    }
  } else if (a.kind === "script") {
    scriptsCode.set(a.name, a.content || "");
  }
}

let audioCtx = null;
const playWebAudioSpec = (${playWebAudioSpec.toString()});
function playSfx(name) {
  const raw = sounds.get(name);
  if (!raw) return;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith("data:audio/")) {
    new Audio(trimmed).play().catch(() => {});
    return;
  }
  let spec;
  try { spec = JSON.parse(trimmed); } catch { return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!audioCtx) audioCtx = new AC();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  playWebAudioSpec(audioCtx, spec);
}

const g = {
  dimension: data.dimension || "2d",
  isEditing: data.mode === "edit",
  canvas,
  ctx: data.dimension === "3d" ? null : canvas.getContext("2d"),
  THREE,
  scene: null,
  camera: null,
  renderer: null,
  w: window.innerWidth,
  h: window.innerHeight,
  time: 0,
  dt: 0,
  sceneName: "",
  state: {},
  keys: Object.create(null),
  pressed: Object.create(null),
  mouse: { x: 0, y: 0, down: false, clicked: false, dx: 0, dy: 0 },
  clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  lerp: (a, b, t) => a + (b - a) * t,
  rand: (lo = 0, hi = 1) => lo + Math.random() * (hi - lo),
  hit: (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y,
  sprite: (name) => (data.dimension === "3d" ? textures.get(name) || null : sprites.get(name) || null),
  sfx: (name) => { if (!g.isEditing) playSfx(name); },
  data: (name) => jsonData.get(name),
  setHud: (left = "", right = "") => { hudL.textContent = String(left); hudR.textContent = String(right); },
  log: (...args) => console.log(...args),
  use(name) {
    if (scriptCache.has(name)) return scriptCache.get(name);
    const code = scriptsCode.get(name);
    if (code == null) return null;
    try {
      const exportsObj = new Function("g", code)(g);
      scriptCache.set(name, exportsObj);
      return exportsObj;
    } catch (err) {
      post("console", { level: "error", text: "Script '" + name + "' error: " + err.message });
      return null;
    }
  },
  material(name) {
    if (!THREE) return null;
    const spec = materialsSpec.get(name) || {};
    const opts = {
      color: spec.color ?? "#ffffff",
      roughness: spec.roughness ?? 0.5,
      metalness: spec.metalness ?? 0.1,
      wireframe: Boolean(spec.wireframe),
    };
    if (spec.emissive) opts.emissive = spec.emissive;
    if (spec.opacity != null && spec.opacity < 1) { opts.transparent = true; opts.opacity = spec.opacity; }
    if (spec.sprite && textures.has(spec.sprite)) opts.map = textures.get(spec.sprite);
    return new THREE.MeshStandardMaterial(opts);
  },
  clear(color = "#080a0e") {
    if (!g.ctx) return;
    g.ctx.fillStyle = color;
    g.ctx.fillRect(0, 0, g.w, g.h);
  },
  rect(x, y, w, h, fill = "#e8ecf4") {
    if (!g.ctx) return;
    g.ctx.fillStyle = fill;
    g.ctx.fillRect(x, y, w, h);
  },
  circle(x, y, r, fill = "#e8ecf4") {
    if (!g.ctx) return;
    g.ctx.fillStyle = fill;
    g.ctx.beginPath();
    g.ctx.arc(x, y, r, 0, Math.PI * 2);
    g.ctx.fill();
  },
  text(str, x, y, opts = {}) {
    if (!g.ctx) return;
    g.ctx.fillStyle = opts.color || "#e8ecf4";
    g.ctx.font = (opts.weight || "600") + " " + (opts.size || 16) + "px -apple-system,sans-serif";
    g.ctx.textAlign = opts.align || "left";
    g.ctx.textBaseline = opts.baseline || "top";
    g.ctx.fillText(String(str), x, y);
  },
  drawSprite(name, x, y, w, h, rot = 0) {
    const img = sprites.get(name);
    if (!g.ctx || !img) return false;
    g.ctx.save();
    g.ctx.translate(x + w / 2, y + h / 2);
    if (rot) g.ctx.rotate(rot);
    g.ctx.drawImage(img, -w / 2, -h / 2, w, h);
    g.ctx.restore();
    return true;
  },
  goto: () => {},
};

const CAM_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64" fill="none"><rect x="8" y="18" width="34" height="28" rx="6" fill="#ffffff"/><path d="M42 27L56 19V45L42 37V27Z" fill="#ffffff"/></svg>';
let camIconImg = null;
let camIconTex = null;

if (data.mode === "edit") {
  spriteLoads.push(new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      camIconImg = img;
      if (THREE) {
        camIconTex = new THREE.Texture(img);
        camIconTex.colorSpace = THREE.SRGBColorSpace;
        camIconTex.needsUpdate = true;
      }
      resolve();
    };
    img.onerror = resolve;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(CAM_ICON_SVG);
  }));
}

let ed2x = 0;
let ed2y = 0;
let ed2Zoom = 0.82;
let ed2Init = false;

function resetEditor2D() {
  ed2x = g.w / 2;
  ed2y = g.h / 2;
  ed2Zoom = 0.82;
  ed2Init = true;
}

function drawInfiniteGrid2D() {
  if (!g.ctx) return;
  const ctx = g.ctx;
  let step = 32;
  while (step * ed2Zoom < 18) step *= 2;
  while (step * ed2Zoom > 64) step /= 2;
  const major = step * 4;

  const halfW = g.w / (2 * ed2Zoom);
  const halfH = g.h / (2 * ed2Zoom);
  const minX = ed2x - halfW;
  const maxX = ed2x + halfW;
  const minY = ed2y - halfH;
  const maxY = ed2y + halfH;
  const cx = g.w / 2;
  const cy = g.h / 2;

  ctx.save();
  ctx.lineWidth = 1;

  // Minor grid lines
  ctx.strokeStyle = "rgba(148,163,184,0.09)";
  ctx.beginPath();
  for (let x = Math.floor(minX / step) * step; x <= maxX; x += step) {
    if (Math.abs(x % major) < 0.001) continue;
    const sx = Math.round(cx + (x - ed2x) * ed2Zoom) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, g.h);
  }
  for (let y = Math.floor(minY / step) * step; y <= maxY; y += step) {
    if (Math.abs(y % major) < 0.001) continue;
    const sy = Math.round(cy + (y - ed2y) * ed2Zoom) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(g.w, sy);
  }
  ctx.stroke();

  // Major grid lines
  ctx.strokeStyle = "rgba(148,163,184,0.19)";
  ctx.beginPath();
  for (let x = Math.floor(minX / major) * major; x <= maxX; x += major) {
    const sx = Math.round(cx + (x - ed2x) * ed2Zoom) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, g.h);
  }
  for (let y = Math.floor(minY / major) * major; y <= maxY; y += major) {
    const sy = Math.round(cy + (y - ed2y) * ed2Zoom) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(g.w, sy);
  }
  ctx.stroke();

  // Subtle world origin axes (x=0, y=0)
  const ox = Math.round(cx - ed2x * ed2Zoom) + 0.5;
  const oy = Math.round(cy - ed2y * ed2Zoom) + 0.5;
  if (oy >= 0 && oy <= g.h) {
    ctx.strokeStyle = "rgba(191,90,98,0.38)";
    ctx.beginPath();
    ctx.moveTo(0, oy);
    ctx.lineTo(g.w, oy);
    ctx.stroke();
  }
  if (ox >= 0 && ox <= g.w) {
    ctx.strokeStyle = "rgba(90,140,217,0.38)";
    ctx.beginPath();
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, g.h);
    ctx.stroke();
  }

  // Smooth radial distance fade into dark stage
  const rOut = Math.hypot(g.w, g.h) * 0.56;
  const grad = ctx.createRadialGradient(cx, cy, rOut * 0.28, cx, cy, rOut);
  grad.addColorStop(0, "rgba(8,10,14,0)");
  grad.addColorStop(0.72, "rgba(8,10,14,0.45)");
  grad.addColorStop(1, "rgba(8,10,14,0.92)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, g.w, g.h);
  ctx.restore();
}

function draw2DCameraFrame() {
  if (!g.ctx) return;
  const ctx = g.ctx;
  const x0 = g.w / 2 + (0 - ed2x) * ed2Zoom;
  const y0 = g.h / 2 + (0 - ed2y) * ed2Zoom;
  const fw = g.w * ed2Zoom;
  const fh = g.h * ed2Zoom;
  ctx.save();
  ctx.strokeStyle = "rgba(203,213,225,0.42)";
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(fw), Math.round(fh));
  if (camIconImg) {
    ctx.drawImage(camIconImg, Math.round(x0) + 4, Math.round(y0) - 22, 18, 18);
  }
  ctx.restore();
}

let editorCam = null;
let editorGrid = null;
let editorGridMat = null;
let camGizmo = null;
let edTarget = null;
let edYaw = 0.65;
let edPitch = 0.36;
let edDist = 9.5;
let edRaf = 0;

function createInfiniteGrid3D() {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    extensions: { derivatives: true },
    uniforms: { uCamPos: { value: new THREE.Vector3() } },
    vertexShader: [
      "varying vec3 vWorld;",
      "void main() {",
      "  vec4 wp = modelMatrix * vec4(position, 1.0);",
      "  vWorld = wp.xyz;",
      "  gl_Position = projectionMatrix * viewMatrix * wp;",
      "}",
    ].join("\\n"),
    fragmentShader: [
      "varying vec3 vWorld;",
      "uniform vec3 uCamPos;",
      "float gridLine(vec2 coord, float scale) {",
      "  vec2 p = coord / scale;",
      "  vec2 gr = abs(fract(p - 0.5) - 0.5) / max(fwidth(p), vec2(0.0001));",
      "  return 1.0 - min(min(gr.x, gr.y), 1.0);",
      "}",
      "void main() {",
      "  float minor = gridLine(vWorld.xz, 1.0);",
      "  float major = gridLine(vWorld.xz, 10.0);",
      "  vec2 fw = max(fwidth(vWorld.xz), vec2(0.0001));",
      "  float xAxis = 1.0 - min(abs(vWorld.z) / (fw.y * 1.3), 1.0);",
      "  float zAxis = 1.0 - min(abs(vWorld.x) / (fw.x * 1.3), 1.0);",
      "  float dist = length(vWorld.xz - uCamPos.xz);",
      "  float maxDist = max(48.0, abs(uCamPos.y) * 9.0 + 36.0);",
      "  float fade = 1.0 - smoothstep(maxDist * 0.22, maxDist, dist);",
      "  float minorFade = 1.0 - smoothstep(maxDist * 0.1, maxDist * 0.52, dist);",
      "  vec3 col = vec3(0.45, 0.52, 0.64);",
      "  float a = max(minor * 0.17 * minorFade, major * 0.32) * fade;",
      "  if (xAxis > 0.01) { col = mix(col, vec3(0.75, 0.35, 0.38), xAxis); a = max(a, xAxis * 0.45 * fade); }",
      "  if (zAxis > 0.01) { col = mix(col, vec3(0.35, 0.55, 0.85), zAxis); a = max(a, zAxis * 0.45 * fade); }",
      "  if (a < 0.004) discard;",
      "  gl_FragColor = vec4(col, a);",
      "}",
    ].join("\\n"),
  });
  const geo = new THREE.PlaneGeometry(1200, 1200);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  editorGridMat = mat;
  return mesh;
}

function resetEditorCamera() {
  if (!THREE) return;
  if (!edTarget) edTarget = new THREE.Vector3(0, 1, 1.5);
  else edTarget.set(0, 1, 1.5);
  edYaw = 0.65;
  edPitch = 0.36;
  edDist = 9.5;
  applyEditorCamera();
}

function applyEditorCamera() {
  if (!editorCam || !edTarget) return;
  const cp = Math.cos(edPitch);
  editorCam.position.set(
    edTarget.x + edDist * cp * Math.sin(edYaw),
    edTarget.y + edDist * Math.sin(edPitch),
    edTarget.z + edDist * cp * Math.cos(edYaw)
  );
  editorCam.lookAt(edTarget);
  if (editorGrid && editorGridMat) {
    editorGrid.position.set(editorCam.position.x, 0, editorCam.position.z);
    editorGridMat.uniforms.uCamPos.value.copy(editorCam.position);
  }
}

function buildCameraGizmo(cam) {
  const group = new THREE.Group();
  if (camIconTex) {
    const icon = new THREE.Sprite(new THREE.SpriteMaterial({ map: camIconTex, transparent: true }));
    icon.scale.set(0.82, 0.82, 1);
    group.add(icon);
  }

  const d = 3.2;
  const halfH = Math.tan(THREE.MathUtils.degToRad((cam.fov || 60) * 0.5)) * d;
  const halfW = halfH * (cam.aspect || 1.6);
  const pts = [
    0, 0, 0, -halfW,  halfH, -d,
    0, 0, 0,  halfW,  halfH, -d,
    0, 0, 0,  halfW, -halfH, -d,
    0, 0, 0, -halfW, -halfH, -d,
    -halfW,  halfH, -d,  halfW,  halfH, -d,
     halfW,  halfH, -d,  halfW, -halfH, -d,
     halfW, -halfH, -d, -halfW, -halfH, -d,
    -halfW, -halfH, -d, -halfW,  halfH, -d,
  ];
  const fGeo = new THREE.BufferGeometry();
  fGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  const frustum = new THREE.LineSegments(
    fGeo,
    new THREE.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.42 })
  );
  group.add(frustum);
  return group;
}

function syncCameraGizmo() {
  if (!THREE || !g.isEditing || !g.scene || !g.camera) return;
  if (camGizmo) g.scene.remove(camGizmo);
  g.camera.aspect = Math.max(1, g.w) / Math.max(1, g.h);
  g.camera.updateProjectionMatrix();
  camGizmo = buildCameraGizmo(g.camera);
  camGizmo.position.copy(g.camera.position);
  camGizmo.quaternion.copy(g.camera.quaternion);
  g.scene.add(camGizmo);
}

function setup3DScene() {
  g.scene = new THREE.Scene();
  g.scene.background = new THREE.Color("#080a0e");
  const hemi = new THREE.HemisphereLight(0xdce6ff, 0x1b1f28, 0.9);
  const dir = new THREE.DirectionalLight(0xffffff, 1.1);
  dir.position.set(6, 12, 8);
  dir.castShadow = true;
  g.scene.add(hemi, dir);
  if (g.isEditing) {
    editorGrid = createInfiniteGrid3D();
    g.scene.add(editorGrid);
  }
  g.camera = new THREE.PerspectiveCamera(60, Math.max(1, g.w) / Math.max(1, g.h), 0.1, 1000);
  g.camera.position.set(0, 1.8, 5);
  g.camera.lookAt(0, 1, 0);
  if (g.isEditing) {
    if (!editorCam) {
      editorCam = new THREE.PerspectiveCamera(55, Math.max(1, g.w) / Math.max(1, g.h), 0.05, 2000);
      resetEditorCamera();
    } else {
      applyEditorCamera();
    }
  }
}

let renderStaticFrame = () => {};

function resize() {
  g.w = Math.max(1, window.innerWidth);
  g.h = Math.max(1, window.innerHeight);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (THREE && g.renderer) {
    g.renderer.setPixelRatio(dpr);
    g.renderer.setSize(g.w, g.h, false);
    if (g.camera) {
      g.camera.aspect = g.w / g.h;
      g.camera.updateProjectionMatrix();
    }
    if (editorCam) {
      editorCam.aspect = g.w / g.h;
      editorCam.updateProjectionMatrix();
    }
    if (g.isEditing && camGizmo) syncCameraGizmo();
  } else if (g.ctx) {
    canvas.width = Math.floor(g.w * dpr);
    canvas.height = Math.floor(g.h * dpr);
    g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (g.isEditing) renderStaticFrame();
}

if (THREE) {
  g.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  g.renderer.shadowMap.enabled = true;
  setup3DScene();
}
resize();
window.addEventListener("resize", resize);
if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(document.body);

const blockKeys = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", " "]);
window.addEventListener("keydown", (e) => {
  if (blockKeys.has(e.key) || blockKeys.has(e.code)) e.preventDefault();
  if (!g.keys[e.code]) g.pressed[e.code] = true;
  if (!g.keys[e.key]) g.pressed[e.key] = true;
  g.keys[e.code] = true;
  g.keys[e.key] = true;
});
window.addEventListener("keyup", (e) => {
  g.keys[e.code] = false;
  g.keys[e.key] = false;
});
canvas.addEventListener("pointermove", (e) => {
  const r = canvas.getBoundingClientRect();
  const nx = e.clientX - r.left;
  const ny = e.clientY - r.top;
  g.mouse.dx += nx - g.mouse.x;
  g.mouse.dy += ny - g.mouse.y;
  g.mouse.x = nx;
  g.mouse.y = ny;
});
canvas.addEventListener("pointerdown", (e) => {
  canvas.focus();
  const r = canvas.getBoundingClientRect();
  g.mouse.x = e.clientX - r.left;
  g.mouse.y = e.clientY - r.top;
  g.mouse.down = true;
  g.mouse.clicked = true;
});
window.addEventListener("pointerup", () => { g.mouse.down = false; });

let activeHooks = null;
function loadScene(name, payload) {
  const rec = sceneMap.get(name);
  if (!rec) {
    post("console", { level: "error", text: "Scene not found: " + name });
    return;
  }
  if (activeHooks && typeof activeHooks.cleanup === "function") {
    try { activeHooks.cleanup(g); } catch (err) {
      post("console", { level: "error", text: "Scene cleanup error: " + err.message });
    }
  }
  g.setHud("", "");
  if (THREE) setup3DScene();
  g.sceneName = rec.name;
  try {
    const factory = new Function(
      "g",
      rec.code +
        "\\nreturn { init: typeof init==='function'?init:null, update: typeof update==='function'?update:null, draw: typeof draw==='function'?draw:null, cleanup: typeof cleanup==='function'?cleanup:null };"
    );
    activeHooks = factory(g) || {};
    if (typeof activeHooks.init === "function") activeHooks.init(g, payload);
  } catch (err) {
    activeHooks = null;
    post("console", { level: "error", text: "Scene '" + rec.name + "' error: " + err.message });
  }
  if (THREE && g.isEditing) syncCameraGizmo();
}
g.goto = loadScene;

await Promise.all(spriteLoads);
resize();

renderStaticFrame = () => {
  if (THREE && g.renderer && g.scene) {
    if (editorGrid && editorGridMat && editorCam) {
      editorGrid.position.set(editorCam.position.x, 0, editorCam.position.z);
      editorGridMat.uniforms.uCamPos.value.copy(editorCam.position);
    }
    const cam = g.isEditing && editorCam ? editorCam : g.camera;
    if (cam) g.renderer.render(g.scene, cam);
  } else if (g.ctx) {
    if (!ed2Init) resetEditor2D();
    g.ctx.fillStyle = "#080a0e";
    g.ctx.fillRect(0, 0, g.w, g.h);
    drawInfiniteGrid2D();
    g.ctx.save();
    g.ctx.translate(g.w / 2, g.h / 2);
    g.ctx.scale(ed2Zoom, ed2Zoom);
    g.ctx.translate(-ed2x, -ed2y);
    if (activeHooks && typeof activeHooks.draw === "function") {
      try { activeHooks.draw(g); } catch (err) {
        post("console", { level: "error", text: "Scene '" + g.sceneName + "' preview error: " + err.message });
      }
    }
    g.ctx.restore();
    draw2DCameraFrame();
  }
};

function setup2DEditorControls() {
  if (THREE || !g.isEditing) return;
  let dragging = false;
  let lx = 0;
  let ly = 0;
  const moveKeys = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
  const held = new Set();
  let lastPan = 0;

  const scheduleRender = () => {
    if (edRaf) return;
    edRaf = requestAnimationFrame((now) => {
      edRaf = 0;
      if (held.size > 0) {
        const dt = Math.min(0.05, lastPan ? (now - lastPan) / 1000 : 0.016);
        lastPan = now;
        const speed = ((g.keys.ShiftLeft || g.keys.ShiftRight ? 900 : 420) / ed2Zoom) * dt;
        if (held.has("KeyW") || held.has("ArrowUp")) ed2y -= speed;
        if (held.has("KeyS") || held.has("ArrowDown")) ed2y += speed;
        if (held.has("KeyA") || held.has("ArrowLeft")) ed2x -= speed;
        if (held.has("KeyD") || held.has("ArrowRight")) ed2x += speed;
        renderStaticFrame();
        scheduleRender();
      } else {
        lastPan = 0;
        renderStaticFrame();
      }
    });
  };

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    canvas.focus();
    dragging = true;
    lx = e.clientX;
    ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lx;
    const dy = e.clientY - ly;
    lx = e.clientX;
    ly = e.clientY;
    ed2x -= dx / ed2Zoom;
    ed2y -= dy / ed2Zoom;
    scheduleRender();
  });
  const endDrag = () => { dragging = false; };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const wx = ed2x + (mx - g.w / 2) / ed2Zoom;
    const wy = ed2y + (my - g.h / 2) / ed2Zoom;
    ed2Zoom = g.clamp(ed2Zoom * Math.exp(-e.deltaY * 0.0014), 0.05, 12);
    ed2x = wx - (mx - g.w / 2) / ed2Zoom;
    ed2y = wy - (my - g.h / 2) / ed2Zoom;
    scheduleRender();
  }, { passive: false });

  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyF") {
      resetEditor2D();
      scheduleRender();
      return;
    }
    if (moveKeys.has(e.code)) {
      held.add(e.code);
      scheduleRender();
    }
  });
  window.addEventListener("keyup", (e) => { held.delete(e.code); });
  window.addEventListener("blur", () => { held.clear(); dragging = false; });
}

function setup3DEditorControls() {
  if (!THREE || !g.isEditing || !editorCam) return;
  let dragMode = "";
  let lx = 0;
  let ly = 0;
  const moveKeys = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
  const held = new Set();
  let lastFly = 0;

  const scheduleRender = () => {
    if (edRaf) return;
    edRaf = requestAnimationFrame((now) => {
      edRaf = 0;
      if (held.size > 0) {
        const dt = Math.min(0.05, lastFly ? (now - lastFly) / 1000 : 0.016);
        lastFly = now;
        const speed = (g.keys.ShiftLeft || g.keys.ShiftRight ? 16 : 6.5) * dt;
        const fwd = new THREE.Vector3();
        editorCam.getWorldDirection(fwd);
        const right = new THREE.Vector3().crossVectors(fwd, editorCam.up).normalize();
        const delta = new THREE.Vector3();
        if (held.has("KeyW") || held.has("ArrowUp")) delta.addScaledVector(fwd, speed);
        if (held.has("KeyS") || held.has("ArrowDown")) delta.addScaledVector(fwd, -speed);
        if (held.has("KeyD") || held.has("ArrowRight")) delta.addScaledVector(right, speed);
        if (held.has("KeyA") || held.has("ArrowLeft")) delta.addScaledVector(right, -speed);
        if (held.has("KeyE")) delta.y += speed;
        if (held.has("KeyQ")) delta.y -= speed;
        edTarget.add(delta);
        applyEditorCamera();
        renderStaticFrame();
        scheduleRender();
      } else {
        lastFly = 0;
        renderStaticFrame();
      }
    });
  };

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    canvas.focus();
    lx = e.clientX;
    ly = e.clientY;
    if (e.button === 2) dragMode = "look";
    else if (e.button === 1 || (e.button === 0 && e.shiftKey)) dragMode = "pan";
    else if (e.button === 0) dragMode = "orbit";
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragMode) return;
    const dx = e.clientX - lx;
    const dy = e.clientY - ly;
    lx = e.clientX;
    ly = e.clientY;
    if (dragMode === "orbit") {
      edYaw -= dx * 0.0065;
      edPitch = g.clamp(edPitch + dy * 0.0065, -1.48, 1.48);
      applyEditorCamera();
    } else if (dragMode === "look") {
      const eye = editorCam.position.clone();
      edYaw -= dx * 0.0045;
      edPitch = g.clamp(edPitch + dy * 0.0045, -1.48, 1.48);
      const cp = Math.cos(edPitch);
      const dir = new THREE.Vector3(-cp * Math.sin(edYaw), -Math.sin(edPitch), -cp * Math.cos(edYaw));
      edTarget.copy(eye).addScaledVector(dir, edDist);
      applyEditorCamera();
    } else if (dragMode === "pan") {
      const fwd = new THREE.Vector3();
      editorCam.getWorldDirection(fwd);
      const right = new THREE.Vector3().crossVectors(fwd, editorCam.up).normalize();
      const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
      const scale = edDist * 0.0014;
      edTarget.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
      applyEditorCamera();
    }
    scheduleRender();
  });
  const endDrag = () => { dragMode = ""; };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    edDist = g.clamp(edDist * Math.exp(e.deltaY * 0.0012), 1.0, 120);
    applyEditorCamera();
    scheduleRender();
  }, { passive: false });

  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyF") {
      resetEditorCamera();
      scheduleRender();
      return;
    }
    if (moveKeys.has(e.code)) {
      held.add(e.code);
      scheduleRender();
    }
  });
  window.addEventListener("keyup", (e) => { held.delete(e.code); });
  window.addEventListener("blur", () => { held.clear(); dragMode = ""; });
}

const targetScene = g.isEditing && data.previewSceneName
  ? (sceneMap.get(data.previewSceneName) || (data.scenes || []).find((s) => s.is_entry) || (data.scenes || [])[0])
  : ((data.scenes || []).find((s) => s.is_entry) || (data.scenes || [])[0]);

if (targetScene) loadScene(targetScene.name);
if (g.isEditing) {
  if (THREE) setup3DEditorControls();
  else setup2DEditorControls();
}
post("ready", { scene: targetScene ? targetScene.name : "", mode: data.mode, w: g.w, h: g.h });

if (g.isEditing) {
  renderStaticFrame();
} else {
  canvas.focus();
  let last = performance.now();
  function tick(now) {
    if (g.w <= 1 || g.h <= 1) resize();
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    g.dt = dt;
    g.time += dt;
    if (activeHooks) {
      try {
        if (typeof activeHooks.update === "function") activeHooks.update(g, dt);
        if (THREE && g.renderer && g.scene && g.camera) {
          g.renderer.render(g.scene, g.camera);
        } else if (typeof activeHooks.draw === "function") {
          activeHooks.draw(g);
        }
      } catch (err) {
        activeHooks = null;
        post("console", { level: "error", text: "Scene '" + g.sceneName + "' runtime error: " + err.message });
      }
    }
    for (const k in g.pressed) delete g.pressed[k];
    g.mouse.clicked = false;
    g.mouse.dx = 0;
    g.mouse.dy = 0;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
</script>
</body>
</html>`;
}
