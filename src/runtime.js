/* src/runtime.js
 * Sandboxed 2D (Canvas) & 3D (Three.js) game runtime executed inside the preview/play iframe.
 * Minified at build time by esbuild and embedded into buildGameHtml().
 */
import { toSpriteUrl } from "../shared/codec.mjs";
import { playWebAudioSpec } from "./audio.js";

const CAM_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64" fill="none">' +
  '<rect x="8" y="18" width="34" height="28" rx="6" fill="#ffffff"/>' +
  '<path d="M42 27L56 19V45L42 37V27Z" fill="#ffffff"/>' +
  "</svg>";

export default async function boot(THREE) {
  let consoleBurst = 0;
  let consoleWindowStart = 0;

  const post = (type, extra = {}) => {
    try {
      window.parent.postMessage({ __studio: true, type, ...extra }, "*");
    } catch (_) {}
  };

  const postConsole = (level, text) => {
    const now = performance.now();
    if (now - consoleWindowStart > 1000) {
      consoleWindowStart = now;
      consoleBurst = 0;
    }
    if (++consoleBurst > 40) return;
    post("console", { level, text: String(text || "").slice(0, 500) });
  };

  const fmt = (args) =>
    args
      .map((v) => {
        if (v instanceof Error) return v.message;
        if (typeof v === "object" && v !== null) {
          try {
            return JSON.stringify(v);
          } catch {
            return String(v);
          }
        }
        return String(v);
      })
      .join(" ");

  for (const lvl of ["log", "warn", "error"]) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...args) => {
      orig(...args);
      postConsole(lvl, fmt(args));
    };
  }
  window.addEventListener("error", (e) => postConsole("error", e.message || "Runtime error"));
  window.addEventListener("unhandledrejection", (e) =>
    postConsole("error", String(e.reason?.message || e.reason || "Unhandled error"))
  );

  const data = JSON.parse(document.getElementById("__game_data")?.textContent || "{}");
  const canvas = document.getElementById("stage");
  const hudL = document.getElementById("hud-l");
  const hudR = document.getElementById("hud-r");

  const sprites = new Map();
  const textures = new Map();
  const assetRaw = new Map();
  const sounds = new Map();
  const soundSpecs = new Map();
  const jsonData = new Map();
  const materialsSpec = new Map();
  const scriptsCode = new Map();
  const scriptCache = new Map();
  const sceneMap = new Map();

  let audioCtx = null;
  function playSfx(name) {
    const raw = sounds.get(name);
    if (!raw) return;
    if (raw.startsWith("data:audio/")) {
      new Audio(raw).play().catch(() => {});
      return;
    }
    const spec = soundSpecs.get(name);
    if (!spec) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    playWebAudioSpec(audioCtx, spec);
  }

  let lastFont = "";
  const g = {
    dimension: data.dimension || "2d",
    isEditing: data.mode === "edit",
    canvas,
    ctx: data.dimension === "3d" ? null : canvas.getContext("2d"),
    THREE,
    scene: null,
    camera: null,
    renderer: null,
    w: Math.max(1, window.innerWidth),
    h: Math.max(1, window.innerHeight),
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
    sfx: (name) => {
      if (!g.isEditing) playSfx(name);
    },
    data: (name) => jsonData.get(name),
    setHud: (left = "", right = "") => {
      hudL.textContent = String(left);
      hudR.textContent = String(right);
    },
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
        postConsole("error", "Script '" + name + "' error: " + err.message);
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
      if (spec.opacity != null && spec.opacity < 1) {
        opts.transparent = true;
        opts.opacity = spec.opacity;
      }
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
      const font = (opts.weight || "600") + " " + (opts.size || 16) + "px -apple-system,sans-serif";
      if (font !== lastFont) {
        g.ctx.font = font;
        lastFont = font;
      }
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

  function syncAssets(assetList) {
    const loads = [];
    const seenSprites = new Set();
    sounds.clear();
    soundSpecs.clear();
    jsonData.clear();
    materialsSpec.clear();
    scriptsCode.clear();
    scriptCache.clear();

    for (const a of assetList || []) {
      if (a.kind === "sprite") {
        seenSprites.add(a.name);
        const raw = String(a.content || "");
        if (assetRaw.get(a.name) === raw && sprites.has(a.name)) continue;
        assetRaw.set(a.name, raw);
        const url = toSpriteUrl(raw);
        if (!url) {
          sprites.delete(a.name);
          const oldTex = textures.get(a.name);
          if (oldTex) {
            oldTex.dispose();
            textures.delete(a.name);
          }
          continue;
        }
        loads.push(
          new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              sprites.set(a.name, img);
              if (THREE) {
                const oldTex = textures.get(a.name);
                if (oldTex) oldTex.dispose();
                const tex = new THREE.Texture(img);
                tex.colorSpace = THREE.SRGBColorSpace;
                tex.needsUpdate = true;
                textures.set(a.name, tex);
              }
              resolve();
            };
            img.onerror = resolve;
            img.src = url;
          })
        );
      } else if (a.kind === "sound") {
        const trimmed = String(a.content || "").trim();
        sounds.set(a.name, trimmed);
        if (trimmed && !trimmed.startsWith("data:audio/")) {
          try {
            soundSpecs.set(a.name, JSON.parse(trimmed));
          } catch (_) {}
        }
      } else if (a.kind === "data") {
        try {
          jsonData.set(a.name, JSON.parse(a.content || "{}"));
        } catch (err) {
          postConsole("error", "Invalid JSON in data asset '" + a.name + "': " + err.message);
        }
      } else if (a.kind === "material") {
        try {
          materialsSpec.set(a.name, JSON.parse(a.content || "{}"));
        } catch (err) {
          postConsole("error", "Invalid JSON in material '" + a.name + "': " + err.message);
        }
      } else if (a.kind === "script") {
        scriptsCode.set(a.name, a.content || "");
      }
    }

    for (const name of Array.from(sprites.keys())) {
      if (!seenSprites.has(name)) {
        sprites.delete(name);
        assetRaw.delete(name);
        const oldTex = textures.get(name);
        if (oldTex) {
          oldTex.dispose();
          textures.delete(name);
        }
      }
    }

    return Promise.all(loads);
  }

  function syncScenes(sceneList) {
    sceneMap.clear();
    for (const s of sceneList || []) sceneMap.set(s.name, s);
  }

  syncScenes(data.scenes);
  const initialLoads = [syncAssets(data.assets)];

  let camIconImg = null;
  let camIconTex = null;
  if (g.isEditing) {
    initialLoads.push(
      new Promise((resolve) => {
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
      })
    );
  }

  // ---------- 2D Editor State & Cached Vignette ----------
  let ed2x = 0;
  let ed2y = 0;
  let ed2Zoom = 0.82;
  let ed2Init = false;
  let vignetteGrad = null;
  let vignetteW = 0;
  let vignetteH = 0;

  function resetEditor2D() {
    ed2x = g.w / 2;
    ed2y = g.h / 2;
    ed2Zoom = 0.82;
    ed2Init = true;
  }

  function getVignette(ctx) {
    if (vignetteGrad && vignetteW === g.w && vignetteH === g.h) return vignetteGrad;
    const cx = g.w / 2;
    const cy = g.h / 2;
    const rOut = Math.hypot(g.w, g.h) * 0.56;
    const grad = ctx.createRadialGradient(cx, cy, rOut * 0.28, cx, cy, rOut);
    grad.addColorStop(0, "rgba(8,10,14,0)");
    grad.addColorStop(0.72, "rgba(8,10,14,0.45)");
    grad.addColorStop(1, "rgba(8,10,14,0.92)");
    vignetteGrad = grad;
    vignetteW = g.w;
    vignetteH = g.h;
    return grad;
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

    ctx.fillStyle = getVignette(ctx);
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

  // ---------- 3D Editor State, Reusable Grid & In-Place Frustum Gizmo ----------
  let editorCam = null;
  let editorGrid = null;
  let editorGridMat = null;
  let camGizmo = null;
  let camGizmoPosAttr = null;
  let camGizmoIconSprite = null;
  let edTarget = null;
  let edYaw = 0.65;
  let edPitch = 0.36;
  let edDist = 9.5;
  let edRaf = 0;
  let playRaf = 0;
  let disposed = false;

  const _vFwd = THREE ? new THREE.Vector3() : null;
  const _vRight = THREE ? new THREE.Vector3() : null;
  const _vUp = THREE ? new THREE.Vector3() : null;
  const _vDelta = THREE ? new THREE.Vector3() : null;
  const _vEye = THREE ? new THREE.Vector3() : null;
  const _vDir = THREE ? new THREE.Vector3() : null;

  function ensureInfiniteGrid3D() {
    if (editorGrid) return editorGrid;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      extensions: { derivatives: true },
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uMaxDist: { value: 64.0 },
      },
      vertexShader: [
        "varying vec3 vWorld;",
        "void main() {",
        "  vec4 wp = modelMatrix * vec4(position, 1.0);",
        "  vWorld = wp.xyz;",
        "  gl_Position = projectionMatrix * viewMatrix * wp;",
        "}",
      ].join("\n"),
      fragmentShader: [
        "varying vec3 vWorld;",
        "uniform vec3 uCamPos;",
        "uniform float uMaxDist;",
        "float gridLine(vec2 p, vec2 fw) {",
        "  vec2 gr = abs(fract(p - 0.5) - 0.5) / fw;",
        "  return 1.0 - min(min(gr.x, gr.y), 1.0);",
        "}",
        "void main() {",
        "  vec2 fw = max(fwidth(vWorld.xz), vec2(0.0001));",
        "  float minor = gridLine(vWorld.xz, fw);",
        "  float major = gridLine(vWorld.xz * 0.1, fw * 0.1);",
        "  float xAxis = 1.0 - min(abs(vWorld.z) / (fw.y * 1.3), 1.0);",
        "  float zAxis = 1.0 - min(abs(vWorld.x) / (fw.x * 1.3), 1.0);",
        "  float dist = length(vWorld.xz - uCamPos.xz);",
        "  float fade = 1.0 - smoothstep(uMaxDist * 0.22, uMaxDist, dist);",
        "  float minorFade = 1.0 - smoothstep(uMaxDist * 0.1, uMaxDist * 0.52, dist);",
        "  vec3 col = vec3(0.45, 0.52, 0.64);",
        "  float a = max(minor * 0.17 * minorFade, major * 0.32) * fade;",
        "  if (xAxis > 0.01) { col = mix(col, vec3(0.75, 0.35, 0.38), xAxis); a = max(a, xAxis * 0.45 * fade); }",
        "  if (zAxis > 0.01) { col = mix(col, vec3(0.35, 0.55, 0.85), zAxis); a = max(a, zAxis * 0.45 * fade); }",
        "  if (a < 0.004) discard;",
        "  gl_FragColor = vec4(col, a);",
        "}",
      ].join("\n"),
    });
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1;
    mesh.userData.__editorShared = true;
    editorGridMat = mat;
    editorGrid = mesh;
    return mesh;
  }

  function updateGridTransform() {
    if (!editorGrid || !editorGridMat || !editorCam) return;
    const maxDist = Math.max(48, Math.abs(editorCam.position.y) * 9 + 36);
    const radius = maxDist * 1.15;
    editorGrid.position.set(editorCam.position.x, 0, editorCam.position.z);
    editorGrid.scale.set(radius, 1, radius);
    editorGridMat.uniforms.uCamPos.value.copy(editorCam.position);
    editorGridMat.uniforms.uMaxDist.value = maxDist;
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
    updateGridTransform();
  }

  function ensureCameraGizmo() {
    if (camGizmo) {
      if (camIconTex && !camGizmoIconSprite) {
        camGizmoIconSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: camIconTex, transparent: true }));
        camGizmoIconSprite.scale.set(0.82, 0.82, 1);
        camGizmoIconSprite.userData.__editorShared = true;
        camGizmo.add(camGizmoIconSprite);
      }
      return camGizmo;
    }
    const group = new THREE.Group();
    group.userData.__editorShared = true;
    if (camIconTex) {
      camGizmoIconSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: camIconTex, transparent: true }));
      camGizmoIconSprite.scale.set(0.82, 0.82, 1);
      camGizmoIconSprite.userData.__editorShared = true;
      group.add(camGizmoIconSprite);
    }
    const arr = new Float32Array(16 * 3);
    camGizmoPosAttr = new THREE.BufferAttribute(arr, 3);
    const fGeo = new THREE.BufferGeometry();
    fGeo.setAttribute("position", camGizmoPosAttr);
    const frustum = new THREE.LineSegments(
      fGeo,
      new THREE.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.42 })
    );
    frustum.userData.__editorShared = true;
    group.add(frustum);
    camGizmo = group;
    return group;
  }

  function syncCameraGizmo() {
    if (!THREE || !g.isEditing || !g.scene || !g.camera) return;
    g.camera.aspect = Math.max(1, g.w) / Math.max(1, g.h);
    g.camera.updateProjectionMatrix();
    const gizmo = ensureCameraGizmo();
    const d = 3.2;
    const halfH = Math.tan(THREE.MathUtils.degToRad((g.camera.fov || 60) * 0.5)) * d;
    const halfW = halfH * (g.camera.aspect || 1.6);
    const a = camGizmoPosAttr.array;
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
    a.set(pts);
    camGizmoPosAttr.needsUpdate = true;
    gizmo.position.copy(g.camera.position);
    gizmo.quaternion.copy(g.camera.quaternion);
    if (gizmo.parent !== g.scene) g.scene.add(gizmo);
  }

  function disposeSceneObjects(scene) {
    if (!scene) return;
    scene.traverse((obj) => {
      if (obj.userData && obj.userData.__editorShared) return;
      if (obj.geometry && typeof obj.geometry.dispose === "function") obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && typeof m.dispose === "function") m.dispose();
        }
      }
    });
  }

  function setup3DScene() {
    if (g.scene) {
      if (editorGrid && editorGrid.parent === g.scene) g.scene.remove(editorGrid);
      if (camGizmo && camGizmo.parent === g.scene) g.scene.remove(camGizmo);
      disposeSceneObjects(g.scene);
    }
    g.scene = new THREE.Scene();
    g.scene.background = new THREE.Color("#080a0e");
    const hemi = new THREE.HemisphereLight(0xdce6ff, 0x1b1f28, 0.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.1);
    dir.position.set(6, 12, 8);
    dir.castShadow = !g.isEditing;
    g.scene.add(hemi, dir);
    if (g.isEditing) {
      g.scene.add(ensureInfiniteGrid3D());
    }
    g.camera = new THREE.PerspectiveCamera(60, Math.max(1, g.w) / Math.max(1, g.h), 0.1, 1000);
    g.camera.position.set(0, 1.8, 5);
    g.camera.lookAt(0, 1, 0);
    if (g.isEditing) {
      if (!editorCam) {
        editorCam = new THREE.PerspectiveCamera(55, Math.max(1, g.w) / Math.max(1, g.h), 0.05, 2000);
        resetEditorCamera();
      } else {
        editorCam.aspect = Math.max(1, g.w) / Math.max(1, g.h);
        editorCam.updateProjectionMatrix();
        applyEditorCamera();
      }
    }
  }

  function disposeAll() {
    if (disposed) return;
    disposed = true;
    if (edRaf) cancelAnimationFrame(edRaf);
    if (playRaf) cancelAnimationFrame(playRaf);
    edRaf = 0;
    playRaf = 0;
    if (THREE) {
      if (g.scene) disposeSceneObjects(g.scene);
      if (editorGrid) {
        editorGrid.geometry.dispose();
        editorGrid.material.dispose();
      }
      if (camGizmo) {
        camGizmo.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        });
      }
      if (camIconTex) camIconTex.dispose();
      for (const tex of textures.values()) tex.dispose();
      textures.clear();
      if (g.renderer) {
        g.renderer.dispose();
        try {
          g.renderer.forceContextLoss();
        } catch (_) {}
      }
    }
    if (audioCtx && audioCtx.state !== "closed") {
      audioCtx.close().catch(() => {});
    }
  }

  let renderStaticFrame = () => {};
  let lastW = 0;
  let lastH = 0;
  let lastDpr = 0;

  function resize(force = false) {
    if (disposed) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!force && w === lastW && h === lastH && dpr === lastDpr) return;
    lastW = w;
    lastH = h;
    lastDpr = dpr;
    g.w = w;
    g.h = h;

    if (THREE && g.renderer) {
      g.renderer.setPixelRatio(dpr);
      g.renderer.setSize(w, h, false);
      if (g.camera) {
        g.camera.aspect = w / h;
        g.camera.updateProjectionMatrix();
      }
      if (editorCam) {
        editorCam.aspect = w / h;
        editorCam.updateProjectionMatrix();
      }
      if (g.isEditing && g.scene && g.camera) syncCameraGizmo();
    } else if (g.ctx) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      lastFont = "";
    }
    if (g.isEditing) renderStaticFrame();
  }

  if (THREE) {
    g.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    g.renderer.shadowMap.enabled = !g.isEditing;
  }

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
  window.addEventListener("blur", () => {
    for (const k in g.keys) g.keys[k] = false;
    for (const k in g.pressed) delete g.pressed[k];
    g.mouse.down = false;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (g.isEditing) return;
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
    if (g.isEditing) return;
    const r = canvas.getBoundingClientRect();
    g.mouse.x = e.clientX - r.left;
    g.mouse.y = e.clientY - r.top;
    g.mouse.down = true;
    g.mouse.clicked = true;
  });
  window.addEventListener("pointerup", () => {
    g.mouse.down = false;
  });
  window.addEventListener("pagehide", disposeAll);

  let activeHooks = null;
  let resumePlayLoop = () => {};

  function loadScene(name, payload) {
    const rec = sceneMap.get(name);
    if (!rec) {
      if (THREE) {
        setup3DScene();
        if (g.isEditing) syncCameraGizmo();
      }
      activeHooks = null;
      return;
    }
    if (activeHooks && typeof activeHooks.cleanup === "function") {
      try {
        activeHooks.cleanup(g);
      } catch (err) {
        postConsole("error", "Scene cleanup error: " + err.message);
      }
    }
    g.setHud("", "");
    if (THREE) setup3DScene();
    g.sceneName = rec.name;
    try {
      const factory = new Function(
        "g",
        rec.code +
          "\nreturn { init: typeof init==='function'?init:null, update: typeof update==='function'?update:null, draw: typeof draw==='function'?draw:null, cleanup: typeof cleanup==='function'?cleanup:null };"
      );
      activeHooks = factory(g) || {};
      if (typeof activeHooks.init === "function") activeHooks.init(g, payload);
      if (!g.isEditing) resumePlayLoop();
    } catch (err) {
      activeHooks = null;
      postConsole("error", "Scene '" + rec.name + "' error: " + err.message);
    }
    if (THREE && g.isEditing) syncCameraGizmo();
  }
  g.goto = loadScene;

  await Promise.all(initialLoads);
  if (disposed) return;

  resize(true);
  window.addEventListener("resize", () => resize(false));
  if (typeof ResizeObserver === "function") new ResizeObserver(() => resize(false)).observe(document.body);

  renderStaticFrame = () => {
    if (disposed) return;
    if (THREE && g.renderer && g.scene) {
      updateGridTransform();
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
        try {
          activeHooks.draw(g);
        } catch (err) {
          postConsole("error", "Scene '" + g.sceneName + "' preview error: " + err.message);
        }
      }
      g.ctx.restore();
      draw2DCameraFrame();
    }
  };

  function setupEditorLoop(moveKeys, onStep, onReset) {
    const held = new Set();
    let lastT = 0;

    const scheduleRender = () => {
      if (edRaf || disposed) return;
      edRaf = requestAnimationFrame((now) => {
        edRaf = 0;
        if (disposed) return;
        if (held.size > 0) {
          const dt = Math.min(0.05, lastT ? (now - lastT) / 1000 : 0.016);
          lastT = now;
          onStep(held, dt);
          renderStaticFrame();
          scheduleRender();
        } else {
          lastT = 0;
          renderStaticFrame();
        }
      });
    };

    window.addEventListener("keydown", (e) => {
      if (e.code === "KeyF") {
        onReset();
        scheduleRender();
        return;
      }
      if (moveKeys.has(e.code)) {
        held.add(e.code);
        scheduleRender();
      }
    });
    window.addEventListener("keyup", (e) => held.delete(e.code));
    window.addEventListener("blur", () => held.clear());

    return scheduleRender;
  }

  function setup2DEditorControls() {
    if (THREE || !g.isEditing) return;
    let dragging = false;
    let lx = 0;
    let ly = 0;
    const moveKeys = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

    const scheduleRender = setupEditorLoop(
      moveKeys,
      (held, dt) => {
        const speed = ((g.keys.ShiftLeft || g.keys.ShiftRight ? 900 : 420) / ed2Zoom) * dt;
        if (held.has("KeyW") || held.has("ArrowUp")) ed2y -= speed;
        if (held.has("KeyS") || held.has("ArrowDown")) ed2y += speed;
        if (held.has("KeyA") || held.has("ArrowLeft")) ed2x -= speed;
        if (held.has("KeyD") || held.has("ArrowRight")) ed2x += speed;
      },
      resetEditor2D
    );

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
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
    const endDrag = () => {
      dragging = false;
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    window.addEventListener("blur", endDrag);

    canvas.addEventListener(
      "wheel",
      (e) => {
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
      },
      { passive: false }
    );
  }

  function setup3DEditorControls() {
    if (!THREE || !g.isEditing || !editorCam) return;
    let dragMode = "";
    let lx = 0;
    let ly = 0;
    const moveKeys = new Set([
      "KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE",
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    ]);

    const scheduleRender = setupEditorLoop(
      moveKeys,
      (held, dt) => {
        const speed = (g.keys.ShiftLeft || g.keys.ShiftRight ? 16 : 6.5) * dt;
        editorCam.getWorldDirection(_vFwd);
        _vRight.crossVectors(_vFwd, editorCam.up).normalize();
        _vDelta.set(0, 0, 0);
        if (held.has("KeyW") || held.has("ArrowUp")) _vDelta.addScaledVector(_vFwd, speed);
        if (held.has("KeyS") || held.has("ArrowDown")) _vDelta.addScaledVector(_vFwd, -speed);
        if (held.has("KeyD") || held.has("ArrowRight")) _vDelta.addScaledVector(_vRight, speed);
        if (held.has("KeyA") || held.has("ArrowLeft")) _vDelta.addScaledVector(_vRight, -speed);
        if (held.has("KeyE")) _vDelta.y += speed;
        if (held.has("KeyQ")) _vDelta.y -= speed;
        edTarget.add(_vDelta);
        applyEditorCamera();
      },
      resetEditorCamera
    );

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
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
        _vEye.copy(editorCam.position);
        edYaw -= dx * 0.0045;
        edPitch = g.clamp(edPitch + dy * 0.0045, -1.48, 1.48);
        const cp = Math.cos(edPitch);
        _vDir.set(-cp * Math.sin(edYaw), -Math.sin(edPitch), -cp * Math.cos(edYaw));
        edTarget.copy(_vEye).addScaledVector(_vDir, edDist);
        applyEditorCamera();
      } else if (dragMode === "pan") {
        editorCam.getWorldDirection(_vFwd);
        _vRight.crossVectors(_vFwd, editorCam.up).normalize();
        _vUp.crossVectors(_vRight, _vFwd).normalize();
        const scale = edDist * 0.0014;
        edTarget.addScaledVector(_vRight, -dx * scale).addScaledVector(_vUp, dy * scale);
        applyEditorCamera();
      }
      scheduleRender();
    });
    const endDrag = () => {
      dragMode = "";
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    window.addEventListener("blur", endDrag);
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        edDist = g.clamp(edDist * Math.exp(e.deltaY * 0.0012), 1.0, 120);
        applyEditorCamera();
        scheduleRender();
      },
      { passive: false }
    );
  }

  function resolveTargetScene(sceneList, previewSceneName) {
    if (g.isEditing && previewSceneName && sceneMap.has(previewSceneName)) {
      return sceneMap.get(previewSceneName);
    }
    return (sceneList || []).find((s) => s.is_entry) || (sceneList || [])[0] || null;
  }

  let updateSeq = 0;
  window.addEventListener("message", async (e) => {
    const msg = e.data;
    if (!msg || !msg.__studioHost) return;
    if (msg.type === "dispose") {
      disposeAll();
      return;
    }
    if (msg.type === "update" && g.isEditing && !disposed) {
      const seq = ++updateSeq;
      syncScenes(msg.scenes);
      await syncAssets(msg.assets);
      if (seq !== updateSeq || disposed) return;
      g.state = {};
      const next = resolveTargetScene(msg.scenes, msg.previewSceneName);
      loadScene(next ? next.name : "");
      renderStaticFrame();
    }
  });

  const initialScene = resolveTargetScene(data.scenes, data.previewSceneName);
  loadScene(initialScene ? initialScene.name : "");

  if (g.isEditing) {
    if (THREE) setup3DEditorControls();
    else setup2DEditorControls();
    renderStaticFrame();
    post("ready");
  } else {
    canvas.focus();
    let last = performance.now();
    function tick(now) {
      playRaf = 0;
      if (disposed || !activeHooks) return;
      if (g.w <= 1 || g.h <= 1) resize(false);
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      g.dt = dt;
      g.time += dt;
      try {
        if (typeof activeHooks.update === "function") activeHooks.update(g, dt);
        if (THREE && g.renderer && g.scene && g.camera) {
          g.renderer.render(g.scene, g.camera);
        } else if (typeof activeHooks.draw === "function") {
          activeHooks.draw(g);
        }
      } catch (err) {
        activeHooks = null;
        postConsole("error", "Scene '" + g.sceneName + "' runtime error: " + err.message);
        return;
      }
      for (const k in g.pressed) delete g.pressed[k];
      g.mouse.clicked = false;
      g.mouse.dx = 0;
      g.mouse.dy = 0;
      playRaf = requestAnimationFrame(tick);
    }
    resumePlayLoop = () => {
      if (!playRaf && activeHooks && !disposed) {
        last = performance.now();
        playRaf = requestAnimationFrame(tick);
      }
    };
    post("ready");
    resumePlayLoop();
  }
}
