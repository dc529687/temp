/* src/platform.js
 * Role: Ultra-lean shell for navigation, email + social auth (Google, GitHub, X),
 * live username moderation & check/X availability, profile, and follows.
 * Lazy-loads /backend.js and Studio assets only when needed.
 */
const SESSION_FLAG = "has_session";
const OAUTH_PENDING = "oauth_pending";
const HANDLE_RE = /^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/;
const PROVIDER_NAMES = { google: "Google", github: "GitHub", twitter: "X" };

const ICON_CHECK =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-label="Available"><path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_X =
  '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-label="Unavailable"><path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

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
        if (mod && typeof mod.initStudio === "function") {
          mod.initStudio({
            getBackend,
            getUser: () => state.user,
            showStudioView: () => showOnlyView("studio"),
            navigate,
            syncUrl,
          });
        }
        return mod;
      })
      .catch((err) => {
        studioReady = null;
        throw err;
      });
  }
  return studioReady;
}

function hasSavedSession() {
  try {
    if (localStorage.getItem(SESSION_FLAG) === "1") return true;
    for (let i = 0; i < localStorage.length; i++) {
      if (/amplify|auth|session|token/i.test(localStorage.key(i) || "")) return true;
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
  authMode: "login", // "login" | "signup" | "claim-handle"
  user: null,
  profile: null,
  viewedProfile: null,
  pendingPath: "",
  handleStatus: "idle", // "idle" | "checking" | "available" | "taken" | "blocked" | "invalid"
  checkedHandle: "",
};

const $ = (id) => document.getElementById(id);
const viewHome = $("view-home");
const viewProfile = $("view-profile");
const followsModal = $("follows-modal");
const viewStudioHub = $("view-studio-hub");
const viewStudio = $("view-studio");

const btnHome = $("btn-home");
const searchForm = $("search-form");
const searchInput = $("search-input");
const searchClear = $("search-clear");
const authOut = $("auth-out");
const authIn = $("auth-in");
const btnHeaderProfile = $("btn-header-profile");
const headerAvatar = $("header-avatar");

const profileAvatar = $("profile-avatar");
const profileHandle = $("profile-handle");
const statFollowers = $("stat-followers");
const statFollowing = $("stat-following");
const ptabGames = $("ptab-games");
const ptabAnalytics = $("ptab-analytics");
const followList = $("follow-list");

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

function showAuthError(msg) {
  authError.textContent = msg;
  authError.classList.remove("hidden");
}

function clearAuthError() {
  authError.textContent = "";
  authError.classList.add("hidden");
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
    authHandle.classList.add("input-bad");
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

// ---------- Views, URL Router & Modals ----------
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
  if (nextView !== "studio" && nextView !== "studio-hub" && studioReady) {
    studioReady.then((m) => m && m.leaveStudio && m.leaveStudio()).catch(() => {});
  }
  followsModal.classList.add("hidden");
  state.view = nextView;
  viewHome.classList.toggle("hidden", nextView !== "home");
  viewProfile.classList.toggle("hidden", nextView !== "profile");
  viewStudioHub.classList.toggle("hidden", nextView !== "studio-hub");
  viewStudio.classList.toggle("hidden", nextView !== "studio");
  const isOwnProfile =
    Boolean(state.profile && state.viewedProfile && state.profile.id === state.viewedProfile.id) &&
    nextView === "profile";
  btnHeaderProfile.classList.toggle("active", isOwnProfile);
}

function openFollowsModal(mode) {
  state.followMode = mode === "following" ? "following" : "followers";
  document.querySelectorAll("[data-follow-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.followTab === state.followMode);
  });
  followsModal.classList.remove("hidden");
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
    let target = state.profile && state.profile.handle === r.handle ? state.profile : null;
    if (!target) {
      const backend = await getBackend().catch(() => null);
      if (seq !== routeSeq) return;
      target = backend ? await fetchProfileByHandle(backend, r.handle) : null;
      if (seq !== routeSeq) return;
    }
    if (!target) {
      navigate("/", { replace: true });
      return;
    }
    const changedProfile = !state.viewedProfile || state.viewedProfile.id !== target.id;
    state.viewedProfile = target;
    profileAvatar.textContent = (target.handle || "U").charAt(0).toUpperCase();
    profileHandle.textContent = target.handle;
    if (changedProfile) {
      statFollowers.textContent = "0";
      statFollowing.textContent = "0";
    }
    document.title = `${target.handle} — temp`;
    showOnlyView("profile");
    refreshFollowCounts(target.id);
    return;
  }

  if (r.view === "studio-hub" || r.view === "studio") {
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
  syncUrl(path, Boolean(opts.replace));
  return applyRoute(path);
}

function renderAuth() {
  const signedIn = Boolean(state.user && state.profile);
  authOut.classList.toggle("hidden", signedIn);
  authIn.classList.toggle("hidden", !signedIn);
  if (signedIn) {
    const initial = (state.profile.handle || "U").charAt(0).toUpperCase();
    headerAvatar.textContent = initial;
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
  confirmHintEl.className = "field-hint hidden";
  confirmHintEl.textContent = "";
  if (state.authMode !== "signup" || !cf) return;
  if (pw === cf) {
    authPasswordConfirm.classList.add("input-ok");
  } else {
    authPasswordConfirm.classList.add("input-bad");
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
  authSwitchBtn.textContent = isClaim ? "Sign out" : isSignup ? "Log in" : "Sign up";

  authCloseBtn.classList.toggle("hidden", isClaim);
  socialAuthWrap.classList.toggle("hidden", isClaim);
  fieldHandleWrap.classList.toggle("hidden", !needsHandle);
  fieldEmailWrap.classList.toggle("hidden", isClaim);
  fieldPasswordWrap.classList.toggle("hidden", isClaim);
  fieldConfirmWrap.classList.toggle("hidden", !isSignup);

  authHandle.required = needsHandle;
  authEmail.required = !isClaim;
  authPassword.required = !isClaim;
  authPasswordConfirm.required = isSignup;
  authPassword.autocomplete = isSignup ? "new-password" : "current-password";
  if (!isSignup) authPasswordConfirm.value = "";

  resetPasswordVisibility();
  updateConfirmMatch();
  authEmail.classList.remove("input-bad");
  authPassword.classList.remove("input-bad");
  clearAuthError();
  setHandleUI("idle");
  state.checkedHandle = "";
  authModal.classList.remove("hidden");

  // Warm up backend client while user types or clicks social button
  getBackend().catch(() => {});

  if (isClaim) {
    const suggested = suggestHandle(state.user);
    authHandle.value = suggested;
    authHandle.focus();
    if (suggested) runHandleCheck(suggested);
  } else if (isSignup) {
    authHandle.focus();
    if (authHandle.value) scheduleHandleCheck();
  } else {
    authEmail.focus();
  }
}

// ---------- Cloud Profile & Follow Queries ----------
async function fetchProfile(backend, userId) {
  const { data, error } = await backend
    .from("profiles")
    .select("id, handle, display_name, bio")
    .eq("id", userId)
    .maybeSingle();
  return !error && data ? data : null;
}

async function fetchProfileByHandle(backend, handle) {
  const { data, error } = await backend
    .from("profiles")
    .select("id, handle, display_name, bio")
    .eq("handle", handle)
    .maybeSingle();
  return !error && data ? data : null;
}

async function createProfile(backend, _user, handle) {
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

let followCountSeq = 0;
async function refreshFollowCounts(profileId) {
  const targetId = profileId || (state.viewedProfile && state.viewedProfile.id) || (state.user && state.user.id);
  if (!targetId) return;
  const seq = ++followCountSeq;
  const backend = await getBackend().catch(() => null);
  if (!backend || seq !== followCountSeq) return;
  const [followersRes, followingRes] = await Promise.all([
    backend.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", targetId),
    backend.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", targetId),
  ]);
  if (seq !== followCountSeq) return;
  if (!followersRes.error && typeof followersRes.count === "number") {
    statFollowers.textContent = String(followersRes.count);
  }
  if (!followingRes.error && typeof followingRes.count === "number") {
    statFollowing.textContent = String(followingRes.count);
  }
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
  const { data: edges, error } = await backend
    .from("follows")
    .select(isFollowers ? "follower_id" : "following_id")
    .eq(isFollowers ? "following_id" : "follower_id", targetId)
    .limit(100);
  if (seq !== followListSeq) return;

  if (error || !edges || !edges.length) {
    const empty = document.createElement("p");
    empty.className = "follows-empty";
    empty.textContent = isFollowers ? "No followers yet" : "Not following anyone yet";
    followList.appendChild(empty);
    return;
  }
  const ids = edges.map((r) => (isFollowers ? r.follower_id : r.following_id));
  const { data: people } = await backend
    .from("profiles")
    .select("id, handle, display_name")
    .in("id", ids);
  if (seq !== followListSeq || !people || !people.length) return;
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
      followsModal.classList.add("hidden");
      navigate(`/profile/${encodeURIComponent(p.handle)}`);
    });
    followList.appendChild(row);
  }
}

async function restoreSession() {
  try {
    sessionStorage.removeItem(OAUTH_PENDING);
  } catch (_) {}

  const backend = await getBackend().catch(() => null);
  if (!backend) return;

  const { data } = await backend.auth.getSession();
  const user = data && data.session ? data.session.user : null;

  if (!user) {
    markSession(false);
    state.user = null;
    state.profile = null;
    renderAuth();
    const redir = backend.auth.getRedirectResult ? backend.auth.getRedirectResult() : null;
    if (redir && redir.error) {
      openAuthModal("login");
      showAuthError(friendlyAuthError(redir.error));
    }
    return;
  }

  markSession(true);
  state.user = user;
  state.profile = await fetchProfile(backend, user.id);
  renderAuth();

  if (!state.profile) {
    openAuthModal("claim-handle");
  }
}

// ---------- UI Events ----------
btnHome.addEventListener("click", () => navigate("/"));
btnHeaderProfile.addEventListener("click", () => {
  if (state.profile) navigate(`/profile/${encodeURIComponent(state.profile.handle)}`);
  else openAuthModal("login");
});
$("btn-open-studio").addEventListener("click", () => navigate("/studio"));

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
    document.querySelectorAll(".sub-tab").forEach((b) => b.classList.toggle("active", b === btn));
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
authEmail.addEventListener("input", () => authEmail.classList.remove("input-bad"));
authPassword.addEventListener("input", () => {
  authPassword.classList.remove("input-bad");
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

authSwitchBtn.addEventListener("click", async () => {
  if (state.authMode === "claim-handle") {
    const backend = await getBackend().catch(() => null);
    if (backend) await backend.auth.signOut().catch(() => {});
    markSession(false);
    state.user = null;
    state.profile = null;
    state.pendingPath = "";
    authModal.classList.add("hidden");
    renderAuth();
    navigate("/", { replace: true });
    return;
  }
  openAuthModal(state.authMode === "login" ? "signup" : "login");
});

socialBtns.forEach((btn) => {
  btn.addEventListener("click", async () => {
    const provider = btn.dataset.social;
    clearAuthError();
    socialBtns.forEach((b) => (b.disabled = true));
    try {
      const backend = await getBackend();
      if (!backend) {
        showAuthError("Backend not connected in this preview.");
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
        showAuthError(friendlyAuthError(error || { code: "PROVIDER_NOT_FOUND" }, provider));
        return;
      }
      window.location.assign(data.url);
    } catch (err) {
      try {
        sessionStorage.removeItem(OAUTH_PENDING);
      } catch (_) {}
      showAuthError(friendlyAuthError(err, provider));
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
  clearAuthError();

  authSubmit.disabled = true;
  try {
    const backend = await getBackend();
    if (!backend) {
      showAuthError("Backend not connected in this static preview.");
      return;
    }

    if (state.authMode === "claim-handle") {
      const handle = normalizeHandleInput(authHandle.value);
      const status =
        state.checkedHandle === handle && state.handleStatus === "available"
          ? "available"
          : await runHandleCheck(handle);
      if (status !== "available") {
        showAuthError(handleStatusMessage(status));
        return;
      }
      state.profile = await createProfile(backend, state.user, handle);
      authForm.reset();
      authModal.classList.add("hidden");
      renderAuth();
      if (state.pendingPath) {
        const dest = state.pendingPath;
        state.pendingPath = "";
        navigate(dest, { replace: true });
      }
      return;
    }

    const email = authEmail.value.trim();
    const password = authPassword.value;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      authEmail.classList.add("input-bad");
      authEmail.focus();
      showAuthError("Enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      authPassword.classList.add("input-bad");
      authPassword.focus();
      showAuthError("Password must be at least 8 characters.");
      return;
    }

    if (state.authMode === "signup") {
      if (password !== authPasswordConfirm.value) {
        updateConfirmMatch();
        showAuthError("Passwords don't match.");
        return;
      }
      const handle = normalizeHandleInput(authHandle.value);
      const status =
        state.checkedHandle === handle && state.handleStatus === "available"
          ? "available"
          : await runHandleCheck(handle);
      if (status !== "available") {
        showAuthError(handleStatusMessage(status));
        return;
      }

      const { data, error } = await backend.auth.signUp.email({ email, password, name: handle });
      if (error) {
        showAuthError(friendlyAuthError(error));
        return;
      }
      if (!data || !data.session) {
        await backend.auth.signIn.email({ email, password });
      }
      const user = (data && data.user) || (data && data.session && data.session.user);
      if (!user) {
        showAuthError("Account created—check your email to finish verifying.");
        return;
      }
      markSession(true);
      state.user = user;
      state.profile = await createProfile(backend, user, handle);
    } else {
      const { data, error } = await backend.auth.signIn.email({ email, password });
      if (error) {
        showAuthError(friendlyAuthError(error));
        return;
      }
      const user = (data && data.user) || (data && data.session && data.session.user);
      if (!user) {
        showAuthError("Could not start session. Try again.");
        return;
      }
      markSession(true);
      state.user = user;
      state.profile = await fetchProfile(backend, user.id);
      if (!state.profile) {
        authForm.reset();
        renderAuth();
        openAuthModal("claim-handle");
        return;
      }
    }

    authForm.reset();
    authModal.classList.add("hidden");
    renderAuth();
    if (state.pendingPath) {
      const dest = state.pendingPath;
      state.pendingPath = "";
      navigate(dest, { replace: true });
    } else if (state.view === "profile") {
      refreshFollowCounts();
    }
  } catch (err) {
    showAuthError(friendlyAuthError(err));
  } finally {
    authSubmit.disabled = false;
  }
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.closeModal;
    if (id === "auth-modal" && state.authMode === "claim-handle") return;
    $(id).classList.add("hidden");
  });
});

authModal.addEventListener("click", (e) => {
  if (e.target === authModal && state.authMode !== "claim-handle") {
    authModal.classList.add("hidden");
  }
});

followsModal.addEventListener("click", (e) => {
  if (e.target === followsModal) followsModal.classList.add("hidden");
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!followsModal.classList.contains("hidden")) followsModal.classList.add("hidden");
  else if (!authModal.classList.contains("hidden") && state.authMode !== "claim-handle") {
    authModal.classList.add("hidden");
  }
});

window.addEventListener("popstate", () => applyRoute(location.pathname));

renderAuth();
const initialRoute = parseRoute(location.pathname);
if (initialRoute.view !== "home") viewHome.classList.add("hidden");
if (hasSavedSession() || hasAuthCallback()) {
  restoreSession().then(() => applyRoute(location.pathname));
} else {
  applyRoute(location.pathname);
}
