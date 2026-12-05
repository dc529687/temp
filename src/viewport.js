/* src/viewport.js
 * Unity-style interactive 2D & 3D Scene Viewport plugin (loaded ONLY in Studio; 0 bytes on /play).
 * Preserves camera position across live code/MCP hot-reloads and supports seamless Scene <-> Game toggling.
 */

const CAM_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64" fill="none">' +
  '<rect x="8" y="18" width="34" height="28" rx="6" fill="#ffffff"/>' +
  '<path d="M42 27L56 19V45L42 37V27Z" fill="#ffffff"/></svg>';

export default function attachViewport({ g, THREE, canvas, requestRender, getDpr, isDisposed }) {
  let active = Boolean(g.isEditing);
  let camIconImg = null;
  let camIconTex = null;
  let edRaf = 0;

  // Load white camera gizmo icon
  const iconImg = new Image();
  iconImg.onload = () => {
    if (isDisposed()) return;
    camIconImg = iconImg;
    if (THREE) {
      camIconTex = new THREE.Texture(iconImg);
      camIconTex.colorSpace = THREE.SRGBColorSpace;
      camIconTex.needsUpdate = true;
      if (camGizmo && !camGizmoIcon) attachCamSprite();
    }
    if (active) requestRender();
  };
  iconImg.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(CAM_ICON_SVG);

  // ---------- 2D Infinite Grid, Camera Frame & Pan/Zoom ----------
  let ed2x = 0, ed2y = 0, ed2Zoom = 0.82, ed2Init = false, ed2Moved = false;
  let vigGrad = null, vigW = 0, vigH = 0;

  function reset2D() {
    ed2x = g.w / 2;
    ed2y = g.h / 2;
    ed2Zoom = 0.82;
    ed2Init = g.w > 2 && g.h > 2;
    ed2Moved = false;
  }

  function drawGrid2D(ctx) {
    let step = 32;
    while (step * ed2Zoom < 18) step *= 2;
    while (step * ed2Zoom > 64) step /= 2;
    const major = step * 4;
    const halfW = g.w / (2 * ed2Zoom), halfH = g.h / (2 * ed2Zoom);
    const minX = ed2x - halfW, maxX = ed2x + halfW, minY = ed2y - halfH, maxY = ed2y + halfH;
    const cx = g.w / 2, cy = g.h / 2;

    ctx.save();
    ctx.lineWidth = 1;
    const strokeLines = (inc, skipMajor, color) => {
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (let x = Math.floor(minX / inc) * inc; x <= maxX; x += inc) {
        if (skipMajor && Math.abs(x % major) < 0.001) continue;
        const sx = Math.round(cx + (x - ed2x) * ed2Zoom) + 0.5;
        ctx.moveTo(sx, 0); ctx.lineTo(sx, g.h);
      }
      for (let y = Math.floor(minY / inc) * inc; y <= maxY; y += inc) {
        if (skipMajor && Math.abs(y % major) < 0.001) continue;
        const sy = Math.round(cy + (y - ed2y) * ed2Zoom) + 0.5;
        ctx.moveTo(0, sy); ctx.lineTo(g.w, sy);
      }
      ctx.stroke();
    };
    strokeLines(step, true, "rgba(148,163,184,0.09)");
    strokeLines(major, false, "rgba(148,163,184,0.19)");

    const ox = Math.round(cx - ed2x * ed2Zoom) + 0.5;
    const oy = Math.round(cy - ed2y * ed2Zoom) + 0.5;
    if (oy >= 0 && oy <= g.h) {
      ctx.strokeStyle = "rgba(191,90,98,0.4)";
      ctx.beginPath(); ctx.moveTo(0, oy); ctx.lineTo(g.w, oy); ctx.stroke();
    }
    if (ox >= 0 && ox <= g.w) {
      ctx.strokeStyle = "rgba(90,140,217,0.4)";
      ctx.beginPath(); ctx.moveTo(ox, 0); ctx.lineTo(ox, g.h); ctx.stroke();
    }

    if (!vigGrad || vigW !== g.w || vigH !== g.h) {
      const rOut = Math.hypot(g.w, g.h) * 0.56;
      vigGrad = ctx.createRadialGradient(cx, cy, rOut * 0.28, cx, cy, rOut);
      vigGrad.addColorStop(0, "rgba(8,10,14,0)");
      vigGrad.addColorStop(0.72, "rgba(8,10,14,0.45)");
      vigGrad.addColorStop(1, "rgba(8,10,14,0.9)");
      vigW = g.w; vigH = g.h;
    }
    ctx.fillStyle = vigGrad;
    ctx.fillRect(0, 0, g.w, g.h);
    ctx.restore();
  }

  function drawCameraFrame2D(ctx) {
    const x0 = g.w / 2 + (0 - ed2x) * ed2Zoom;
    const y0 = g.h / 2 + (0 - ed2y) * ed2Zoom;
    ctx.save();
    ctx.strokeStyle = "rgba(203,213,225,0.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(g.w * ed2Zoom), Math.round(g.h * ed2Zoom));
    if (camIconImg) ctx.drawImage(camIconImg, Math.round(x0) + 4, Math.round(y0) - 22, 18, 18);
    ctx.restore();
  }

  // ---------- 3D Infinite Shader Grid, Camera Frustum Gizmo & Orbit/Fly Camera ----------
  let editorCam = null, editorGrid = null, editorGridMat = null;
  let camGizmo = null, camGizmoPos = null, camGizmoIcon = null;
  let lastGizmoFov = 0, lastGizmoAspect = 0;
  let rectLeft = 0, rectTop = 0, rectReady = false;
  let edTarget = null, edYaw = 0.65, edPitch = 0.36, edDist = 9.5;
  const vFwd = THREE ? new THREE.Vector3() : null;
  const vRight = THREE ? new THREE.Vector3() : null;
  const vUp = THREE ? new THREE.Vector3() : null;
  const vDelta = THREE ? new THREE.Vector3() : null;
  const vEye = THREE ? new THREE.Vector3() : null;
  const vDir = THREE ? new THREE.Vector3() : null;

  function ensureGrid3D() {
    if (editorGrid) return editorGrid;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      extensions: { derivatives: true },
      uniforms: { uCamPos: { value: new THREE.Vector3() }, uMaxDist: { value: 64.0 } },
      vertexShader: "varying vec3 vW;void main(){vec4 w=modelMatrix*vec4(position,1.);vW=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}",
      fragmentShader:
        "varying vec3 vW;uniform vec3 uCamPos;uniform float uMaxDist;" +
        "float gln(vec2 p,vec2 fw){vec2 gr=abs(fract(p-.5)-.5)/fw;return 1.-min(min(gr.x,gr.y),1.);}" +
        "void main(){vec2 fw=max(fwidth(vW.xz),vec2(.0001));float mn=gln(vW.xz,fw),mj=gln(vW.xz*.1,fw*.1);" +
        "float xa=1.-min(abs(vW.z)/(fw.y*1.3),1.),za=1.-min(abs(vW.x)/(fw.x*1.3),1.);" +
        "float d=length(vW.xz-uCamPos.xz),fd=1.-smoothstep(uMaxDist*.22,uMaxDist,d),mf=1.-smoothstep(uMaxDist*.1,uMaxDist*.52,d);" +
        "vec3 c=vec3(.45,.52,.64);float a=max(mn*.17*mf,mj*.32)*fd;" +
        "if(xa>.01){c=mix(c,vec3(.75,.35,.38),xa);a=max(a,xa*.45*fd);}" +
        "if(za>.01){c=mix(c,vec3(.35,.55,.85),za);a=max(a,za*.45*fd);}" +
        "if(a<.004)discard;gl_FragColor=vec4(c,a);}",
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

  function attachCamSprite() {
    if (!camIconTex || !camGizmo || camGizmoIcon) return;
    camGizmoIcon = new THREE.Sprite(new THREE.SpriteMaterial({ map: camIconTex, transparent: true }));
    camGizmoIcon.scale.set(0.82, 0.82, 1);
    camGizmoIcon.userData.__editorShared = true;
    camGizmo.add(camGizmoIcon);
  }

  function ensureCameraGizmo() {
    if (camGizmo) { attachCamSprite(); return camGizmo; }
    const group = new THREE.Group();
    group.userData.__editorShared = true;
    camGizmoPos = new THREE.BufferAttribute(new Float32Array(16 * 3), 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", camGizmoPos);
    const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.45 }));
    lines.userData.__editorShared = true;
    group.add(lines);
    camGizmo = group;
    attachCamSprite();
    return group;
  }

  function updateGrid3D() {
    if (!editorGrid || !editorGridMat || !editorCam) return;
    const maxDist = Math.max(48, Math.abs(editorCam.position.y) * 9 + 36);
    const r = maxDist * 1.15;
    editorGrid.position.set(editorCam.position.x, 0, editorCam.position.z);
    editorGrid.scale.set(r, 1, r);
    editorGridMat.uniforms.uCamPos.value.copy(editorCam.position);
    editorGridMat.uniforms.uMaxDist.value = maxDist;
  }

  function applyCam3D() {
    if (!editorCam || !edTarget) return;
    const cp = Math.cos(edPitch);
    editorCam.position.set(
      edTarget.x + edDist * cp * Math.sin(edYaw),
      edTarget.y + edDist * Math.sin(edPitch),
      edTarget.z + edDist * cp * Math.cos(edYaw)
    );
    editorCam.lookAt(edTarget);
    updateGrid3D();
  }

  function reset3D() {
    if (!THREE) return;
    if (!editorCam) editorCam = new THREE.PerspectiveCamera(55, Math.max(1, g.w) / Math.max(1, g.h), 0.05, 2000);
    if (!edTarget) edTarget = new THREE.Vector3(0, 1, 1.5);
    else edTarget.set(0, 1, 1.5);
    edYaw = 0.65;
    edPitch = 0.36;
    edDist = 9.5;
    applyCam3D();
  }

  function syncGizmo3D() {
    if (!THREE || !g.scene || !g.camera) return;
    const gizmo = ensureCameraGizmo();
    const fov = g.camera.fov || 60;
    const aspect = g.camera.aspect || Math.max(1, g.w) / Math.max(1, g.h);
    if (fov !== lastGizmoFov || aspect !== lastGizmoAspect) {
      lastGizmoFov = fov;
      lastGizmoAspect = aspect;
      const d = 3.2;
      const halfH = Math.tan(THREE.MathUtils.degToRad(fov * 0.5)) * d;
      const halfW = halfH * aspect;
      camGizmoPos.array.set([
        0, 0, 0, -halfW, halfH, -d, 0, 0, 0, halfW, halfH, -d,
        0, 0, 0, halfW, -halfH, -d, 0, 0, 0, -halfW, -halfH, -d,
        -halfW, halfH, -d, halfW, halfH, -d, halfW, halfH, -d, halfW, -halfH, -d,
        halfW, -halfH, -d, -halfW, -halfH, -d, -halfW, -halfH, -d, -halfW, halfH, -d,
      ]);
      camGizmoPos.needsUpdate = true;
    }
    gizmo.position.copy(g.camera.position);
    gizmo.quaternion.copy(g.camera.quaternion);
    if (gizmo.parent !== g.scene) g.scene.add(gizmo);
  }

  function attachHelpers3D() {
    if (!THREE || !g.scene) return;
    if (!editorCam) reset3D();
    const grid = ensureGrid3D();
    if (grid.parent !== g.scene) g.scene.add(grid);
    syncGizmo3D();
    updateGrid3D();
  }

  function detachHelpers3D() {
    if (!THREE || !g.scene) return;
    if (editorGrid && editorGrid.parent === g.scene) g.scene.remove(editorGrid);
    if (camGizmo && camGizmo.parent === g.scene) g.scene.remove(camGizmo);
  }

  // ---------- Unity-Style Navigation Controls (2D & 3D) ----------
  const heldKeys = new Set();
  const moveKeys = new Set(
    THREE
      ? ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
      : ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
  );
  let shiftDown = false;
  let lastFlyT = 0;
  let dragMode = "";
  let lx = 0, ly = 0;

  function stepMove(dt) {
    if (THREE && editorCam && edTarget) {
      const speed = (shiftDown ? 18 : 7) * dt;
      editorCam.getWorldDirection(vFwd);
      vRight.crossVectors(vFwd, editorCam.up).normalize();
      vDelta.set(0, 0, 0);
      if (heldKeys.has("KeyW") || heldKeys.has("ArrowUp")) vDelta.addScaledVector(vFwd, speed);
      if (heldKeys.has("KeyS") || heldKeys.has("ArrowDown")) vDelta.addScaledVector(vFwd, -speed);
      if (heldKeys.has("KeyD") || heldKeys.has("ArrowRight")) vDelta.addScaledVector(vRight, speed);
      if (heldKeys.has("KeyA") || heldKeys.has("ArrowLeft")) vDelta.addScaledVector(vRight, -speed);
      if (heldKeys.has("KeyE")) vDelta.y += speed;
      if (heldKeys.has("KeyQ")) vDelta.y -= speed;
      edTarget.add(vDelta);
      applyCam3D();
    } else if (!THREE) {
      if (!ed2Init) reset2D();
      ed2Moved = true;
      const speed = ((shiftDown ? 900 : 420) / ed2Zoom) * dt;
      if (heldKeys.has("KeyW") || heldKeys.has("ArrowUp")) ed2y -= speed;
      if (heldKeys.has("KeyS") || heldKeys.has("ArrowDown")) ed2y += speed;
      if (heldKeys.has("KeyA") || heldKeys.has("ArrowLeft")) ed2x -= speed;
      if (heldKeys.has("KeyD") || heldKeys.has("ArrowRight")) ed2x += speed;
    }
  }

  function scheduleEditorFrame() {
    if (edRaf || isDisposed() || !active) return;
    edRaf = requestAnimationFrame((now) => {
      edRaf = 0;
      if (isDisposed() || !active) return;
      if (heldKeys.size > 0) {
        const dt = Math.min(0.05, lastFlyT ? (now - lastFlyT) / 1000 : 0.016);
        lastFlyT = now;
        stepMove(dt);
        requestRender();
        scheduleEditorFrame();
      } else {
        lastFlyT = 0;
        requestRender();
      }
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Shift") shiftDown = true;
    if (!active) return;
    if (e.code === "KeyF") {
      e.preventDefault();
      reset();
      return;
    }
    if (moveKeys.has(e.code)) {
      e.preventDefault();
      heldKeys.add(e.code);
      scheduleEditorFrame();
    }
  }, true);

  window.addEventListener("keyup", (e) => {
    if (e.key === "Shift") shiftDown = false;
    heldKeys.delete(e.code);
  }, true);

  window.addEventListener("blur", () => {
    heldKeys.clear();
    shiftDown = false;
    dragMode = "";
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (!active) return;
    canvas.focus();
    lx = e.clientX;
    ly = e.clientY;
    if (THREE) {
      dragMode = e.button === 2 ? "look" : e.button === 1 || (e.button === 0 && (e.shiftKey || e.altKey)) ? "pan" : "orbit";
    } else {
      dragMode = "pan2d";
    }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  }, true);

  canvas.addEventListener("pointermove", (e) => {
    if (!active || !dragMode) return;
    const dx = e.clientX - lx;
    const dy = e.clientY - ly;
    lx = e.clientX;
    ly = e.clientY;
    if (THREE && editorCam && edTarget) {
      if (dragMode === "orbit") {
        edYaw -= dx * 0.0065;
        edPitch = g.clamp(edPitch + dy * 0.0065, -1.48, 1.48);
        applyCam3D();
      } else if (dragMode === "look") {
        vEye.copy(editorCam.position);
        edYaw -= dx * 0.0045;
        edPitch = g.clamp(edPitch + dy * 0.0045, -1.48, 1.48);
        const cp = Math.cos(edPitch);
        vDir.set(-cp * Math.sin(edYaw), -Math.sin(edPitch), -cp * Math.cos(edYaw));
        edTarget.copy(vEye).addScaledVector(vDir, edDist);
        applyCam3D();
      } else if (dragMode === "pan") {
        editorCam.getWorldDirection(vFwd);
        vRight.crossVectors(vFwd, editorCam.up).normalize();
        vUp.crossVectors(vRight, vFwd).normalize();
        const scale = edDist * 0.0014;
        edTarget.addScaledVector(vRight, -dx * scale).addScaledVector(vUp, dy * scale);
        applyCam3D();
      }
    } else if (!THREE) {
      if (!ed2Init) reset2D();
      ed2Moved = true;
      ed2x -= dx / ed2Zoom;
      ed2y -= dy / ed2Zoom;
    }
    scheduleEditorFrame();
  }, true);

  const endDrag = () => { dragMode = ""; };
  window.addEventListener("pointerup", endDrag, true);
  window.addEventListener("pointercancel", endDrag, true);

  canvas.addEventListener("wheel", (e) => {
    if (!active) return;
    e.preventDefault();
    if (THREE && editorCam) {
      edDist = g.clamp(edDist * Math.exp(e.deltaY * 0.0012), 0.6, 180);
      applyCam3D();
    } else if (!THREE) {
      if (!ed2Init) reset2D();
      ed2Moved = true;
      if (!rectReady) {
        const r = canvas.getBoundingClientRect();
        rectLeft = r.left; rectTop = r.top; rectReady = true;
      }
      const mx = e.clientX - rectLeft, my = e.clientY - rectTop;
      const wx = ed2x + (mx - g.w / 2) / ed2Zoom;
      const wy = ed2y + (my - g.h / 2) / ed2Zoom;
      ed2Zoom = g.clamp(ed2Zoom * Math.exp(-e.deltaY * 0.0014), 0.05, 12);
      ed2x = wx - (mx - g.w / 2) / ed2Zoom;
      ed2y = wy - (my - g.h / 2) / ed2Zoom;
    }
    scheduleEditorFrame();
  }, { passive: false, capture: true });

  function reset() {
    if (THREE) reset3D();
    else reset2D();
    scheduleEditorFrame();
  }

  function setActive(next) {
    active = Boolean(next);
    g.isEditing = active;
    heldKeys.clear();
    dragMode = "";
    if (active) {
      if (THREE) attachHelpers3D();
      else if (!ed2Init) reset2D();
    } else {
      detachHelpers3D();
    }
    requestRender();
  }

  function onSceneBuilt() {
    if (THREE) {
      if (active) attachHelpers3D();
      else detachHelpers3D();
    } else if (!ed2Init) {
      reset2D();
    }
  }

  function onResize() {
    const r = canvas.getBoundingClientRect();
    rectLeft = r.left; rectTop = r.top; rectReady = true;
    if (THREE && editorCam) {
      editorCam.aspect = Math.max(1, g.w) / Math.max(1, g.h);
      editorCam.updateProjectionMatrix();
      if (active) syncGizmo3D();
    } else if (!THREE && !ed2Moved) {
      reset2D();
    }
  }

  function render(drawGame2D) {
    if (!active) return false;
    if (THREE && g.renderer && g.scene) {
      attachHelpers3D();
      g.renderer.render(g.scene, editorCam);
      return true;
    }
    if (g.ctx) {
      if (!ed2Init) reset2D();
      const dpr = getDpr();
      g.ctx.save();
      g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.ctx.fillStyle = "#080a0e";
      g.ctx.fillRect(0, 0, g.w, g.h);
      drawGrid2D(g.ctx);
      g.ctx.save();
      g.ctx.translate(g.w / 2, g.h / 2);
      g.ctx.scale(ed2Zoom, ed2Zoom);
      g.ctx.translate(-ed2x, -ed2y);
      drawGame2D();
      g.ctx.restore();
      drawCameraFrame2D(g.ctx);
      g.ctx.restore();
      return true;
    }
    return false;
  }

  function captureClean(drawGame2D) {
    if (THREE && g.renderer && g.scene && g.camera) {
      detachHelpers3D();
      g.renderer.render(g.scene, g.camera);
      if (active) attachHelpers3D();
    } else if (g.ctx) {
      const prevEdit = g.isEditing;
      g.isEditing = false;
      const dpr = getDpr();
      g.ctx.save();
      g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawGame2D();
      g.ctx.restore();
      g.isEditing = prevEdit;
    }
  }

  function dispose() {
    if (edRaf) cancelAnimationFrame(edRaf);
    edRaf = 0;
    heldKeys.clear();
    if (THREE) {
      detachHelpers3D();
      editorGrid?.geometry?.dispose();
      editorGrid?.material?.dispose();
      camGizmo?.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      camIconTex?.dispose();
    }
  }

  return {
    get active() { return active; },
    setActive,
    onSceneBuilt,
    onResize,
    render,
    captureClean,
    reset,
    dispose,
  };
}
