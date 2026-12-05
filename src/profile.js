/* src/profile.js
 * Lazy-loaded Profile view: Public/Private/Drafts tabs, 14-day Creator Analytics,
 * Follows modal, and Edit Profile (avatar color + username).
 */
import {
  applyAvatarStyle,
  AVATAR_COLORS,
  el,
  formatCount,
  ICO_HEART_FILL,
  ICO_PLAY,
  proceduralCoverUrl,
  renderGameCard,
  resolveAvatarColor,
  setActiveGroup,
  svgIcon,
} from "./ui.js";
import {
  formatRelativeTime,
  formatScore,
  ICO_COMMENT,
  ICO_HEART,
  ICO_REMIX,
  ICO_TROPHY,
  setFormError,
  showToast,
} from "./ui-lazy.js";

const ICO_CLOCK = '<circle cx="8" cy="8" r="5.8" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.8V8L10.3 9.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>';
const ICO_GAMEPAD = '<rect x="1.8" y="4.2" width="12.4" height="7.6" rx="3.4" stroke="currentColor" stroke-width="1.4"/><path d="M5.2 6.6V9.4M3.8 8H6.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><circle cx="10.4" cy="7.3" r=".7" fill="currentColor"/><circle cx="11.9" cy="8.7" r=".7" fill="currentColor"/>';

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds || 0)));
  if (s < 60) return s > 0 ? `${s}s` : "0m";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

const PROFILE_TTL_MS = 30_000;

const PROFILE_HTML = `
  <div class="profile-container">
    <div class="profile-header">
      <div class="profile-identity">
        <div id="profile-avatar" class="avatar avatar-lg"></div>
        <div class="profile-meta">
          <h1 id="profile-handle"></h1>
          <div class="profile-stats">
            <button type="button" class="stat-link" data-open-follows="followers"><strong id="stat-followers">0</strong> <span>Followers</span></button>
            <button type="button" class="stat-link" data-open-follows="following"><strong id="stat-following">0</strong> <span>Following</span></button>
            <span class="stat-static"><strong id="stat-games">0</strong> <span>Games</span></span>
          </div>
        </div>
      </div>
      <div class="profile-actions">
        <button id="btn-profile-follow" type="button" class="h-btn h-btn-solid hidden">Follow</button>
        <button id="btn-profile-edit" type="button" class="h-btn h-btn-ghost hidden">Edit profile</button>
      </div>
    </div>
    <div id="profile-tabs" class="profile-tabs hidden" role="tablist" aria-label="Profile">
      <button type="button" class="profile-tab active" data-ptab="public" role="tab" aria-selected="true">Public</button>
      <button type="button" class="profile-tab" data-ptab="private" data-own-only="1" role="tab" aria-selected="false">Private</button>
      <button type="button" class="profile-tab" data-ptab="drafts" data-own-only="1" role="tab" aria-selected="false">Drafts</button>
      <button type="button" class="profile-tab" data-ptab="history" role="tab" aria-selected="false">History</button>
      <button type="button" class="profile-tab" data-ptab="analytics" data-own-only="1" role="tab" aria-selected="false">Analytics</button>
    </div>
    <div id="profile-games-grid" class="game-grid"></div>
    <div id="profile-history" class="history-wrap hidden">
      <div id="history-vis-bar" class="history-bar hidden">
        <div class="segmented" role="radiogroup" aria-label="History visibility">
          <button type="button" class="seg-btn" data-hist-vis="public" role="radio" aria-checked="false">Public</button>
          <button type="button" class="seg-btn active" data-hist-vis="private" role="radio" aria-checked="true">Private</button>
        </div>
      </div>
      <div id="profile-history-list" class="an-games-list"></div>
    </div>
    <div id="profile-analytics" class="analytics-wrap hidden"></div>
  </div>
`;

const PROFILE_MODALS_HTML = `
  <div id="follows-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-label="Follows">
    <div class="modal-card follows-card">
      <div class="modal-head follows-modal-head">
        <div class="segmented" role="tablist" aria-label="Follows">
          <button type="button" class="seg-btn active" data-follow-tab="followers" role="tab" aria-selected="true" aria-controls="follow-list">Followers</button>
          <button type="button" class="seg-btn" data-follow-tab="following" role="tab" aria-selected="false" aria-controls="follow-list">Following</button>
        </div>
        <button type="button" class="icon-btn icon-close" data-close-modal="follows-modal" aria-label="Close">×</button>
      </div>
      <div id="follow-list" class="row-list follows-scroll" role="tabpanel"></div>
    </div>
  </div>

  <div id="edit-profile-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="edit-profile-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="edit-profile-title">Edit profile</h2>
        <button type="button" class="icon-btn icon-close" data-close-modal="edit-profile-modal" aria-label="Close">×</button>
      </div>
      <form id="edit-profile-form" class="modal-form" novalidate>
        <div class="edit-avatar-row">
          <div id="edit-avatar-preview" class="avatar avatar-lg"></div>
          <div id="edit-color-grid" class="color-grid" role="radiogroup" aria-label="Color"></div>
        </div>
        <div class="field">
          <label for="edit-handle-input">Username</label>
          <div class="input-status-wrap">
            <input id="edit-handle-input" type="text" maxlength="24" autocomplete="username" spellcheck="false" />
            <span id="edit-handle-status" class="handle-status" aria-hidden="true"></span>
          </div>
        </div>
        <p id="edit-profile-error" class="form-error hidden" role="alert"></p>
        <button id="edit-profile-submit" type="submit" class="h-btn h-btn-solid btn-full">Save</button>
      </form>
    </div>
  </div>
`;

let ctx = null;
let initialized = false;
let dom = {};
let viewedProfile = null;
let profileProjects = [];
let activeTab = "public";
let followMode = "followers";
let editColor = "";
let editChecker = null;
let authMod = null;
let openSeq = 0;
let analyticsSeq = 0;
let historySeq = 0;
let followSeq = 0;
const cache = new Map();

const $ = (id) => document.getElementById(id);
const norm = (s) => (s || "").trim().toLowerCase();

export function invalidateProfileCache(...handles) {
  for (const h of handles) {
    if (!h) continue;
    const k = norm(h);
    cache.delete(k);
    publicGamesCache.delete(k);
  }
}

export function clearProfileCache() {
  cache.clear();
  publicGamesCache.clear();
}

async function fetchSummary(backend, handle, force = false) {
  const key = norm(handle);
  if (!key) return null;
  if (!force) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.ts < PROFILE_TTL_MS) return hit.data;
  }
  const { data, error } = await backend.rpc("get_channel_summary", { p_handle: key });
  const row = !error ? (Array.isArray(data) ? data[0] : data) : null;
  if (!row?.id) return null;
  const summary = {
    id: row.id,
    handle: row.handle,
    avatar_color: row.avatar_color || "",
    history_public: Boolean(row.history_public),
    games_count: Number(row.games_count || 0),
    followers_count: Number(row.followers_count || 0),
    following_count: Number(row.following_count || 0),
    is_following: Boolean(row.is_following),
  };
  cache.set(key, { data: summary, ts: Date.now() });
  return summary;
}

const isOwnProfile = () => Boolean(ctx?.getUser?.() && viewedProfile && ctx.getUser().id === viewedProfile.id);

function renderHeader(s) {
  applyAvatarStyle(dom.avatar, s.handle, s.avatar_color || "");
  dom.handle.textContent = s.handle;
  dom.statGames.textContent = String(s.games_count || 0);
  dom.statFollowers.textContent = String(s.followers_count);
  dom.statFollowing.textContent = String(s.following_count);
  const own = isOwnProfile();
  const showTabs = own || Boolean(s.history_public);
  dom.btnEdit.classList.toggle("hidden", !own);
  dom.btnFollow.classList.toggle("hidden", own);
  dom.tabsWrap.classList.toggle("hidden", !showTabs);
  dom.tabs.forEach((b) => {
    const t = b.dataset.ptab;
    if (b.dataset.ownOnly) b.classList.toggle("hidden", !own);
    else if (t === "history") b.classList.toggle("hidden", !own && !s.history_public);
  });
  setActiveGroup(dom.histVisBtns, "histVis", s.history_public ? "public" : "private", "aria-checked");
  if (!own) {
    dom.btnFollow.textContent = s.is_following ? "Following" : "Follow";
    dom.btnFollow.className = `h-btn ${s.is_following ? "h-btn-ghost is-following" : "h-btn-solid"}`;
  }
}

function renderHistoryList(rows) {
  dom.historyList.innerHTML = "";
  if (!rows.length) return;
  const frag = document.createDocumentFragment();
  for (const h of rows) {
    const hasScore = h.best_score !== null && h.best_score !== undefined && Number.isFinite(Number(h.best_score));
    const playSecs = Number(h.total_play_seconds || 0);
    frag.appendChild(
      el(
        "a",
        { cls: "an-game-row", href: `/play/${encodeURIComponent(h.slug)}` },
        el("img", { cls: "an-game-thumb", src: h.thumbnail || proceduralCoverUrl(), alt: "", loading: "lazy", decoding: "async" }),
        el(
          "div",
          { cls: "hist-info" },
          el(
            "div",
            { cls: "hist-title-row" },
            el("span", { cls: "an-game-name", text: h.name }),
            el("span", { cls: "an-game-status", text: (h.dimension || "2d").toUpperCase() })
          ),
          h.creator_handle && el("span", { cls: "hist-creator", text: h.creator_handle })
        ),
        el(
          "div",
          { cls: "an-game-stats" },
          hasScore && el("span", { cls: "hist-best", title: "Best score", html: `${svgIcon(ICO_TROPHY, 11)}${formatScore(h.best_score)}` }),
          playSecs > 0 && el("span", { title: "Time played", html: `${svgIcon(ICO_CLOCK, 11)}${formatDuration(playSecs)}` }),
          h.last_played_at && el("span", { cls: "hist-when", text: formatRelativeTime(h.last_played_at) })
        )
      )
    );
  }
  dom.historyList.appendChild(frag);
}

async function loadHistory() {
  if (!viewedProfile?.id) return;
  const seq = ++historySeq;
  const own = isOwnProfile();
  dom.histVisBar.classList.toggle("hidden", !own);
  setActiveGroup(dom.histVisBtns, "histVis", viewedProfile.history_public ? "public" : "private", "aria-checked");
  dom.historyList.innerHTML = "";
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || seq !== historySeq || !viewedProfile) return;
  const { data, error } = await backend.rpc("get_user_play_history", { p_profile_id: viewedProfile.id, p_limit: 50 });
  if (seq === historySeq && !error && Array.isArray(data)) renderHistoryList(data);
}

function renderAnalytics(data) {
  dom.analytics.innerHTML = "";
  const totals = data?.totals || {};
  const player = data?.player || {};
  const daily = Array.isArray(data?.daily) ? data.daily : [];
  const games = Array.isArray(data?.games) ? data.games : [];

  dom.analytics.appendChild(
    el(
      "div",
      { cls: "an-kpis" },
      ...[
        ["Games played", formatCount(player.games_played || 0), ICO_GAMEPAD],
        ["Time played", formatDuration(player.total_play_seconds || 0), ICO_CLOCK],
        ["Plays", formatCount(totals.plays || 0), ICO_PLAY],
        ["Likes", formatCount(totals.likes || 0), ICO_HEART],
        ["Comments", formatCount(totals.comments || 0), ICO_COMMENT],
        ["Remixes", formatCount(totals.remixes || 0), ICO_REMIX],
      ].map(([label, val, ic]) =>
        el(
          "div",
          { cls: "an-kpi" },
          el("div", { cls: "an-kpi-top", html: `${svgIcon(ic, 14)}<span>${label}</span>` }),
          el("strong", { cls: "an-kpi-val", text: val })
        )
      )
    )
  );

  if (daily.length) {
    const maxP = Math.max(1, ...daily.map((d) => Number(d.plays || 0)));
    dom.analytics.appendChild(
      el(
        "div",
        { cls: "an-chart-card" },
        el("div", { cls: "an-chart-head", html: `<span>14d</span><span>${daily[0].day.slice(5)} – ${daily[daily.length - 1].day.slice(5)}</span>` }),
        el(
          "div",
          { cls: "an-bars" },
          ...daily.map((d) => {
            const p = Number(d.plays || 0);
            const bar = el("div", { cls: `an-bar${p > 0 ? " is-active" : ""}` });
            bar.style.height = `${p > 0 ? Math.max(8, Math.round((p / maxP) * 100)) : 4}%`;
            return el("div", { cls: "an-bar-col", title: `${d.day}: ${p}` }, bar);
          })
        )
      )
    );
  }

  if (games.length) {
    dom.analytics.appendChild(
      el(
        "div",
        { cls: "an-games-list" },
        ...games.map((g) =>
          el(
            "a",
            { cls: "an-game-row", href: g.status === "draft" ? `/studio/${encodeURIComponent(g.slug)}` : `/play/${encodeURIComponent(g.slug)}` },
            el("img", { cls: "an-game-thumb", src: g.thumbnail || proceduralCoverUrl(), alt: "", loading: "lazy", decoding: "async" }),
            el(
              "div",
              { cls: "an-game-info" },
              el("span", { cls: "an-game-name", text: g.name }),
              el("span", { cls: "an-game-status", text: g.status === "published" ? "Public" : g.status === "private" ? "Private" : "Draft" })
            ),
            el("div", {
              cls: "an-game-stats",
              html:
                `<span title="Plays">${svgIcon(ICO_PLAY, 11)}${formatCount(g.play_count)}</span>` +
                `<span title="Likes">${svgIcon(ICO_HEART_FILL, 11)}${formatCount(g.like_count)}</span>` +
                `<span title="Comments">${svgIcon(ICO_COMMENT, 11)}${formatCount(g.comment_count)}</span>` +
                `<span title="Remixes">${svgIcon(ICO_REMIX, 11)}${formatCount(g.remix_count)}</span>`,
            })
          )
        )
      )
    );
  }
}

async function loadAnalytics() {
  const seq = ++analyticsSeq;
  dom.analytics.innerHTML = "";
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || seq !== analyticsSeq) return;
  const { data, error } = await backend.rpc("get_creator_analytics", { p_days: 14 });
  if (seq === analyticsSeq && !error && data) renderAnalytics(data);
}

function renderGames() {
  const own = isOwnProfile();
  const canHistory = own || Boolean(viewedProfile?.history_public);
  const tab = own ? activeTab : activeTab === "history" && canHistory ? "history" : "public";
  activeTab = tab;
  setActiveGroup(dom.tabs, "ptab", tab);
  const isAn = own && tab === "analytics";
  const isHist = tab === "history" && canHistory;
  dom.grid.classList.toggle("hidden", isAn || isHist);
  dom.history.classList.toggle("hidden", !isHist);
  dom.analytics.classList.toggle("hidden", !isAn);
  if (isAn) return loadAnalytics();
  if (isHist) return loadHistory();

  dom.grid.innerHTML = "";
  const target = tab === "private" ? "private" : tab === "drafts" ? "draft" : "published";
  const items = own ? profileProjects.filter((p) => (p.status || "draft") === target) : profileProjects;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < items.length; i++) {
    const g = items[i];
    const href = target === "draft" ? `/studio/${encodeURIComponent(g.slug)}` : `/play/${encodeURIComponent(g.slug)}`;
    frag.appendChild(
      renderGameCard(
        { ...g, creator_handle: g.creator_handle || viewedProfile?.handle || "", creator_color: g.creator_color || viewedProfile?.avatar_color || "" },
        { href, eager: i < 6 }
      )
    );
  }
  dom.grid.appendChild(frag);
}

async function loadFollowList() {
  const targetId = viewedProfile?.id || ctx.getUser()?.id;
  if (!targetId) return;
  const seq = ++followSeq;
  dom.followList.innerHTML = "";
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || seq !== followSeq) return;
  const { data, error } = await backend.rpc("get_follow_list_v2", { p_profile_id: targetId, p_mode: followMode });
  if (seq !== followSeq || error || !Array.isArray(data) || !data.length) return;

  const me = ctx.getUser();
  const frag = document.createDocumentFragment();
  for (const p of data) {
    const av = el("span", { cls: "avatar avatar-sm" });
    applyAvatarStyle(av, p.handle, p.avatar_color || "");
    const userLink = el(
      "a",
      { cls: "follow-user", href: `/profile/${encodeURIComponent(p.handle)}`, on: { click: () => ctx.closeModal("follows-modal") } },
      av,
      el("span", { text: p.handle })
    );

    let fBtn = null;
    if (!me || me.id !== p.id) {
      let following = Boolean(p.is_following);
      fBtn = el("button", {
        type: "button",
        cls: `h-btn h-btn-sm ${following ? "h-btn-ghost is-following" : "h-btn-solid"}`,
        text: following ? "Following" : "Follow",
        on: {
          click: async () => {
            fBtn.disabled = true;
            const out = await ctx.toggleFollow(p.id, p.handle, following);
            if (out) {
              following = out.following;
              fBtn.textContent = following ? "Following" : "Follow";
              fBtn.className = `h-btn h-btn-sm ${following ? "h-btn-ghost is-following" : "h-btn-solid"}`;
            }
            fBtn.disabled = false;
          },
        },
      });
    }
    frag.appendChild(el("div", { cls: "follow-row" }, userLink, fBtn));
  }
  dom.followList.appendChild(frag);
}

function renderColorSwatches(selectedId) {
  dom.colorGrid.innerHTML = "";
  for (const col of AVATAR_COLORS) {
    const btn = el("button", {
      type: "button",
      cls: `color-swatch${col.id === selectedId ? " active" : ""}`,
      role: "radio",
      "aria-checked": String(col.id === selectedId),
      "aria-label": col.id,
      on: {
        click: () => {
          editColor = col.id;
          renderColorSwatches(col.id);
          applyAvatarStyle(dom.editAvatar, dom.editHandle.value || ctx.getProfile()?.handle || "U", col.id);
        },
      },
    });
    btn.style.background = `linear-gradient(135deg, ${col.c1}, ${col.c2})`;
    dom.colorGrid.appendChild(btn);
  }
}

async function openEditModal() {
  const prof = ctx.getProfile();
  if (!prof) return;
  if (!authMod) {
    authMod = await ctx.loadAuthHelpers();
    editChecker = authMod.createHandleChecker(dom.editHandle, dom.editStatus, {
      getIgnore: () => ctx.getProfile()?.handle || "",
      onChange: (clean) => applyAvatarStyle(dom.editAvatar, clean || ctx.getProfile()?.handle || "U", editColor),
    });
  }
  editColor = resolveAvatarColor(prof.handle, prof.avatar_color || "").id;
  dom.editHandle.value = prof.handle;
  editChecker.reset();
  applyAvatarStyle(dom.editAvatar, prof.handle, editColor);
  renderColorSwatches(editColor);
  setFormError(dom.editError, "");
  ctx.openModal("edit-profile-modal", dom.editHandle);
}

let loadedProjectsFor = "";

async function loadProjectsForProfile(backend, summary, seq, preloadedCatalog = null) {
  if (isOwnProfile()) {
    const { data } = await backend
      .from("projects")
      .select("id, slug, name, dimension, status, thumbnail, play_count, like_count, remix_count, published_at, updated_at")
      .eq("owner_id", ctx.getUser().id)
      .order("updated_at", { ascending: false })
      .limit(100);
    if (seq !== openSeq) return;
    profileProjects = Array.isArray(data) ? data : [];
    loadedProjectsFor = `own:${summary.id}`;
    const pubCount = profileProjects.filter((p) => p.status === "published").length;
    summary.games_count = pubCount;
    dom.statGames.textContent = String(pubCount);
  } else {
    const cat = preloadedCatalog
      ? await preloadedCatalog
      : await fetch(`/api/catalog?handle=${encodeURIComponent(summary.handle)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (seq !== openSeq) return;
    profileProjects = Array.isArray(cat?.games) ? cat.games : [];
    loadedProjectsFor = `pub:${summary.handle}`;
  }
  renderGames();
}

const publicGamesCache = new Map();

export async function openProfile(handle, showView) {
  const seq = ++openSeq;
  viewedProfile = null;
  profileProjects = [];
  loadedProjectsFor = "";
  dom.grid.innerHTML = "";

  const key = norm(handle);
  if (!key) return false;

  // Fast public path (zero backend.js download!) when auth is not active yet or viewing as guest
  if (!ctx.getUser?.()) {
    const hit = cache.get(key);
    const gamesHit = publicGamesCache.get(key);
    if (hit && gamesHit && Date.now() - hit.ts < PROFILE_TTL_MS) {
      viewedProfile = hit.data;
      profileProjects = gamesHit;
      loadedProjectsFor = `pub:${hit.data.handle}`;
      activeTab = "public";
      ctx.setViewedProfileId(hit.data.id);
      renderHeader(hit.data);
      document.title = hit.data.handle;
      showView();
      renderGames();
      return true;
    }

    let body = await ctx.consumePrefetch?.(`prof:${key}`);
    let fallbackToBackend = false;
    if (!body) {
      const res = await fetch(`/api/profile/${encodeURIComponent(key)}`).catch(() => null);
      if (seq !== openSeq) return true;
      if (res?.ok) body = await res.json().catch(() => null);
      else if (!res || res.status >= 500) fallbackToBackend = true;
    }
    if (seq !== openSeq) return true;
    if (body?.profile?.id) {
      const summary = body.profile;
      const games = Array.isArray(body.games) ? body.games : [];
      cache.set(key, { data: summary, ts: Date.now() });
      publicGamesCache.set(key, games);
      viewedProfile = summary;
      profileProjects = games;
      loadedProjectsFor = `pub:${summary.handle}`;
      activeTab = "public";
      ctx.setViewedProfileId(summary.id);
      renderHeader(summary);
      document.title = summary.handle;
      showView();
      renderGames();
      return true;
    }
    if (!fallbackToBackend) return false;
  }

  const myProf = ctx.getProfile?.();
  const likelyOwn = Boolean(ctx.getUser?.() && myProf && norm(myProf.handle) === key);
  const catPromise = !likelyOwn
    ? fetch(`/api/catalog?handle=${encodeURIComponent(key)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    : null;

  const backend = await ctx.getBackend().catch(() => null);
  if (seq !== openSeq) return true;
  const summary = backend ? await fetchSummary(backend, handle) : null;
  if (seq !== openSeq) return true;
  if (!summary) return false;

  viewedProfile = summary;
  if (!isOwnProfile()) activeTab = "public";
  ctx.setViewedProfileId(summary.id);
  renderHeader(summary);
  document.title = summary.handle;
  showView();
  await loadProjectsForProfile(backend, summary, seq, norm(summary.handle) === key ? catPromise : null);
  return true;
}

export async function onAuthReady() {
  if (!viewedProfile) return;
  const seq = openSeq;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || !viewedProfile || seq !== openSeq) return;
  const fresh = await fetchSummary(backend, viewedProfile.handle, true);
  if (!fresh || seq !== openSeq) return;
  viewedProfile = fresh;
  ctx.setViewedProfileId(fresh.id);
  renderHeader(fresh);
  if (isOwnProfile() || loadedProjectsFor !== `pub:${fresh.handle}`) {
    await loadProjectsForProfile(backend, fresh, seq);
  }
}

export function initProfile(bridge) {
  ctx = bridge;
  if (initialized) return;
  initialized = true;

  bridge.mountEl.innerHTML = PROFILE_HTML;
  const wrap = document.createElement("div");
  wrap.innerHTML = PROFILE_MODALS_HTML;
  while (wrap.firstElementChild) document.body.appendChild(wrap.firstElementChild);

  dom = {
    avatar: $("profile-avatar"),
    handle: $("profile-handle"),
    statGames: $("stat-games"),
    statFollowers: $("stat-followers"),
    statFollowing: $("stat-following"),
    btnFollow: $("btn-profile-follow"),
    btnEdit: $("btn-profile-edit"),
    tabsWrap: $("profile-tabs"),
    tabs: document.querySelectorAll("[data-ptab]"),
    grid: $("profile-games-grid"),
    history: $("profile-history"),
    histVisBar: $("history-vis-bar"),
    histVisBtns: document.querySelectorAll("[data-hist-vis]"),
    historyList: $("profile-history-list"),
    analytics: $("profile-analytics"),
    followList: $("follow-list"),
    followTabs: document.querySelectorAll("[data-follow-tab]"),
    editForm: $("edit-profile-form"),
    editAvatar: $("edit-avatar-preview"),
    colorGrid: $("edit-color-grid"),
    editHandle: $("edit-handle-input"),
    editStatus: $("edit-handle-status"),
    editError: $("edit-profile-error"),
    editSubmit: $("edit-profile-submit"),
  };

  ctx.registerModal("follows-modal");
  ctx.registerModal("edit-profile-modal");

  dom.btnEdit.addEventListener("click", openEditModal);
  dom.btnFollow.addEventListener("click", async () => {
    if (!viewedProfile) return;
    dom.btnFollow.disabled = true;
    try {
      const out = await ctx.toggleFollow(viewedProfile.id, viewedProfile.handle, viewedProfile.is_following);
      if (out) {
        viewedProfile.is_following = out.following;
        viewedProfile.followers_count = Math.max(0, viewedProfile.followers_count + (out.following ? 1 : -1));
        renderHeader(viewedProfile);
      }
    } finally {
      dom.btnFollow.disabled = false;
    }
  });

  dom.tabs.forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.ptab || "public"; renderGames(); }));

  dom.histVisBtns.forEach((b) =>
    b.addEventListener("click", async () => {
      if (!viewedProfile || !isOwnProfile()) return;
      const next = b.dataset.histVis === "public";
      if (next === Boolean(viewedProfile.history_public)) return;
      const prev = Boolean(viewedProfile.history_public);
      viewedProfile.history_public = next;
      setActiveGroup(dom.histVisBtns, "histVis", next ? "public" : "private", "aria-checked");
      dom.histVisBtns.forEach((x) => (x.disabled = true));
      try {
        const backend = await ctx.getBackend();
        if (!backend) throw new Error("Not connected.");
        const { data, error } = await backend.rpc("set_history_visibility", { p_public: next });
        if (error) throw error;
        viewedProfile.history_public = typeof data === "boolean" ? data : next;
        invalidateProfileCache(viewedProfile.handle);
        setActiveGroup(dom.histVisBtns, "histVis", viewedProfile.history_public ? "public" : "private", "aria-checked");
        showToast(viewedProfile.history_public ? "Public" : "Private", "ok");
      } catch {
        viewedProfile.history_public = prev;
        setActiveGroup(dom.histVisBtns, "histVis", prev ? "public" : "private", "aria-checked");
        showToast("Error", "error");
      } finally {
        dom.histVisBtns.forEach((x) => (x.disabled = false));
      }
    })
  );

  document.querySelectorAll("[data-open-follows]").forEach((btn) =>
    btn.addEventListener("click", () => {
      followMode = btn.dataset.openFollows === "following" ? "following" : "followers";
      setActiveGroup(dom.followTabs, "followTab", followMode);
      ctx.openModal("follows-modal");
      loadFollowList();
    })
  );
  dom.followTabs.forEach((btn) =>
    btn.addEventListener("click", () => {
      followMode = btn.dataset.followTab === "following" ? "following" : "followers";
      setActiveGroup(dom.followTabs, "followTab", followMode);
      loadFollowList();
    })
  );

  dom.editForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const prof = ctx.getProfile();
    if (!prof || !authMod) return;
    setFormError(dom.editError, "");
    dom.editSubmit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      if (!backend) throw new Error("Not connected.");
      const nextHandle = authMod.normalizeHandle(dom.editHandle.value);
      const oldHandle = prof.handle;
      const changed = nextHandle && nextHandle !== oldHandle;

      let updated;
      if (changed) {
        if (!authMod.isHandleValid(nextHandle)) throw new Error("Invalid username.");
        updated = await authMod.claimOrUpdateHandle(ctx.getAccessToken, "/api/update-handle", { handle: nextHandle, avatar_color: editColor });
        invalidateProfileCache(oldHandle, updated.handle);
      } else {
        const { data, error } = await backend.rpc("update_own_avatar_color", { p_color: editColor });
        if (error) throw new Error(error.message || "Could not save.");
        const row = Array.isArray(data) ? data[0] : data;
        updated = { ...prof, avatar_color: row?.avatar_color ?? editColor };
        invalidateProfileCache(oldHandle);
      }

      ctx.setProfile(updated);
      ctx.closeModal("edit-profile-modal");
      if (viewedProfile && viewedProfile.id === updated.id) {
        viewedProfile.handle = updated.handle;
        viewedProfile.avatar_color = updated.avatar_color || "";
        renderHeader(viewedProfile);
        renderGames();
        if (changed) {
          document.title = updated.handle;
          ctx.syncUrl(`/profile/${encodeURIComponent(updated.handle)}`, true);
        }
      }
      showToast("Saved", "ok");
    } catch (err) {
      setFormError(dom.editError, err?.message || "Could not save.");
    } finally {
      dom.editSubmit.disabled = false;
    }
  });
}
