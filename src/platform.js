/* src/platform.js
 * Role: Ultra-lean shell for navigation, auth modal, profile, and follows.
 * Lazy-loads ./backend.js (AWS auth/database) and Studio assets only when needed.
 */
const SESSION_FLAG = "has_session";

let backendPromise = null;
function getBackend() {
  if (!backendPromise) {
    backendPromise = import("./backend.js")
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
        link.href = "./studio.css";
        link.onload = link.onerror = resolve;
        document.head.appendChild(link);
      }),
      import("./builder.js"),
    ]).catch(() => {
      studioReady = null;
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
  user: null,
  profile: null,
};

const $ = (id) => document.getElementById(id);
const viewHome = $("view-home");
const viewProfile = $("view-profile");
const viewFollows = $("view-follows");
const viewStudio = $("view-studio");

const btnHome = $("btn-home");
const searchForm = $("search-form");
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
const authSubmit = $("auth-submit");
const authForm = $("auth-form");
const fieldHandleWrap = $("field-handle-wrap");
const authHandle = $("auth-handle");
const authEmail = $("auth-email");
const authPassword = $("auth-password");
const authError = $("auth-error");
const authSwitchBtn = $("auth-switch-btn");

function cleanHandle(raw) {
  return (raw || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
}

function showAuthError(msg) {
  authError.textContent = msg;
  authError.classList.remove("hidden");
}

function clearAuthError() {
  authError.textContent = "";
  authError.classList.add("hidden");
}

function friendlyAuthError(err) {
  if (!err) return "Something went wrong. Try again.";
  const code = err.code || "";
  if (code === "INVALID_EMAIL_OR_PASSWORD") return "Wrong email or password.";
  if (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") return "That email already has an account.";
  if (code === "PASSWORD_TOO_SHORT") return "Password must be at least 8 characters.";
  if (code === "WRITE_CONFLICT") return "That username is already taken.";
  if (err.status === 0) return "Cannot reach the server right now. Try again in a moment.";
  return err.message || "Could not complete request.";
}

async function setView(nextView) {
  if ((nextView === "profile" || nextView === "follows" || nextView === "studio") && !state.user) {
    openAuthModal("login");
    return;
  }
  if (nextView === "studio") await ensureStudio();
  state.view = nextView;
  viewHome.classList.toggle("hidden", nextView !== "home");
  viewProfile.classList.toggle("hidden", nextView !== "profile");
  viewFollows.classList.toggle("hidden", nextView !== "follows");
  viewStudio.classList.toggle("hidden", nextView !== "studio");
  btnHeaderProfile.classList.toggle("active", nextView === "profile" || nextView === "follows");

  if (nextView === "profile") refreshFollowCounts();
  if (nextView === "follows") loadFollowList();
}

function renderAuth() {
  const signedIn = Boolean(state.user && state.profile);
  authOut.classList.toggle("hidden", signedIn);
  authIn.classList.toggle("hidden", !signedIn);
  if (signedIn) {
    const initial = (state.profile.handle || "U").charAt(0).toUpperCase();
    headerAvatar.textContent = initial;
    profileAvatar.textContent = initial;
    profileHandle.textContent = `@${state.profile.handle}`;
  }
}

function openAuthModal(mode) {
  state.authMode = mode === "signup" ? "signup" : "login";
  const isSignup = state.authMode === "signup";
  authTitle.textContent = isSignup ? "Sign up" : "Log in";
  authSubmit.textContent = isSignup ? "Sign up" : "Log in";
  authSwitchBtn.textContent = isSignup ? "Log in" : "Sign up";
  fieldHandleWrap.classList.toggle("hidden", !isSignup);
  authHandle.required = isSignup;
  authPassword.autocomplete = isSignup ? "new-password" : "current-password";
  clearAuthError();
  authModal.classList.remove("hidden");
  (isSignup ? authHandle : authEmail).focus();
  // Warm up backend client while user types
  getBackend().catch(() => {});
}

// ---------- Cloud Profile & Follow Queries ----------
async function ensureProfile(backend, user, preferredHandle) {
  if (!backend) return null;
  const { data: existing, error: readErr } = await backend
    .from("profiles")
    .select("id, handle, display_name, bio")
    .eq("id", user.id)
    .maybeSingle();

  if (!readErr && existing) return existing;

  let base = cleanHandle(preferredHandle || user.name || (user.email || "").split("@")[0]);
  if (base.length < 3) base = `user_${base || "new"}`;
  base = base.slice(0, 20);

  for (let attempt = 0; attempt < 3; attempt++) {
    const candidate = attempt === 0 ? base : `${base.slice(0, 18)}_${Math.floor(100 + Math.random() * 900)}`;
    const { data: created, error: insErr } = await backend
      .from("profiles")
      .insert({ id: user.id, handle: candidate, display_name: candidate })
      .select("id, handle, display_name, bio")
      .single();
    if (!insErr && created) return created;
    if (insErr && insErr.code !== "WRITE_CONFLICT") throw insErr;
  }
  return null;
}

async function refreshFollowCounts() {
  if (!state.user) return;
  const backend = await getBackend().catch(() => null);
  if (!backend) return;
  const [followersRes, followingRes] = await Promise.all([
    backend.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", state.user.id),
    backend.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", state.user.id),
  ]);
  if (!followersRes.error && typeof followersRes.count === "number") {
    statFollowers.textContent = String(followersRes.count);
  }
  if (!followingRes.error && typeof followingRes.count === "number") {
    statFollowing.textContent = String(followingRes.count);
  }
}

async function loadFollowList() {
  if (!state.user) return;
  const backend = await getBackend().catch(() => null);
  if (!backend) return;
  followList.innerHTML = "";
  const isFollowers = state.followMode === "followers";
  const { data: edges, error } = await backend
    .from("follows")
    .select(isFollowers ? "follower_id" : "following_id")
    .eq(isFollowers ? "following_id" : "follower_id", state.user.id)
    .limit(100);

  if (error || !edges || !edges.length) return;
  const ids = edges.map((r) => (isFollowers ? r.follower_id : r.following_id));
  const { data: people } = await backend
    .from("profiles")
    .select("id, handle, display_name")
    .in("id", ids);

  if (!people || !people.length) return;
  for (const p of people) {
    const row = document.createElement("div");
    row.className = "follow-row";
    const left = document.createElement("div");
    left.className = "follow-user";

    const av = document.createElement("span");
    av.className = "avatar avatar-sm";
    av.textContent = (p.handle || "U").charAt(0).toUpperCase();

    const label = document.createElement("span");
    label.textContent = `@${p.handle}`;

    left.append(av, label);
    row.appendChild(left);
    followList.appendChild(row);
  }
}

async function restoreSession() {
  const backend = await getBackend().catch(() => null);
  if (!backend) return;
  const { data } = await backend.auth.getSession();
  const user = data && data.session ? data.session.user : null;
  if (!user) {
    markSession(false);
    state.user = null;
    state.profile = null;
    renderAuth();
    return;
  }
  markSession(true);
  state.user = user;
  try {
    state.profile = await ensureProfile(backend, user);
  } catch (_) {
    state.profile = { id: user.id, handle: cleanHandle(user.name) || "user", display_name: "", bio: "" };
  }
  renderAuth();
  if (state.view === "profile") refreshFollowCounts();
}

// ---------- UI Events ----------
btnHome.addEventListener("click", () => setView("home"));
btnHeaderProfile.addEventListener("click", () => setView("profile"));
$("btn-open-studio").addEventListener("click", () => setView("studio"));
$("btn-back-profile").addEventListener("click", () => setView("profile"));

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  setView("home");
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
  btn.addEventListener("click", () => {
    state.followMode = btn.dataset.openFollows;
    document.querySelectorAll("[data-follow-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.followTab === state.followMode);
    });
    setView("follows");
  });
});

document.querySelectorAll("[data-follow-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.followMode = btn.dataset.followTab;
    document.querySelectorAll("[data-follow-tab]").forEach((b) => b.classList.toggle("active", b === btn));
    loadFollowList();
  });
});

$("btn-open-login").addEventListener("click", () => openAuthModal("login"));
$("btn-open-signup").addEventListener("click", () => openAuthModal("signup"));
authSwitchBtn.addEventListener("click", () => openAuthModal(state.authMode === "login" ? "signup" : "login"));

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAuthError();

  const email = authEmail.value.trim();
  const password = authPassword.value;
  if (!email) {
    showAuthError("Enter a valid email address.");
    return;
  }
  if (password.length < 8) {
    showAuthError("Password must be at least 8 characters.");
    return;
  }

  authSubmit.disabled = true;
  try {
    const backend = await getBackend();
    if (!backend) {
      showAuthError("Backend not connected in this static preview.");
      return;
    }

    if (state.authMode === "signup") {
      const handle = cleanHandle(authHandle.value);
      if (handle.length < 3 || handle.length > 24) {
        showAuthError("Username must be 3–24 lowercase letters, numbers, or underscores.");
        return;
      }
      const { data: taken } = await backend
        .from("profiles")
        .select("id")
        .eq("handle", handle)
        .maybeSingle();
      if (taken) {
        showAuthError("That username is already taken.");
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
      state.profile = await ensureProfile(backend, user, handle);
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
      state.profile = await ensureProfile(backend, user);
    }

    authForm.reset();
    authModal.classList.add("hidden");
    renderAuth();
    refreshFollowCounts();
  } catch (err) {
    showAuthError(friendlyAuthError(err));
  } finally {
    authSubmit.disabled = false;
  }
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => $(btn.dataset.closeModal).classList.add("hidden"));
});

authModal.addEventListener("click", (e) => {
  if (e.target === authModal) authModal.classList.add("hidden");
});

renderAuth();
setView("home");
if (hasSavedSession()) restoreSession();
