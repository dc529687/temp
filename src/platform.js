/* src/platform.js
 * Ultra-lean SPA shell: zero-waterfall homepage feed, non-blocking session restore,
 * focus-trapped modal registry, and lazy route loaders (auth, profile, player, studio).
 */
import { applyAvatarStyle, el, ICO_DESKTOP, ICO_HOME, loadCss, renderGameCard, setActiveGroup, svgIcon } from "./ui.js";

const PATHS = {
  profileCss: typeof __PROFILE_CSS_PATH__ === "string" ? __PROFILE_CSS_PATH__ : "/profile.css",
  playerCss: typeof __PLAYER_CSS_PATH__ === "string" ? __PLAYER_CSS_PATH__ : "/player.css",
  studioCss: typeof __STUDIO_CSS_PATH__ === "string" ? __STUDIO_CSS_PATH__ : "/studio.css",
  runtime: typeof __RUNTIME_URL__ === "string" ? __RUNTIME_URL__ : "/runtime.js",
  viewport: typeof __VIEWPORT_URL__ === "string" ? __VIEWPORT_URL__ : "/viewport.js",
};

function warmScript(url) {
  if (!url) return;
  const cache = (globalThis.__sc ||= new Map());
  if (!cache.has(url)) {
    cache.set(
      url,
      fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`Failed to load ${url} (${res.status})`);
          return res.text();
        })
        .then((txt) => txt.replace(/<\/script/gi, "<\\/script"))
        .catch((err) => {
          cache.delete(url);
          throw err;
        })
    );
  }
}

const SESSION_FLAG = "has_session";
const SESSION_UID_KEY = "temp_uid";
const SESSION_PROF_KEY = "temp_prof";
const OAUTH_PENDING = "oauth_pending";
const PENDING_PATH_KEY = "temp_pending_path";

const $ = (id) => document.getElementById(id);
const mobileMql = window.matchMedia("(max-width: 767px)");
const isMobile = () => mobileMql.matches;

const appShell = $("app-shell");
const siteHeader = $("site-header");
const views = {
  home: $("view-home"),
  play: $("view-play"),
  profile: $("view-profile"),
  state: $("view-state"),
  studio: $("studio-mount"),
};
const searchForm = $("search-form");
const searchInput = $("search-input");
const searchClear = $("search-clear");
const authOut = $("auth-out");
const authIn = $("auth-in");
const btnHeaderProfile = $("btn-header-profile");
const headerAvatar = $("header-avatar");
const accountMenu = $("account-menu");
const menuAvatar = $("menu-avatar");
const menuHandle = $("menu-handle");
const menuProfile = $("menu-profile");
const homeFilters = $("home-filters");
const filterChips = document.querySelectorAll(".filter-chip");
const homeGrid = $("home-grid");

const state = {
  view: "home",
  homeFilter: "all",
  homeQuery: "",
  authSettled: false,
  user: null,
  profile: null,
  viewedProfileId: "",
  pendingPath: "",
};

// ---------- Prefetch & Session Storage Helpers ----------
function consumePrefetch(key) {
  const pre = window.__pre;
  if (!pre || pre.k !== key) return null;
  window.__pre = null;
  return pre.p;
}

const setFlag = (store, k, on) => {
  try { on ? store.setItem(k, "1") : store.removeItem(k); } catch (_) {}
};
const markSession = (on, uid = "") => {
  setFlag(localStorage, SESSION_FLAG, on);
  try {
    on && uid ? localStorage.setItem(SESSION_UID_KEY, uid) : localStorage.removeItem(SESSION_UID_KEY);
    if (!on) localStorage.removeItem(SESSION_PROF_KEY);
  } catch (_) {}
};
const saveCachedProfile = (prof) => {
  try {
    if (prof?.handle) localStorage.setItem(SESSION_PROF_KEY, JSON.stringify({ id: prof.id || "", handle: prof.handle, avatar_color: prof.avatar_color || "" }));
    else localStorage.removeItem(SESSION_PROF_KEY);
  } catch (_) {}
};
const readCachedProfile = () => {
  try {
    if (localStorage.getItem(SESSION_FLAG) !== "1") return null;
    const p = JSON.parse(localStorage.getItem(SESSION_PROF_KEY) || "null");
    return p?.handle ? { id: String(p.id || ""), handle: String(p.handle), avatar_color: String(p.avatar_color || "") } : null;
  } catch { return null; }
};
let cachedProfile = readCachedProfile();
const getSessionUid = () => {
  if (state.user?.id) return state.user.id;
  try { return localStorage.getItem(SESSION_FLAG) === "1" ? localStorage.getItem(SESSION_UID_KEY) || "" : ""; } catch { return ""; }
};
const setOAuthPending = (on) => setFlag(sessionStorage, OAUTH_PENDING, on);

function savePendingPath(path) {
  state.pendingPath = path || "";
  try { path ? sessionStorage.setItem(PENDING_PATH_KEY, path) : sessionStorage.removeItem(PENDING_PATH_KEY); } catch (_) {}
}

function consumePendingPath() {
  let dest = state.pendingPath;
  if (!dest) try { dest = sessionStorage.getItem(PENDING_PATH_KEY) || ""; } catch (_) {}
  savePendingPath("");
  return dest;
}

function hasSavedSession() {
  try {
    if (localStorage.getItem(SESSION_FLAG) === "1") return true;
    for (let i = 0; i < localStorage.length; i++) {
      if (/^amplify/i.test(localStorage.key(i) || "")) return true;
    }
  } catch (_) {}
  return false;
}

function hasAuthCallback() {
  try {
    const p = new URLSearchParams(location.search);
    return p.has("amplifygen3_code") || p.has("amplifygen3_resume") || p.has("error") || sessionStorage.getItem(OAUTH_PENDING) === "1";
  } catch {
    return false;
  }
}

// ---------- Lazy Chunk Loaders ----------
const loaders = {};
const mods = {};

function lazy(key, fn) {
  if (!loaders[key]) {
    loaders[key] = fn().catch((err) => {
      loaders[key] = null;
      throw err;
    });
  }
  return loaders[key];
}

const getBackend = () => lazy("backend", () => import("./backend.js").then((m) => m.backend));

async function getAccessToken() {
  const backend = await getBackend().catch(() => null);
  if (!backend) return "";
  const { data } = await backend.auth.getSession();
  return data?.session?.access_token || "";
}

async function fetchOwnProfile(backend, userId) {
  const { data, error } = await backend.from("profiles").select("id, handle, avatar_color").eq("id", userId).maybeSingle();
  return !error && data ? data : null;
}

const ensureAuth = () =>
  lazy("auth", async () => {
    const mod = await import("./auth.js");
    mods.auth = mod;
    mod.initAuth({
      getBackend,
      getAccessToken,
      getUser: () => state.user,
      registerModal,
      openModal,
      closeModal,
      setOAuthPending,
      onSignedOut: signOutUser,
      onSignedIn: (user, profile) => {
        markSession(true, user?.id || "");
        saveCachedProfile(profile);
        cachedProfile = null;
        mods.profile?.clearProfileCache?.();
        state.user = user;
        state.profile = profile;
        state.authSettled = true;
        renderAuth();
        if (!profile) return;
        const dest = consumePendingPath();
        if (dest) navigate(dest, { replace: true, force: true });
        else if (state.view === "play") mods.player?.onAuthReady?.();
        else if (state.view === "profile") mods.profile?.onAuthReady?.();
      },
    });
    return mod;
  });

const openAuth = (mode = "login", errMsg = "") =>
  ensureAuth().then((m) => m.openAuthModal(mode, errMsg)).catch(() => {});

const ensureProfile = () =>
  lazy("profile", async () => {
    const [, mod] = await Promise.all([loadCss(PATHS.profileCss), import("./profile.js")]);
    mods.profile = mod;
    mod.initProfile({
      mountEl: views.profile,
      getBackend,
      getAccessToken,
      getUser: () => state.user,
      getSessionUid,
      getProfile: () => state.profile,
      consumePrefetch,
      setProfile: (p) => {
        state.profile = p;
        saveCachedProfile(p);
        renderAuth();
      },
      setViewedProfileId: (id) => {
        state.viewedProfileId = id || "";
        syncAvatarActive();
      },
      loadAuthHelpers: ensureAuth,
      registerModal,
      openModal,
      closeModal,
      syncUrl,
      toggleFollow,
    });
    return mod;
  });

const ensurePlayer = () =>
  lazy("player", async () => {
    const [, mod] = await Promise.all([loadCss(PATHS.playerCss), import("./player.js")]);
    mods.player = mod;
    mod.initPlayer({
      mountEl: views.play,
      getBackend,
      getAccessToken,
      getUser: () => state.user,
      getSessionUid,
      getProfile: () => state.profile,
      isAuthSettled: () => state.authSettled,
      consumePrefetch,
      openAuth: () => {
        savePendingPath(location.pathname + location.search);
        openAuth("login");
      },
      navigate,
      isMobile,
      setAppFullscreen: (next) => appShell.classList.toggle("is-fullscreen", Boolean(next)),
      toggleFollow,
    });
    return mod;
  });

const ensureStudio = () =>
  lazy("studio", async () => {
    const [, mod] = await Promise.all([loadCss(PATHS.studioCss), import("./builder.js")]);
    mods.studio = mod;
    mod.initStudio({
      mountEl: views.studio,
      getBackend,
      getAccessToken,
      getUser: () => state.user,
      showStudioView: () => showOnlyView("studio"),
      setAppFullscreen: (next) => appShell.classList.toggle("is-fullscreen", Boolean(next)),
      registerModal,
      openModal,
      closeModal,
      navigate,
      syncUrl,
    });
    return mod;
  });

// ---------- Focus-Trapped Modal Registry ----------
const modalRegistry = new Map();
const modalStack = [];

const getFocusable = (root) =>
  Array.from(root.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'))
    .filter((n) => n.offsetParent !== null);

function syncModalInert() {
  const top = modalStack[modalStack.length - 1];
  appShell.inert = modalStack.length > 0;
  for (const [id, entry] of modalRegistry) entry.el.inert = modalStack.length > 0 && id !== top;
}

function registerModal(id, opts = {}) {
  const node = $(id);
  if (!node) return;
  modalRegistry.set(id, { el: node, canClose: opts.canClose || (() => true), onClose: opts.onClose || null, opener: null });
  node.addEventListener("click", (e) => { if (e.target === node) closeModal(id); });
  node.querySelectorAll(`[data-close-modal="${id}"]`).forEach((b) => b.addEventListener("click", () => closeModal(id)));
  node.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const list = getFocusable(node);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

function openModal(id, focusEl) {
  const entry = modalRegistry.get(id);
  if (!entry) return;
  closeAccountMenu();
  if (!modalStack.includes(id)) {
    entry.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalStack.push(id);
  }
  entry.el.classList.remove("hidden");
  syncModalInert();
  (focusEl?.focus ? focusEl : getFocusable(entry.el)[0])?.focus();
}

function closeModal(id, force = false) {
  const entry = modalRegistry.get(id);
  if (!entry || (!force && !entry.canClose())) return false;
  const wasOpen = !entry.el.classList.contains("hidden");
  entry.el.classList.add("hidden");
  const idx = modalStack.indexOf(id);
  if (idx >= 0) modalStack.splice(idx, 1);
  syncModalInert();
  if (wasOpen && entry.onClose) entry.onClose();
  if (wasOpen && entry.opener?.isConnected) entry.opener.focus();
  entry.opener = null;
  return true;
}

// ---------- Account Menu & Follow Helper ----------
const isAccountMenuOpen = () => !accountMenu.classList.contains("hidden");

function syncAvatarActive() {
  const ownProfile = Boolean(state.profile && state.viewedProfileId && state.profile.id === state.viewedProfileId && state.view === "profile");
  btnHeaderProfile.classList.toggle("active", ownProfile || isAccountMenuOpen());
}

function openAccountMenu(focusFirst = false) {
  if (!state.profile && !cachedProfile) return;
  accountMenu.classList.remove("hidden");
  btnHeaderProfile.setAttribute("aria-expanded", "true");
  syncAvatarActive();
  if (focusFirst) accountMenu.querySelector(".account-menu-item")?.focus();
}

function closeAccountMenu(restoreFocus = false) {
  if (accountMenu.classList.contains("hidden")) return;
  accountMenu.classList.add("hidden");
  btnHeaderProfile.setAttribute("aria-expanded", "false");
  syncAvatarActive();
  if (restoreFocus) btnHeaderProfile.focus();
}

async function toggleFollow(targetId, targetHandle, currentlyFollowing) {
  if (!state.user && !state.authSettled) await startSessionRestore();
  if (!state.user || !state.profile) {
    savePendingPath(location.pathname + location.search);
    openAuth("login");
    return null;
  }
  if (!targetId || targetId === state.user.id) return null;
  const backend = await getBackend().catch(() => null);
  if (!backend) return null;

  const { error } = currentlyFollowing
    ? await backend.from("follows").delete().eq("follower_id", state.user.id).eq("following_id", targetId)
    : await backend.from("follows").insert({ following_id: targetId });
  if (error && (currentlyFollowing || error.code !== "23505")) return null;
  mods.profile?.invalidateProfileCache?.(targetHandle, state.profile.handle);
  return { following: !currentlyFollowing };
}

// ---------- Home Feed & Notice States ----------
let homeSeq = 0;

async function loadHomeFeed() {
  const seq = ++homeSeq;
  const q = state.homeQuery;
  const f = state.homeFilter;
  setActiveGroup(filterChips, "filter", f);

  try {
    let body = f === "all" ? await consumePrefetch(`cat:${q}`) : null;
    if (!body) {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (f === "2d" || f === "3d") params.set("dim", f);
      const res = await fetch(`/api/catalog${params.toString() ? `?${params}` : ""}`);
      body = res.ok ? await res.json() : { games: [] };
    }
    if (seq !== homeSeq) return;
    const games = Array.isArray(body?.games) ? body.games : [];
    homeFilters.classList.toggle("hidden", games.length === 0 && f === "all" && !q);
    homeGrid.innerHTML = "";
    if (!games.length) return;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < games.length; i++) frag.appendChild(renderGameCard(games[i], { eager: i < 6 }));
    homeGrid.appendChild(frag);
  } catch {
    if (seq === homeSeq) homeGrid.innerHTML = "";
  }
}

function showStateView(kind) {
  const isMobileGate = kind === "studio-mobile";
  document.title = isMobileGate ? "Studio" : "404";
  views.state.innerHTML = "";
  views.state.appendChild(
    el(
      "div",
      { cls: "empty-state-wrap" },
      el(
        "div",
        { cls: "empty-state-card" },
        isMobileGate && el("div", { cls: "mobile-gate-icon", "aria-hidden": "true", html: svgIcon(ICO_DESKTOP, 24) }),
        el("h1", { text: isMobileGate ? "Desktop only" : "404" }),
        isMobileGate
          ? el("a", { href: "/", cls: "h-btn h-btn-solid", text: "Home" })
          : el("a", { href: "/", cls: "icon-btn empty-home-btn", "aria-label": "Home", html: svgIcon(ICO_HOME, 20) })
      )
    )
  );
  showOnlyView(kind);
}

// ---------- Router ----------
let routeSeq = 0;

function parseRoute(pathname, search = "") {
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(search || "");
  if (clean === "/") return { view: "home", q: (params.get("q") || "").trim() };
  if (clean === "/studio") return { view: "studio-hub" };
  if (clean === "/profile") return { view: "profile-self" };
  const parts = clean.slice(1).split("/").map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  if (parts.length === 2 && parts[1]) {
    const seg = parts[1].toLowerCase();
    if (parts[0] === "play") return { view: "play", slug: seg };
    if (parts[0] === "studio") return { view: "studio", slug: seg };
    if (parts[0] === "profile") return { view: "profile", handle: seg };
  }
  return { view: "not-found" };
}

function syncUrl(path, replace = false) {
  const target = path || "/";
  if (location.pathname + location.search === target) return;
  history[replace ? "replaceState" : "pushState"](null, "", target);
}

function showOnlyView(nextView) {
  const isStudio = nextView === "studio" || nextView === "studio-hub";
  if (!isStudio) mods.studio?.leaveStudio?.();
  if (nextView !== "play") mods.player?.leavePlayer?.();
  closeAccountMenu();
  closeModal("follows-modal", true);
  siteHeader.classList.remove("is-search-open");

  state.view = nextView;
  appShell.classList.toggle("is-studio", nextView === "studio");
  views.home.classList.toggle("hidden", nextView !== "home");
  views.play.classList.toggle("hidden", nextView !== "play");
  views.profile.classList.toggle("hidden", nextView !== "profile");
  views.state.classList.toggle("hidden", nextView !== "not-found" && nextView !== "studio-mobile");
  views.studio.classList.toggle("hidden", !isStudio);
  if (isStudio) mods.studio?.setStudioSubView?.(nextView);
  syncAvatarActive();
}

async function applyRoute(fullPath) {
  const seq = ++routeSeq;
  const u = new URL(fullPath || "/", location.origin);
  const r = parseRoute(u.pathname, u.search);

  if (r.view === "not-found") return showStateView("not-found");

  if (r.view === "home") {
    state.homeQuery = r.q || "";
    searchInput.value = state.homeQuery;
    searchClear.classList.toggle("hidden", !searchInput.value);
    document.title = "temp";
    showOnlyView("home");
    loadHomeFeed();
    return;
  }

  if (r.view === "play") {
    showOnlyView("play");
    warmScript(PATHS.runtime);
    const mod = await ensurePlayer().catch(() => null);
    if (seq !== routeSeq) return;
    if (!mod) return showStateView("not-found");
    const res = await mod.openPlayGame(r.slug);
    if (seq !== routeSeq) return;
    if (res === "pending-auth") {
      await startSessionRestore();
      if (seq !== routeSeq) return;
      if (!(await mod.openPlayGame(r.slug)) && seq === routeSeq) showStateView("not-found");
    } else if (!res) {
      showStateView("not-found");
    }
    return;
  }

  if (r.view === "profile-self") {
    await startSessionRestore();
    if (seq !== routeSeq) return;
    if (state.profile) return navigate(`/profile/${encodeURIComponent(state.profile.handle)}`, { replace: true });
    savePendingPath("/profile");
    showOnlyView("home");
    loadHomeFeed();
    openAuth("login");
    return;
  }

  if (r.view === "profile") {
    const mod = await ensureProfile().catch(() => null);
    if (seq !== routeSeq) return;
    if (!mod || !(await mod.openProfile(r.handle, () => showOnlyView("profile")))) {
      if (seq === routeSeq) showStateView("not-found");
    }
    return;
  }

  if (r.view === "studio-hub" || r.view === "studio") {
    if (isMobile()) return showStateView("studio-mobile");
    if (r.view === "studio") {
      warmScript(PATHS.runtime);
      warmScript(PATHS.viewport);
    }
    const studioPreload = ensureStudio().catch(() => null);
    await startSessionRestore();
    if (seq !== routeSeq) return;
    if (!state.user || !state.profile) {
      savePendingPath(u.pathname + u.search);
      showOnlyView("home");
      loadHomeFeed();
      openAuth(state.user ? "claim-handle" : "login");
      return;
    }
    const studioMod = await studioPreload;
    if (seq !== routeSeq || !studioMod) return;
    if (r.view === "studio-hub") {
      document.title = "Projects";
      showOnlyView("studio-hub");
      studioMod.loadHub();
    } else if (!(await studioMod.openProjectBySlug(r.slug)) && seq === routeSeq) {
      navigate("/studio", { replace: true });
    }
  }
}

function navigate(path, opts = {}) {
  const u = new URL(path || "/", location.origin);
  const target = (u.pathname.replace(/\/+$/, "") || "/") + u.search;
  const current = (location.pathname.replace(/\/+$/, "") || "/") + location.search;
  syncUrl(target, Boolean(opts.replace));
  if (target === current && !opts.force && state.view !== "studio-mobile") {
    closeAccountMenu();
    return;
  }
  window.scrollTo(0, 0);
  return applyRoute(target);
}

// ---------- Auth State ----------
function renderAuth() {
  const signedIn = Boolean(state.user && state.profile);
  const display = signedIn ? state.profile : !state.authSettled ? cachedProfile : null;
  if (state.authSettled || display) document.documentElement.classList.remove("has-session");
  authOut.classList.toggle("hidden", Boolean(display));
  authIn.classList.toggle("hidden", !display);
  if (display) {
    applyAvatarStyle(headerAvatar, display.handle, display.avatar_color || "");
    applyAvatarStyle(menuAvatar, display.handle, display.avatar_color || "");
    menuHandle.textContent = display.handle;
    menuProfile.href = `/profile/${encodeURIComponent(display.handle)}`;
  } else {
    closeAccountMenu();
  }
  syncAvatarActive();
}

async function signOutUser() {
  closeAccountMenu();
  sessionPromise = Promise.resolve();
  const backend = await getBackend().catch(() => null);
  if (backend) await backend.auth.signOut().catch(() => {});
  markSession(false);
  cachedProfile = null;
  mods.profile?.clearProfileCache?.();
  mods.studio?.clearStudioCache?.();
  state.user = null;
  state.profile = null;
  savePendingPath("");
  state.authSettled = true;
  closeModal("auth-modal", true);
  renderAuth();
  if (state.view === "studio" || state.view === "studio-hub" || state.view === "studio-mobile") {
    navigate("/", { replace: true, force: true });
  } else if (state.view === "profile" || state.view === "play") {
    applyRoute(location.pathname + location.search);
  }
}

async function restoreSession() {
  setOAuthPending(false);
  const backend = await getBackend().catch(() => null);
  if (!backend) {
    cachedProfile = null;
    state.authSettled = true;
    renderAuth();
    return;
  }
  const { data } = await backend.auth.getSession();
  const user = data?.session?.user || null;
  if (!user) {
    markSession(false);
    cachedProfile = null;
    state.user = null;
    state.profile = null;
    state.authSettled = true;
    renderAuth();
    const redir = backend.auth.getRedirectResult?.();
    if (redir?.error) openAuth("login", redir.error);
    return;
  }
  markSession(true, user.id);
  state.user = user;
  state.profile = await fetchOwnProfile(backend, user.id);
  saveCachedProfile(state.profile);
  cachedProfile = null;
  state.authSettled = true;
  renderAuth();
  if (!state.profile) return openAuth("claim-handle");

  const resumed = location.pathname === "/" ? consumePendingPath() : "";
  if (resumed) navigate(resumed, { replace: true, force: true });
  else if (state.view === "play") mods.player?.onAuthReady?.();
  else if (state.view === "profile") mods.profile?.onAuthReady?.();
}

// ---------- Global Events ----------
document.addEventListener("click", (e) => {
  if (isAccountMenuOpen() && !accountMenu.contains(e.target) && !btnHeaderProfile.contains(e.target)) closeAccountMenu();
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest("a[href]");
  if (!a || a.target || a.hasAttribute("download")) return;
  const href = a.getAttribute("href") || "";
  if (!href.startsWith("/") || href.startsWith("/api/") || href === "/terms" || href === "/privacy") return;
  e.preventDefault();
  navigate(href);
});

btnHeaderProfile.addEventListener("click", (e) => {
  e.stopPropagation();
  if (!state.profile && !cachedProfile) return openAuth("login");
  isAccountMenuOpen() ? closeAccountMenu() : openAccountMenu(e.detail === 0);
});
$("menu-logout").addEventListener("click", signOutUser);
$("btn-open-login").addEventListener("click", () => openAuth("login"));
$("btn-open-signup").addEventListener("click", () => openAuth("signup"));

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  siteHeader.classList.remove("is-search-open");
  navigate(q ? `/?q=${encodeURIComponent(q)}` : "/", { force: true });
});
searchInput.addEventListener("input", () => searchClear.classList.toggle("hidden", !searchInput.value));
searchClear.addEventListener("click", () => {
  searchInput.value = "";
  searchClear.classList.add("hidden");
  if (state.homeQuery) navigate("/", { force: true });
  searchInput.focus();
});
$("btn-mobile-search").addEventListener("click", () => { siteHeader.classList.add("is-search-open"); searchInput.focus(); });
$("mobile-search-back").addEventListener("click", () => siteHeader.classList.remove("is-search-open"));

filterChips.forEach((chip) =>
  chip.addEventListener("click", () => {
    state.homeFilter = chip.dataset.filter || "all";
    loadHomeFeed();
  })
);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (modalStack.length) return void closeModal(modalStack[modalStack.length - 1]);
  if (isAccountMenuOpen()) return closeAccountMenu(true);
  if (mods.player?.handlePlayerEscape?.()) return;
  mods.studio?.handleStudioEscape?.();
});

window.addEventListener("popstate", () => applyRoute(location.pathname + location.search));
mobileMql.addEventListener("change", () => {
  const r = parseRoute(location.pathname, location.search);
  if (r.view === "studio" || r.view === "studio-hub") applyRoute(location.pathname + location.search);
});

// ---------- Non-Blocking Boot ----------
const initialRoute = parseRoute(location.pathname, location.search);
if (initialRoute.view !== "home") views.home.classList.add("hidden");

let sessionPromise = null;
const startSessionRestore = () => (sessionPromise ||= restoreSession());
const needsImmediateAuth =
  hasAuthCallback() || initialRoute.view === "studio" || initialRoute.view === "studio-hub" || initialRoute.view === "profile-self";

if (hasSavedSession() || hasAuthCallback()) {
  if (cachedProfile) renderAuth();
  if (needsImmediateAuth) startSessionRestore();
  else requestAnimationFrame(() => setTimeout(startSessionRestore, 0));
} else {
  state.authSettled = true;
  sessionPromise = Promise.resolve();
  renderAuth();
}

applyRoute(location.pathname + location.search);
