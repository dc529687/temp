/* src/builder.js
 * Lazy-loaded desktop Studio Hub, persistent hot-reloading Edit preview,
 * instant Play/Stop & true Fullscreen runner, Scenes/Assets/Console dock, and Ergo AI Agent.
 */
import {
  buildGameHtml,
  decodeStored,
  encodeStored,
  MAX_CONTENT_LEN,
  playSynthPreview,
  toBase64Utf8,
  toSpriteUrl,
} from "./engine.js";

const $ = (id) => document.getElementById(id);

const TRASH_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const STUDIO_VIEWS_HTML = `
  <div id="view-studio-hub" class="page-scroll hidden">
    <div class="profile-container">
      <div class="hub-head">
        <h1 class="hub-title">Projects</h1>
        <button id="btn-new-project" type="button" class="plus-square-btn" aria-label="New project" title="New project">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
        </button>
      </div>
      <div id="studio-projects" class="project-grid"></div>
    </div>
  </div>

  <div id="view-studio" class="studio-shell hidden">
    <div class="studio-bar">
      <div class="studio-bar-left">
        <button id="btn-studio-projects" type="button" class="icon-btn studio-back" aria-label="Back to projects" title="Projects">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M10.5 3.5L6 8L10.5 12.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <span class="studio-sep" aria-hidden="true"></span>
        <span id="editor-name-sizer" class="studio-name-wrap" data-value="">
          <input id="editor-project-name" class="studio-name-input" type="text" maxlength="60" size="1" aria-label="Project name" spellcheck="false" />
        </span>
        <span id="editor-project-dim" class="dim-badge">2D</span>
      </div>
      <div class="studio-bar-right">
        <span id="editor-save-status" class="studio-status" aria-live="polite"></span>
      </div>
    </div>
    <div class="layout">
      <aside id="chat-pane" class="chat-pane">
        <div id="chat-feed" class="chat-feed"></div>
        <div class="chat-input-wrap">
          <form id="chat-form" class="chat-box">
            <textarea id="chat-input" class="chat-input" rows="1" aria-label="Message"></textarea>
            <div class="chat-bar">
              <div class="model-wrap">
                <button id="model-btn" class="model-select" type="button" aria-expanded="false" aria-haspopup="listbox">
                  <span id="model-label">Amazon Ergo 1.0</span>
                  <svg class="model-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M4 6L8 10L12 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
                <div id="model-menu" class="model-menu hidden" role="listbox">
                  <button type="button" class="model-option active" data-model="us.amazon.ergo-1.0" role="option" aria-selected="true">Amazon Ergo 1.0</button>
                  <button type="button" class="model-option" data-model="us.amazon.nova-pro-v1:0" role="option" aria-selected="false">Amazon Nova Pro</button>
                  <button type="button" class="model-option" data-model="us.amazon.nova-lite-v1:0" role="option" aria-selected="false">Amazon Nova Lite</button>
                </div>
              </div>
              <button id="chat-send" class="chat-send" type="submit" aria-label="Send" disabled>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 8H13M9 4L13 8L9 12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
            </div>
          </form>
        </div>
      </aside>

      <div id="split-v" class="splitter splitter-v" role="separator" aria-orientation="vertical" aria-label="Resize chat panel"></div>

      <main id="workspace-pane" class="workspace-pane">
        <section id="preview-pane" class="preview-pane"></section>
        <div id="split-h" class="splitter splitter-h" role="separator" aria-orientation="horizontal" aria-label="Resize bottom dock"></div>
        <div class="play-bar">
          <button id="play-btn" class="play-btn" type="button" aria-label="Play" aria-pressed="false">
            <svg id="icon-play" width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4.5 2.75L13 8L4.5 13.25V2.75Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
            </svg>
            <svg id="icon-stop" class="hidden" width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" />
            </svg>
          </button>
          <button id="btn-fullscreen" class="icon-btn fs-btn" type="button" aria-label="Fullscreen" aria-pressed="false" title="Fullscreen">
            <svg id="icon-fs-open" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2.5 6V3.5C2.5 2.95 2.95 2.5 3.5 2.5H6M10 2.5H12.5C13.05 2.5 13.5 2.95 13.5 3.5V6M13.5 10V12.5C13.5 13.05 13.05 13.5 12.5 13.5H10M6 13.5H3.5C2.95 13.5 2.5 13.05 2.5 12.5V10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <svg id="icon-fs-close" class="hidden" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6 2.5V5C6 5.55 5.55 6 5 6H2.5M13.5 6H11C10.45 6 10 5.55 10 5V2.5M10 13.5V11C10 10.45 10.45 10 11 10H13.5M2.5 10H5C5.55 10 6 10.45 6 11V13.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
        <section id="bottom-pane" class="bottom-pane">
          <div class="dock-bar">
            <div class="dock-tabs" role="tablist">
              <button type="button" class="dock-tab active" data-dtab="scenes" role="tab" aria-selected="true">Scenes</button>
              <button type="button" class="dock-tab" data-dtab="assets" role="tab" aria-selected="false">Assets</button>
              <button type="button" class="dock-tab" data-dtab="console" role="tab" aria-selected="false">
                <span>Console</span>
                <span id="console-err-badge" class="dock-badge hidden">0</span>
              </button>
            </div>
            <div class="dock-actions">
              <button id="btn-dock-add" type="button" class="icon-btn dock-icon-btn" aria-label="New scene" title="New scene">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                </svg>
              </button>
              <button id="btn-console-fix" type="button" class="dock-btn dock-btn-accent hidden">Fix with Ergo</button>
              <button id="btn-console-clear" type="button" class="dock-btn hidden">Clear</button>
            </div>
          </div>

          <div id="dpanel-scenes" class="dock-split">
            <div id="scene-list" class="dock-list"></div>
            <div class="dock-editor">
              <div id="scene-editor-head" class="dock-editor-head hidden">
                <span id="scene-editor-title" class="dock-editor-name"></span>
                <span id="scene-dirty-dot" class="dirty-dot hidden" title="Unsaved changes"></span>
                <div class="dock-editor-btns">
                  <button id="btn-scene-entry" type="button" class="dock-btn">Set entry</button>
                  <button id="btn-scene-save" type="button" class="dock-btn dock-btn-solid" disabled>Save</button>
                  <button id="btn-scene-del" type="button" class="icon-btn dock-icon-btn" aria-label="Delete scene" title="Delete scene">${TRASH_ICON}</button>
                </div>
              </div>
              <textarea id="scene-code" class="code-editor hidden" spellcheck="false" aria-label="Scene code"></textarea>
            </div>
          </div>

          <div id="dpanel-assets" class="dock-split hidden">
            <div id="asset-list" class="dock-list"></div>
            <div class="dock-editor">
              <div id="asset-editor-head" class="dock-editor-head hidden">
                <span id="asset-editor-title" class="dock-editor-name"></span>
                <span id="asset-dirty-dot" class="dirty-dot hidden" title="Unsaved changes"></span>
                <span id="asset-editor-kind" class="kind-pill"></span>
                <div class="dock-editor-btns">
                  <button id="btn-asset-play" type="button" class="dock-btn hidden">Test</button>
                  <button id="btn-asset-save" type="button" class="dock-btn dock-btn-solid" disabled>Save</button>
                  <button id="btn-asset-del" type="button" class="icon-btn dock-icon-btn" aria-label="Delete asset" title="Delete asset">${TRASH_ICON}</button>
                </div>
              </div>
              <div id="asset-preview-wrap" class="asset-preview hidden">
                <img id="asset-preview-img" class="asset-preview-img" alt="Sprite preview" />
              </div>
              <textarea id="asset-code" class="code-editor hidden" spellcheck="false" aria-label="Asset content"></textarea>
            </div>
          </div>

          <div id="dpanel-console" class="console-panel hidden">
            <div id="console-feed" class="console-feed"></div>
          </div>
        </section>
      </main>
    </div>
  </div>
`;

const STUDIO_MODALS_HTML = `
  <div id="project-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="project-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="project-modal-title">New project</h2>
        <button type="button" class="icon-btn icon-close" data-close-modal="project-modal" aria-label="Close">×</button>
      </div>
      <form id="project-form" class="modal-form" novalidate>
        <div class="field">
          <label for="project-name-input">Project name</label>
          <input id="project-name-input" type="text" maxlength="60" autocomplete="off" placeholder="Untitled game" aria-describedby="project-name-hint" />
          <p id="project-name-hint" class="field-hint hidden"></p>
        </div>
        <div class="field">
          <label>Mode</label>
          <div class="dim-grid" role="radiogroup" aria-label="Project dimension">
            <button type="button" class="dim-card active" data-dim="2d" role="radio" aria-checked="true">
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="2.5" y="2.5" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.5" />
              </svg>
              <span>2D</span>
            </button>
            <button type="button" class="dim-card" data-dim="3d" role="radio" aria-checked="false">
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 1.8L13.5 4.9V11.1L8 14.2L2.5 11.1V4.9L8 1.8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
                <path d="M2.5 4.9L8 8L13.5 4.9M8 8V14.2" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
              </svg>
              <span>3D</span>
            </button>
          </div>
        </div>
        <p id="project-error" class="form-error hidden" role="alert"></p>
        <button id="project-submit" type="submit" class="h-btn h-btn-solid btn-full">Create project</button>
      </form>
    </div>
  </div>

  <div id="delete-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="delete-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="delete-modal-title">Delete project</h2>
        <button type="button" class="icon-btn icon-close" data-close-modal="delete-modal" aria-label="Close">×</button>
      </div>
      <p id="delete-modal-msg" class="modal-body-text">Are you sure you want to permanently delete this project?</p>
      <p id="delete-error" class="form-error hidden" role="alert"></p>
      <div class="modal-actions">
        <button id="btn-cancel-delete" type="button" class="h-btn h-btn-ghost" data-close-modal="delete-modal">Cancel</button>
        <button id="btn-confirm-delete" type="button" class="h-btn h-btn-danger">Delete</button>
      </div>
    </div>
  </div>

  <div id="item-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="item-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="item-modal-title">New scene</h2>
        <button type="button" class="icon-btn icon-close" data-close-modal="item-modal" aria-label="Close">×</button>
      </div>
      <form id="item-form" class="modal-form" novalidate>
        <div class="field">
          <label for="item-name-input">Scene name</label>
          <input id="item-name-input" type="text" maxlength="60" autocomplete="off" placeholder="Level 2" aria-describedby="item-name-hint" />
          <p id="item-name-hint" class="field-hint hidden"></p>
        </div>
        <p id="item-error" class="form-error hidden" role="alert"></p>
        <button id="item-submit" type="submit" class="h-btn h-btn-solid btn-full">Create scene</button>
      </form>
    </div>
  </div>
`;

let ctx = null;
let initialized = false;
let dom = {};

let loadedForUser = null;
let projects = [];
let activeProject = null;
let scenes = [];
let assets = [];
const sceneDrafts = new Map();
const assetDrafts = new Map();

let selectedSceneId = null;
let selectedAssetId = null;
let dockTab = "scenes";
let selectedDim = "2d";
let selectedModel = "us.amazon.ergo-1.0";
let pendingDelete = null;
let statusTimer = null;
let previewTimer = null;
let syncTimer = null;
let syncPending = false;
let openSeq = 0;

let isPlaying = false;
let isFullscreen = false;
let isSending = false;
let agentAbort = null;

// Dual-frame architecture: persistent editFrame (hot-updated via postMessage) + on-demand playFrame.
let editFrame = null;
let editFrameReady = false;
let editFrameProjectId = null;
let pendingEditPayload = null;
let playFrame = null;

// Console incremental state
let consoleLogs = [];
let runtimeErrors = [];
let consoleNeedsFullRender = true;
let consolePendingNodes = [];
let consoleRaf = 0;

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
  dom.editorSaveStatus.textContent = msg;
  if (msg) {
    statusTimer = setTimeout(() => {
      dom.editorSaveStatus.textContent = "";
    }, 1800);
  }
}

function setFieldError(inputEl, hintEl, msg) {
  inputEl.classList.toggle("input-bad", Boolean(msg));
  inputEl.setAttribute("aria-invalid", msg ? "true" : "false");
  hintEl.textContent = msg || "";
  hintEl.className = msg ? "field-hint is-bad" : "field-hint hidden";
}

function setError(el, msg) {
  el.textContent = msg || "";
  el.classList.toggle("hidden", !msg);
}

function syncNameWidth() {
  dom.editorNameSizer.dataset.value = dom.editorProjectName.value || " ";
}

function syncChatSendState() {
  dom.chatSend.disabled = isSending || !dom.chatInput.value.trim();
}

function autoResizeInput() {
  if (!dom.chatInput.offsetParent) {
    dom.chatInput.style.height = "";
    syncChatSendState();
    return;
  }
  dom.chatInput.style.height = "auto";
  const h = dom.chatInput.scrollHeight;
  if (h > 0) dom.chatInput.style.height = `${Math.min(h, 220)}px`;
  syncChatSendState();
}

function getEffectiveScenes() {
  return scenes.map((s) => ({
    name: s.name,
    is_entry: Boolean(s.is_entry),
    code: sceneDrafts.has(s.id) ? sceneDrafts.get(s.id) : s.code || "",
  }));
}

function getEffectiveAssets() {
  return assets.map((a) => ({
    name: a.name,
    kind: a.kind,
    content: assetDrafts.has(a.id) ? assetDrafts.get(a.id) : a.content || "",
  }));
}

function updateSceneDirtyUI() {
  const s = scenes.find((x) => x.id === selectedSceneId);
  const dirty = Boolean(s && sceneDrafts.has(s.id) && sceneDrafts.get(s.id) !== (s.code || ""));
  dom.btnSceneSave.disabled = !dirty;
  dom.sceneDirtyDot.classList.toggle("hidden", !dirty);
}

function updateAssetDirtyUI() {
  const a = assets.find((x) => x.id === selectedAssetId);
  const dirty = Boolean(a && assetDrafts.has(a.id) && assetDrafts.get(a.id) !== (a.content || ""));
  dom.btnAssetSave.disabled = !dirty;
  dom.assetDirtyDot.classList.toggle("hidden", !dirty);
}

// ---------- Persistent Edit Frame & On-Demand Play Frame ----------
function setPlayingUI(next) {
  isPlaying = Boolean(next);
  dom.playBtn.classList.toggle("is-playing", isPlaying);
  dom.playBtn.setAttribute("aria-label", isPlaying ? "Stop" : "Play");
  dom.playBtn.setAttribute("aria-pressed", String(isPlaying));
  dom.iconPlay.classList.toggle("hidden", isPlaying);
  dom.iconStop.classList.toggle("hidden", !isPlaying);
}

function setFullscreen(next) {
  isFullscreen = Boolean(next);
  if (ctx) ctx.setAppFullscreen(isFullscreen);
  dom.btnFullscreen.setAttribute("aria-pressed", String(isFullscreen));
  dom.btnFullscreen.setAttribute("aria-label", isFullscreen ? "Exit fullscreen" : "Fullscreen");
  dom.btnFullscreen.title = isFullscreen ? "Exit fullscreen" : "Fullscreen";
  dom.iconFsOpen.classList.toggle("hidden", isFullscreen);
  dom.iconFsClose.classList.toggle("hidden", !isFullscreen);
}

function createBlobIframe(html, title) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const frame = document.createElement("iframe");
  frame.className = "game-frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = title;
  let revoked = false;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
  };
  frame.addEventListener("load", revoke, { once: true });
  frame.__revokeBlob = revoke;
  frame.src = url;
  return frame;
}

function destroyFrame(frame) {
  if (!frame) return;
  try {
    frame.contentWindow?.postMessage({ __studioHost: true, type: "dispose" }, "*");
  } catch (_) {}
  if (typeof frame.__revokeBlob === "function") frame.__revokeBlob();
  frame.remove();
}

function buildEditUpdatePayload() {
  const selScene = scenes.find((s) => s.id === selectedSceneId);
  return {
    __studioHost: true,
    type: "update",
    scenes: getEffectiveScenes(),
    assets: getEffectiveAssets(),
    previewSceneName: selScene ? selScene.name : "",
  };
}

function pushEditPreview() {
  if (!activeProject) return;
  const payload = buildEditUpdatePayload();

  if (editFrame && editFrameProjectId === activeProject.id) {
    if (editFrameReady && editFrame.contentWindow) {
      editFrame.contentWindow.postMessage(payload, "*");
      pendingEditPayload = null;
    } else {
      pendingEditPayload = payload;
    }
    return;
  }

  destroyFrame(editFrame);
  editFrameReady = false;
  editFrameProjectId = activeProject.id;
  pendingEditPayload = null;

  const html = buildGameHtml({
    project: activeProject,
    scenes: payload.scenes,
    assets: payload.assets,
    mode: "edit",
    previewSceneName: payload.previewSceneName,
  });
  editFrame = createBlobIframe(html, "Scene editor preview");
  if (isPlaying) editFrame.classList.add("hidden");
  dom.previewPane.appendChild(editFrame);
}

function unmountAllFrames() {
  clearTimeout(previewTimer);
  clearTimeout(syncTimer);
  syncPending = false;
  destroyFrame(playFrame);
  playFrame = null;
  destroyFrame(editFrame);
  editFrame = null;
  editFrameReady = false;
  editFrameProjectId = null;
  pendingEditPayload = null;
}

function scheduleLivePreview() {
  if (!activeProject || isPlaying) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    previewTimer = null;
    pushEditPreview();
  }, 260);
}

function scheduleCoalescedSync() {
  syncPending = true;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => flushCoalescedSync(), 150);
}

function flushCoalescedSync() {
  if (!syncPending) return;
  clearTimeout(syncTimer);
  syncPending = false;
  if (!activeProject) return;
  if (isPlaying) startGame();
  else pushEditPreview();
}

function startGame() {
  if (!activeProject) return;
  clearTimeout(previewTimer);
  clearConsole();
  setPlayingUI(true);
  if (editFrame) editFrame.classList.add("hidden");
  destroyFrame(playFrame);
  const html = buildGameHtml({
    project: activeProject,
    scenes: getEffectiveScenes(),
    assets: getEffectiveAssets(),
    mode: "play",
  });
  playFrame = createBlobIframe(html, "Game player");
  dom.previewPane.appendChild(playFrame);
}

function stopGame() {
  setPlayingUI(false);
  destroyFrame(playFrame);
  playFrame = null;
  if (activeProject) {
    if (editFrame && editFrameProjectId === activeProject.id) {
      editFrame.classList.remove("hidden");
      pushEditPreview();
    } else {
      pushEditPreview();
    }
  } else {
    unmountAllFrames();
  }
}

export function setStudioSubView(view) {
  if (!initialized) return;
  dom.viewStudioHub.classList.toggle("hidden", view !== "studio-hub");
  dom.viewStudio.classList.toggle("hidden", view !== "studio");
}

export function leaveStudio() {
  if (!initialized) return;
  openSeq++;
  if (agentAbort) agentAbort.abort();
  isSending = false;
  setFullscreen(false);
  setPlayingUI(false);
  unmountAllFrames();
  activeProject = null;
  scenes = [];
  assets = [];
  sceneDrafts.clear();
  assetDrafts.clear();
  selectedSceneId = null;
  selectedAssetId = null;
  syncChatSendState();
}

// ---------- Incremental rAF Console ----------
function makeConsoleLineEl(entry) {
  const line = document.createElement("div");
  line.className = `console-line${entry.level === "error" ? " is-error" : entry.level === "warn" ? " is-warn" : ""}`;
  line.textContent = entry.text;
  return line;
}

function updateConsoleBadge() {
  const errCount = runtimeErrors.length;
  dom.consoleErrBadge.textContent = String(errCount);
  dom.consoleErrBadge.classList.toggle("hidden", errCount === 0);
  dom.btnConsoleFix.classList.toggle("hidden", dockTab !== "console" || errCount === 0);
}

function flushConsoleDOM() {
  consoleRaf = 0;
  updateConsoleBadge();
  if (dockTab !== "console") return;

  if (consoleNeedsFullRender) {
    consoleNeedsFullRender = false;
    consolePendingNodes = [];
    dom.consoleFeed.innerHTML = "";
    if (!consoleLogs.length) {
      const empty = document.createElement("div");
      empty.className = "dock-empty";
      empty.textContent = "No logs yet";
      dom.consoleFeed.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const entry of consoleLogs) frag.appendChild(makeConsoleLineEl(entry));
    dom.consoleFeed.appendChild(frag);
    dom.consoleFeed.parentElement.scrollTop = dom.consoleFeed.parentElement.scrollHeight;
    return;
  }

  if (!consolePendingNodes.length) return;
  const emptyHint = dom.consoleFeed.querySelector(".dock-empty");
  if (emptyHint) emptyHint.remove();
  const frag = document.createDocumentFragment();
  for (const entry of consolePendingNodes) frag.appendChild(makeConsoleLineEl(entry));
  consolePendingNodes = [];
  dom.consoleFeed.appendChild(frag);
  while (dom.consoleFeed.childElementCount > 200) {
    dom.consoleFeed.firstElementChild.remove();
  }
  dom.consoleFeed.parentElement.scrollTop = dom.consoleFeed.parentElement.scrollHeight;
}

function scheduleConsoleFlush() {
  if (consoleRaf) return;
  consoleRaf = requestAnimationFrame(flushConsoleDOM);
}

function pushConsole(level, text) {
  const clean = String(text || "");
  const entry = { level, text: clean };
  consoleLogs.push(entry);
  if (consoleLogs.length > 200) consoleLogs.shift();
  if (level === "error") {
    runtimeErrors.push(clean);
    if (runtimeErrors.length > 20) runtimeErrors.shift();
  }
  if (dockTab === "console" && !consoleNeedsFullRender) {
    consolePendingNodes.push(entry);
  } else {
    consoleNeedsFullRender = true;
  }
  scheduleConsoleFlush();
}

function clearConsole() {
  consoleLogs = [];
  runtimeErrors = [];
  consolePendingNodes = [];
  consoleNeedsFullRender = true;
  if (consoleRaf) {
    cancelAnimationFrame(consoleRaf);
    consoleRaf = 0;
  }
  flushConsoleDOM();
}

// ---------- Dock Tabs, Scenes & Assets ----------
function setDockTab(tab) {
  dockTab = tab;
  dom.dockTabs.forEach((b) => {
    const active = b.dataset.dtab === tab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  dom.dpanelScenes.classList.toggle("hidden", tab !== "scenes");
  dom.dpanelAssets.classList.toggle("hidden", tab !== "assets");
  dom.dpanelConsole.classList.toggle("hidden", tab !== "console");

  dom.btnDockAdd.classList.toggle("hidden", tab !== "scenes");
  dom.btnConsoleClear.classList.toggle("hidden", tab !== "console");
  updateConsoleBadge();
  if (tab === "console") flushConsoleDOM();
}

function renderSceneList() {
  dom.sceneListEl.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const s of scenes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dock-item${s.id === selectedSceneId ? " active" : ""}`;

    const name = document.createElement("span");
    name.className = "dock-item-name";
    name.textContent = s.name;
    btn.appendChild(name);

    if (sceneDrafts.has(s.id) && sceneDrafts.get(s.id) !== (s.code || "")) {
      const dirty = document.createElement("span");
      dirty.className = "dirty-dot";
      dirty.title = "Unsaved changes";
      btn.appendChild(dirty);
    } else if (s.is_entry) {
      const dot = document.createElement("span");
      dot.className = "entry-dot";
      dot.title = "Entry scene";
      btn.appendChild(dot);
    }

    btn.addEventListener("click", () => selectScene(s.id, true));
    frag.appendChild(btn);
  }
  dom.sceneListEl.appendChild(frag);
}

function selectScene(id, refreshPreview = false) {
  selectedSceneId = id;
  renderSceneList();
  const s = scenes.find((x) => x.id === id) || null;
  dom.sceneEditorHead.classList.toggle("hidden", !s);
  dom.sceneCodeEl.classList.toggle("hidden", !s);
  if (!s) return;
  dom.sceneEditorTitle.textContent = s.name;
  dom.btnSceneEntry.classList.toggle("hidden", Boolean(s.is_entry));
  dom.sceneCodeEl.value = sceneDrafts.has(s.id) ? sceneDrafts.get(s.id) : s.code || "";
  updateSceneDirtyUI();
  if (refreshPreview && !isPlaying) pushEditPreview();
}

async function saveActiveScene() {
  const s = scenes.find((x) => x.id === selectedSceneId);
  if (!s || !ctx) return;
  const code = dom.sceneCodeEl.value;
  if (code === (s.code || "") && !sceneDrafts.has(s.id)) return;
  if (code.length > MAX_CONTENT_LEN) {
    showStatus(`Too large (max ${MAX_CONTENT_LEN} chars)`);
    return;
  }
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  dom.btnSceneSave.disabled = true;
  const now = new Date().toISOString();
  const { error } = await backend
    .from("project_scenes")
    .update({ code: encodeStored("scene", code), updated_at: now })
    .eq("id", s.id);
  if (error) {
    showStatus("Could not save scene");
    updateSceneDirtyUI();
    return;
  }
  s.code = code;
  s.updated_at = now;
  sceneDrafts.delete(s.id);
  renderSceneList();
  updateSceneDirtyUI();
  showStatus("Saved");
  if (isPlaying) startGame();
  else if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
    pushEditPreview();
  }
}

async function setSceneAsEntry() {
  const s = scenes.find((x) => x.id === selectedSceneId);
  if (!s || !activeProject || !ctx) return;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  const { error } = await backend.rpc("set_entry_scene", { p_scene_id: s.id });
  if (error) {
    showStatus("Could not update entry");
    return;
  }
  scenes.forEach((x) => (x.is_entry = x.id === s.id));
  selectScene(s.id, false);
  showStatus("Entry updated");
}

function updateSpritePreview(kind, content) {
  if (kind !== "sprite") {
    dom.assetPreviewWrap.classList.add("hidden");
    return;
  }
  const url = toSpriteUrl(content);
  if (!url) {
    dom.assetPreviewWrap.classList.add("hidden");
    return;
  }
  dom.assetPreviewImg.src = url;
  dom.assetPreviewWrap.classList.remove("hidden");
}

function renderAssetList() {
  dom.assetListEl.innerHTML = "";
  if (!assets.length) {
    const empty = document.createElement("div");
    empty.className = "dock-empty";
    empty.textContent = "No assets yet";
    dom.assetListEl.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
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
    frag.appendChild(btn);
  }
  dom.assetListEl.appendChild(frag);
}

function selectAsset(id) {
  selectedAssetId = id;
  renderAssetList();
  const a = assets.find((x) => x.id === id) || null;
  dom.assetEditorHead.classList.toggle("hidden", !a);
  dom.assetCodeEl.classList.toggle("hidden", !a);
  if (!a) {
    dom.assetPreviewWrap.classList.add("hidden");
    return;
  }
  dom.assetEditorTitle.textContent = a.name;
  dom.assetEditorKind.textContent = a.kind;
  dom.btnAssetPlay.classList.toggle("hidden", a.kind !== "sound");
  const val = assetDrafts.has(a.id) ? assetDrafts.get(a.id) : a.content || "";
  dom.assetCodeEl.value = val;
  updateSpritePreview(a.kind, val);
  updateAssetDirtyUI();
}

async function saveActiveAsset() {
  const a = assets.find((x) => x.id === selectedAssetId);
  if (!a || !ctx) return;
  const content = dom.assetCodeEl.value;
  if (content === (a.content || "") && !assetDrafts.has(a.id)) return;
  if (content.length > MAX_CONTENT_LEN) {
    showStatus(`Too large (max ${MAX_CONTENT_LEN} chars)`);
    return;
  }
  const encoded = encodeStored(a.kind, content);
  if (content.trim() && !encoded) {
    showStatus("Invalid asset content");
    return;
  }
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  dom.btnAssetSave.disabled = true;
  const now = new Date().toISOString();
  const { error } = await backend
    .from("project_assets")
    .update({ content: encoded, updated_at: now })
    .eq("id", a.id);
  if (error) {
    showStatus("Could not save asset");
    updateAssetDirtyUI();
    return;
  }
  a.content = content;
  a.updated_at = now;
  assetDrafts.delete(a.id);
  updateSpritePreview(a.kind, content);
  updateAssetDirtyUI();
  showStatus("Saved");
  if (isPlaying) startGame();
  else if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
    pushEditPreview();
  }
}

// ---------- Modals ----------
function setDimension(dim) {
  selectedDim = dim === "3d" ? "3d" : "2d";
  dom.dimCards.forEach((card) => {
    const active = card.dataset.dim === selectedDim;
    card.classList.toggle("active", active);
    card.setAttribute("aria-checked", String(active));
  });
}

function openSceneModal() {
  dom.itemNameInput.value = "";
  setFieldError(dom.itemNameInput, dom.itemNameHint, "");
  setError(dom.itemError, "");
  ctx.openModal("item-modal", dom.itemNameInput);
}

function openProjectModal() {
  dom.projectNameInput.value = "";
  setFieldError(dom.projectNameInput, dom.projectNameHint, "");
  setDimension("2d");
  setError(dom.projectError, "");
  ctx.openModal("project-modal", dom.projectNameInput);
}

function openDeleteModal(kind, item) {
  pendingDelete = { kind, item };
  const label = kind === "scene" ? "scene" : kind === "asset" ? "asset" : "project";
  dom.deleteModalTitle.textContent = `Delete ${label}`;
  dom.deleteModalMsg.textContent = `Are you sure you want to permanently delete "${item.name}"?`;
  setError(dom.deleteError, "");
  dom.btnConfirmDelete.disabled = false;
  ctx.openModal("delete-modal", dom.btnCancelDelete);
}

async function confirmPendingDelete() {
  if (!pendingDelete || !ctx) return;
  const { kind, item } = pendingDelete;
  dom.btnConfirmDelete.disabled = true;
  setError(dom.deleteError, "");
  try {
    const backend = await ctx.getBackend().catch(() => null);
    if (!backend) throw new Error("Backend not connected.");
    const table = kind === "scene" ? "project_scenes" : kind === "asset" ? "project_assets" : "projects";
    const { error } = await backend.from(table).delete().eq("id", item.id);
    if (error) throw new Error(error.message || `Could not delete ${kind}.`);

    if (kind === "project") {
      projects = projects.filter((p) => p.id !== item.id);
      if (activeProject && activeProject.id === item.id) leaveStudio();
      renderHub();
    } else if (kind === "scene") {
      scenes = scenes.filter((s) => s.id !== item.id);
      sceneDrafts.delete(item.id);
      selectScene(scenes[0] ? scenes[0].id : null, true);
      if (isPlaying) startGame();
    } else if (kind === "asset") {
      assets = assets.filter((a) => a.id !== item.id);
      assetDrafts.delete(item.id);
      selectAsset(assets[0] ? assets[0].id : null);
      if (isPlaying) startGame();
      else pushEditPreview();
    }
    ctx.closeModal("delete-modal");
  } catch (err) {
    setError(dom.deleteError, (err && err.message) || "Could not delete.");
    dom.btnConfirmDelete.disabled = false;
  }
}

// ---------- Hub Rendering (Accessible Sibling Buttons) ----------
function renderHub() {
  dom.studioProjectsEl.innerHTML = "";
  if (projects.length === 0) return;

  const frag = document.createDocumentFragment();
  for (const p of projects) {
    const card = document.createElement("div");
    card.className = "project-card";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "project-card-open";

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
    foot.appendChild(time);

    openBtn.append(top, foot);
    openBtn.addEventListener("click", () => openProject(p, { pushUrl: true }));

    const del = document.createElement("button");
    del.type = "button";
    del.className = "icon-btn project-card-del";
    del.setAttribute("aria-label", `Delete ${p.name}`);
    del.innerHTML = TRASH_ICON;
    del.addEventListener("click", () => openDeleteModal("project", p));

    card.append(openBtn, del);
    frag.appendChild(card);
  }
  dom.studioProjectsEl.appendChild(frag);
}

// ---------- Chat Messages & Coalesced Ergo Agent ----------
function createChatMessageNode(role, text, toolSummary = []) {
  const wrap = document.createElement("div");
  wrap.className = `chat-msg ${role === "user" ? "is-user" : role === "error" ? "is-error" : "is-ai"}`;

  const body = document.createElement("div");
  body.textContent = text || "";
  wrap.appendChild(body);

  if (Array.isArray(toolSummary) && toolSummary.length) {
    appendToolChips(wrap, toolSummary);
  }
  return { wrap, body };
}

function appendChatMessage(role, text, toolSummary = []) {
  const msg = createChatMessageNode(role, text, toolSummary);
  dom.chatFeed.appendChild(msg.wrap);
  dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
  return msg;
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
      const removed = scenes.find((s) => s.name === ev.name);
      if (removed) sceneDrafts.delete(removed.id);
      scenes = scenes.filter((s) => s.name !== ev.name);
      if (!scenes.some((s) => s.id === selectedSceneId)) selectScene(scenes[0] ? scenes[0].id : null, false);
      else renderSceneList();
    } else if (ev.record) {
      if (ev.record.is_entry) scenes.forEach((s) => (s.is_entry = false));
      const idx = scenes.findIndex((s) => s.id === ev.record.id || s.name === ev.record.name);
      if (idx >= 0) scenes[idx] = ev.record;
      else scenes.push(ev.record);
      sceneDrafts.delete(ev.record.id);
      selectScene(ev.record.id, false);
    }
  } else if (ev.kind === "asset") {
    if (ev.op === "delete") {
      const removed = assets.find((a) => a.name === ev.name);
      if (removed) assetDrafts.delete(removed.id);
      assets = assets.filter((a) => a.name !== ev.name);
      if (!assets.some((a) => a.id === selectedAssetId)) selectAsset(assets[0] ? assets[0].id : null);
      else renderAssetList();
    } else if (ev.record) {
      const idx = assets.findIndex((a) => a.id === ev.record.id || a.name === ev.record.name);
      if (idx >= 0) assets[idx] = ev.record;
      else assets.push(ev.record);
      assetDrafts.delete(ev.record.id);
      if (!selectedAssetId || selectedAssetId === ev.record.id) selectAsset(ev.record.id);
      else renderAssetList();
    }
  }
  scheduleCoalescedSync();
}

async function sendAgentPrompt(promptText) {
  if (!activeProject || !ctx || isSending) return;
  const text = String(promptText || "").trim();
  if (!text) return;

  const targetProjectId = activeProject.id;
  isSending = true;
  syncChatSendState();
  appendChatMessage("user", text);

  const ai = appendChatMessage("assistant", "");
  const statusEl = document.createElement("div");
  statusEl.className = "chat-status";
  statusEl.textContent = "Connecting to Ergo...";
  ai.wrap.insertBefore(statusEl, ai.body);

  const controller = new AbortController();
  agentAbort = controller;

  let pendingDelta = "";
  let deltaRaf = 0;
  const flushDelta = () => {
    deltaRaf = 0;
    if (!pendingDelta) return;
    ai.body.textContent += pendingDelta;
    pendingDelta = "";
    dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
  };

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
        projectId: targetProjectId,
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
        if (activeProject && activeProject.id === targetProjectId) applyAgentSync(payload);
        appendToolChips(ai.wrap, [
          {
            kind: payload.kind,
            op: payload.op,
            name: payload.record ? payload.record.name : payload.name,
            assetKind: payload.record ? payload.record.kind : undefined,
          },
        ]);
      } else if (event === "delta") {
        pendingDelta += payload.text || "";
        if (!deltaRaf) deltaRaf = requestAnimationFrame(flushDelta);
      } else if (event === "done") {
        if (deltaRaf) {
          cancelAnimationFrame(deltaRaf);
          flushDelta();
        }
        flushCoalescedSync();
        statusEl.remove();
        if (!ai.body.textContent.trim() && payload.text) ai.body.textContent = payload.text;
        if (Array.isArray(payload.toolSummary) && payload.toolSummary.length) {
          appendToolChips(ai.wrap, payload.toolSummary);
        }
      } else if (event === "error") {
        if (deltaRaf) {
          cancelAnimationFrame(deltaRaf);
          flushDelta();
        }
        statusEl.remove();
        ai.wrap.className = "chat-msg is-error";
        ai.body.textContent = payload.error || "Agent request failed.";
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep;
      while ((sep = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        if (block.trim()) handleBlock(block);
      }
    }
    const tail = (buf + decoder.decode()).replace(/\r\n/g, "\n").trim();
    if (tail) handleBlock(tail);
    if (deltaRaf) {
      cancelAnimationFrame(deltaRaf);
      flushDelta();
    }
    flushCoalescedSync();
    if (statusEl.isConnected) statusEl.remove();
  } catch (err) {
    if (deltaRaf) cancelAnimationFrame(deltaRaf);
    statusEl.remove();
    if (err && err.name === "AbortError") {
      ai.wrap.remove();
    } else {
      ai.wrap.className = "chat-msg is-error";
      ai.body.textContent = (err && err.message) || "Could not reach Studio agent.";
    }
  } finally {
    if (agentAbort === controller) {
      agentAbort = null;
      isSending = false;
      syncChatSendState();
      dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
    }
  }
}

// ---------- Open & Load Project Workspace ----------
async function openProject(project, { pushUrl = true } = {}) {
  const seq = ++openSeq;
  if (agentAbort) agentAbort.abort();
  isSending = false;
  setFullscreen(false);
  setPlayingUI(false);
  unmountAllFrames();
  clearConsole();

  activeProject = project;
  scenes = [];
  assets = [];
  sceneDrafts.clear();
  assetDrafts.clear();
  selectedSceneId = null;
  selectedAssetId = null;
  dom.chatFeed.innerHTML = "";
  dom.chatInput.value = "";

  dom.editorProjectName.value = project.name;
  syncNameWidth();
  dom.editorProjectDim.textContent = (project.dimension || "2d").toUpperCase();
  showStatus("");
  setDockTab("scenes");
  selectScene(null, false);
  selectAsset(null);
  if (pushUrl && (project.slug || project.id)) {
    ctx.syncUrl(`/studio/${encodeURIComponent(project.slug || project.id)}`);
  }
  document.title = `${project.name} — temp`;
  ctx.showStudioView();
  autoResizeInput();

  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || seq !== openSeq || !activeProject || activeProject.id !== project.id) return;

  const targetId = project.id;
  const [scenesRes, assetsRes, msgsRes] = await Promise.all([
    backend
      .from("project_scenes")
      .select("id, project_id, name, sort_order, is_entry, code, updated_at")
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

  if (seq !== openSeq || !activeProject || activeProject.id !== targetId) return;

  scenes = (Array.isArray(scenesRes.data) ? scenesRes.data : []).map((s) => ({
    ...s,
    code: decodeStored("scene", s.code),
  }));
  assets = (Array.isArray(assetsRes.data) ? assetsRes.data : []).map((a) => ({
    ...a,
    content: decodeStored(a.kind, a.content),
  }));

  // Bootstrap a blank Main entry scene ONLY when query succeeded and no scenes exist.
  if (!scenesRes.error && scenes.length === 0) {
    const { data: created } = await backend
      .from("project_scenes")
      .insert({
        project_id: targetId,
        name: "Main",
        is_entry: true,
        sort_order: 0,
        code: "",
      })
      .select("id, project_id, name, sort_order, is_entry, code, updated_at")
      .single();
    if (seq !== openSeq || !activeProject || activeProject.id !== targetId) return;
    if (created) scenes = [{ ...created, code: "" }];
  }

  const entry = scenes.find((s) => s.is_entry) || scenes[0] || null;
  selectScene(entry ? entry.id : null, false);
  selectAsset(assets[0] ? assets[0].id : null);
  pushEditPreview();

  const msgs = Array.isArray(msgsRes.data) ? msgsRes.data : [];
  if (msgs.length) {
    const frag = document.createDocumentFragment();
    for (const m of msgs) {
      frag.appendChild(createChatMessageNode(m.role, decodeStored("message", m.content), m.tool_summary).wrap);
    }
    dom.chatFeed.appendChild(frag);
    dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
  }
}

async function saveProjectRename() {
  const target = activeProject;
  if (!target || !ctx) return;
  const nextName = dom.editorProjectName.value.trim();
  if (!nextName || nextName === target.name) {
    dom.editorProjectName.value = target.name;
    syncNameWidth();
    return;
  }
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) {
    if (activeProject === target) {
      dom.editorProjectName.value = target.name;
      syncNameWidth();
    }
    return;
  }
  const now = new Date().toISOString();
  const { error } = await backend
    .from("projects")
    .update({ name: nextName, updated_at: now })
    .eq("id", target.id);
  if (error) {
    if (activeProject === target) {
      dom.editorProjectName.value = target.name;
      syncNameWidth();
      showStatus("Could not save");
    }
    return;
  }
  target.name = nextName;
  target.updated_at = now;
  projects = [target, ...projects.filter((p) => p.id !== target.id)];
  if (activeProject === target) {
    dom.editorProjectName.value = nextName;
    document.title = `${nextName} — temp`;
    syncNameWidth();
    showStatus("Saved");
  }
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
      .select("id, slug, name, dimension, created_at, updated_at")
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
    renderHub();
    return;
  }
  if (loadedForUser !== user.id) {
    loadedForUser = user.id;
    projects = [];
  }
  const { data, error } = await backend
    .from("projects")
    .select("id, slug, name, dimension, created_at, updated_at")
    .eq("owner_id", user.id)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (!error && Array.isArray(data)) projects = data;
  renderHub();
}

// ---------- Smooth rAF Splitters & Code Editor Tab Indent ----------
function wireDrag(handle, onStart, onFrame) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.classList.add("dragging");
    dom.previewPane.classList.add("is-dragging");
    const snap = onStart ? onStart() : null;
    let pendingEvent = null;
    let rafId = 0;

    const onMove = (ev) => {
      pendingEvent = ev;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (pendingEvent) onFrame(pendingEvent, snap);
      });
    };
    const stop = () => {
      if (rafId) cancelAnimationFrame(rafId);
      handle.classList.remove("dragging");
      dom.previewPane.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  });
}

function handleCodeEditorKeydown(el) {
  el.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = el.selectionStart;
      const end = el.selectionEnd;
      el.value = el.value.slice(0, start) + "  " + el.value.slice(end);
      el.selectionStart = el.selectionEnd = start + 2;
      el.dispatchEvent(new Event("input"));
    }
  });
}

// ---------- Init (Lazy DOM Mount + Listeners) ----------
export function initStudio(bridge) {
  ctx = bridge;
  if (initialized) return;
  initialized = true;

  bridge.mountEl.innerHTML = STUDIO_VIEWS_HTML;
  const modalWrap = document.createElement("div");
  modalWrap.innerHTML = STUDIO_MODALS_HTML;
  while (modalWrap.firstElementChild) document.body.appendChild(modalWrap.firstElementChild);

  dom = {
    viewStudioHub: $("view-studio-hub"),
    viewStudio: $("view-studio"),
    studioProjectsEl: $("studio-projects"),
    btnNewProject: $("btn-new-project"),
    projectForm: $("project-form"),
    projectNameInput: $("project-name-input"),
    projectNameHint: $("project-name-hint"),
    projectError: $("project-error"),
    projectSubmit: $("project-submit"),
    dimCards: document.querySelectorAll(".dim-card"),

    deleteModalTitle: $("delete-modal-title"),
    deleteModalMsg: $("delete-modal-msg"),
    deleteError: $("delete-error"),
    btnCancelDelete: $("btn-cancel-delete"),
    btnConfirmDelete: $("btn-confirm-delete"),

    itemForm: $("item-form"),
    itemNameInput: $("item-name-input"),
    itemNameHint: $("item-name-hint"),
    itemError: $("item-error"),
    itemSubmit: $("item-submit"),

    btnStudioProjects: $("btn-studio-projects"),
    editorNameSizer: $("editor-name-sizer"),
    editorProjectName: $("editor-project-name"),
    editorProjectDim: $("editor-project-dim"),
    editorSaveStatus: $("editor-save-status"),

    chatPane: $("chat-pane"),
    chatFeed: $("chat-feed"),
    chatForm: $("chat-form"),
    chatInput: $("chat-input"),
    chatSend: $("chat-send"),
    modelBtn: $("model-btn"),
    modelLabel: $("model-label"),
    modelMenu: $("model-menu"),

    workspacePane: $("workspace-pane"),
    previewPane: $("preview-pane"),
    playBar: $("workspace-pane").querySelector(".play-bar"),
    bottomPane: $("bottom-pane"),
    splitV: $("split-v"),
    splitH: $("split-h"),
    playBtn: $("play-btn"),
    iconPlay: $("icon-play"),
    iconStop: $("icon-stop"),
    btnFullscreen: $("btn-fullscreen"),
    iconFsOpen: $("icon-fs-open"),
    iconFsClose: $("icon-fs-close"),

    dockTabs: document.querySelectorAll(".dock-tab"),
    dpanelScenes: $("dpanel-scenes"),
    dpanelAssets: $("dpanel-assets"),
    dpanelConsole: $("dpanel-console"),
    btnDockAdd: $("btn-dock-add"),
    btnConsoleFix: $("btn-console-fix"),
    btnConsoleClear: $("btn-console-clear"),
    consoleErrBadge: $("console-err-badge"),
    consoleFeed: $("console-feed"),

    sceneListEl: $("scene-list"),
    sceneEditorHead: $("scene-editor-head"),
    sceneEditorTitle: $("scene-editor-title"),
    sceneDirtyDot: $("scene-dirty-dot"),
    btnSceneEntry: $("btn-scene-entry"),
    btnSceneSave: $("btn-scene-save"),
    btnSceneDel: $("btn-scene-del"),
    sceneCodeEl: $("scene-code"),

    assetListEl: $("asset-list"),
    assetEditorHead: $("asset-editor-head"),
    assetEditorTitle: $("asset-editor-title"),
    assetDirtyDot: $("asset-dirty-dot"),
    assetEditorKind: $("asset-editor-kind"),
    btnAssetPlay: $("btn-asset-play"),
    btnAssetSave: $("btn-asset-save"),
    btnAssetDel: $("btn-asset-del"),
    assetPreviewWrap: $("asset-preview-wrap"),
    assetPreviewImg: $("asset-preview-img"),
    assetCodeEl: $("asset-code"),
  };

  ctx.registerModal("project-modal");
  ctx.registerModal("item-modal");
  ctx.registerModal("delete-modal", {
    onClose: () => {
      pendingDelete = null;
    },
  });
  ctx.setEscapeHandler(() => {
    if (!dom.modelMenu.classList.contains("hidden")) {
      dom.modelMenu.classList.add("hidden");
      dom.modelBtn.setAttribute("aria-expanded", "false");
    } else if (isFullscreen) {
      setFullscreen(false);
    }
  });

  dom.btnNewProject.addEventListener("click", openProjectModal);
  dom.btnStudioProjects.addEventListener("click", () => ctx.navigate("/studio"));

  dom.dimCards.forEach((card) => card.addEventListener("click", () => setDimension(card.dataset.dim)));
  dom.dockTabs.forEach((tab) => tab.addEventListener("click", () => setDockTab(tab.dataset.dtab)));

  dom.btnDockAdd.addEventListener("click", openSceneModal);
  dom.btnConsoleClear.addEventListener("click", clearConsole);
  dom.btnConsoleFix.addEventListener("click", () => sendAgentPrompt("Fix the runtime error in the console."));

  dom.btnSceneSave.addEventListener("click", saveActiveScene);
  dom.btnSceneEntry.addEventListener("click", setSceneAsEntry);
  dom.btnSceneDel.addEventListener("click", () => {
    const s = scenes.find((x) => x.id === selectedSceneId);
    if (s) openDeleteModal("scene", s);
  });

  dom.btnAssetSave.addEventListener("click", saveActiveAsset);
  dom.btnAssetPlay.addEventListener("click", () => playSynthPreview(dom.assetCodeEl.value));
  dom.btnAssetDel.addEventListener("click", () => {
    const a = assets.find((x) => x.id === selectedAssetId);
    if (a) openDeleteModal("asset", a);
  });

  dom.sceneCodeEl.addEventListener("input", () => {
    const s = scenes.find((x) => x.id === selectedSceneId);
    if (!s) return;
    const val = dom.sceneCodeEl.value;
    if (val === (s.code || "")) sceneDrafts.delete(s.id);
    else sceneDrafts.set(s.id, val);
    updateSceneDirtyUI();
    renderSceneList();
    scheduleLivePreview();
  });

  dom.assetCodeEl.addEventListener("input", () => {
    const a = assets.find((x) => x.id === selectedAssetId);
    if (!a) return;
    const val = dom.assetCodeEl.value;
    if (val === (a.content || "")) assetDrafts.delete(a.id);
    else assetDrafts.set(a.id, val);
    updateSpritePreview(a.kind, val);
    updateAssetDirtyUI();
    scheduleLivePreview();
  });

  handleCodeEditorKeydown(dom.sceneCodeEl);
  handleCodeEditorKeydown(dom.assetCodeEl);

  // Global Cmd/Ctrl+S inside Studio
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || !activeProject || dom.viewStudio.classList.contains("hidden")) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (dockTab === "assets") saveActiveAsset();
      else saveActiveScene();
    }
  });

  dom.btnConfirmDelete.addEventListener("click", confirmPendingDelete);

  document.addEventListener("click", (e) => {
    if (!dom.modelMenu.contains(e.target) && e.target !== dom.modelBtn) {
      dom.modelMenu.classList.add("hidden");
      dom.modelBtn.setAttribute("aria-expanded", "false");
    }
  });

  window.addEventListener("message", (e) => {
    if (!e.data || !e.data.__studio) return;
    const fromEdit = editFrame && e.source === editFrame.contentWindow;
    const fromPlay = playFrame && e.source === playFrame.contentWindow;
    if (!fromEdit && !fromPlay) return;

    if (e.data.type === "ready" && fromEdit) {
      editFrameReady = true;
      if (pendingEditPayload && editFrame.contentWindow) {
        editFrame.contentWindow.postMessage(pendingEditPayload, "*");
        pendingEditPayload = null;
      }
      return;
    }
    if (e.data.type === "console") {
      pushConsole(e.data.level || "log", e.data.text || "");
    }
  });

  dom.projectNameInput.addEventListener("input", () => setFieldError(dom.projectNameInput, dom.projectNameHint, ""));
  dom.projectForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = dom.projectNameInput.value.trim();
    if (!name) {
      setFieldError(dom.projectNameInput, dom.projectNameHint, "Enter a project name.");
      dom.projectNameInput.focus();
      return;
    }
    setFieldError(dom.projectNameInput, dom.projectNameHint, "");
    setError(dom.projectError, "");
    dom.projectSubmit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      if (!backend) throw new Error("Backend not connected.");
      const { data, error } = await backend
        .from("projects")
        .insert({ name, dimension: selectedDim })
        .select("id, slug, name, dimension, created_at, updated_at")
        .single();
      if (error || !data) throw new Error((error && error.message) || "Could not create project.");
      projects = [data, ...projects];
      ctx.closeModal("project-modal");
      openProject(data, { pushUrl: true });
    } catch (err) {
      setError(dom.projectError, (err && err.message) || "Could not create project.");
    } finally {
      dom.projectSubmit.disabled = false;
    }
  });

  dom.itemNameInput.addEventListener("input", () => setFieldError(dom.itemNameInput, dom.itemNameHint, ""));
  dom.itemForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeProject) return;
    const name = dom.itemNameInput.value.trim();
    if (!name) {
      setFieldError(dom.itemNameInput, dom.itemNameHint, "Enter a scene name.");
      dom.itemNameInput.focus();
      return;
    }
    setFieldError(dom.itemNameInput, dom.itemNameHint, "");
    setError(dom.itemError, "");
    dom.itemSubmit.disabled = true;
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
        .select("id, project_id, name, sort_order, is_entry, code, updated_at")
        .single();
      if (error || !data) throw new Error((error && error.message) || "Could not create scene.");
      const decoded = { ...data, code: "" };
      scenes.push(decoded);
      ctx.closeModal("item-modal");
      selectScene(decoded.id, true);
    } catch (err) {
      setError(dom.itemError, (err && err.message) || "Could not create scene.");
    } finally {
      dom.itemSubmit.disabled = false;
    }
  });

  dom.editorProjectName.addEventListener("input", syncNameWidth);
  dom.editorProjectName.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      dom.editorProjectName.blur();
    } else if (e.key === "Escape" && activeProject) {
      dom.editorProjectName.value = activeProject.name;
      syncNameWidth();
      dom.editorProjectName.blur();
    }
  });
  dom.editorProjectName.addEventListener("blur", saveProjectRename);

  wireDrag(
    dom.splitV,
    () => ({ winW: window.innerWidth }),
    (e, snap) => {
      const maxChatPx = Math.max(220, Math.min(snap.winW * 0.6, snap.winW - 280));
      const clampedPx = Math.max(220, Math.min(maxChatPx, e.clientX));
      dom.chatPane.style.width = `${(clampedPx / snap.winW) * 100}%`;
    }
  );

  wireDrag(
    dom.splitH,
    () => ({
      rect: dom.workspacePane.getBoundingClientRect(),
      barH: dom.playBar ? dom.playBar.offsetHeight : 0,
    }),
    (e, snap) => {
      const maxH = Math.max(80, Math.min(snap.rect.height * 0.65, snap.rect.height - snap.barH - 120));
      const h = Math.max(80, Math.min(maxH, snap.rect.bottom - e.clientY - snap.barH));
      dom.bottomPane.style.height = `${h}px`;
    }
  );

  dom.chatInput.addEventListener("input", autoResizeInput);

  dom.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = dom.chatInput.value.trim();
    if (!text || isSending) return;
    dom.chatInput.value = "";
    autoResizeInput();
    sendAgentPrompt(text);
  });

  dom.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      dom.chatForm.requestSubmit();
    }
  });

  dom.modelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = dom.modelMenu.classList.toggle("hidden");
    dom.modelBtn.setAttribute("aria-expanded", String(!isHidden));
  });

  dom.modelMenu.querySelectorAll(".model-option").forEach((opt) => {
    opt.addEventListener("click", () => {
      dom.modelMenu.querySelectorAll(".model-option").forEach((o) => {
        o.classList.remove("active");
        o.setAttribute("aria-selected", "false");
      });
      opt.classList.add("active");
      opt.setAttribute("aria-selected", "true");
      selectedModel = opt.dataset.model || "us.amazon.ergo-1.0";
      dom.modelLabel.textContent = opt.textContent;
      dom.modelMenu.classList.add("hidden");
      dom.modelBtn.setAttribute("aria-expanded", "false");
    });
  });

  dom.playBtn.addEventListener("click", () => {
    if (isPlaying) stopGame();
    else startGame();
  });

  dom.btnFullscreen.addEventListener("click", () => setFullscreen(!isFullscreen));
}
