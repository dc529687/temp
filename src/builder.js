/* src/builder.js
 * Desktop Studio for BYO-AI (MCP): Projects Hub, Unity-style interactive Scene/Game Viewport,
 * live hot-reloading sync (preserving editor camera), Connect AI, Publish, and Inspector dock.
 */
import { playWebAudioSpec } from "./audio.js";
import {
  buildGameHtml,
  createGameIframe,
  decodeStored,
  destroyGameIframe,
  loadGameSave,
  loadRuntimeJs,
  loadViewportJs,
  persistGameSave,
  preconnectThree,
} from "./engine.js";
import { encodeStored, MAX_CONTENT_LEN, MAX_STORED_BYTES, toSpriteUrl, utf8ByteLength } from "../shared/codec.mjs";
import { el, ICO_PLAY, proceduralCoverUrl, setActiveGroup, svgIcon } from "./ui.js";
import { formatRelativeTime, ICO_FS, ICO_RESTART, ICO_TRASH, ICO_TROPHY, ICO_X, setFormError, showToast } from "./ui-lazy.js";

const $ = (id) => document.getElementById(id);
const ICO_STOP = '<rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor"/>';
const ICO_COPY = '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5H9A1.5 1.5 0 0 1 10.5 3V3.5" stroke="currentColor" stroke-width="1.4"/>';
const ICO_PLUS = '<path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
const ICO_BACK = '<path d="M10.5 3.5L6 8L10.5 12.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
const ICO_BOLT = '<path d="M9 1.8L3.6 9H8L7 14.2L12.4 7H8L9 1.8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>';
const ICO_CHEV_DOWN = '<path d="M4 6L8 10L12 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
const ICO_CAMERA = '<path d="M15 12.5A1.3 1.3 0 0 1 13.7 13.8H2.3A1.3 1.3 0 0 1 1 12.5V5.5A1.3 1.3 0 0 1 2.3 4.2H4.7L6 2.3H10L11.3 4.2H13.7A1.3 1.3 0 0 1 15 5.5V12.5Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="8" cy="8.8" r="2.5" stroke="currentColor" stroke-width="1.3"/>';
const ICO_D2 = '<rect x="2.5" y="2.5" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.5"/>';
const ICO_D3 = '<path d="M8 1.8L13.5 4.9V11.1L8 14.2L2.5 11.1V4.9L8 1.8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2.5 4.9L8 8L13.5 4.9M8 8V14.2" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>';

let previewAudioCtx = null;
function playSynthPreview(content) {
  let spec;
  try { spec = JSON.parse(String(content || "").trim()); } catch { return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!previewAudioCtx) previewAudioCtx = new AC();
  const run = () => playWebAudioSpec(previewAudioCtx, spec);
  if (previewAudioCtx.state === "suspended") previewAudioCtx.resume().then(run).catch(() => {});
  else run();
}

const SOUND_PRESETS = {
  Jump: '{"wave":"triangle","freq":260,"endFreq":620,"dur":0.14,"vol":0.22}',
  Coin: '{"wave":"triangle","notes":[587,880,1174],"dur":0.18,"vol":0.22}',
  Laser: '{"wave":"sawtooth","freq":960,"endFreq":220,"dur":0.12,"vol":0.18}',
  Explosion: '{"noise":true,"filter":"lowpass","freq":620,"dur":0.36,"vol":0.3}',
  Hit: '{"wave":"square","freq":190,"endFreq":75,"dur":0.1,"vol":0.22}',
  Powerup: '{"wave":"sine","notes":[440,554,659,880],"dur":0.28,"vol":0.2}',
};
const ASSET_STARTERS = {
  sprite: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n  <circle cx="32" cy="32" r="22" fill="#4f8cff"/>\n</svg>',
  sound: SOUND_PRESETS.Coin,
  data: '{\n  "speed": 300\n}',
  material: '{\n  "color": "#4f8cff",\n  "roughness": 0.4,\n  "metalness": 0.2\n}',
  script: "return {\n};\n",
};

const STUDIO_VIEWS_HTML = `
  <section id="view-studio-hub" class="page-scroll hidden" aria-label="Projects">
    <div class="profile-container">
      <div class="hub-head">
        <div class="hub-head-left">
          <h1 class="hub-title">Projects</h1>
          <button id="btn-new-project" type="button" class="plus-square-btn" aria-label="New project" title="New project">${svgIcon(ICO_PLUS, 15)}</button>
        </div>
        <button id="btn-hub-connect-ai" type="button" class="h-btn h-btn-accent">${svgIcon(ICO_BOLT, 14)}<span>Connect AI</span></button>
      </div>
      <div id="studio-projects" class="project-grid"></div>
    </div>
  </section>

  <section id="view-studio" class="studio-shell hidden" aria-label="Studio">
    <div class="studio-bar">
      <div class="studio-bar-left">
        <a id="btn-studio-projects" href="/studio" class="icon-btn studio-back" aria-label="Projects" title="Projects">${svgIcon(ICO_BACK, 15)}</a>
        <span class="studio-sep" aria-hidden="true"></span>
        <span id="editor-name-sizer" class="studio-name-wrap" data-value="">
          <input id="editor-project-name" class="studio-name-input" type="text" maxlength="60" size="1" aria-label="Project name" spellcheck="false" />
        </span>
        <span id="editor-project-dim" class="dim-badge">2D</span>
      </div>

      <div class="studio-bar-center">
        <div class="vp-group" role="tablist" aria-label="Viewport view">
          <button type="button" class="vp-btn active" data-stage-view="scene" role="tab" aria-selected="true" title="Scene">Scene</button>
          <button type="button" class="vp-btn" data-stage-view="game" role="tab" aria-selected="false" title="Game">Game</button>
        </div>
        <span class="studio-sep" aria-hidden="true"></span>
        <button id="btn-restart" type="button" class="bar-tool-btn" aria-label="Restart" title="Restart">${svgIcon(ICO_RESTART, 14)}</button>
        <button id="btn-play-stop" type="button" class="play-btn" aria-label="Play" aria-pressed="false" title="Play">
          <span id="icon-play">${svgIcon(ICO_PLAY, 14)}</span>
          <span id="icon-stop" class="hidden">${svgIcon(ICO_STOP, 13)}</span>
        </button>
        <button id="btn-mute" type="button" class="bar-tool-btn" aria-label="Sound" aria-pressed="false" title="Sound">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 6H5.5L9.5 3V13L5.5 10H2.5V6Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path id="studio-mute-waves" d="M11.8 5.5C12.8 6.8 12.8 9.2 11.8 10.5M13.5 3.8C15 6.1 15 9.9 13.5 12.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
        </button>
      </div>

      <div class="studio-bar-right">
        <span id="editor-save-status" class="studio-status" aria-live="polite"></span>
        <div class="vp-group" role="group" aria-label="Aspect">
          <button type="button" class="vp-btn active" data-vp="fill" aria-label="Fill" title="Fill"><svg width="13" height="13" viewBox="0 0 16 16" fill="none"><rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.4"/></svg></button>
          <button type="button" class="vp-btn" data-vp="16:9" aria-label="16:9" title="16:9">16:9</button>
          <button type="button" class="vp-btn" data-vp="9:16" aria-label="Mobile" title="9:16"><svg width="11" height="13" viewBox="0 0 12 16" fill="none"><rect x="2" y="1.5" width="8" height="13" rx="1.5" stroke="currentColor" stroke-width="1.4"/></svg></button>
        </div>
        <button id="btn-toggle-leaderboard" type="button" class="bar-tool-btn lb-toggle-btn" aria-label="Leaderboard" aria-pressed="true" title="Leaderboard">${svgIcon(ICO_TROPHY, 14)}</button>
        <button id="btn-studio-connect-ai" type="button" class="bar-pill-btn bar-pill-accent">${svgIcon(ICO_BOLT, 13)}<span>Connect AI</span></button>
        <button id="btn-open-publish" type="button" class="bar-pill-btn bar-pill-solid">Publish</button>
        <button id="btn-fullscreen" type="button" class="icon-btn bar-icon-btn" aria-label="Fullscreen" aria-pressed="false" title="Fullscreen">${svgIcon(ICO_FS, 14)}</button>
      </div>
    </div>

    <div id="workspace-pane" class="workspace-pane">
      <div id="preview-pane" class="preview-pane">
        <div id="stage-box" class="stage-box is-fill"></div>
        <div id="vp-hud" class="vp-hud">
          <button id="btn-reset-view" type="button" class="vp-reset-btn" title="Reset view">Reset view</button>
        </div>
        <div id="fs-float-bar" class="fs-float-bar hidden">
          <button id="fs-restart" type="button" class="icon-btn fs-icon-btn" aria-label="Restart">${svgIcon(ICO_RESTART, 14)}</button>
          <button id="fs-exit" type="button" class="icon-btn fs-icon-btn" aria-label="Exit fullscreen">×</button>
        </div>
      </div>

      <div id="split-h" class="splitter splitter-h" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="Resize"></div>

      <section id="bottom-pane" class="bottom-pane" aria-label="Inspector">
        <div class="dock-bar">
          <div class="dock-tabs" role="tablist">
            <button type="button" class="dock-tab active" data-dtab="scenes" role="tab" aria-selected="true" aria-controls="dpanel-scenes"><span>Scenes</span><span id="scenes-count" class="dock-count">0</span></button>
            <button type="button" class="dock-tab" data-dtab="assets" role="tab" aria-selected="false" aria-controls="dpanel-assets"><span>Assets</span><span id="assets-count" class="dock-count">0</span></button>
            <button type="button" class="dock-tab" data-dtab="console" role="tab" aria-selected="false" aria-controls="dpanel-console"><span>Console</span><span id="console-err-badge" class="dock-badge hidden">0</span></button>
          </div>
          <div class="dock-actions">
            <button id="btn-remote-banner" type="button" class="dock-btn dock-btn-accent hidden">Sync</button>
            <button id="btn-dock-add" type="button" class="icon-btn dock-icon-btn" aria-label="New" title="New">${svgIcon(ICO_PLUS, 13)}</button>
            <button id="btn-console-copy" type="button" class="icon-btn dock-icon-btn hidden" aria-label="Copy" title="Copy">${svgIcon(ICO_COPY, 13)}</button>
            <button id="btn-console-clear" type="button" class="icon-btn dock-icon-btn hidden" aria-label="Clear" title="Clear">${svgIcon(ICO_X, 13)}</button>
            <button id="btn-dock-collapse" type="button" class="icon-btn dock-icon-btn" aria-label="Toggle" title="Toggle">${svgIcon(ICO_CHEV_DOWN, 13)}</button>
          </div>
        </div>

        <div id="dpanel-scenes" class="dock-split" role="tabpanel">
          <div id="scene-list" class="dock-list"></div>
          <div class="dock-editor">
            <div id="scene-editor-head" class="dock-editor-head hidden">
              <span id="scene-editor-title" class="dock-editor-name"></span>
              <span id="scene-dirty-dot" class="dirty-dot hidden"></span>
              <div class="dock-editor-btns">
                <button id="btn-scene-entry" type="button" class="dock-btn">Entry</button>
                <button id="btn-scene-save" type="button" class="dock-btn dock-btn-solid" disabled>Save</button>
                <button id="btn-scene-del" type="button" class="icon-btn dock-icon-btn" aria-label="Delete">${svgIcon(ICO_TRASH, 14)}</button>
              </div>
            </div>
            <textarea id="scene-code" class="code-editor hidden" spellcheck="false" aria-label="Scene code"></textarea>
          </div>
        </div>

        <div id="dpanel-assets" class="dock-split hidden" role="tabpanel">
          <div id="asset-list" class="dock-list"></div>
          <div class="dock-editor">
            <div id="asset-editor-head" class="dock-editor-head hidden">
              <span id="asset-editor-title" class="dock-editor-name"></span>
              <span id="asset-dirty-dot" class="dirty-dot hidden"></span>
              <span id="asset-editor-kind" class="kind-pill"></span>
              <div class="dock-editor-btns">
                <button id="btn-asset-play" type="button" class="dock-btn hidden">▶</button>
                <button id="btn-asset-save" type="button" class="dock-btn dock-btn-solid" disabled>Save</button>
                <button id="btn-asset-del" type="button" class="icon-btn dock-icon-btn" aria-label="Delete">${svgIcon(ICO_TRASH, 14)}</button>
              </div>
            </div>
            <div id="sound-presets-bar" class="sound-presets hidden"></div>
            <div id="asset-preview-wrap" class="asset-preview hidden"><img id="asset-preview-img" class="asset-preview-img" alt="" /></div>
            <textarea id="asset-code" class="code-editor hidden" spellcheck="false" aria-label="Asset"></textarea>
          </div>
        </div>

        <div id="dpanel-console" class="console-panel hidden" role="tabpanel"><div id="console-feed" class="console-feed"></div></div>
      </section>
    </div>
  </section>
`;

const STUDIO_MODALS_HTML = `
  <div id="project-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="project-modal-title">
    <div class="modal-card">
      <div class="modal-head"><h2 id="project-modal-title">New project</h2><button type="button" class="icon-btn icon-close" data-close-modal="project-modal" aria-label="Close">×</button></div>
      <form id="project-form" class="modal-form" novalidate>
        <div class="field"><label for="project-name-input">Name</label><input id="project-name-input" type="text" maxlength="60" autocomplete="off" /></div>
        <div class="dim-grid" role="radiogroup" aria-label="Mode">
          <button type="button" class="dim-card active" data-dim="2d" role="radio" aria-checked="true">${svgIcon(ICO_D2, 18)}<span>2D</span></button>
          <button type="button" class="dim-card" data-dim="3d" role="radio" aria-checked="false">${svgIcon(ICO_D3, 18)}<span>3D</span></button>
        </div>
        <p id="project-error" class="form-error hidden" role="alert"></p>
        <button id="project-submit" type="submit" class="h-btn h-btn-solid btn-full">Create</button>
      </form>
    </div>
  </div>

  <div id="delete-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="delete-modal-title">
    <div class="modal-card">
      <div class="modal-head"><h2 id="delete-modal-title">Delete</h2><button type="button" class="icon-btn icon-close" data-close-modal="delete-modal" aria-label="Close">×</button></div>
      <p id="delete-modal-msg" class="modal-body-text"></p>
      <p id="delete-error" class="form-error hidden" role="alert"></p>
      <div class="modal-actions">
        <button id="btn-cancel-delete" type="button" class="h-btn h-btn-ghost" data-close-modal="delete-modal">Cancel</button>
        <button id="btn-confirm-delete" type="button" class="h-btn h-btn-danger">Delete</button>
      </div>
    </div>
  </div>

  <div id="item-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="item-modal-title">
    <div class="modal-card">
      <div class="modal-head"><h2 id="item-modal-title">New scene</h2><button type="button" class="icon-btn icon-close" data-close-modal="item-modal" aria-label="Close">×</button></div>
      <form id="item-form" class="modal-form" novalidate>
        <div class="field"><label for="item-name-input">Name</label><input id="item-name-input" type="text" maxlength="60" autocomplete="off" /></div>
        <div id="item-kind-wrap" class="field hidden">
          <select id="item-kind-select" class="field-select" aria-label="Type">
            <option value="sprite">Sprite</option><option value="sound">Sound</option><option value="data">Data</option><option value="material">Material</option><option value="script">Script</option>
          </select>
        </div>
        <p id="item-error" class="form-error hidden" role="alert"></p>
        <button id="item-submit" type="submit" class="h-btn h-btn-solid btn-full">Create</button>
      </form>
    </div>
  </div>

  <div id="connect-ai-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="connect-ai-title">
    <div class="modal-card modal-wide">
      <div class="modal-head"><h2 id="connect-ai-title">Connect AI</h2><button type="button" class="icon-btn icon-close" data-close-modal="connect-ai-modal" aria-label="Close">×</button></div>
      <div class="cai-bar">
        <div class="segmented" role="tablist" aria-label="AI">
          <button type="button" class="seg-btn active" data-agent-tab="claude" role="tab" aria-selected="true">Claude Code</button>
          <button type="button" class="seg-btn" data-agent-tab="antigravity" role="tab" aria-selected="false">Antigravity</button>
          <button type="button" class="seg-btn" data-agent-tab="codex" role="tab" aria-selected="false">Codex</button>
          <button type="button" class="seg-btn" data-agent-tab="grok" role="tab" aria-selected="false">Grok Build</button>
        </div>
        <button id="btn-gen-token" type="button" class="dock-btn" aria-label="New key" title="New key">New key</button>
      </div>
      <div class="snippet-box"><pre id="agent-snippet" class="snippet-pre"></pre><button id="btn-copy-snippet" type="button" class="dock-btn dock-btn-solid snippet-copy">Copy</button></div>
      <p id="cai-error" class="form-error hidden" role="alert"></p>
      <div id="token-list" class="token-list hidden"></div>
    </div>
  </div>

  <div id="publish-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="publish-modal-title">
    <div class="modal-card modal-publish">
      <div class="modal-head"><h2 id="publish-modal-title">Publish</h2><button type="button" class="icon-btn icon-close" data-close-modal="publish-modal" aria-label="Close">×</button></div>
      <div class="pub-thumb-wrap">
        <img id="pub-thumb-img" class="pub-thumb-img" alt="" />
        <button id="btn-capture-thumb" type="button" class="icon-btn pub-cap-icon" aria-label="Capture frame" title="Capture frame">${svgIcon(ICO_CAMERA, 16)}</button>
      </div>
      <div class="pub-vis-row">
        <div class="segmented" role="radiogroup" aria-label="Visibility">
          <button type="button" class="seg-btn active" data-pub-vis="published" role="radio" aria-checked="true">Public</button>
          <button type="button" class="seg-btn" data-pub-vis="private" role="radio" aria-checked="false">Private</button>
        </div>
      </div>
      <div class="pub-opt-row">
        <span class="pub-opt-label">${svgIcon(ICO_TROPHY, 13)}<span>Leaderboard</span></span>
        <div class="segmented" role="radiogroup" aria-label="Leaderboard">
          <button type="button" class="seg-btn active" data-pub-lb="on" role="radio" aria-checked="true">On</button>
          <button type="button" class="seg-btn" data-pub-lb="off" role="radio" aria-checked="false">Off</button>
        </div>
      </div>
      <div id="pub-link-row" class="pub-link-row hidden">
        <a id="pub-play-link" class="pub-play-link" href="/" target="_blank" rel="noopener">/play/</a>
        <button id="btn-copy-play-link" type="button" class="icon-btn dock-icon-btn" aria-label="Copy link" title="Copy link">${svgIcon(ICO_COPY, 13)}</button>
      </div>
      <p id="pub-error" class="form-error hidden" role="alert"></p>
      <div class="modal-actions">
        <button id="btn-unpublish" type="button" class="h-btn h-btn-ghost hidden">Draft</button>
        <button id="btn-publish-submit" type="button" class="h-btn h-btn-solid">Publish</button>
      </div>
    </div>
  </div>
`;

let ctx = null, initialized = false, dom = {};
let loadedForUser = null, projects = [], activeProject = null, scenes = [], assets = [];
const sceneDrafts = new Map(), assetDrafts = new Map();
let selectedSceneId = null, selectedAssetId = null, dockTab = "scenes", dockCollapsed = false;
let selectedDim = "2d", itemModalMode = "scene", pendingDelete = null;
let statusTimer = null, previewTimer = null, spritePreviewTimer = null, autoSaveTimer = null, openSeq = 0, hubSeq = 0;

let isPlaying = false, stageView = "scene", isMuted = false, isFullscreen = false;
let gameFrame = null, gameFrameReady = false, gameFrameProjectId = null, pendingFramePayload = null;

let lastSyncFp = "", syncPollTimer = null, lastRemoteChangeAt = 0;
let hasRemoteConflict = false, latestRemoteScenes = null, latestRemoteAssets = null;

const SESSION_KEY_STORE = "temp_agent_key";
let agentTab = "claude", revealedToken = "", revealedTokenId = "", activeTokens = [];
try {
  const k = JSON.parse(sessionStorage.getItem(SESSION_KEY_STORE) || "null");
  if (k?.token && k?.id) { revealedToken = String(k.token); revealedTokenId = String(k.id); }
} catch (_) {}
let capturedThumb = "", selectedPublishVis = "published", selectedPublishLb = true;
let consoleLogs = [], consoleErrCount = 0, consoleNeedsRender = true, consoleRaf = 0;

const postFrame = (msg) => gameFrame?.contentWindow?.postMessage({ __studioHost: true, ...msg }, "*");
const getPreviewSceneName = () => scenes.find((s) => s.id === selectedSceneId)?.name || "";
const getEffectiveScenes = () => scenes.map((s) => ({ name: s.name, is_entry: Boolean(s.is_entry), code: sceneDrafts.has(s.id) ? sceneDrafts.get(s.id) : s.code || "" }));
const getEffectiveAssets = () => assets.map((a) => ({ name: a.name, kind: a.kind, content: assetDrafts.has(a.id) ? assetDrafts.get(a.id) : a.content || "" }));

function showStatus(msg, isErr = false) {
  clearTimeout(statusTimer);
  dom.saveStatus.textContent = msg;
  dom.saveStatus.classList.toggle("is-err", Boolean(isErr));
  if (msg && !isErr) statusTimer = setTimeout(() => (dom.saveStatus.textContent = ""), 1600);
}

const syncNameWidth = () => { dom.nameSizer.dataset.value = dom.projectName.value || " "; };
const updateCounts = () => { dom.scenesCount.textContent = String(scenes.length); dom.assetsCount.textContent = String(assets.length); };

function updateSceneDirtyUI() {
  const s = scenes.find((x) => x.id === selectedSceneId);
  const dirty = Boolean(s && sceneDrafts.has(s.id) && sceneDrafts.get(s.id) !== (s.code || ""));
  dom.btnSceneSave.disabled = !dirty;
  dom.sceneDirtyDot.classList.toggle("hidden", !dirty);
  const row = dom.sceneList.querySelector(`[data-id="${CSS.escape(String(selectedSceneId || ""))}"]`);
  row?.querySelector(".dirty-dot")?.classList.toggle("hidden", !dirty);
  row?.querySelector(".entry-dot")?.classList.toggle("hidden", dirty || !s?.is_entry);
}

function updateAssetDirtyUI() {
  const a = assets.find((x) => x.id === selectedAssetId);
  const dirty = Boolean(a && assetDrafts.has(a.id) && assetDrafts.get(a.id) !== (a.content || ""));
  dom.btnAssetSave.disabled = !dirty;
  dom.assetDirtyDot.classList.toggle("hidden", !dirty);
  dom.assetList.querySelector(`[data-id="${CSS.escape(String(selectedAssetId || ""))}"]`)?.querySelector(".dirty-dot")?.classList.toggle("hidden", !dirty);
}

function updatePublishButtonUI() {
  if (!activeProject) return;
  const st = activeProject.status || "draft";
  dom.btnOpenPublish.textContent = st === "published" ? "Public" : st === "private" ? "Private" : "Publish";
  dom.btnOpenPublish.classList.toggle("is-published", st === "published");
  dom.btnOpenPublish.classList.toggle("is-private", st === "private");
}

function updateLeaderboardToggleUI() {
  const on = activeProject ? activeProject.leaderboard_enabled !== false : true;
  dom.btnToggleLb.classList.toggle("is-on", on);
  dom.btnToggleLb.setAttribute("aria-pressed", String(on));
  dom.btnToggleLb.title = on ? "Leaderboard on" : "Leaderboard off";
}

function setPublishLbUI(enabled) {
  selectedPublishLb = Boolean(enabled);
  setActiveGroup(dom.pubLbBtns, "pubLb", selectedPublishLb ? "on" : "off", "aria-checked");
}

async function persistLeaderboardSetting(nextEnabled, silentToast = false) {
  const target = activeProject;
  if (!target || !ctx) return false;
  const prev = target.leaderboard_enabled !== false;
  const next = Boolean(nextEnabled);
  target.leaderboard_enabled = next;
  updateLeaderboardToggleUI();
  setPublishLbUI(next);
  dom.btnToggleLb.disabled = true;
  try {
    const backend = await ctx.getBackend();
    if (!backend) throw new Error("Not connected.");
    const { data, error } = await backend.rpc("set_project_leaderboard", { p_project_id: target.id, p_enabled: next });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    const saved = row ? Boolean(row.leaderboard_enabled) : next;
    target.leaderboard_enabled = saved;
    const cached = projects.find((p) => p.id === target.id);
    if (cached) cached.leaderboard_enabled = saved;
    if (activeProject === target) {
      updateLeaderboardToggleUI();
      setPublishLbUI(saved);
    }
    if (!silentToast) showToast(saved ? "Leaderboard on" : "Leaderboard off", "ok");
    return true;
  } catch {
    target.leaderboard_enabled = prev;
    if (activeProject === target) {
      updateLeaderboardToggleUI();
      setPublishLbUI(prev);
    }
    if (!silentToast) showToast("Error", "error");
    return false;
  } finally {
    dom.btnToggleLb.disabled = false;
  }
}

// ---------- Unity-Style Scene / Game Stage ----------
function setStageView(next, sendMsg = true) {
  stageView = next === "game" ? "game" : "scene";
  setActiveGroup(dom.stageViewBtns, "stageView", stageView);
  const isScene = stageView === "scene";
  dom.vpHud.classList.toggle("hidden", !isScene);
  if (sendMsg && gameFrameReady) {
    postFrame({ type: "view", view: stageView });
    if (isScene) gameFrame?.focus();
  }
}

function setPlayingUI(next, sendMsg = true) {
  isPlaying = Boolean(next);
  dom.btnPlayStop.classList.toggle("is-playing", isPlaying);
  dom.btnPlayStop.setAttribute("aria-pressed", String(isPlaying));
  dom.btnPlayStop.setAttribute("aria-label", isPlaying ? "Stop" : "Play");
  dom.btnPlayStop.title = isPlaying ? "Stop" : "Play";
  dom.iconPlay.classList.toggle("hidden", isPlaying);
  dom.iconStop.classList.toggle("hidden", !isPlaying);
  setStageView(isPlaying ? "game" : "scene", false);
  if (sendMsg && gameFrame?.contentWindow) {
    if (isPlaying) {
      postFrame({ type: "restart", view: "game", previewSceneName: "" });
      gameFrame.focus();
    } else {
      postFrame({ type: "stop", view: "scene", previewSceneName: getPreviewSceneName() });
    }
  }
}

function setMutedUI(next) {
  isMuted = Boolean(next);
  dom.btnMute.setAttribute("aria-pressed", String(isMuted));
  dom.muteWaves.style.opacity = isMuted ? "0.2" : "1";
  postFrame({ type: "mute", muted: isMuted });
}

function setViewportAspect(mode) {
  dom.stageBox.className = `stage-box is-${mode === "16:9" ? "wide" : mode === "9:16" ? "mobile" : "fill"}`;
  setActiveGroup(dom.vpBtns, "vp", mode, null);
}

function setFullscreen(next) {
  isFullscreen = Boolean(next);
  ctx?.setAppFullscreen(isFullscreen);
  dom.btnFullscreen.setAttribute("aria-pressed", String(isFullscreen));
  dom.fsFloatBar.classList.toggle("hidden", !isFullscreen);
}

async function pushLivePreview(clearErrs = true) {
  if (!activeProject) return;
  if (clearErrs) clearConsole();
  const payload = {
    __studioHost: true,
    type: "update",
    scenes: getEffectiveScenes(),
    assets: getEffectiveAssets(),
    previewSceneName: stageView === "scene" ? getPreviewSceneName() : "",
  };

  if (gameFrame && gameFrameProjectId === activeProject.id) {
    if (gameFrameReady && gameFrame.contentWindow) {
      gameFrame.contentWindow.postMessage(payload, "*");
      pendingFramePayload = null;
    } else pendingFramePayload = payload;
    return;
  }

  destroyGameIframe(gameFrame);
  gameFrame = null; gameFrameReady = false; gameFrameProjectId = activeProject.id; pendingFramePayload = null;
  const targetId = activeProject.id;
  try {
    const html = await buildGameHtml({
      project: activeProject,
      scenes: payload.scenes,
      assets: payload.assets,
      previewSceneName: payload.previewSceneName,
      paused: !isPlaying,
      muted: isMuted,
      saved: loadGameSave(activeProject.slug, "studio"),
      editor: true,
      view: stageView,
    });
    if (!activeProject || activeProject.id !== targetId) return;
    gameFrame = createGameIframe(html, activeProject.name);
    dom.stageBox.innerHTML = "";
    dom.stageBox.appendChild(gameFrame);
  } catch {
    showStatus("Error", true);
  }
}

function unmountStage() {
  clearTimeout(previewTimer); clearTimeout(spritePreviewTimer); clearTimeout(autoSaveTimer);
  destroyGameIframe(gameFrame);
  gameFrame = null; gameFrameReady = false; gameFrameProjectId = null; pendingFramePayload = null;
}

function scheduleLivePreview() {
  if (!activeProject) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { previewTimer = null; pushLivePreview(true); }, 360);
}

function restartLiveStage() {
  if (!activeProject) return;
  clearConsole();
  setPlayingUI(true, false);
  if (gameFrame && gameFrameReady) { postFrame({ type: "restart", view: "game", previewSceneName: "" }); gameFrame.focus(); }
  else pushLivePreview(true);
}

// ---------- Adaptive Live Sync ----------
const stopLiveSync = () => { clearTimeout(syncPollTimer); syncPollTimer = null; };
function scheduleNextSync() {
  stopLiveSync();
  if (!activeProject || document.hidden) return;
  syncPollTimer = setTimeout(checkLiveSync, Date.now() - lastRemoteChangeAt > 120_000 ? 8000 : 2500);
}

async function checkLiveSync() {
  if (!activeProject || !ctx) return;
  stopLiveSync();
  const targetId = activeProject.id;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || activeProject?.id !== targetId) return;

  const { data, error } = await backend.rpc("get_project_sync_head", { p_project_id: targetId });
  if (activeProject?.id !== targetId) return;
  if (!error) {
    const r = Array.isArray(data) ? data[0] : data;
    if (r) {
      const fp = `${r.name}|${r.status}|${r.leaderboard_enabled}|${r.updated_at}|${r.scenes_updated_at}|${r.scene_count}|${r.assets_updated_at}|${r.asset_count}`;
      if (lastSyncFp && fp !== lastSyncFp) {
        lastSyncFp = fp;
        lastRemoteChangeAt = Date.now();
        await pullRemoteWorkspace(backend, targetId, r);
      } else lastSyncFp = fp;
    }
  }
  scheduleNextSync();
}

async function fetchWorkspaceRows(backend, projectId) {
  const [sRes, aRes] = await Promise.all([
    backend.from("project_scenes").select("id, project_id, name, sort_order, is_entry, code, updated_at").eq("project_id", projectId).order("sort_order", { ascending: true }).order("name", { ascending: true }),
    backend.from("project_assets").select("id, project_id, name, kind, content, updated_at").eq("project_id", projectId).order("name", { ascending: true }),
  ]);
  return {
    sErr: sRes.error,
    scenes: (Array.isArray(sRes.data) ? sRes.data : []).map((s) => ({ ...s, code: decodeStored("scene", s.code) })),
    assets: (Array.isArray(aRes.data) ? aRes.data : []).map((a) => ({ ...a, content: decodeStored(a.kind, a.content) })),
  };
}

async function pullRemoteWorkspace(backend, targetId, headRow) {
  const { scenes: rScenes, assets: rAssets } = await fetchWorkspaceRows(backend, targetId);
  if (activeProject?.id !== targetId) return;

  if (headRow?.name && headRow.name !== activeProject.name && document.activeElement !== dom.projectName) {
    activeProject.name = headRow.name;
    dom.projectName.value = headRow.name;
    document.title = headRow.name;
    syncNameWidth();
  }
  if (headRow?.status) { activeProject.status = headRow.status; updatePublishButtonUI(); }
  if (typeof headRow?.leaderboard_enabled === "boolean") {
    activeProject.leaderboard_enabled = headRow.leaderboard_enabled;
    updateLeaderboardToggleUI();
  }

  const conflict =
    rScenes.some((rs) => sceneDrafts.has(rs.id) && scenes.find((x) => x.id === rs.id)?.code !== rs.code) ||
    rAssets.some((ra) => assetDrafts.has(ra.id) && assets.find((x) => x.id === ra.id)?.content !== ra.content);
  if (conflict) {
    hasRemoteConflict = true;
    latestRemoteScenes = rScenes;
    latestRemoteAssets = rAssets;
    dom.btnRemoteBanner.classList.remove("hidden");
    return;
  }
  applyWorkspaceData(rScenes, rAssets, true);
}

function applyWorkspaceData(nextScenes, nextAssets, reloadStage) {
  hasRemoteConflict = false; latestRemoteScenes = null; latestRemoteAssets = null;
  dom.btnRemoteBanner.classList.add("hidden");
  scenes = nextScenes; assets = nextAssets;
  updateCounts();
  selectScene((scenes.find((s) => s.id === selectedSceneId) || scenes.find((s) => s.is_entry) || scenes[0])?.id || null, false);
  selectAsset((assets.find((a) => a.id === selectedAssetId) || assets[0])?.id || null);
  if (reloadStage) pushLivePreview(true);
}

// ---------- Console ----------
function updateConsoleBadge() {
  dom.consoleErrBadge.textContent = String(consoleErrCount);
  dom.consoleErrBadge.classList.toggle("hidden", consoleErrCount === 0);
  dom.btnConsoleCopy.classList.toggle("hidden", dockTab !== "console" || !consoleLogs.length);
}

function flushConsoleDOM() {
  consoleRaf = 0;
  updateConsoleBadge();
  if (dockTab !== "console" || !consoleNeedsRender) return;
  consoleNeedsRender = false;
  dom.consoleFeed.innerHTML = "";
  if (!consoleLogs.length) return;
  const frag = document.createDocumentFragment();
  for (const e of consoleLogs) {
    frag.appendChild(
      el(
        "div",
        { cls: `console-line${e.level === "error" ? " is-error" : e.level === "warn" ? " is-warn" : ""}` },
        e.count > 1 && el("span", { cls: "console-repeat", text: `×${e.count}` }),
        el("span", { text: e.text })
      )
    );
  }
  dom.consoleFeed.appendChild(frag);
  dom.consoleFeed.parentElement.scrollTop = dom.consoleFeed.parentElement.scrollHeight;
}

function pushConsole(level, text) {
  const clean = String(text || "");
  if (level === "error") consoleErrCount++;
  const prev = consoleLogs[consoleLogs.length - 1];
  if (prev && prev.level === level && prev.text === clean) prev.count++;
  else { consoleLogs.push({ level, text: clean, count: 1 }); if (consoleLogs.length > 200) consoleLogs.shift(); }
  consoleNeedsRender = true;
  if (!consoleRaf) consoleRaf = requestAnimationFrame(flushConsoleDOM);
}

function clearConsole() {
  consoleLogs = []; consoleErrCount = 0; consoleNeedsRender = true;
  if (consoleRaf) { cancelAnimationFrame(consoleRaf); consoleRaf = 0; }
  flushConsoleDOM();
}

// ---------- Dock, Scenes & Assets ----------
function setDockCollapsed(next) {
  dockCollapsed = Boolean(next);
  dom.bottomPane.classList.toggle("is-collapsed", dockCollapsed);
  dom.btnDockCollapse.classList.toggle("is-rotated", dockCollapsed);
}

function setDockTab(tab) {
  dockTab = tab;
  if (dockCollapsed) setDockCollapsed(false);
  setActiveGroup(dom.dockTabs, "dtab", tab);
  dom.dpanelScenes.classList.toggle("hidden", tab !== "scenes");
  dom.dpanelAssets.classList.toggle("hidden", tab !== "assets");
  dom.dpanelConsole.classList.toggle("hidden", tab !== "console");
  dom.btnDockAdd.classList.toggle("hidden", tab === "console");
  dom.btnConsoleClear.classList.toggle("hidden", tab !== "console");
  updateConsoleBadge();
  if (tab === "console") flushConsoleDOM();
}

function renderSceneList() {
  dom.sceneList.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const s of scenes) {
    const dirty = sceneDrafts.has(s.id) && sceneDrafts.get(s.id) !== (s.code || "");
    frag.appendChild(
      el(
        "button",
        { type: "button", data: { id: s.id }, cls: `dock-item${s.id === selectedSceneId ? " active" : ""}`, on: { click: () => selectScene(s.id, true) } },
        el("span", { cls: "dock-item-name", text: s.name }),
        el("span", { cls: `dirty-dot${dirty ? "" : " hidden"}` }),
        el("span", { cls: `entry-dot${!dirty && s.is_entry ? "" : " hidden"}` })
      )
    );
  }
  dom.sceneList.appendChild(frag);
}

function selectScene(id, refreshViewport = false) {
  const changed = id !== selectedSceneId;
  selectedSceneId = id;
  renderSceneList();
  const s = scenes.find((x) => x.id === id) || null;
  dom.sceneEditorHead.classList.toggle("hidden", !s);
  dom.sceneCode.classList.toggle("hidden", !s);
  if (!s) return;
  dom.sceneEditorTitle.textContent = s.name;
  dom.btnSceneEntry.classList.toggle("hidden", Boolean(s.is_entry));
  dom.btnSceneDel.disabled = scenes.length <= 1;
  dom.sceneCode.value = sceneDrafts.has(s.id) ? sceneDrafts.get(s.id) : s.code || "";
  updateSceneDirtyUI();
  if (refreshViewport && changed && !isPlaying && stageView === "scene") pushLivePreview(false);
}

async function saveActiveScene(silent = false) {
  const target = activeProject;
  const s = scenes.find((x) => x.id === selectedSceneId);
  if (!s || !target || !ctx) return;
  const code = dom.sceneCode.value;
  if (code === (s.code || "") && !sceneDrafts.has(s.id)) return;
  const encoded = encodeStored("scene", code);
  if (code.length > MAX_CONTENT_LEN || utf8ByteLength(encoded) > MAX_STORED_BYTES) return void (!silent && showStatus("Too large", true));
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  dom.btnSceneSave.disabled = true;
  const now = new Date().toISOString();
  const { error } = await backend.from("project_scenes").update({ code: encoded, updated_at: now }).eq("id", s.id);
  if (activeProject !== target) return;
  if (error) { if (!silent) showStatus("Error", true); return updateSceneDirtyUI(); }
  s.code = code; s.updated_at = now; sceneDrafts.delete(s.id);
  updateSceneDirtyUI();
  showStatus("Saved");
  if (!silent) { clearTimeout(previewTimer); pushLivePreview(true); }
}

function updateSpritePreview(kind, content) {
  clearTimeout(spritePreviewTimer);
  spritePreviewTimer = null;
  const url = kind === "sprite" ? toSpriteUrl(content) : "";
  dom.assetPreviewWrap.classList.toggle("hidden", !url);
  if (url) dom.assetPreviewImg.src = url;
}

function scheduleSpritePreview(kind, content) {
  if (kind !== "sprite") return;
  clearTimeout(spritePreviewTimer);
  spritePreviewTimer = setTimeout(() => updateSpritePreview(kind, content), 120);
}

function renderAssetList() {
  dom.assetList.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const a of assets) {
    const dirty = assetDrafts.has(a.id) && assetDrafts.get(a.id) !== (a.content || "");
    frag.appendChild(
      el(
        "button",
        { type: "button", data: { id: a.id }, cls: `dock-item${a.id === selectedAssetId ? " active" : ""}`, on: { click: () => selectAsset(a.id) } },
        el("span", { cls: "dock-item-name", text: a.name }),
        el("span", { cls: "dock-item-right" }, el("span", { cls: `dirty-dot${dirty ? "" : " hidden"}` }), el("span", { cls: "kind-pill", text: a.kind }))
      )
    );
  }
  dom.assetList.appendChild(frag);
}

function selectAsset(id) {
  selectedAssetId = id;
  renderAssetList();
  const a = assets.find((x) => x.id === id) || null;
  dom.assetEditorHead.classList.toggle("hidden", !a);
  dom.assetCode.classList.toggle("hidden", !a);
  dom.soundPresetsBar.classList.toggle("hidden", !a || a.kind !== "sound");
  if (!a) return dom.assetPreviewWrap.classList.add("hidden");
  dom.assetEditorTitle.textContent = a.name;
  dom.assetEditorKind.textContent = a.kind;
  dom.btnAssetPlay.classList.toggle("hidden", a.kind !== "sound");
  const val = assetDrafts.has(a.id) ? assetDrafts.get(a.id) : a.content || "";
  dom.assetCode.value = val;
  updateSpritePreview(a.kind, val);
  updateAssetDirtyUI();
}

async function saveActiveAsset(silent = false) {
  const target = activeProject;
  const a = assets.find((x) => x.id === selectedAssetId);
  if (!a || !target || !ctx) return;
  const content = dom.assetCode.value;
  if (content === (a.content || "") && !assetDrafts.has(a.id)) return;
  if (a.kind === "sound" || a.kind === "data" || a.kind === "material") {
    try { JSON.parse(content); } catch { return void (!silent && showStatus("Invalid JSON", true)); }
  } else if (a.kind === "script") {
    try { new Function("g", `"use strict";\n${content}`); } catch { return void (!silent && showStatus("Syntax error", true)); }
  }
  const encoded = encodeStored(a.kind, content);
  if ((content.trim() && !encoded) || utf8ByteLength(encoded) > MAX_STORED_BYTES) return void (!silent && showStatus("Invalid", true));
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) return;
  dom.btnAssetSave.disabled = true;
  const now = new Date().toISOString();
  const { error } = await backend.from("project_assets").update({ content: encoded, updated_at: now }).eq("id", a.id);
  if (activeProject !== target) return;
  if (error) { if (!silent) showStatus("Error", true); return updateAssetDirtyUI(); }
  const clean = decodeStored(a.kind, encoded);
  a.content = clean; a.updated_at = now; assetDrafts.delete(a.id);
  if (!silent) dom.assetCode.value = clean;
  updateSpritePreview(a.kind, clean);
  updateAssetDirtyUI();
  showStatus("Saved");
  if (!silent) { clearTimeout(previewTimer); pushLivePreview(true); }
}

const scheduleAutoSave = (kind) => {
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => { autoSaveTimer = null; kind === "asset" ? saveActiveAsset(true) : saveActiveScene(true); }, 1200);
};

// ---------- Connect AI & Publish ----------
function buildAgentSnippet(tab) {
  const url = `${location.origin}/api/mcp`;
  const tok = revealedToken || "<API_KEY>";
  if (tab === "claude") return `claude mcp add --transport http temp ${url} --header "Authorization: Bearer ${tok}"`;
  if (tab === "codex") return `export TEMP_API_KEY="${tok}" && codex mcp add temp --url ${url} --bearer-token-env-var TEMP_API_KEY`;
  return JSON.stringify({ mcpServers: { temp: { [tab === "antigravity" ? "serverUrl" : "url"]: url, headers: { Authorization: `Bearer ${tok}` } } } }, null, 2);
}

function renderConnectAi() {
  dom.agentSnippet.textContent = buildAgentSnippet(agentTab);
  setActiveGroup(dom.agentTabs, "agentTab", agentTab);
  dom.tokenList.innerHTML = "";
  dom.tokenList.classList.toggle("hidden", !activeTokens.length);
  const frag = document.createDocumentFragment();
  for (const t of activeTokens) {
    const rev = el("button", {
      type: "button",
      cls: "icon-btn dock-icon-btn",
      "aria-label": "Revoke",
      html: svgIcon(ICO_TRASH, 14),
      on: {
        click: async () => {
          rev.disabled = true;
          const jwt = await ctx.getAccessToken();
          if (!jwt) return;
          const res = await fetch(`/api/tokens/${encodeURIComponent(t.id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${jwt}` } });
          if (res.ok) {
            activeTokens = activeTokens.filter((x) => x.id !== t.id);
            if (revealedTokenId === t.id) { revealedToken = ""; revealedTokenId = ""; try { sessionStorage.removeItem(SESSION_KEY_STORE); } catch (_) {} }
            renderConnectAi();
          }
        },
      },
    });
    frag.appendChild(el("div", { cls: "token-row" }, el("code", { text: `${t.token_prefix}••••` }), rev));
  }
  dom.tokenList.appendChild(frag);
}

async function generateApiToken() {
  dom.btnGenToken.disabled = true;
  setFormError(dom.caiError, "");
  try {
    const jwt = await ctx.getAccessToken();
    if (!jwt) return setFormError(dom.caiError, "Sign in required.");
    const res = await fetch("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` }, body: JSON.stringify({ name: "Key" }) });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.token) {
      revealedToken = body.token; revealedTokenId = body.key?.id || "";
      try { sessionStorage.setItem(SESSION_KEY_STORE, JSON.stringify({ id: revealedTokenId, token: revealedToken })); } catch (_) {}
      activeTokens = [body.key, ...activeTokens];
      renderConnectAi();
    } else setFormError(dom.caiError, body.error || "Could not create key.");
  } catch {
    setFormError(dom.caiError, "Could not create key.");
  } finally { dom.btnGenToken.disabled = false; }
}

async function refreshConnectAiTokens() {
  setFormError(dom.caiError, "");
  renderConnectAi();
  ctx.openModal("connect-ai-modal", dom.btnCopySnippet);
  const jwt = await ctx.getAccessToken();
  if (!jwt) return;
  try {
    const res = await fetch("/api/tokens", { headers: { Authorization: `Bearer ${jwt}` } });
    if (!res.ok) return;
    const body = await res.json();
    activeTokens = Array.isArray(body.tokens) ? body.tokens : [];
    if (revealedTokenId && !activeTokens.some((t) => t.id === revealedTokenId)) {
      revealedToken = ""; revealedTokenId = "";
      try { sessionStorage.removeItem(SESSION_KEY_STORE); } catch (_) {}
    }
    if (!revealedToken && !activeTokens.length) return void generateApiToken();
    renderConnectAi();
  } catch (_) {}
}

function setPublishVisUI(vis) {
  selectedPublishVis = vis === "private" ? "private" : "published";
  setActiveGroup(dom.pubVisBtns, "pubVis", selectedPublishVis, "aria-checked");
}

function openPublishModal() {
  if (!activeProject) return;
  capturedThumb = activeProject.thumbnail || "";
  dom.pubThumbImg.src = capturedThumb || proceduralCoverUrl();
  setFormError(dom.pubError, "");
  const st = activeProject.status || "draft";
  const isLive = st === "published" || st === "private";
  setPublishVisUI(st === "private" ? "private" : "published");
  setPublishLbUI(activeProject.leaderboard_enabled !== false);
  dom.btnPublishSubmit.textContent = isLive ? "Save" : "Publish";
  dom.btnUnpublish.classList.toggle("hidden", !isLive);
  dom.pubLinkRow.classList.toggle("hidden", !isLive);
  const href = `/play/${encodeURIComponent(activeProject.slug)}`;
  dom.pubPlayLink.href = href; dom.pubPlayLink.textContent = href;
  ctx.openModal("publish-modal", dom.btnPublishSubmit);
}

async function submitPublish(targetStatus) {
  if (!activeProject || !ctx) return;
  dom.btnPublishSubmit.disabled = dom.btnUnpublish.disabled = true;
  setFormError(dom.pubError, "");
  try {
    const backend = await ctx.getBackend();
    if (!backend) throw new Error("Not connected.");
    const { data, error } = await backend.rpc("publish_project", { p_project_id: activeProject.id, p_status: targetStatus, p_thumbnail: capturedThumb || null });
    if (error) throw new Error(error.message || "Error");
    const row = Array.isArray(data) ? data[0] : data;
    activeProject.status = row?.status || targetStatus;
    if (capturedThumb) activeProject.thumbnail = capturedThumb;
    if (selectedPublishLb !== (activeProject.leaderboard_enabled !== false)) {
      await persistLeaderboardSetting(selectedPublishLb, true);
    }
    updatePublishButtonUI();
    if (activeProject.status !== "draft") {
      dom.pubLinkRow.classList.remove("hidden");
      dom.btnUnpublish.classList.remove("hidden");
      dom.btnPublishSubmit.textContent = "Save";
      showToast(activeProject.status === "private" ? "Private" : "Public", "ok");
    } else {
      ctx.closeModal("publish-modal");
      showToast("Draft", "ok");
    }
  } catch (err) {
    setFormError(dom.pubError, err?.message || "Error");
  } finally { dom.btnPublishSubmit.disabled = dom.btnUnpublish.disabled = false; }
}

// ---------- Hub, Modals & Lifecycle ----------
function renderHub() {
  dom.studioProjects.innerHTML = "";
  if (!projects.length) return;
  const frag = document.createDocumentFragment();
  for (const p of projects) {
    frag.appendChild(
      el(
        "div",
        { cls: "project-card" },
        el(
          "a",
          { cls: "project-card-open", href: `/studio/${encodeURIComponent(p.slug)}` },
          el(
            "div",
            { cls: "project-card-cover" },
            el("img", { src: p.thumbnail || proceduralCoverUrl(), alt: "", loading: "lazy", decoding: "async" }),
            el("span", { cls: "game-dim-pill", text: (p.dimension || "2d").toUpperCase() })
          ),
          el(
            "div",
            { cls: "project-card-body" },
            el("span", { cls: "project-card-name", text: p.name }),
            el("span", { cls: "project-card-time", text: formatRelativeTime(p.updated_at) })
          )
        ),
        el("button", {
          type: "button",
          cls: "icon-btn project-card-del",
          "aria-label": "Delete",
          html: svgIcon(ICO_TRASH, 14),
          on: { click: () => openDeleteModal("project", p) },
        })
      )
    );
  }
  dom.studioProjects.appendChild(frag);
}

function openDeleteModal(kind, item) {
  pendingDelete = { kind, item };
  dom.deleteMsg.textContent = item.name;
  setFormError(dom.deleteError, "");
  dom.btnConfirmDelete.disabled = false;
  ctx.openModal("delete-modal", dom.btnCancelDelete);
}

async function confirmPendingDelete() {
  if (!pendingDelete || !ctx) return;
  const { kind, item } = pendingDelete;
  dom.btnConfirmDelete.disabled = true;
  try {
    const backend = await ctx.getBackend();
    const table = kind === "scene" ? "project_scenes" : kind === "asset" ? "project_assets" : "projects";
    const { error } = await backend.from(table).delete().eq("id", item.id);
    if (error) throw new Error(error.message || "Error");
    if (kind === "project") {
      projects = projects.filter((p) => p.id !== item.id);
      if (activeProject?.id === item.id) leaveStudio();
      renderHub();
    } else if (kind === "scene") {
      scenes = scenes.filter((s) => s.id !== item.id);
      sceneDrafts.delete(item.id);
      if (item.is_entry && scenes[0]) { await backend.rpc("set_entry_scene", { p_scene_id: scenes[0].id }).catch(() => {}); scenes[0].is_entry = true; }
      updateCounts(); selectScene(scenes[0]?.id || null, false); pushLivePreview(true);
    } else {
      assets = assets.filter((a) => a.id !== item.id);
      assetDrafts.delete(item.id);
      updateCounts(); selectAsset(assets[0]?.id || null); pushLivePreview(true);
    }
    ctx.closeModal("delete-modal");
  } catch (err) {
    setFormError(dom.deleteError, err?.message || "Error");
    dom.btnConfirmDelete.disabled = false;
  }
}

async function openProject(project, { pushUrl = true } = {}) {
  const seq = ++openSeq;
  stopLiveSync(); setFullscreen(false); unmountStage(); clearConsole();

  activeProject = project;
  lastSyncFp = ""; lastRemoteChangeAt = Date.now();
  scenes = []; assets = []; sceneDrafts.clear(); assetDrafts.clear();
  selectedSceneId = null; selectedAssetId = null; hasRemoteConflict = false;
  dom.btnRemoteBanner.classList.add("hidden");

  // Warm runtime, Unity viewport & Three.js preconnect in parallel with DB load!
  loadRuntimeJs().catch(() => {});
  loadViewportJs().catch(() => {});
  if (project.dimension === "3d") preconnectThree();

  dom.projectName.value = project.name;
  syncNameWidth();
  dom.projectDim.textContent = (project.dimension || "2d").toUpperCase();
  setPlayingUI(false, false);
  updatePublishButtonUI();
  updateLeaderboardToggleUI();
  showStatus(""); setDockTab("scenes"); selectScene(null); selectAsset(null); updateCounts();

  if (pushUrl && project.slug) ctx.syncUrl(`/studio/${encodeURIComponent(project.slug)}`);
  document.title = project.name;
  ctx.showStudioView();

  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || seq !== openSeq || activeProject?.id !== project.id) return;

  const { sErr, scenes: loadedScenes, assets: loadedAssets } = await fetchWorkspaceRows(backend, project.id);
  if (seq !== openSeq || activeProject?.id !== project.id) return;

  let nextScenes = loadedScenes;
  if (!sErr && !nextScenes.length) {
    const { data: created } = await backend
      .from("project_scenes")
      .upsert({ project_id: project.id, name: "Main", is_entry: true, sort_order: 0, code: "" }, { onConflict: "project_id,name" })
      .select("id, project_id, name, sort_order, is_entry, code, updated_at")
      .single();
    if (seq !== openSeq || activeProject?.id !== project.id) return;
    if (created) nextScenes = [{ ...created, code: "" }];
  }

  applyWorkspaceData(nextScenes, loadedAssets, true);
  syncPollTimer = setTimeout(checkLiveSync, 800);
}

export function setStudioSubView(view) {
  if (!initialized) return;
  dom.viewHub.classList.toggle("hidden", view !== "studio-hub");
  dom.viewStudio.classList.toggle("hidden", view !== "studio");
}

export function leaveStudio() {
  if (!initialized) return;
  openSeq++; stopLiveSync(); setFullscreen(false); unmountStage();
  activeProject = null; lastSyncFp = ""; scenes = []; assets = [];
  sceneDrafts.clear(); assetDrafts.clear(); selectedSceneId = null; selectedAssetId = null;
  hasRemoteConflict = false;
  dom.btnRemoteBanner.classList.add("hidden");
}

export function clearStudioCache() {
  leaveStudio();
  loadedForUser = null; projects = []; revealedToken = ""; revealedTokenId = ""; activeTokens = [];
  try { sessionStorage.removeItem(SESSION_KEY_STORE); } catch (_) {}
}

export function handleStudioEscape() {
  if (!isFullscreen) return false;
  setFullscreen(false);
  return true;
}

export async function openProjectBySlug(slug) {
  const user = ctx?.getUser?.();
  if (!user || !slug) return false;
  loadRuntimeJs().catch(() => {});
  loadViewportJs().catch(() => {});
  if (loadedForUser !== user.id) { loadedForUser = user.id; projects = []; activeProject = null; }
  const clean = String(slug).trim().toLowerCase();
  let found = (activeProject?.slug === clean ? activeProject : null) || projects.find((p) => p.slug === clean) || null;
  if (!found) {
    const backend = await ctx.getBackend().catch(() => null);
    if (!backend) return false;
    const { data, error } = await backend.from("projects").select("id, slug, name, dimension, status, thumbnail, leaderboard_enabled, created_at, updated_at").eq("owner_id", user.id).eq("slug", clean).maybeSingle();
    if (error || !data) return false;
    found = data;
    if (!projects.some((p) => p.id === found.id)) projects = [found, ...projects];
  }
  await openProject(found, { pushUrl: false });
  return true;
}

export async function loadHub() {
  if (!ctx) return;
  const seq = ++hubSeq;
  leaveStudio();
  const user = ctx.getUser();
  const backend = await ctx.getBackend().catch(() => null);
  if (!user || !backend) { loadedForUser = null; projects = []; return renderHub(); }
  if (loadedForUser !== user.id) { loadedForUser = user.id; projects = []; }
  const { data, error } = await backend.from("projects").select("id, slug, name, dimension, status, thumbnail, leaderboard_enabled, created_at, updated_at").eq("owner_id", user.id).order("updated_at", { ascending: false }).limit(100);
  if (seq === hubSeq && !error && Array.isArray(data)) projects = data;
  if (seq === hubSeq) renderHub();
}

function wireCodeEditor(textarea, kind) {
  textarea.addEventListener("input", () => {
    const list = kind === "scene" ? scenes : assets;
    const id = kind === "scene" ? selectedSceneId : selectedAssetId;
    const item = list.find((x) => x.id === id);
    if (!item) return;
    const val = textarea.value;
    const drafts = kind === "scene" ? sceneDrafts : assetDrafts;
    const base = kind === "scene" ? item.code || "" : item.content || "";
    val === base ? drafts.delete(item.id) : drafts.set(item.id, val);
    if (kind === "asset") { scheduleSpritePreview(item.kind, val); updateAssetDirtyUI(); }
    else updateSceneDirtyUI();
    scheduleLivePreview();
    scheduleAutoSave(kind);
  });
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return textarea.blur();
    if (e.key === "Tab") {
      e.preventDefault();
      if (!document.execCommand("insertText", false, "  ")) {
        const s = textarea.selectionStart;
        textarea.value = textarea.value.slice(0, s) + "  " + textarea.value.slice(textarea.selectionEnd);
        textarea.selectionStart = textarea.selectionEnd = s + 2;
        textarea.dispatchEvent(new Event("input"));
      }
    }
  });
}

function wireHorizontalSplit(handle) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (dockCollapsed) setDockCollapsed(false);
    handle.classList.add("dragging"); dom.previewPane.classList.add("is-dragging");
    const rect = dom.workspacePane.getBoundingClientRect();
    let pendingEv = null, rafId = 0;
    const onMove = (ev) => {
      pendingEv = ev;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!pendingEv) return;
        const maxH = Math.max(100, Math.min(rect.height * 0.72, rect.height - 140));
        dom.bottomPane.style.height = `${Math.round(Math.max(100, Math.min(maxH, rect.bottom - pendingEv.clientY)))}px`;
      });
    };
    const stop = () => {
      if (rafId) cancelAnimationFrame(rafId);
      handle.classList.remove("dragging"); dom.previewPane.classList.remove("is-dragging");
      for (const ev of ["pointermove", "pointerup", "pointercancel", "blur"]) window.removeEventListener(ev, ev === "pointermove" ? onMove : stop);
    };
    window.addEventListener("pointermove", onMove);
    for (const ev of ["pointerup", "pointercancel", "blur"]) window.addEventListener(ev, stop);
  });
}

export function initStudio(bridge) {
  ctx = bridge;
  if (initialized) return;
  initialized = true;

  bridge.mountEl.innerHTML = STUDIO_VIEWS_HTML;
  const wrap = document.createElement("div");
  wrap.innerHTML = STUDIO_MODALS_HTML;
  while (wrap.firstElementChild) document.body.appendChild(wrap.firstElementChild);

  dom = {
    viewHub: $("view-studio-hub"), viewStudio: $("view-studio"), studioProjects: $("studio-projects"),
    projectForm: $("project-form"), projectNameInput: $("project-name-input"), projectError: $("project-error"), projectSubmit: $("project-submit"),
    dimCards: document.querySelectorAll(".dim-card"),
    deleteMsg: $("delete-modal-msg"), deleteError: $("delete-error"), btnCancelDelete: $("btn-cancel-delete"), btnConfirmDelete: $("btn-confirm-delete"),
    itemTitle: $("item-modal-title"), itemForm: $("item-form"), itemNameInput: $("item-name-input"), itemKindWrap: $("item-kind-wrap"),
    itemKindSelect: $("item-kind-select"), itemError: $("item-error"), itemSubmit: $("item-submit"),
    btnGenToken: $("btn-gen-token"), caiError: $("cai-error"), tokenList: $("token-list"),
    agentTabs: document.querySelectorAll("[data-agent-tab]"), agentSnippet: $("agent-snippet"), btnCopySnippet: $("btn-copy-snippet"),
    pubThumbImg: $("pub-thumb-img"), pubVisBtns: document.querySelectorAll("[data-pub-vis]"), pubLbBtns: document.querySelectorAll("[data-pub-lb]"), pubLinkRow: $("pub-link-row"),
    pubPlayLink: $("pub-play-link"), pubError: $("pub-error"), btnUnpublish: $("btn-unpublish"), btnPublishSubmit: $("btn-publish-submit"),
    nameSizer: $("editor-name-sizer"), projectName: $("editor-project-name"), projectDim: $("editor-project-dim"), saveStatus: $("editor-save-status"),
    stageViewBtns: document.querySelectorAll("[data-stage-view]"), vpHud: $("vp-hud"),
    btnPlayStop: $("btn-play-stop"), iconPlay: $("icon-play"), iconStop: $("icon-stop"),
    btnMute: $("btn-mute"), muteWaves: $("studio-mute-waves"), vpBtns: document.querySelectorAll("[data-vp]"),
    btnToggleLb: $("btn-toggle-leaderboard"), btnOpenPublish: $("btn-open-publish"), btnFullscreen: $("btn-fullscreen"), fsFloatBar: $("fs-float-bar"),
    workspacePane: $("workspace-pane"), previewPane: $("preview-pane"), stageBox: $("stage-box"), bottomPane: $("bottom-pane"),
    dockTabs: document.querySelectorAll(".dock-tab"), scenesCount: $("scenes-count"), assetsCount: $("assets-count"),
    dpanelScenes: $("dpanel-scenes"), dpanelAssets: $("dpanel-assets"), dpanelConsole: $("dpanel-console"),
    btnRemoteBanner: $("btn-remote-banner"), btnDockAdd: $("btn-dock-add"), btnConsoleCopy: $("btn-console-copy"),
    btnConsoleClear: $("btn-console-clear"), btnDockCollapse: $("btn-dock-collapse"), consoleErrBadge: $("console-err-badge"), consoleFeed: $("console-feed"),
    sceneList: $("scene-list"), sceneEditorHead: $("scene-editor-head"), sceneEditorTitle: $("scene-editor-title"),
    sceneDirtyDot: $("scene-dirty-dot"), btnSceneEntry: $("btn-scene-entry"), btnSceneSave: $("btn-scene-save"), btnSceneDel: $("btn-scene-del"), sceneCode: $("scene-code"),
    assetList: $("asset-list"), assetEditorHead: $("asset-editor-head"), assetEditorTitle: $("asset-editor-title"),
    assetDirtyDot: $("asset-dirty-dot"), assetEditorKind: $("asset-editor-kind"), soundPresetsBar: $("sound-presets-bar"),
    btnAssetPlay: $("btn-asset-play"), btnAssetSave: $("btn-asset-save"), btnAssetDel: $("btn-asset-del"),
    assetPreviewWrap: $("asset-preview-wrap"), assetPreviewImg: $("asset-preview-img"), assetCode: $("asset-code"),
  };

  for (const [label, json] of Object.entries(SOUND_PRESETS)) {
    dom.soundPresetsBar.appendChild(
      el("button", { type: "button", cls: "dock-btn", text: label, on: { click: () => { dom.assetCode.value = json; dom.assetCode.dispatchEvent(new Event("input")); playSynthPreview(json); } } })
    );
  }

  for (const id of ["project-modal", "item-modal", "connect-ai-modal", "publish-modal"]) ctx.registerModal(id);
  ctx.registerModal("delete-modal", { onClose: () => (pendingDelete = null) });

  $("btn-new-project").addEventListener("click", () => {
    dom.projectNameInput.value = "";
    selectedDim = "2d";
    setActiveGroup(dom.dimCards, "dim", "2d", "aria-checked");
    setFormError(dom.projectError, "");
    ctx.openModal("project-modal", dom.projectNameInput);
  });
  $("btn-hub-connect-ai").addEventListener("click", refreshConnectAiTokens);
  $("btn-studio-connect-ai").addEventListener("click", refreshConnectAiTokens);
  dom.btnToggleLb.addEventListener("click", () => {
    dom.btnToggleLb.blur();
    if (activeProject) persistLeaderboardSetting(activeProject.leaderboard_enabled === false);
  });
  dom.btnOpenPublish.addEventListener("click", openPublishModal);

  dom.stageViewBtns.forEach((b) => b.addEventListener("click", () => { b.blur(); setStageView(b.dataset.stageView, true); }));
  $("btn-reset-view").addEventListener("click", (e) => { e.currentTarget.blur(); postFrame({ type: "resetView" }); gameFrame?.focus(); });
  dom.btnPlayStop.addEventListener("click", () => { dom.btnPlayStop.blur(); setPlayingUI(!isPlaying, true); });
  $("btn-restart").addEventListener("click", (e) => { e.currentTarget.blur(); restartLiveStage(); });
  dom.btnMute.addEventListener("click", () => { dom.btnMute.blur(); setMutedUI(!isMuted); });
  dom.vpBtns.forEach((b) => b.addEventListener("click", () => setViewportAspect(b.dataset.vp)));
  dom.btnFullscreen.addEventListener("click", () => { dom.btnFullscreen.blur(); setFullscreen(!isFullscreen); });
  $("fs-restart").addEventListener("click", (e) => { e.currentTarget.blur(); restartLiveStage(); });
  $("fs-exit").addEventListener("click", () => setFullscreen(false));

  dom.dimCards.forEach((c) => c.addEventListener("click", () => { selectedDim = c.dataset.dim === "3d" ? "3d" : "2d"; setActiveGroup(dom.dimCards, "dim", selectedDim, "aria-checked"); }));
  dom.dockTabs.forEach((t) => t.addEventListener("click", () => setDockTab(t.dataset.dtab)));
  dom.btnDockCollapse.addEventListener("click", () => setDockCollapsed(!dockCollapsed));
  dom.btnDockAdd.addEventListener("click", () => {
    itemModalMode = dockTab === "assets" ? "asset" : "scene";
    dom.itemTitle.textContent = itemModalMode === "asset" ? "New asset" : "New scene";
    dom.itemNameInput.value = "";
    dom.itemKindWrap.classList.toggle("hidden", itemModalMode !== "asset");
    setFormError(dom.itemError, "");
    ctx.openModal("item-modal", dom.itemNameInput);
  });

  dom.btnConsoleClear.addEventListener("click", clearConsole);
  dom.btnConsoleCopy.addEventListener("click", async () => {
    if (!consoleLogs.length) return;
    await navigator.clipboard.writeText(consoleLogs.map((e) => e.text).join("\n")).catch(() => {});
    showToast("Copied", "ok");
  });
  dom.btnRemoteBanner.addEventListener("click", () => {
    if (!hasRemoteConflict || !latestRemoteScenes) return;
    sceneDrafts.clear(); assetDrafts.clear();
    applyWorkspaceData(latestRemoteScenes, latestRemoteAssets || [], true);
  });

  dom.btnSceneSave.addEventListener("click", () => { clearTimeout(autoSaveTimer); saveActiveScene(false); });
  dom.btnSceneEntry.addEventListener("click", async () => {
    const s = scenes.find((x) => x.id === selectedSceneId);
    const backend = s && activeProject ? await ctx.getBackend().catch(() => null) : null;
    if (!backend) return;
    const { error } = await backend.rpc("set_entry_scene", { p_scene_id: s.id });
    if (error) return showStatus("Error", true);
    scenes.forEach((x) => (x.is_entry = x.id === s.id));
    selectScene(s.id, false);
    pushLivePreview(true);
  });
  dom.btnSceneDel.addEventListener("click", () => {
    const s = scenes.length > 1 && scenes.find((x) => x.id === selectedSceneId);
    if (s) openDeleteModal("scene", s);
  });

  dom.btnAssetSave.addEventListener("click", () => { clearTimeout(autoSaveTimer); saveActiveAsset(false); });
  dom.btnAssetPlay.addEventListener("click", () => playSynthPreview(dom.assetCode.value));
  dom.btnAssetDel.addEventListener("click", () => {
    const a = assets.find((x) => x.id === selectedAssetId);
    if (a) openDeleteModal("asset", a);
  });

  wireCodeEditor(dom.sceneCode, "scene");
  wireCodeEditor(dom.assetCode, "asset");
  wireHorizontalSplit($("split-h"));

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || !activeProject || dom.viewStudio.classList.contains("hidden") || !(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (k === "s") { e.preventDefault(); dockTab === "assets" ? saveActiveAsset() : dockTab === "scenes" && saveActiveScene(); }
    else if (k === "enter") { e.preventDefault(); setPlayingUI(!isPlaying, true); }
    else if (k === "j") { e.preventDefault(); setDockCollapsed(!dockCollapsed); }
  });

  window.addEventListener("focus", () => { if (activeProject && !dom.viewStudio.classList.contains("hidden")) checkLiveSync(); });
  document.addEventListener("visibilitychange", () => {
    if (!activeProject || dom.viewStudio.classList.contains("hidden")) return;
    document.hidden ? stopLiveSync() : checkLiveSync();
  });

  dom.btnGenToken.addEventListener("click", generateApiToken);
  dom.agentTabs.forEach((b) => b.addEventListener("click", () => { agentTab = b.dataset.agentTab; renderConnectAi(); }));
  dom.btnCopySnippet.addEventListener("click", async () => { await navigator.clipboard.writeText(dom.agentSnippet.textContent || "").catch(() => {}); showToast("Copied", "ok"); });

  $("btn-capture-thumb").addEventListener("click", () => { if (gameFrame && gameFrameReady) postFrame({ type: "capture" }); });
  dom.pubVisBtns.forEach((b) => b.addEventListener("click", () => setPublishVisUI(b.dataset.pubVis)));
  dom.pubLbBtns.forEach((b) => b.addEventListener("click", () => setPublishLbUI(b.dataset.pubLb !== "off")));
  dom.btnPublishSubmit.addEventListener("click", () => submitPublish(selectedPublishVis));
  dom.btnUnpublish.addEventListener("click", () => submitPublish("draft"));
  $("btn-copy-play-link").addEventListener("click", async () => {
    if (!activeProject?.slug) return;
    await navigator.clipboard.writeText(`${location.origin}/play/${encodeURIComponent(activeProject.slug)}`).catch(() => {});
    showToast("Copied", "ok");
  });
  dom.btnConfirmDelete.addEventListener("click", confirmPendingDelete);

  window.addEventListener("message", (e) => {
    if (!gameFrame || e.source !== gameFrame.contentWindow || !e.data?.__studio) return;
    if (e.data.type === "ready") {
      gameFrameReady = true;
      if (pendingFramePayload && gameFrame.contentWindow) { gameFrame.contentWindow.postMessage(pendingFramePayload, "*"); pendingFramePayload = null; }
    } else if (e.data.type === "escape" && isFullscreen) setFullscreen(false);
    else if (e.data.type === "console") pushConsole(e.data.level || "log", e.data.text || "");
    else if (e.data.type === "save" && activeProject?.slug) persistGameSave(activeProject.slug, e.data.key, e.data.value, "studio");
    else if (e.data.type === "captured" && e.data.dataUrl) { capturedThumb = e.data.dataUrl; dom.pubThumbImg.src = capturedThumb; }
  });

  dom.projectForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = dom.projectNameInput.value.trim();
    if (!name) return dom.projectNameInput.focus();
    dom.projectSubmit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      const { data, error } = await backend.from("projects").insert({ name, dimension: selectedDim }).select("id, slug, name, dimension, status, thumbnail, leaderboard_enabled, created_at, updated_at").single();
      if (error || !data) throw new Error(error?.message || "Error");
      projects = [data, ...projects];
      ctx.closeModal("project-modal");
      openProject(data, { pushUrl: true });
    } catch (err) { setFormError(dom.projectError, err?.message || "Error"); }
    finally { dom.projectSubmit.disabled = false; }
  });

  dom.itemForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeProject) return;
    const name = dom.itemNameInput.value.trim();
    if (!name) return dom.itemNameInput.focus();
    dom.itemSubmit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      if (itemModalMode === "scene") {
        const { data, error } = await backend.from("project_scenes").insert({ project_id: activeProject.id, name, is_entry: !scenes.length, sort_order: scenes.length, code: "" }).select("id, project_id, name, sort_order, is_entry, code, updated_at").single();
        if (error || !data) throw new Error(error?.message || "Error");
        scenes.push({ ...data, code: "" });
        updateCounts(); ctx.closeModal("item-modal"); selectScene(data.id, false);
      } else {
        const kind = dom.itemKindSelect.value || "sprite";
        const starter = ASSET_STARTERS[kind] || "";
        const { data, error } = await backend.from("project_assets").insert({ project_id: activeProject.id, name, kind, content: encodeStored(kind, starter) }).select("id, project_id, name, kind, content, updated_at").single();
        if (error || !data) throw new Error(error?.message || "Error");
        assets.push({ ...data, content: starter });
        updateCounts(); ctx.closeModal("item-modal"); selectAsset(data.id);
      }
      pushLivePreview(true);
    } catch (err) { setFormError(dom.itemError, err?.message || "Error"); }
    finally { dom.itemSubmit.disabled = false; }
  });

  dom.projectName.addEventListener("input", syncNameWidth);
  dom.projectName.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); dom.projectName.blur(); }
    else if (e.key === "Escape" && activeProject) { dom.projectName.value = activeProject.name; syncNameWidth(); dom.projectName.blur(); }
  });
  dom.projectName.addEventListener("blur", async () => {
    const target = activeProject;
    if (!target) return;
    const nextName = dom.projectName.value.trim();
    if (!nextName || nextName === target.name) { dom.projectName.value = target.name; return syncNameWidth(); }
    const backend = await ctx.getBackend().catch(() => null);
    if (!backend) return;
    const now = new Date().toISOString();
    const { error } = await backend.from("projects").update({ name: nextName, updated_at: now }).eq("id", target.id);
    if (error) { dom.projectName.value = target.name; return syncNameWidth(); }
    target.name = nextName; target.updated_at = now;
    projects = [target, ...projects.filter((p) => p.id !== target.id)];
    if (activeProject === target) { document.title = nextName; syncNameWidth(); showStatus("Saved"); }
  });
}
