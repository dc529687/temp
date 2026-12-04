/* src/builder.js — Lazy-loaded Studio Hub, live static Edit preview, Play/Fullscreen runner, Scenes/Assets/Console dock, and Ergo AI Agent */
import {
  buildGameHtml,
  decodeStored,
  encodeStored,
  playSynthPreview,
  toBase64Utf8,
} from "./engine.js";

const $ = (id) => document.getElementById(id);

const TRASH_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// Hub & Project Modals
const studioProjectsEl = $("studio-projects");
const btnNewProject = $("btn-new-project");
const projectModal = $("project-modal");
const projectForm = $("project-form");
const projectNameInput = $("project-name-input");
const projectNameHint = $("project-name-hint");
const projectError = $("project-error");
const projectSubmit = $("project-submit");
const dimCards = document.querySelectorAll(".dim-card");

// Shared Delete Modal (project / scene / asset)
const deleteModal = $("delete-modal");
const deleteModalTitle = $("delete-modal-title");
const deleteModalMsg = $("delete-modal-msg");
const deleteError = $("delete-error");
const btnCancelDelete = $("btn-cancel-delete");
const btnConfirmDelete = $("btn-confirm-delete");

// New Scene Modal
const itemModal = $("item-modal");
const itemForm = $("item-form");
const itemNameInput = $("item-name-input");
const itemNameHint = $("item-name-hint");
const itemError = $("item-error");
const itemSubmit = $("item-submit");

// Studio Editor Bar & Panes
const viewStudio = $("view-studio");
const btnStudioProjects = $("btn-studio-projects");
const editorNameSizer = $("editor-name-sizer");
const editorProjectName = $("editor-project-name");
const editorProjectDim = $("editor-project-dim");
const editorSaveStatus = $("editor-save-status");

const chatPane = $("chat-pane");
const chatFeed = $("chat-feed");
const chatForm = $("chat-form");
const chatInput = $("chat-input");
const chatSend = $("chat-send");
const modelBtn = $("model-btn");
const modelLabel = $("model-label");
const modelMenu = $("model-menu");

const workspacePane = $("workspace-pane");
let gameFrame = $("game-frame");
const playBar = workspacePane.querySelector(".play-bar");
const bottomPane = $("bottom-pane");
const splitV = $("split-v");
const splitH = $("split-h");
const playBtn = $("play-btn");
const iconPlay = $("icon-play");
const iconStop = $("icon-stop");
const btnFullscreen = $("btn-fullscreen");
const iconFsOpen = $("icon-fs-open");
const iconFsClose = $("icon-fs-close");

// Bottom Dock (Scenes / Assets / Console)
const dockTabs = document.querySelectorAll(".dock-tab");
const dpanelScenes = $("dpanel-scenes");
const dpanelAssets = $("dpanel-assets");
const dpanelConsole = $("dpanel-console");
const btnDockAdd = $("btn-dock-add");
const btnConsoleFix = $("btn-console-fix");
const btnConsoleClear = $("btn-console-clear");
const consoleErrBadge = $("console-err-badge");
const consoleFeed = $("console-feed");

const sceneListEl = $("scene-list");
const sceneEditorHead = $("scene-editor-head");
const sceneEditorTitle = $("scene-editor-title");
const btnSceneEntry = $("btn-scene-entry");
const btnSceneSave = $("btn-scene-save");
const btnSceneDel = $("btn-scene-del");
const sceneCodeEl = $("scene-code");

const assetListEl = $("asset-list");
const assetEditorHead = $("asset-editor-head");
const assetEditorTitle = $("asset-editor-title");
const assetEditorKind = $("asset-editor-kind");
const btnAssetPlay = $("btn-asset-play");
const btnAssetSave = $("btn-asset-save");
const btnAssetDel = $("btn-asset-del");
const assetPreviewWrap = $("asset-preview-wrap");
const assetPreviewImg = $("asset-preview-img");
const assetCodeEl = $("asset-code");

let ctx = null;
let initialized = false;
let loadedForUser = null;
let projects = [];
let activeProject = null;
let scenes = [];
let assets = [];
let selectedSceneId = null;
let selectedAssetId = null;
let dockTab = "scenes";
let selectedDim = "2d";
let selectedModel = "us.amazon.ergo-1.0";
let pendingDelete = null; // { kind: "project" | "scene" | "asset", item }
let statusTimer = null;
let previewTimer = null;
let isPlaying = false;
let isFullscreen = false;
let isSending = false;
let agentAbort = null;
let gameBlobUrl = null;
let consoleLogs = [];
let runtimeErrors = [];

const SLUG_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function makeProjectSlug(len = 10) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) out += SLUG_CHARS[bytes[i] % SLUG_CHARS.length];
  return out;
}

function formatRelativeTime(iso) {
  const diff = Math.max(0, Date.now() - Date.parse(iso || ""));
  if (!Number.isFinite(diff)) return "";
  const min = Math.floor(diff / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function showStatus(msg) {
  clearTimeout(statusTimer);
  editorSaveStatus.textContent = msg;
  if (msg) {
    statusTimer = setTimeout(() => {
      editorSaveStatus.textContent = "";
    }, 1800);
  }
}

function syncNameWidth() {
  editorNameSizer.dataset.value = editorProjectName.value || " ";
}

function autoResizeInput() {
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 220)}px`;
}

// ---------- Game Viewport (Static Edit Preview vs. Live Play + Optional Fullscreen) ----------
function setPlayingUI(next) {
  isPlaying = Boolean(next);
  playBtn.classList.toggle("is-playing", isPlaying);
  playBtn.setAttribute("aria-label", isPlaying ? "Stop" : "Play");
  playBtn.setAttribute("aria-pressed", String(isPlaying));
  iconPlay.classList.toggle("hidden", isPlaying);
  iconStop.classList.toggle("hidden", !isPlaying);
}

function setFullscreen(next) {
  isFullscreen = Boolean(next);
  viewStudio.classList.toggle("is-fullscreen", isFullscreen);
  btnFullscreen.setAttribute("aria-pressed", String(isFullscreen));
  btnFullscreen.setAttribute("aria-label", isFullscreen ? "Exit fullscreen" : "Fullscreen");
  btnFullscreen.title = isFullscreen ? "Exit fullscreen" : "Fullscreen";
  iconFsOpen.classList.toggle("hidden", isFullscreen);
  iconFsClose.classList.toggle("hidden", !isFullscreen);
}

function syncUnsavedEditsInMemory() {
  const sc = scenes.find((s) => s.id === selectedSceneId);
  if (sc && !sceneCodeEl.classList.contains("hidden")) sc.code = sceneCodeEl.value;
  const as = assets.find((a) => a.id === selectedAssetId);
  if (as && !assetCodeEl.classList.contains("hidden")) as.content = assetCodeEl.value;
}

function swapFrame(srcUrl) {
  const next = document.createElement("iframe");
  next.id = "game-frame";
  next.className = srcUrl ? "game-frame" : "game-frame hidden";
  next.setAttribute("sandbox", "allow-scripts");
  next.title = "Game preview";
  if (srcUrl) next.src = srcUrl;
  gameFrame.replaceWith(next);
  gameFrame = next;
}

function mountFrame(mode) {
  if (!activeProject) return;
  syncUnsavedEditsInMemory();
  const selScene = scenes.find((s) => s.id === selectedSceneId);
  const html = buildGameHtml({
    project: activeProject,
    scenes,
    assets,
    mode,
    previewSceneName: selScene ? selScene.name : "",
  });
  if (gameBlobUrl) URL.revokeObjectURL(gameBlobUrl);
  gameBlobUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  swapFrame(gameBlobUrl);
}

function unmountFrame() {
  clearTimeout(previewTimer);
  swapFrame("");
  if (gameBlobUrl) {
    URL.revokeObjectURL(gameBlobUrl);
    gameBlobUrl = null;
  }
}

function renderStaticPreview() {
  if (!activeProject || isPlaying) return;
  mountFrame("edit");
}

function scheduleLivePreview(validateJs) {
  if (!activeProject || isPlaying) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (validateJs) {
      try {
        new Function("g", sceneCodeEl.value);
      } catch {
        return; // Wait until the line being typed is valid JS.
      }
    }
    renderStaticPreview();
  }, 350);
}

function startGame() {
  if (!activeProject) return;
  clearTimeout(previewTimer);
  clearConsole();
  setPlayingUI(true);
  mountFrame("play");
}

function stopGame() {
  setPlayingUI(false);
  if (activeProject) renderStaticPreview();
  else unmountFrame();
}

export function leaveStudio() {
  if (agentAbort) agentAbort.abort();
  setFullscreen(false);
  setPlayingUI(false);
  unmountFrame();
}

// ---------- Console ----------
function renderConsole() {
  consoleFeed.innerHTML = "";
  for (const entry of consoleLogs) {
    const line = document.createElement("div");
    line.className = `console-line${entry.level === "error" ? " is-error" : entry.level === "warn" ? " is-warn" : ""}`;
    line.textContent = entry.text;
    consoleFeed.appendChild(line);
  }
  consoleFeed.parentElement.scrollTop = consoleFeed.parentElement.scrollHeight;
  const errCount = runtimeErrors.length;
  consoleErrBadge.textContent = String(errCount);
  consoleErrBadge.classList.toggle("hidden", errCount === 0);
  btnConsoleFix.classList.toggle("hidden", dockTab !== "console" || errCount === 0);
}

function pushConsole(level, text) {
  const clean = String(text || "");
  consoleLogs.push({ level, text: clean });
  if (consoleLogs.length > 200) consoleLogs.shift();
  if (level === "error") {
    runtimeErrors.push(clean);
    if (runtimeErrors.length > 20) runtimeErrors.shift();
  }
  renderConsole();
}

function clearConsole() {
  consoleLogs = [];
  runtimeErrors = [];
  renderConsole();
}

// ---------- Dock Tabs, Scenes & Assets ----------
function setDockTab(tab) {
  dockTab = tab;
  dockTabs.forEach((b) => {
    const active = b.dataset.dtab === tab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  dpanelScenes.classList.toggle("hidden", tab !== "scenes");
  dpanelAssets.classList.toggle("hidden", tab !== "assets");
  dpanelConsole.classList.toggle("hidden", tab !== "console");

  btnDockAdd.classList.toggle("hidden", tab !== "scenes");
  btnConsoleClear.classList.toggle("hidden", tab !== "console");
  btnConsoleFix.classList.toggle("hidden", tab !== "console" || runtimeErrors.length === 0);
}

function renderSceneList() {
  sceneListEl.innerHTML = "";
  for (const s of scenes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dock-item${s.id === selectedSceneId ? " active" : ""}`;

    const name = document.createElement("span");
    name.className = "dock-item-name";
    name.textContent = s.name;
    btn.appendChild(name);

    if (s.is_entry) {
      const dot = document.createElement("span");
      dot.className = "entry-dot";
      dot.title = "Entry scene";
      btn.appendChild(dot);
    }

    btn.addEventListener("click", () => selectScene(s.id, true));
    sceneListEl.appendChild(btn);
  }
}

function selectScene(id, refreshPreview = false) {
  selectedSceneId = id;
  renderSceneList();
  const s = scenes.find((x) => x.id === id) || null;
  sceneEditorHead.classList.toggle("hidden", !s);
  sceneCodeEl.classList.toggle("hidden", !s);
  if (!s) return;
  sceneEditorTitle.textContent = s.name;
  btnSceneEntry.classList.toggle("hidden", Boolean(s.is_entry));
  sceneCodeEl.value = s.code || "";
  if (refreshPreview && !isPlaying) renderStaticPreview();
}

async function saveActiveScene() {
  const s = scenes.find((x) => x.id === selectedSceneId);
  if (!s || !ctx) return;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  const code = sceneCodeEl.value;
  const now = new Date().toISOString();
  const { error } = await backend
    .from("project_scenes")
    .update({ code: encodeStored("scene", code), updated_at: now })
    .eq("id", s.id);
  if (error) {
    showStatus("Could not save scene");
    return;
  }
  s.code = code;
  s.updated_at = now;
  showStatus("Saved");
  if (isPlaying) startGame();
  else renderStaticPreview();
}

async function setSceneAsEntry() {
  const s = scenes.find((x) => x.id === selectedSceneId);
  if (!s || !activeProject || !ctx) return;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  await backend.from("project_scenes").update({ is_entry: false }).eq("project_id", activeProject.id);
  const { error } = await backend.from("project_scenes").update({ is_entry: true }).eq("id", s.id);
  if (error) return;
  scenes.forEach((x) => (x.is_entry = x.id === s.id));
  selectScene(s.id);
  showStatus("Entry updated");
}

function updateSpritePreview(kind, content) {
  if (kind !== "sprite") {
    assetPreviewWrap.classList.add("hidden");
    return;
  }
  const raw = String(content || "").trim();
  const url = raw.startsWith("data:image/")
    ? raw
    : raw.startsWith("<svg")
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`
      : "";
  if (!url) {
    assetPreviewWrap.classList.add("hidden");
    return;
  }
  assetPreviewImg.src = url;
  assetPreviewWrap.classList.remove("hidden");
}

function renderAssetList() {
  assetListEl.innerHTML = "";
  for (const a of assets) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dock-item${a.id === selectedAssetId ? " active" : ""}`;

    const name = document.createElement("span");
    name.className = "dock-item-name";
    name.textContent = a.name;

    const pill = document.createElement("span");
    pill.className = "kind-pill";
    pill.textContent = a.kind;

    btn.append(name, pill);
    btn.addEventListener("click", () => selectAsset(a.id));
    assetListEl.appendChild(btn);
  }
}

function selectAsset(id) {
  selectedAssetId = id;
  renderAssetList();
  const a = assets.find((x) => x.id === id) || null;
  assetEditorHead.classList.toggle("hidden", !a);
  assetCodeEl.classList.toggle("hidden", !a);
  if (!a) {
    assetPreviewWrap.classList.add("hidden");
    return;
  }
  assetEditorTitle.textContent = a.name;
  assetEditorKind.textContent = a.kind;
  btnAssetPlay.classList.toggle("hidden", a.kind !== "sound");
  assetCodeEl.value = a.content || "";
  updateSpritePreview(a.kind, a.content);
}

async function saveActiveAsset() {
  const a = assets.find((x) => x.id === selectedAssetId);
  if (!a || !ctx) return;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  const content = assetCodeEl.value;
  const now = new Date().toISOString();
  const { error } = await backend
    .from("project_assets")
    .update({ content: encodeStored(a.kind, content), updated_at: now })
    .eq("id", a.id);
  if (error) {
    showStatus("Could not save asset");
    return;
  }
  a.content = content;
  a.updated_at = now;
  updateSpritePreview(a.kind, content);
  showStatus("Saved");
  if (isPlaying) startGame();
  else renderStaticPreview();
}

// ---------- New Scene Modal ----------
function setItemNameError(msg) {
  itemNameInput.classList.toggle("input-bad", Boolean(msg));
  itemNameHint.textContent = msg || "";
  itemNameHint.className = msg ? "field-hint is-bad" : "field-hint hidden";
}

function openSceneModal() {
  itemNameInput.value = "";
  setItemNameError("");
  itemError.textContent = "";
  itemError.classList.add("hidden");
  itemModal.classList.remove("hidden");
  itemNameInput.focus();
}

function closeSceneModal() {
  itemModal.classList.add("hidden");
}

// ---------- Project Modal & Shared Delete Modal ----------
function setDimension(dim) {
  selectedDim = dim === "3d" ? "3d" : "2d";
  dimCards.forEach((card) => {
    const active = card.dataset.dim === selectedDim;
    card.classList.toggle("active", active);
    card.setAttribute("aria-checked", String(active));
  });
}

function setProjectNameError(msg) {
  projectNameInput.classList.toggle("input-bad", Boolean(msg));
  projectNameHint.textContent = msg || "";
  projectNameHint.className = msg ? "field-hint is-bad" : "field-hint hidden";
}

function openProjectModal() {
  projectNameInput.value = "";
  setProjectNameError("");
  setDimension("2d");
  projectError.textContent = "";
  projectError.classList.add("hidden");
  projectModal.classList.remove("hidden");
  projectNameInput.focus();
}

function closeProjectModal() {
  projectModal.classList.add("hidden");
}

function openDeleteModal(kind, item) {
  pendingDelete = { kind, item };
  const label = kind === "scene" ? "scene" : kind === "asset" ? "asset" : "project";
  deleteModalTitle.textContent = `Delete ${label}`;
  deleteModalMsg.textContent = `Are you sure you want to permanently delete "${item.name}"?`;
  deleteError.textContent = "";
  deleteError.classList.add("hidden");
  btnConfirmDelete.disabled = false;
  deleteModal.classList.remove("hidden");
  btnCancelDelete.focus();
}

function closeDeleteModal() {
  pendingDelete = null;
  deleteModal.classList.add("hidden");
}

async function confirmPendingDelete() {
  if (!pendingDelete || !ctx) return;
  const { kind, item } = pendingDelete;
  btnConfirmDelete.disabled = true;
  deleteError.textContent = "";
  deleteError.classList.add("hidden");
  try {
    const backend = await ctx.getBackend().catch(() => null);
    if (!backend) throw new Error("Backend not connected.");
    const table = kind === "scene" ? "project_scenes" : kind === "asset" ? "project_assets" : "projects";
    const { error } = await backend.from(table).delete().eq("id", item.id);
    if (error) throw new Error(error.message || `Could not delete ${kind}.`);

    if (kind === "project") {
      projects = projects.filter((p) => p.id !== item.id);
      if (activeProject && activeProject.id === item.id) {
        leaveStudio();
        activeProject = null;
      }
      renderHub();
    } else if (kind === "scene") {
      scenes = scenes.filter((s) => s.id !== item.id);
      selectScene(scenes[0] ? scenes[0].id : null, true);
      if (isPlaying) startGame();
    } else if (kind === "asset") {
      assets = assets.filter((a) => a.id !== item.id);
      selectAsset(assets[0] ? assets[0].id : null);
      if (isPlaying) startGame();
      else renderStaticPreview();
    }
    closeDeleteModal();
  } catch (err) {
    deleteError.textContent = (err && err.message) || "Could not delete.";
    deleteError.classList.remove("hidden");
    btnConfirmDelete.disabled = false;
  }
}

// ---------- Hub Rendering ----------
function renderHub() {
  studioProjectsEl.innerHTML = "";
  if (projects.length === 0) return;

  for (const p of projects) {
    const card = document.createElement("div");
    card.className = "project-card";
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.dataset.projectId = p.id;

    const top = document.createElement("div");
    top.className = "project-card-top";

    const name = document.createElement("span");
    name.className = "project-card-name";
    name.textContent = p.name;

    const dim = document.createElement("span");
    dim.className = "dim-badge";
    dim.textContent = (p.dimension || "2d").toUpperCase();
    top.append(name, dim);

    const foot = document.createElement("div");
    foot.className = "project-card-foot";

    const time = document.createElement("span");
    time.className = "project-card-time";
    time.textContent = formatRelativeTime(p.updated_at);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "project-card-del";
    del.setAttribute("aria-label", `Delete ${p.name}`);
    del.innerHTML = TRASH_ICON;
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      openDeleteModal("project", p);
    });

    foot.append(time, del);
    card.append(top, foot);
    card.addEventListener("click", () => openProject(p, { pushUrl: true }));
    card.addEventListener("keydown", (e) => {
      if (e.target === card && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        openProject(p, { pushUrl: true });
      }
    });
    studioProjectsEl.appendChild(card);
  }
}

// ---------- Chat Messages & Ergo Streaming Agent ----------
function appendChatMessage(role, text, toolSummary = []) {
  const wrap = document.createElement("div");
  wrap.className = `chat-msg ${role === "user" ? "is-user" : role === "error" ? "is-error" : "is-ai"}`;

  const body = document.createElement("div");
  body.className = "chat-text";
  body.textContent = text || "";
  wrap.appendChild(body);

  if (Array.isArray(toolSummary) && toolSummary.length) {
    appendToolChips(wrap, toolSummary);
  }

  chatFeed.appendChild(wrap);
  chatFeed.scrollTop = chatFeed.scrollHeight;
  return { wrap, body };
}

function appendToolChips(container, items) {
  let chips = container.querySelector(".chat-chips");
  if (!chips) {
    chips = document.createElement("div");
    chips.className = "chat-chips";
    container.appendChild(chips);
  }
  const seen = new Set(Array.from(chips.children).map((el) => el.dataset.key));
  for (const item of items) {
    const key = `${item.kind}:${item.name}:${item.op}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chat-chip";
    chip.dataset.key = key;
    const prefix = item.kind === "scene" ? "Scene" : item.assetKind ? item.assetKind : "Asset";
    chip.textContent = `${item.op === "delete" ? "Removed" : prefix}: ${item.name}`;
    chip.addEventListener("click", () => {
      if (item.kind === "scene") {
        setDockTab("scenes");
        const found = scenes.find((s) => s.name === item.name);
        if (found) selectScene(found.id, true);
      } else {
        setDockTab("assets");
        const found = assets.find((a) => a.name === item.name);
        if (found) selectAsset(found.id);
      }
    });
    chips.appendChild(chip);
  }
}

function applyAgentSync(ev) {
  if (ev.kind === "scene") {
    if (ev.op === "delete") {
      scenes = scenes.filter((s) => s.name !== ev.name);
      if (!scenes.some((s) => s.id === selectedSceneId)) selectScene(scenes[0] ? scenes[0].id : null, false);
      else renderSceneList();
    } else if (ev.record) {
      if (ev.record.is_entry) scenes.forEach((s) => (s.is_entry = false));
      const idx = scenes.findIndex((s) => s.id === ev.record.id || s.name === ev.record.name);
      if (idx >= 0) scenes[idx] = ev.record;
      else scenes.push(ev.record);
      selectScene(ev.record.id, false);
    }
  } else if (ev.kind === "asset") {
    if (ev.op === "delete") {
      assets = assets.filter((a) => a.name !== ev.name);
      if (!assets.some((a) => a.id === selectedAssetId)) selectAsset(assets[0] ? assets[0].id : null);
      else renderAssetList();
    } else if (ev.record) {
      const idx = assets.findIndex((a) => a.id === ev.record.id || a.name === ev.record.name);
      if (idx >= 0) assets[idx] = ev.record;
      else assets.push(ev.record);
      if (!selectedAssetId || selectedAssetId === ev.record.id) selectAsset(ev.record.id);
      else renderAssetList();
    }
  }
  // Watch the static scene preview update live as Ergo builds!
  if (isPlaying) startGame();
  else renderStaticPreview();
}

async function sendAgentPrompt(promptText) {
  if (!activeProject || !ctx || isSending) return;
  const text = String(promptText || "").trim();
  if (!text) return;

  isSending = true;
  chatSend.disabled = true;
  appendChatMessage("user", text);

  const ai = appendChatMessage("assistant", "");
  const statusEl = document.createElement("div");
  statusEl.className = "chat-status";
  statusEl.textContent = "Connecting to Ergo...";
  ai.wrap.insertBefore(statusEl, ai.body);

  const controller = new AbortController();
  agentAbort = controller;

  try {
    const backend = await ctx.getBackend();
    const { data: sessionData } = await backend.auth.getSession();
    const token = sessionData && sessionData.session ? sessionData.session.access_token : "";
    if (!token) throw new Error("Sign-in session expired. Reload and try again.");

    const res = await fetch("/api/studio/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        projectId: activeProject.id,
        promptB64: toBase64Utf8(text),
        modelId: selectedModel,
        consoleErrorsB64: runtimeErrors.slice(-6).map((errLine) => toBase64Utf8(errLine)),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Request failed (${res.status}).`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    const handleBlock = (block) => {
      let event = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) return;
      let payload;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        return;
      }

      if (event === "status") {
        statusEl.textContent = payload.text || "Working...";
      } else if (event === "sync") {
        applyAgentSync(payload);
        appendToolChips(ai.wrap, [
          {
            kind: payload.kind,
            op: payload.op,
            name: payload.record ? payload.record.name : payload.name,
            assetKind: payload.record ? payload.record.kind : undefined,
          },
        ]);
      } else if (event === "delta") {
        ai.body.textContent += payload.text || "";
        chatFeed.scrollTop = chatFeed.scrollHeight;
      } else if (event === "done") {
        statusEl.remove();
        if (!ai.body.textContent.trim() && payload.text) ai.body.textContent = payload.text;
        if (Array.isArray(payload.toolSummary) && payload.toolSummary.length) {
          appendToolChips(ai.wrap, payload.toolSummary);
        }
      } else if (event === "error") {
        statusEl.remove();
        ai.wrap.className = "chat-msg is-error";
        ai.body.textContent = payload.error || "Agent request failed.";
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        if (block.trim()) handleBlock(block);
      }
    }
    if (statusEl.isConnected) statusEl.remove();
  } catch (err) {
    statusEl.remove();
    if (err && err.name === "AbortError") {
      ai.wrap.remove();
    } else {
      ai.wrap.className = "chat-msg is-error";
      ai.body.textContent = (err && err.message) || "Could not reach Studio agent.";
    }
  } finally {
    if (agentAbort === controller) agentAbort = null;
    isSending = false;
    chatSend.disabled = false;
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }
}

// ---------- Open & Load Project Workspace ----------
async function openProject(project, { pushUrl = true } = {}) {
  if (agentAbort) agentAbort.abort();
  setFullscreen(false);
  setPlayingUI(false);
  unmountFrame();
  clearConsole();

  activeProject = project;
  scenes = [];
  assets = [];
  selectedSceneId = null;
  selectedAssetId = null;
  chatFeed.innerHTML = "";
  chatInput.value = "";
  autoResizeInput();

  editorProjectName.value = project.name;
  syncNameWidth();
  editorProjectDim.textContent = (project.dimension || "2d").toUpperCase();
  showStatus("");
  setDockTab("scenes");
  renderSceneList();
  renderAssetList();
  selectScene(null);
  selectAsset(null);
  if (pushUrl && (project.slug || project.id)) {
    ctx.syncUrl(`/studio/${encodeURIComponent(project.slug || project.id)}`);
  }
  document.title = `${project.name} — temp`;
  ctx.showStudioView();

  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;

  const targetId = project.id;
  const [scenesRes, assetsRes, msgsRes] = await Promise.all([
    backend
      .from("project_scenes")
      .select("id, project_id, name, sort_order, is_entry, config, code, updated_at")
      .eq("project_id", targetId)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    backend
      .from("project_assets")
      .select("id, project_id, name, kind, content, updated_at")
      .eq("project_id", targetId)
      .order("name", { ascending: true }),
    backend
      .from("project_messages")
      .select("id, role, content, tool_summary, created_at")
      .eq("project_id", targetId)
      .order("created_at", { ascending: true })
      .limit(50),
  ]);

  if (!activeProject || activeProject.id !== targetId) return;

  scenes = (Array.isArray(scenesRes.data) ? scenesRes.data : []).map((s) => ({
    ...s,
    code: decodeStored("scene", s.code),
  }));
  assets = (Array.isArray(assetsRes.data) ? assetsRes.data : []).map((a) => ({
    ...a,
    content: decodeStored(a.kind, a.content),
  }));

  // Bootstrap a blank Main entry scene if none exists yet.
  if (scenes.length === 0) {
    const { data: created } = await backend
      .from("project_scenes")
      .insert({
        project_id: targetId,
        name: "Main",
        is_entry: true,
        sort_order: 0,
        code: "",
      })
      .select("id, project_id, name, sort_order, is_entry, config, code, updated_at")
      .single();
    if (created && activeProject && activeProject.id === targetId) {
      scenes = [{ ...created, code: "" }];
    }
  }

  const entry = scenes.find((s) => s.is_entry) || scenes[0] || null;
  selectScene(entry ? entry.id : null, false);
  selectAsset(assets[0] ? assets[0].id : null);
  renderStaticPreview();

  for (const m of msgsRes.data || []) {
    appendChatMessage(m.role, decodeStored("message", m.content), m.tool_summary);
  }
}

async function saveProjectRename() {
  if (!activeProject || !ctx) return;
  const nextName = editorProjectName.value.trim();
  if (!nextName || nextName === activeProject.name) {
    editorProjectName.value = activeProject.name;
    syncNameWidth();
    return;
  }
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) {
    editorProjectName.value = activeProject.name;
    syncNameWidth();
    return;
  }
  const now = new Date().toISOString();
  const { error } = await backend
    .from("projects")
    .update({ name: nextName, updated_at: now })
    .eq("id", activeProject.id);
  if (error) {
    editorProjectName.value = activeProject.name;
    syncNameWidth();
    showStatus("Could not save");
    return;
  }
  activeProject.name = nextName;
  activeProject.updated_at = now;
  editorProjectName.value = nextName;
  document.title = `${nextName} — temp`;
  syncNameWidth();
  projects = [activeProject, ...projects.filter((p) => p.id !== activeProject.id)];
  showStatus("Saved");
}

export async function openProjectBySlug(slug) {
  if (!ctx || !slug) return false;
  const user = ctx.getUser();
  if (!user) return false;
  if (loadedForUser !== user.id) {
    loadedForUser = user.id;
    projects = [];
    activeProject = null;
  }
  const clean = String(slug).trim();
  let found =
    (activeProject && (activeProject.slug === clean || activeProject.id === clean) ? activeProject : null) ||
    projects.find((p) => p.slug === clean || p.id === clean) ||
    null;
  if (!found) {
    const backend = await ctx.getBackend().catch(() => null);
    if (!backend) return false;
    const { data, error } = await backend
      .from("projects")
      .select("id, slug, name, dimension, status, created_at, updated_at")
      .eq("owner_id", user.id)
      .eq("slug", clean)
      .maybeSingle();
    if (error || !data) return false;
    found = data;
    if (!projects.some((p) => p.id === found.id)) projects = [found, ...projects];
  }
  await openProject(found, { pushUrl: false });
  return true;
}

export async function loadHub() {
  if (!ctx) return;
  leaveStudio();
  const user = ctx.getUser();
  const backend = await ctx.getBackend().catch(() => null);
  if (!user || !backend) {
    loadedForUser = null;
    projects = [];
    activeProject = null;
    renderHub();
    return;
  }
  if (loadedForUser !== user.id) {
    loadedForUser = user.id;
    projects = [];
    activeProject = null;
  }
  const { data, error } = await backend
    .from("projects")
    .select("id, slug, name, dimension, status, created_at, updated_at")
    .eq("owner_id", user.id)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (!error && Array.isArray(data)) projects = data;
  renderHub();
}

function wireDrag(handle, onMove) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.classList.add("dragging");
    gameFrame.style.pointerEvents = "none";
    const stop = () => {
      handle.classList.remove("dragging");
      gameFrame.style.pointerEvents = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
  });
}

export function initStudio(bridge) {
  ctx = bridge;
  if (initialized) return;
  initialized = true;

  btnSceneDel.innerHTML = TRASH_ICON;
  btnAssetDel.innerHTML = TRASH_ICON;

  btnNewProject.addEventListener("click", openProjectModal);
  btnStudioProjects.addEventListener("click", () => ctx.navigate("/studio"));

  dimCards.forEach((card) => card.addEventListener("click", () => setDimension(card.dataset.dim)));
  dockTabs.forEach((tab) => tab.addEventListener("click", () => setDockTab(tab.dataset.dtab)));

  btnDockAdd.addEventListener("click", openSceneModal);
  btnConsoleClear.addEventListener("click", clearConsole);
  btnConsoleFix.addEventListener("click", () => sendAgentPrompt("Fix the runtime error in the console."));

  btnSceneSave.addEventListener("click", saveActiveScene);
  btnSceneEntry.addEventListener("click", setSceneAsEntry);
  btnSceneDel.addEventListener("click", () => {
    const s = scenes.find((x) => x.id === selectedSceneId);
    if (s) openDeleteModal("scene", s);
  });

  btnAssetSave.addEventListener("click", saveActiveAsset);
  btnAssetPlay.addEventListener("click", () => playSynthPreview(assetCodeEl.value));
  btnAssetDel.addEventListener("click", () => {
    const a = assets.find((x) => x.id === selectedAssetId);
    if (a) openDeleteModal("asset", a);
  });

  // Live static preview as you edit code or assets
  sceneCodeEl.addEventListener("input", () => scheduleLivePreview(true));
  assetCodeEl.addEventListener("input", () => {
    const a = assets.find((x) => x.id === selectedAssetId);
    if (a) updateSpritePreview(a.kind, assetCodeEl.value);
    scheduleLivePreview(false);
  });

  // Cmd/Ctrl+S in code editors
  sceneCodeEl.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      saveActiveScene();
    }
  });
  assetCodeEl.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      saveActiveAsset();
    }
  });

  // Modal close handlers
  projectModal.addEventListener("click", (e) => {
    if (e.target === projectModal) closeProjectModal();
  });
  deleteModal.addEventListener("click", (e) => {
    if (e.target === deleteModal) closeDeleteModal();
  });
  itemModal.addEventListener("click", (e) => {
    if (e.target === itemModal) closeSceneModal();
  });

  btnConfirmDelete.addEventListener("click", confirmPendingDelete);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!projectModal.classList.contains("hidden")) closeProjectModal();
      else if (!deleteModal.classList.contains("hidden")) closeDeleteModal();
      else if (!itemModal.classList.contains("hidden")) closeSceneModal();
      else if (isFullscreen) setFullscreen(false);
    }
  });

  document.addEventListener("click", (e) => {
    if (!modelMenu.contains(e.target) && e.target !== modelBtn) {
      modelMenu.classList.add("hidden");
      modelBtn.setAttribute("aria-expanded", "false");
    }
  });

  window.addEventListener("message", (e) => {
    if (e.source !== gameFrame.contentWindow || !e.data || !e.data.__studio) return;
    if (e.data.type === "console") pushConsole(e.data.level || "log", e.data.text || "");
  });

  projectNameInput.addEventListener("input", () => setProjectNameError(""));
  projectForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = projectNameInput.value.trim();
    if (!name) {
      setProjectNameError("Enter a project name.");
      projectNameInput.focus();
      return;
    }
    setProjectNameError("");
    projectError.textContent = "";
    projectError.classList.add("hidden");
    projectSubmit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      if (!backend) throw new Error("Backend not connected.");
      const { data, error } = await backend
        .from("projects")
        .insert({ name, dimension: selectedDim, slug: makeProjectSlug() })
        .select("id, slug, name, dimension, status, created_at, updated_at")
        .single();
      if (error || !data) throw new Error((error && error.message) || "Could not create project.");
      projects = [data, ...projects];
      closeProjectModal();
      openProject(data, { pushUrl: true });
    } catch (err) {
      projectError.textContent = (err && err.message) || "Could not create project.";
      projectError.classList.remove("hidden");
    } finally {
      projectSubmit.disabled = false;
    }
  });

  itemNameInput.addEventListener("input", () => setItemNameError(""));
  itemForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeProject) return;
    const name = itemNameInput.value.trim();
    if (!name) {
      setItemNameError("Enter a scene name.");
      itemNameInput.focus();
      return;
    }
    setItemNameError("");
    itemError.textContent = "";
    itemError.classList.add("hidden");
    itemSubmit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      if (!backend) throw new Error("Backend not connected.");
      const { data, error } = await backend
        .from("project_scenes")
        .insert({
          project_id: activeProject.id,
          name,
          is_entry: scenes.length === 0,
          sort_order: scenes.length,
          code: "",
        })
        .select("id, project_id, name, sort_order, is_entry, config, code, updated_at")
        .single();
      if (error || !data) throw new Error((error && error.message) || "Could not create scene.");
      const decoded = { ...data, code: "" };
      scenes.push(decoded);
      closeSceneModal();
      selectScene(decoded.id, true);
    } catch (err) {
      itemError.textContent = (err && err.message) || "Could not create scene.";
      itemError.classList.remove("hidden");
    } finally {
      itemSubmit.disabled = false;
    }
  });

  editorProjectName.addEventListener("input", syncNameWidth);
  editorProjectName.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      editorProjectName.blur();
    } else if (e.key === "Escape" && activeProject) {
      editorProjectName.value = activeProject.name;
      syncNameWidth();
      editorProjectName.blur();
    }
  });
  editorProjectName.addEventListener("blur", saveProjectRename);

  wireDrag(splitV, (e) => {
    const pct = Math.max(18, Math.min(60, (e.clientX / window.innerWidth) * 100));
    chatPane.style.width = `${pct}%`;
  });

  wireDrag(splitH, (e) => {
    const rect = workspacePane.getBoundingClientRect();
    const barH = playBar ? playBar.offsetHeight : 0;
    const maxH = Math.max(80, Math.min(rect.height * 0.65, rect.height - barH - 120));
    const h = Math.max(80, Math.min(maxH, rect.bottom - e.clientY - barH));
    bottomPane.style.height = `${h}px`;
  });

  chatInput.addEventListener("input", autoResizeInput);

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text || isSending) return;
    chatInput.value = "";
    autoResizeInput();
    sendAgentPrompt(text);
  });

  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm.requestSubmit();
    }
  });

  modelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = modelMenu.classList.toggle("hidden");
    modelBtn.setAttribute("aria-expanded", String(!isHidden));
  });

  modelMenu.querySelectorAll(".model-option").forEach((opt) => {
    opt.addEventListener("click", () => {
      modelMenu.querySelectorAll(".model-option").forEach((o) => {
        o.classList.remove("active");
        o.setAttribute("aria-selected", "false");
      });
      opt.classList.add("active");
      opt.setAttribute("aria-selected", "true");
      selectedModel = opt.dataset.model || "us.amazon.ergo-1.0";
      modelLabel.textContent = opt.textContent;
      modelMenu.classList.add("hidden");
      modelBtn.setAttribute("aria-expanded", "false");
    });
  });

  playBtn.addEventListener("click", () => {
    if (isPlaying) stopGame();
    else startGame();
  });

  btnFullscreen.addEventListener("click", () => setFullscreen(!isFullscreen));
}
