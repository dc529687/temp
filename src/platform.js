/* src/platform.js
 * Ultra-lean platform shell: navigation, email + social auth, account settings menu,
 * live username moderation, single-RTT profiles & follows modal, and desktop-only Studio gate.
 * Lazy-loads /backend.js and Studio assets only when needed.
 */
const SESSION_FLAG = "has_session";
const OAUTH_PENDING = "oauth_pending";
const HANDLE_RE = /^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/;
const PROVIDER_NAMES = { google: "Google", github: "GitHub", twitter: "X" };
const PROFILE_TTL_MS = 30_000;

const ICON_CHECK =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-label="Available"><path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_X =
  '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-label="Unavailable"><path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const mobileMql = window.matchMedia("(max-width: 767px)");
const isMobileViewport = () => mobileMql.matches;

const $ = (id) => document.getElementById(id);
const appShell = $("app-shell");
const viewHome = $("view-home");
const viewProfile = $("view-profile");
const viewStudioMobile = $("view-studio-mobile");
const studioMount = $("studio-mount");

const btnHome = $("btn-home");
const searchForm = $("search-form");
const searchInput = $("search-input");
const searchClear = $("search-clear");
const authOut = $("auth-out");
const authIn = $("auth-in");
const btnOpenStudio = $("btn-open-studio");
const btnHeaderProfile = $("btn-header-profile");
const headerAvatar = $("header-avatar");
const accountMenu = $("account-menu");
const menuAvatar = $("menu-avatar");
const menuHandle = $("menu-handle");
const menuProfile = $("menu-profile");
const menuStudio = $("menu-studio");
const menuLogout = $("menu-logout");

const profileAvatar = $("profile-avatar");
const profileHandle = $("profile-handle");
const statFollowers = $("stat-followers");
const statFollowing = $("stat-following");
const ptabGames = $("ptab-games");
const ptabAnalytics = $("ptab-analytics");
const followList = $("follow-list");

const followsModal = $("follows-modal");
const authModal = $("auth-modal");
const authTitle = $("auth-title");
const authCloseBtn = $("auth-close-btn");
const socialAuthWrap = $("social-auth-wrap");
const authSubmit = $("auth-submit");
const authForm = $("auth-form");
const fieldHandleWrap = $("field-handle-wrap");
const fieldEmailWrap = $("field-email-wrap");
const fieldPasswordWrap = $("field-password-wrap");
const fieldConfirmWrap = $("field-confirm-wrap");
const authHandle = $("auth-handle");
const handleStatusEl = $("handle-status");
const handleHintEl = $("handle-hint");
const authEmail = $("auth-email");
const authPassword = $("auth-password");
const authPasswordConfirm = $("auth-password-confirm");
const confirmHintEl = $("confirm-hint");
const authError = $("auth-error");
const authSwitchBtn = $("auth-switch-btn");
const socialBtns = document.querySelectorAll("[data-social]");
const pwToggleBtns = document.querySelectorAll("[data-toggle-pw]");

let backendPromise = null;
function getBackend() {
  if (!backendPromise) {
    backendPromise = import("/backend.js")
      .then((m) => m.backend)
      .catch((err) => {
        backendPromise = null;
        throw err;
      });
  }
  return backendPromise;
}

let studioReady = null;
let studioModRef = null;
let studioEscapeHandler = null;

function ensureStudio() {
  if (!studioReady) {
    studioReady = Promise.all([
      new Promise((resolve) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "/studio.css";
        link.onload = link.onerror = resolve;
        document.head.appendChild(link);
      }),
      import("/builder.js"),
    ])
      .then(([, mod]) => {
        studioModRef = mod || null;
        if (mod && typeof mod.initStudio === "function") {
          mod.initStudio({
            mountEl: studioMount,
            getBackend,
            getUser: () => state.user,
            showStudioView: () => showOnlyView("studio"),
            setAppFullscreen: (next) => appShell.classList.toggle("is-fullscreen", Boolean(next)),
            setEscapeHandler: (fn) => {
              studioEscapeHandler = typeof fn === "function" ? fn : null;
            },
            registerModal,
            openModal,
            closeModal,
            navigate,
            syncUrl,
          });
        }
        return mod;
      })
      .catch((err) => {
        studioReady = null;
        studioModRef = null;
        throw err;
      });
  }
  return studioReady;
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
    if (p.has("amplifygen3_code") || p.has("amplifygen3_resume") || p.has("error")) return true;
    if (sessionStorage.getItem(OAUTH_PENDING) === "1") return true;
  } catch (_) {}
  return false;
}

function markSession(active) {
  try {
    if (active) localStorage.setItem(SESSION_FLAG, "1");
    else localStorage.removeItem(SESSION_FLAG);
  } catch (_) {}
}

const state = {
  view: "home",
  profileTab: "games",
  followMode: "followers",
  authMode: "login",
  authSettled: false,
  user: null,
  profile: null,
  viewedProfile: null,
  pendingPath: "",
  handleStatus: "idle",
  checkedHandle: "",
};

// ---------- Unified Modal Controller ----------
const modalRegistry = new Map();
const modalStack = [];

function registerModal(id, opts = {}) {
  const el = $(id);
  if (!el) return;
  modalRegistry.set(id, {
    el,
    canClose: opts.canClose || (() => true),
    onClose: opts.onClose || null,
    opener: null,
  });
  el.addEventListener("click", (e) => {
    if (e.target === el) closeModal(id);
  });
  el.querySelectorAll(`[data-close-modal="${id}"]`).forEach((btn) => {
    btn.addEventListener("click", () => closeModal(id));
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
  if (focusEl && typeof focusEl.focus === "function") focusEl.focus();
}

function closeModal(id, force = false) {
  const entry = modalRegistry.get(id);
  if (!entry) return false;
  if (!force && !entry.canClose()) return false;
  const wasOpen = !entry.el.classList.contains("hidden");
  entry.el.classList.add("hidden");
  const idx = modalStack.indexOf(id);
  if (idx >= 0) modalStack.splice(idx, 1);
  if (wasOpen && entry.onClose) entry.onClose();
  if (wasOpen && entry.opener && entry.opener.isConnected) {
    entry.opener.focus();
  }
  entry.opener = null;
  return true;
}

function closeTopModal() {
  if (!modalStack.length) return false;
  const topId = modalStack[modalStack.length - 1];
  closeModal(topId);
  return true;
}

registerModal("follows-modal");
registerModal("auth-modal", { canClose: () => state.authMode !== "claim-handle" });

// ---------- Account Settings Dropdown Menu ----------
function isAccountMenuOpen() {
  return !accountMenu.classList.contains("hidden");
}

function syncAvatarActive() {
  const isOwnProfile =
    Boolean(state.profile && state.viewedProfile && state.profile.id === state.viewedProfile.id) &&
    state.view === "profile";
  btnHeaderProfile.classList.toggle("active", isOwnProfile || isAccountMenuOpen());
}

function openAccountMenu() {
  if (!state.profile) return;
  accountMenu.classList.remove("hidden");
  btnHeaderProfile.setAttribute("aria-expanded", "true");
  syncAvatarActive();
}

function closeAccountMenu(restoreFocus = false) {
  if (accountMenu.classList.contains("hidden")) return;
  accountMenu.classList.add("hidden");
  btnHeaderProfile.setAttribute("aria-expanded", "false");
  syncAvatarActive();
  if (restoreFocus) btnHeaderProfile.focus();
}

// ---------- Form & Error Helpers ----------
function setFormError(el, msg) {
  el.textContent = msg || "";
  el.classList.toggle("hidden", !msg);
}

function setInputInvalid(input, bad) {
  input.classList.toggle("input-bad", Boolean(bad));
  input.setAttribute("aria-invalid", bad ? "true" : "false");
}

function normalizeHandleInput(raw) {
  return (raw || "").trim().toLowerCase();
}

function isHandleShapeValid(h) {
  return HANDLE_RE.test(h) && !h.includes("__");
}

function suggestHandle(user) {
  const seed = (user && (user.name || (user.email || "").split("@")[0])) || "";
  const cleaned = seed
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  return isHandleShapeValid(cleaned) ? cleaned : "";
}

function friendlyAuthError(err, provider) {
  if (!err) return "Something went wrong. Try again.";
  const code = err.code || "";
  const msg = String(err.message || "");
  if (code === "PROVIDER_NOT_FOUND") {
    const label = PROVIDER_NAMES[provider] || "This sign-in provider";
    return `${label} sign-in isn't enabled yet.`;
  }
  if (code === "INVALID_EMAIL_OR_PASSWORD") return "Wrong email or password.";
  if (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") return "That email already has an account.";
  if (code === "PASSWORD_TOO_SHORT") return "Password must be at least 8 characters.";
  if (code === "WRITE_CONFLICT") return "That username is already taken.";
  if (err.status === 0) return "Cannot reach the server right now. Try again in a moment.";
  return msg || "Could not complete request.";
}

// ---------- Live Username Check / X ----------
let handleTimer = null;
let handleSeq = 0;

function setHandleUI(status, hintText) {
  state.handleStatus = status;
  authHandle.classList.remove("input-ok", "input-bad");
  authHandle.setAttribute("aria-invalid", "false");
  handleStatusEl.className = "handle-status";
  handleStatusEl.innerHTML = "";
  handleHintEl.className = "field-hint hidden";
  handleHintEl.textContent = "";

  if (status === "checking") {
    handleStatusEl.classList.add("is-checking");
  } else if (status === "available") {
    authHandle.classList.add("input-ok");
    handleStatusEl.classList.add("is-ok");
    handleStatusEl.innerHTML = ICON_CHECK;
    handleHintEl.textContent = hintText || "Available";
    handleHintEl.className = "field-hint is-ok";
  } else if (status === "taken" || status === "blocked" || status === "invalid") {
    setInputInvalid(authHandle, true);
    handleStatusEl.classList.add("is-bad");
    handleStatusEl.innerHTML = ICON_X;
    handleHintEl.textContent = hintText || "Not available";
    handleHintEl.className = "field-hint is-bad";
  }
}

async function runHandleCheck(candidate) {
  const seq = ++handleSeq;
  if (!candidate) {
    state.checkedHandle = "";
    setHandleUI("idle");
    return "idle";
  }
  if (!isHandleShapeValid(candidate)) {
    state.checkedHandle = candidate;
    setHandleUI("invalid", "3–24 lowercase letters, numbers, or _ (no edges/double _)");
    return "invalid";
  }

  setHandleUI("checking");
  try {
    const res = await fetch("/api/check-handle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidate }),
    });
    const body = await res.json().catch(() => ({}));
    if (seq !== handleSeq) return state.handleStatus;
    if (res.status === 429) {
      setHandleUI("invalid", "Too many checks — pause a moment");
      return "rate_limited";
    }
    const status = body.status;
    state.checkedHandle = candidate;
    if (status === "available") {
      setHandleUI("available", "Available");
      return "available";
    }
    if (status === "taken") {
      setHandleUI("taken", "Already taken");
      return "taken";
    }
    if (status === "blocked") {
      setHandleUI("blocked", "That username isn't allowed");
      return "blocked";
    }
    if (status === "invalid") {
      setHandleUI("invalid", "3–24 lowercase letters, numbers, or _");
      return "invalid";
    }
    setHandleUI("idle");
    return "error";
  } catch (_) {
    if (seq === handleSeq) setHandleUI("idle");
    return "error";
  }
}

function scheduleHandleCheck() {
  clearTimeout(handleTimer);
  const raw = authHandle.value;
  const clean = normalizeHandleInput(raw);
  if (raw !== clean) authHandle.value = clean;
  if (!clean) {
    handleSeq++;
    state.checkedHandle = "";
    setHandleUI("idle");
    return;
  }
  if (!isHandleShapeValid(clean)) {
    handleSeq++;
    state.checkedHandle = clean;
    setHandleUI("invalid", "3–24 lowercase letters, numbers, or _ (no edges/double _)");
    return;
  }
  setHandleUI("checking");
  handleTimer = setTimeout(() => runHandleCheck(clean), 450);
}

// ---------- Profile Summary Cache & Follow Queries ----------
const profileCache = new Map();

async function fetchProfile(backend, userId) {
  const { data, error } = await backend
    .from("profiles")
    .select("id, handle")
    .eq("id", userId)
    .maybeSingle();
  return !error && data ? data : null;
}

async function fetchProfileSummary(backend, handle, { force = false } = {}) {
  const key = normalizeHandleInput(handle);
  if (!key) return null;
  const cached = profileCache.get(key);
  if (!force && cached && Date.now() - cached.ts < PROFILE_TTL_MS) {
    return cached.data;
  }
  const { data, error } = await backend.rpc("get_profile_summary", { p_handle: key });
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.id) return null;
  const summary = {
    id: row.id,
    handle: row.handle,
    followers_count: Number(row.followers_count || 0),
    following_count: Number(row.following_count || 0),
  };
  profileCache.set(key, { data: summary, ts: Date.now() });
  return summary;
}

async function createProfile(backend, handle) {
  const { data: sessionData } = await backend.auth.getSession();
  const token = sessionData && sessionData.session ? sessionData.session.access_token : "";
  if (!token) throw new Error("Could not verify your sign-in session. Try again.");

  const res = await fetch("/api/claim-handle", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ handle }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.profile) {
    throw new Error(body.error || "Could not reserve username.");
  }
  return body.profile;
}

let followListSeq = 0;
async function loadFollowList(profileId) {
  const targetId = profileId || (state.viewedProfile && state.viewedProfile.id) || (state.user && state.user.id);
  if (!targetId) return;
  const seq = ++followListSeq;
  const isFollowers = state.followMode === "followers";
  followList.innerHTML = "";
  const backend = await getBackend().catch(() => null);
  if (!backend || seq !== followListSeq) return;

  const { data: people, error } = await backend.rpc("get_follow_list", {
    p_profile_id: targetId,
    p_mode: state.followMode,
  });
  if (seq !== followListSeq) return;

  if (error || !Array.isArray(people) || !people.length) {
    const empty = document.createElement("p");
    empty.className = "follows-empty";
    empty.textContent = isFollowers ? "No followers yet" : "Not following anyone yet";
    followList.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const p of people) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "follow-row";

    const left = document.createElement("span");
    left.className = "follow-user";

    const av = document.createElement("span");
    av.className = "avatar avatar-sm";
    av.textContent = (p.handle || "U").charAt(0).toUpperCase();

    const label = document.createElement("span");
    label.textContent = p.handle;

    left.append(av, label);
    row.appendChild(left);
    row.addEventListener("click", () => {
      closeModal("follows-modal");
      navigate(`/profile/${encodeURIComponent(p.handle)}`);
    });
    frag.appendChild(row);
  }
  followList.appendChild(frag);
}

// ---------- Views & URL Router ----------
let routeSeq = 0;

function parseRoute(pathname) {
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";
  if (clean === "/") return { view: "home" };
  if (clean === "/studio") return { view: "studio-hub" };
  const parts = clean
    .slice(1)
    .split("/")
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
  if (parts[0] === "studio" && parts.length === 2 && parts[1]) {
    return { view: "studio", slug: parts[1] };
  }
  if (parts[0] === "profile" && parts.length === 2 && parts[1]) {
    return { view: "profile", handle: parts[1].toLowerCase() };
  }
  return { view: "home", unknown: true };
}

function syncUrl(path, replace = false) {
  const target = path || "/";
  if (location.pathname === target && !location.search) return;
  if (replace) history.replaceState(null, "", target);
  else history.pushState(null, "", target);
}

function showOnlyView(nextView) {
  const isStudio = nextView === "studio" || nextView === "studio-hub";
  if (!isStudio && studioModRef && typeof studioModRef.leaveStudio === "function") {
    studioModRef.leaveStudio();
  }
  closeAccountMenu();
  closeModal("follows-modal", true);

  state.view = nextView;
  viewHome.classList.toggle("hidden", nextView !== "home");
  viewProfile.classList.toggle("hidden", nextView !== "profile");
  viewStudioMobile.classList.toggle("hidden", nextView !== "studio-mobile");
  studioMount.classList.toggle("hidden", !isStudio);
  if (isStudio && studioModRef && typeof studioModRef.setStudioSubView === "function") {
    studioModRef.setStudioSubView(nextView);
  }
  syncAvatarActive();
}

function openFollowsModal(mode) {
  state.followMode = mode === "following" ? "following" : "followers";
  document.querySelectorAll("[data-follow-tab]").forEach((b) => {
    const active = b.dataset.followTab === state.followMode;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  openModal("follows-modal");
  loadFollowList();
}

async function applyRoute(pathname) {
  const seq = ++routeSeq;
  const r = parseRoute(pathname);
  if (r.unknown) syncUrl("/", true);

  if (r.view === "home") {
    document.title = "temp";
    showOnlyView("home");
    return;
  }

  if (r.view === "profile") {
    const backend = await getBackend().catch(() => null);
    if (seq !== routeSeq) return;
    const summary = backend ? await fetchProfileSummary(backend, r.handle) : null;
    if (seq !== routeSeq) return;
    if (!summary) {
      navigate("/", { replace: true });
      return;
    }
    state.viewedProfile = summary;
    profileAvatar.textContent = (summary.handle || "U").charAt(0).toUpperCase();
    profileHandle.textContent = summary.handle;
    statFollowers.textContent = String(summary.followers_count);
    statFollowing.textContent = String(summary.following_count);
    document.title = `${summary.handle} — temp`;
    showOnlyView("profile");
    return;
  }

  if (r.view === "studio-hub" || r.view === "studio") {
    if (isMobileViewport()) {
      document.title = "Studio — temp";
      showOnlyView("studio-mobile");
      return;
    }
    if (!state.user) {
      state.pendingPath = pathname;
      document.title = "temp";
      showOnlyView("home");
      openAuthModal("login");
      return;
    }
    if (!state.profile) {
      state.pendingPath = pathname;
      document.title = "temp";
      showOnlyView("home");
      openAuthModal("claim-handle");
      return;
    }
    const studioMod = await ensureStudio().catch(() => null);
    if (seq !== routeSeq || !studioMod) return;
    if (r.view === "studio-hub") {
      document.title = "Projects — temp";
      showOnlyView("studio-hub");
      studioMod.loadHub();
    } else {
      const ok = await studioMod.openProjectBySlug(r.slug);
      if (seq !== routeSeq) return;
      if (!ok) navigate("/studio", { replace: true });
    }
  }
}

function navigate(path, opts = {}) {
  const target = (path || "/").replace(/\/+$/, "") || "/";
  const current = (location.pathname || "/").replace(/\/+$/, "") || "/";
  const samePath = target === current && !location.search;
  syncUrl(target, Boolean(opts.replace));
  if (samePath && !opts.force && state.view !== "studio-mobile") {
    closeAccountMenu();
    return;
  }
  return applyRoute(target);
}

// ---------- Auth State & Sign Out ----------
function renderAuth() {
  const signedIn = Boolean(state.user && state.profile);
  if (state.authSettled || signedIn) {
    document.documentElement.classList.remove("has-session");
  }
  authOut.classList.toggle("hidden", signedIn);
  authIn.classList.toggle("hidden", !signedIn);
  if (signedIn) {
    const initial = (state.profile.handle || "U").charAt(0).toUpperCase();
    headerAvatar.textContent = initial;
    menuAvatar.textContent = initial;
    menuHandle.textContent = state.profile.handle;
  } else {
    closeAccountMenu();
  }
  syncAvatarActive();
}

async function signOutUser() {
  closeAccountMenu();
  const backend = await getBackend().catch(() => null);
  if (backend) await backend.auth.signOut().catch(() => {});
  markSession(false);
  profileCache.clear();
  state.user = null;
  state.profile = null;
  state.pendingPath = "";
  state.authSettled = true;
  if (studioModRef && typeof studioModRef.leaveStudio === "function") {
    studioModRef.leaveStudio();
  }
  closeModal("auth-modal", true);
  renderAuth();
  if (state.view === "studio" || state.view === "studio-hub" || state.view === "studio-mobile") {
    navigate("/", { replace: true, force: true });
  }
}

function resetPasswordVisibility() {
  pwToggleBtns.forEach((btn) => {
    const input = $(btn.dataset.togglePw);
    if (input) input.type = "password";
    btn.setAttribute("aria-label", "Show password");
    btn.setAttribute("aria-pressed", "false");
    btn.querySelector(".eye-open").classList.remove("hidden");
    btn.querySelector(".eye-closed").classList.add("hidden");
  });
}

function updateConfirmMatch() {
  const pw = authPassword.value;
  const cf = authPasswordConfirm.value;
  authPasswordConfirm.classList.remove("input-ok", "input-bad");
  authPasswordConfirm.setAttribute("aria-invalid", "false");
  confirmHintEl.className = "field-hint hidden";
  confirmHintEl.textContent = "";
  if (state.authMode !== "signup" || !cf) return;
  if (pw === cf) {
    authPasswordConfirm.classList.add("input-ok");
  } else {
    setInputInvalid(authPasswordConfirm, true);
    confirmHintEl.textContent = "Passwords don't match";
    confirmHintEl.className = "field-hint is-bad";
  }
}

function openAuthModal(mode) {
  state.authMode = mode === "signup" || mode === "claim-handle" ? mode : "login";
  const isSignup = state.authMode === "signup";
  const isClaim = state.authMode === "claim-handle";
  const needsHandle = isSignup || isClaim;

  authTitle.textContent = isClaim ? "Choose username" : isSignup ? "Sign up" : "Log in";
  authSubmit.textContent = isClaim ? "Continue" : isSignup ? "Sign up" : "Log in";
  authSwitchBtn.textContent = isClaim ? "Log out" : isSignup ? "Log in" : "Sign up";

  authCloseBtn.classList.toggle("hidden", isClaim);
  socialAuthWrap.classList.toggle("hidden", isClaim);
  fieldHandleWrap.classList.toggle("hidden", !needsHandle);
  fieldEmailWrap.classList.toggle("hidden", isClaim);
  fieldPasswordWrap.classList.toggle("hidden", isClaim);
  fieldConfirmWrap.classList.toggle("hidden", !isSignup);

  authPassword.autocomplete = isSignup ? "new-password" : "current-password";
  if (!isSignup) authPasswordConfirm.value = "";

  resetPasswordVisibility();
  updateConfirmMatch();
  setInputInvalid(authEmail, false);
  setInputInvalid(authPassword, false);
  setFormError(authError, "");
  setHandleUI("idle");
  state.checkedHandle = "";

  getBackend().catch(() => {});

  if (isClaim) {
    const suggested = suggestHandle(state.user);
    authHandle.value = suggested;
    openModal("auth-modal", authHandle);
    if (suggested) runHandleCheck(suggested);
  } else if (isSignup) {
    openModal("auth-modal", authHandle);
    if (authHandle.value) scheduleHandleCheck();
  } else {
    openModal("auth-modal", authEmail);
  }
}

async function restoreSession() {
  try {
    sessionStorage.removeItem(OAUTH_PENDING);
  } catch (_) {}

  const backend = await getBackend().catch(() => null);
  if (!backend) {
    state.authSettled = true;
    renderAuth();
    return;
  }

  const { data } = await backend.auth.getSession();
  const user = data && data.session ? data.session.user : null;

  if (!user) {
    markSession(false);
    state.user = null;
    state.profile = null;
    state.authSettled = true;
    renderAuth();
    const redir = backend.auth.getRedirectResult ? backend.auth.getRedirectResult() : null;
    if (redir && redir.error) {
      openAuthModal("login");
      setFormError(authError, friendlyAuthError(redir.error));
    }
    return;
  }

  markSession(true);
  state.user = user;
  state.profile = await fetchProfile(backend, user.id);
  state.authSettled = true;
  renderAuth();

  if (!state.profile) {
    openAuthModal("claim-handle");
  }
}

// ---------- UI Events ----------
btnHome.addEventListener("click", () => navigate("/"));
btnOpenStudio.addEventListener("click", () => navigate("/studio"));
$("btn-mobile-gate-home").addEventListener("click", () => navigate("/"));

btnHeaderProfile.addEventListener("click", (e) => {
  e.stopPropagation();
  if (!state.profile) {
    openAuthModal("login");
    return;
  }
  if (isAccountMenuOpen()) closeAccountMenu();
  else openAccountMenu();
});

menuProfile.addEventListener("click", () => {
  closeAccountMenu();
  if (state.profile) navigate(`/profile/${encodeURIComponent(state.profile.handle)}`);
});

menuStudio.addEventListener("click", () => {
  closeAccountMenu();
  navigate("/studio");
});

menuLogout.addEventListener("click", () => {
  signOutUser();
});

accountMenu.addEventListener("keydown", (e) => {
  const items = Array.from(accountMenu.querySelectorAll(".account-menu-item")).filter(
    (el) => el.offsetParent !== null
  );
  if (!items.length) return;
  const idx = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(idx + 1) % items.length].focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(idx - 1 + items.length) % items.length].focus();
  }
});

document.addEventListener("click", (e) => {
  if (isAccountMenuOpen() && !accountMenu.contains(e.target) && !btnHeaderProfile.contains(e.target)) {
    closeAccountMenu();
  }
});

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  navigate("/");
});

searchInput.addEventListener("input", () => {
  searchClear.classList.toggle("hidden", !searchInput.value);
});

searchClear.addEventListener("click", () => {
  searchInput.value = "";
  searchClear.classList.add("hidden");
  searchInput.focus();
});

document.querySelectorAll(".sub-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.profileTab = btn.dataset.ptab;
    document.querySelectorAll(".sub-tab").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
    ptabGames.classList.toggle("hidden", state.profileTab !== "games");
    ptabAnalytics.classList.toggle("hidden", state.profileTab !== "analytics");
  });
});

document.querySelectorAll("[data-open-follows]").forEach((btn) => {
  btn.addEventListener("click", () => openFollowsModal(btn.dataset.openFollows));
});

document.querySelectorAll("[data-follow-tab]").forEach((btn) => {
  btn.addEventListener("click", () => openFollowsModal(btn.dataset.followTab));
});

$("btn-open-login").addEventListener("click", () => openAuthModal("login"));
$("btn-open-signup").addEventListener("click", () => openAuthModal("signup"));

authHandle.addEventListener("input", scheduleHandleCheck);
authEmail.addEventListener("input", () => setInputInvalid(authEmail, false));
authPassword.addEventListener("input", () => {
  setInputInvalid(authPassword, false);
  updateConfirmMatch();
});
authPasswordConfirm.addEventListener("input", updateConfirmMatch);

pwToggleBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = $(btn.dataset.togglePw);
    if (!input) return;
    const showing = input.type === "password";
    input.type = showing ? "text" : "password";
    btn.setAttribute("aria-label", showing ? "Hide password" : "Show password");
    btn.setAttribute("aria-pressed", String(showing));
    btn.querySelector(".eye-open").classList.toggle("hidden", showing);
    btn.querySelector(".eye-closed").classList.toggle("hidden", !showing);
  });
});

authSwitchBtn.addEventListener("click", () => {
  if (state.authMode === "claim-handle") {
    signOutUser();
    return;
  }
  openAuthModal(state.authMode === "login" ? "signup" : "login");
});

socialBtns.forEach((btn) => {
  btn.addEventListener("click", async () => {
    const provider = btn.dataset.social;
    setFormError(authError, "");
    socialBtns.forEach((b) => (b.disabled = true));
    try {
      const backend = await getBackend();
      if (!backend) {
        setFormError(authError, "Backend not connected in this preview.");
        return;
      }
      try {
        sessionStorage.setItem(OAUTH_PENDING, "1");
      } catch (_) {}
      const { data, error } = await backend.auth.signIn.social({
        provider,
        callbackURL: `${location.origin}/`,
      });
      if (error || !data || !data.url) {
        try {
          sessionStorage.removeItem(OAUTH_PENDING);
        } catch (_) {}
        setFormError(authError, friendlyAuthError(error || { code: "PROVIDER_NOT_FOUND" }, provider));
        return;
      }
      window.location.assign(data.url);
    } catch (err) {
      try {
        sessionStorage.removeItem(OAUTH_PENDING);
      } catch (_) {}
      setFormError(authError, friendlyAuthError(err, provider));
    } finally {
      socialBtns.forEach((b) => (b.disabled = false));
    }
  });
});

function handleStatusMessage(status) {
  if (status === "taken") return "That username is already taken.";
  if (status === "blocked") return "That username isn't allowed.";
  if (status === "rate_limited") return "Too many checks. Wait a moment and try again.";
  if (status === "error") return "Could not verify username right now. Try again in a moment.";
  return "Use 3–24 lowercase letters, numbers, or single underscores.";
}

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  setFormError(authError, "");
  authSubmit.disabled = true;

  try {
    const backend = await getBackend();
    if (!backend) {
      setFormError(authError, "Backend not connected in this preview.");
      return;
    }

    if (state.authMode === "claim-handle") {
      const handle = normalizeHandleInput(authHandle.value);
      const status =
        state.checkedHandle === handle && state.handleStatus === "available"
          ? "available"
          : await runHandleCheck(handle);
      if (status !== "available") {
        setFormError(authError, handleStatusMessage(status));
        return;
      }
      state.profile = await createProfile(backend, handle);
      profileCache.delete(handle);
      authForm.reset();
      closeModal("auth-modal", true);
      state.authSettled = true;
      renderAuth();
      if (state.pendingPath) {
        const dest = state.pendingPath;
        state.pendingPath = "";
        navigate(dest, { replace: true, force: true });
      }
      return;
    }

    const email = authEmail.value.trim();
    const password = authPassword.value;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setInputInvalid(authEmail, true);
      authEmail.focus();
      setFormError(authError, "Enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setInputInvalid(authPassword, true);
      authPassword.focus();
      setFormError(authError, "Password must be at least 8 characters.");
      return;
    }

    if (state.authMode === "signup") {
      if (password !== authPasswordConfirm.value) {
        updateConfirmMatch();
        setFormError(authError, "Passwords don't match.");
        return;
      }
      const handle = normalizeHandleInput(authHandle.value);
      const status =
        state.checkedHandle === handle && state.handleStatus === "available"
          ? "available"
          : await runHandleCheck(handle);
      if (status !== "available") {
        setFormError(authError, handleStatusMessage(status));
        return;
      }

      const { data, error } = await backend.auth.signUp.email({ email, password, name: handle });
      if (error) {
        setFormError(authError, friendlyAuthError(error));
        return;
      }
      let signInData = null;
      if (!data || !data.session) {
        const res = await backend.auth.signIn.email({ email, password });
        signInData = res.data || null;
      }
      const user =
        (data && (data.user || (data.session && data.session.user))) ||
        (signInData && (signInData.user || (signInData.session && signInData.session.user)));
      if (!user) {
        setFormError(authError, "Account created—check your email to finish verifying.");
        return;
      }
      markSession(true);
      state.user = user;
      state.authSettled = true;
      try {
        state.profile = await createProfile(backend, handle);
      } catch (claimErr) {
        authForm.reset();
        renderAuth();
        openAuthModal("claim-handle");
        setFormError(authError, friendlyAuthError(claimErr));
        return;
      }
    } else {
      const { data, error } = await backend.auth.signIn.email({ email, password });
      if (error) {
        setFormError(authError, friendlyAuthError(error));
        return;
      }
      const user = (data && data.user) || (data && data.session && data.session.user);
      if (!user) {
        setFormError(authError, "Could not start session. Try again.");
        return;
      }
      markSession(true);
      state.user = user;
      state.authSettled = true;
      state.profile = await fetchProfile(backend, user.id);
      if (!state.profile) {
        authForm.reset();
        renderAuth();
        openAuthModal("claim-handle");
        return;
      }
    }

    authForm.reset();
    closeModal("auth-modal", true);
    renderAuth();
    if (state.pendingPath) {
      const dest = state.pendingPath;
      state.pendingPath = "";
      navigate(dest, { replace: true, force: true });
    }
  } catch (err) {
    setFormError(authError, friendlyAuthError(err));
  } finally {
    authSubmit.disabled = false;
  }
});

// Single global Escape handler: modals -> account menu -> Studio fullscreen.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (closeTopModal()) return;
  if (isAccountMenuOpen()) {
    closeAccountMenu(true);
    return;
  }
  if (studioEscapeHandler) studioEscapeHandler();
});

window.addEventListener("popstate", () => applyRoute(location.pathname));

mobileMql.addEventListener("change", () => {
  const r = parseRoute(location.pathname);
  if (r.view === "studio" || r.view === "studio-hub") {
    applyRoute(location.pathname);
  }
});

// ---------- Cold-Load Parallel Boot ----------
const initialRoute = parseRoute(location.pathname);
if (initialRoute.view !== "home") viewHome.classList.add("hidden");

if (hasSavedSession() || hasAuthCallback()) {
  if (!isMobileViewport() && (initialRoute.view === "studio" || initialRoute.view === "studio-hub")) {
    ensureStudio().catch(() => {});
  } else if (initialRoute.view === "profile") {
    getBackend()
      .then((b) => b && fetchProfileSummary(b, initialRoute.handle))
      .catch(() => {});
  }
  restoreSession().then(() => applyRoute(location.pathname));
} else {
  state.authSettled = true;
  renderAuth();
  applyRoute(location.pathname);
}
