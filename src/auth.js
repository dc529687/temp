/* src/auth.js
 * Lazy-loaded authentication modal (Google, GitHub, X, Email/Password, Confirm Password, Claim Username)
 * and shared username moderation/availability helpers.
 */
import { svgIcon } from "./ui.js";
import { ICO_X, setFormError } from "./ui-lazy.js";

const LEGAL_VERSION = typeof __LEGAL_VERSION__ === "string" ? __LEGAL_VERSION__ : "2026-12-05";

const HANDLE_RE = /^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/;
const PROVIDER_NAMES = { google: "Google", github: "GitHub", twitter: "X" };
const LEGAL_OK_KEY = "temp_legal_ok";

const ICO_CHECK = '<path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
const ICO_EYE = '<path d="M1.5 8C2.8 5.2 5.2 3.8 8 3.8C10.8 3.8 13.2 5.2 14.5 8C13.2 10.8 10.8 12.2 8 12.2C5.2 12.2 2.8 10.8 1.5 8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.4"/>';
const ICO_EYE_OFF = '<path d="M2 2L14 14M6.6 6.6A2 2 0 0 0 9.4 9.4M4.3 4.6C3 5.5 2.1 6.7 1.5 8C2.8 10.8 5.2 12.2 8 12.2C9.3 12.2 10.5 11.9 11.6 11.3M6.3 4C6.9 3.9 7.4 3.8 8 3.8C10.8 3.8 13.2 5.2 14.5 8C14.1 8.9 13.5 9.7 12.8 10.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>';

const AUTH_CSS =
  ".modal-foot{margin-top:14px;padding-top:12px;border-top:1px solid var(--line);display:flex;justify-content:center}" +
  ".link-btn{border:none;background:transparent;color:var(--text-muted);font:inherit;font-size:12.5px;cursor:pointer}.link-btn:hover{color:var(--text);text-decoration:underline}" +
  ".input-status-wrap{position:relative;display:flex;align-items:center}.input-status-wrap input{padding-right:36px}" +
  ".field input.input-ok{border-color:rgba(34,197,94,.7)}.field input.input-bad{border-color:rgba(248,113,113,.8)}" +
  ".handle-status{position:absolute;right:10px;display:grid;place-items:center;width:18px;height:18px;pointer-events:none}" +
  ".handle-status.is-ok{color:var(--ok)}.handle-status.is-bad{color:var(--danger)}" +
  ".handle-status.is-checking::after{content:\"\";width:12px;height:12px;border-radius:50%;border:2px solid var(--line-strong);border-top-color:var(--text-muted);animation:spin .7s linear infinite}" +
  ".pw-toggle{position:absolute;right:6px;width:28px;height:28px;border-radius:6px}" +
  ".social-wrap{margin-bottom:14px}.social-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}" +
  ".social-btn{height:36px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 8px;border-radius:8px;border:1px solid var(--line-strong);background:var(--stage);color:var(--text);font:500 13px/1 inherit;cursor:pointer;transition:background .12s,border-color .12s,opacity .12s}" +
  ".social-btn:hover{background:var(--elevated);border-color:var(--line-hover)}.social-btn:disabled{opacity:.5;cursor:not-allowed}" +
  ".auth-divider{display:flex;align-items:center;gap:10px;margin-top:14px;color:var(--text-muted);font-size:12px}.auth-divider::before,.auth-divider::after{content:\"\";flex:1;height:1px;background:var(--line)}" +
  ".legal-check{display:flex;align-items:center;justify-content:center;gap:8px;font-size:12px;line-height:1.4;color:var(--text-muted);user-select:none;padding:2px 0;text-align:center}" +
  ".legal-check label{cursor:pointer}.legal-check input{margin:0;width:15px;height:15px;flex:0 0 auto;accent-color:var(--accent);cursor:pointer}" +
  ".legal-check a,.legal-note a{color:var(--text);text-decoration:underline;text-underline-offset:2px}.legal-check a:hover,.legal-note a:hover{color:#fff}" +
  ".legal-check.is-bad{color:var(--danger)}.legal-note{margin:2px 0 0;font-size:11.5px;line-height:1.45;color:var(--text-muted);text-align:center}" +
  "@media (max-width:540px){.social-grid{gap:6px}.social-btn{font-size:12px;padding:0 6px}}";

function setInputInvalid(input, bad) {
  input.classList.toggle("input-bad", Boolean(bad));
  input.setAttribute("aria-invalid", bad ? "true" : "false");
}

const AUTH_MODAL_HTML = `
  <div id="auth-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="auth-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="auth-title">Log in</h2>
        <button id="auth-close-btn" type="button" class="icon-btn icon-close" data-close-modal="auth-modal" aria-label="Close">×</button>
      </div>
      <div id="social-auth-wrap" class="social-wrap">
        <div class="social-grid">
          <button type="button" class="social-btn" data-social="google">
            <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" fill="#4285F4"/><path d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18Z" fill="#34A853"/><path d="M3.96 10.71a5.4 5.4 0 0 1 0-3.42V4.96H.96a9 9 0 0 0 0 8.08l3-2.33Z" fill="#FBBC05"/><path d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58Z" fill="#EA4335"/></svg>
            <span>Google</span>
          </button>
          <button type="button" class="social-btn" data-social="github">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38v-1.49c-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>
            <span>GitHub</span>
          </button>
          <button type="button" class="social-btn" data-social="twitter">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M12.6 1h2.3l-5 5.7L15.8 15h-4.6l-3.6-4.7L3.5 15H1.2l5.4-6.1L.9 1h4.7l3.3 4.3L12.6 1Zm-.8 12.6h1.3L4.9 2.3H3.5l8.3 11.3Z"/></svg>
            <span>X</span>
          </button>
        </div>
        <div class="auth-divider"><span>or</span></div>
      </div>
      <form id="auth-form" class="modal-form" novalidate>
        <div id="field-handle-wrap" class="field hidden">
          <label for="auth-handle">Username</label>
          <div class="input-status-wrap">
            <input id="auth-handle" type="text" maxlength="24" autocomplete="username" spellcheck="false" />
            <span id="handle-status" class="handle-status" aria-hidden="true"></span>
          </div>
        </div>
        <div id="field-email-wrap" class="field">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" autocomplete="email" />
        </div>
        <div id="field-password-wrap" class="field">
          <label for="auth-password">Password</label>
          <div class="input-status-wrap">
            <input id="auth-password" type="password" autocomplete="current-password" />
            <button id="pw-toggle" type="button" class="icon-btn pw-toggle" aria-label="Show password" aria-pressed="false">
              ${svgIcon(ICO_EYE, 15, "eye-open")}${svgIcon(ICO_EYE_OFF, 15, "eye-closed hidden")}
            </button>
          </div>
        </div>
        <div id="field-confirm-wrap" class="field hidden">
          <label for="auth-password-confirm">Confirm password</label>
          <div class="input-status-wrap">
            <input id="auth-password-confirm" type="password" autocomplete="new-password" />
            <button id="pw-confirm-toggle" type="button" class="icon-btn pw-toggle" aria-label="Show password" aria-pressed="false">
              ${svgIcon(ICO_EYE, 15, "eye-open")}${svgIcon(ICO_EYE_OFF, 15, "eye-closed hidden")}
            </button>
          </div>
        </div>
        <div id="auth-legal-check-wrap" class="legal-check hidden">
          <input id="auth-legal-check" type="checkbox" aria-labelledby="auth-legal-text" />
          <span id="auth-legal-text"><label for="auth-legal-check">I'm 13+ and agree to the</label> <a href="/terms" target="_blank" rel="noopener">Terms</a> &amp; <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a></span>
        </div>
        <p id="auth-error" class="form-error hidden" role="alert"></p>
        <button id="auth-submit" type="submit" class="h-btn h-btn-solid btn-full">Log in</button>
        <p id="auth-legal-note" class="legal-note">By continuing, you agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> &amp; <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</p>
      </form>
      <div class="modal-foot"><button id="auth-switch-btn" type="button" class="link-btn">Sign up</button></div>
    </div>
  </div>
`;

export const normalizeHandle = (raw) => (raw || "").trim().toLowerCase();
export const isHandleValid = (h) => HANDLE_RE.test(h) && !h.includes("__");

function renderHandleStatus(inputEl, statusEl, status) {
  inputEl.classList.remove("input-ok", "input-bad");
  inputEl.setAttribute("aria-invalid", "false");
  statusEl.className = "handle-status";
  statusEl.innerHTML = "";
  if (status === "checking") statusEl.classList.add("is-checking");
  else if (status === "available") {
    inputEl.classList.add("input-ok");
    statusEl.classList.add("is-ok");
    statusEl.innerHTML = svgIcon(ICO_CHECK, 16);
  } else if (status === "taken" || status === "blocked" || status === "invalid") {
    setInputInvalid(inputEl, true);
    statusEl.classList.add("is-bad");
    statusEl.innerHTML = svgIcon(ICO_X, 15);
  }
}

async function checkHandleApi(candidate) {
  try {
    const res = await fetch("/api/check-handle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidate }),
    });
    const body = await res.json().catch(() => ({}));
    return body.status || "error";
  } catch {
    return "error";
  }
}

export function createHandleChecker(inputEl, statusEl, { getIgnore = () => "", onChange } = {}) {
  let timer = null;
  let seq = 0;
  let lastChecked = "";
  let lastStatus = "idle";

  const reset = () => {
    clearTimeout(timer);
    seq++;
    lastChecked = "";
    lastStatus = "idle";
    renderHandleStatus(inputEl, statusEl, "idle");
  };

  async function run(candidate) {
    const cur = ++seq;
    if (!candidate) {
      lastChecked = "";
      lastStatus = "idle";
      renderHandleStatus(inputEl, statusEl, "idle");
      return "idle";
    }
    if (!isHandleValid(candidate)) {
      lastChecked = candidate;
      lastStatus = "invalid";
      renderHandleStatus(inputEl, statusEl, "invalid");
      return "invalid";
    }
    lastStatus = "checking";
    renderHandleStatus(inputEl, statusEl, "checking");
    const status = await checkHandleApi(candidate);
    if (cur !== seq) return lastStatus;
    lastChecked = candidate;
    lastStatus = status;
    renderHandleStatus(inputEl, statusEl, status);
    return status;
  }

  function onInput() {
    clearTimeout(timer);
    const raw = inputEl.value;
    const clean = normalizeHandle(raw);
    if (raw !== clean) {
      const pos = inputEl.selectionStart;
      inputEl.value = clean;
      if (pos != null) inputEl.setSelectionRange(Math.min(pos, clean.length), Math.min(pos, clean.length));
    }
    onChange?.(clean);
    if (!clean || clean === getIgnore()) return reset();
    if (clean.length < 3) {
      seq++;
      lastChecked = "";
      lastStatus = "idle";
      renderHandleStatus(inputEl, statusEl, "idle");
      return;
    }
    if (!isHandleValid(clean)) {
      seq++;
      lastChecked = clean;
      lastStatus = "invalid";
      renderHandleStatus(inputEl, statusEl, "invalid");
      return;
    }
    renderHandleStatus(inputEl, statusEl, "checking");
    timer = setTimeout(() => run(clean), 400);
  }

  inputEl.addEventListener("input", onInput);
  return {
    reset,
    run,
    onInput,
    ensureAvailable: async (handle) => (lastChecked === handle && lastStatus === "available" ? "available" : run(handle)),
  };
}

export async function claimOrUpdateHandle(getAccessToken, endpoint, payload) {
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in required.");
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.profile) throw new Error(body.error || "Not available.");
  return body.profile;
}

function friendlyAuthError(err, provider) {
  if (!err) return "Try again.";
  const code = err.code || "";
  if (code === "PROVIDER_NOT_FOUND") return `${PROVIDER_NAMES[provider] || "Provider"} unavailable.`;
  if (code === "INVALID_EMAIL_OR_PASSWORD") return "Wrong email or password.";
  if (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") return "Email already exists.";
  if (code === "PASSWORD_TOO_SHORT") return "8+ characters.";
  if (code === "WRITE_CONFLICT") return "Username taken.";
  return String(err.message || "Try again.");
}

function suggestHandle(user) {
  const seed = user?.name || (user?.email || "").split("@")[0] || "";
  const cleaned = seed.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
  return isHandleValid(cleaned) ? cleaned : "";
}

let ctx = null;
let initialized = false;
let authMode = "login";
let dom = {};
let checker = null;

const $ = (id) => document.getElementById(id);

function setFieldVisible(inputEl, toggleEl, show) {
  inputEl.type = show ? "text" : "password";
  toggleEl.setAttribute("aria-pressed", String(show));
  toggleEl.setAttribute("aria-label", show ? "Hide password" : "Show password");
  toggleEl.querySelector(".eye-open").classList.toggle("hidden", show);
  toggleEl.querySelector(".eye-closed").classList.toggle("hidden", !show);
}

function setLegalCarryover(accepted) {
  try {
    accepted ? sessionStorage.setItem(LEGAL_OK_KEY, LEGAL_VERSION) : sessionStorage.removeItem(LEGAL_OK_KEY);
  } catch (_) {}
}

function hasLegalCarryover() {
  try {
    return sessionStorage.getItem(LEGAL_OK_KEY) === LEGAL_VERSION;
  } catch {
    return false;
  }
}

export function initAuth(bridge) {
  ctx = bridge;
  if (initialized) return;
  initialized = true;

  if (!$("auth-legal-css")) {
    const st = document.createElement("style");
    st.id = "auth-legal-css";
    st.textContent = AUTH_CSS;
    document.head.appendChild(st);
  }

  const wrap = document.createElement("div");
  wrap.innerHTML = AUTH_MODAL_HTML;
  document.body.appendChild(wrap.firstElementChild);

  dom = {
    title: $("auth-title"),
    closeBtn: $("auth-close-btn"),
    socialWrap: $("social-auth-wrap"),
    socialBtns: document.querySelectorAll("[data-social]"),
    form: $("auth-form"),
    handleWrap: $("field-handle-wrap"),
    emailWrap: $("field-email-wrap"),
    passwordWrap: $("field-password-wrap"),
    confirmWrap: $("field-confirm-wrap"),
    handle: $("auth-handle"),
    handleStatus: $("handle-status"),
    email: $("auth-email"),
    password: $("auth-password"),
    pwToggle: $("pw-toggle"),
    passwordConfirm: $("auth-password-confirm"),
    pwConfirmToggle: $("pw-confirm-toggle"),
    legalCheckWrap: $("auth-legal-check-wrap"),
    legalCheck: $("auth-legal-check"),
    legalNote: $("auth-legal-note"),
    error: $("auth-error"),
    submit: $("auth-submit"),
    switchBtn: $("auth-switch-btn"),
  };

  checker = createHandleChecker(dom.handle, dom.handleStatus);
  ctx.registerModal("auth-modal", { canClose: () => authMode !== "claim-handle" });

  dom.email.addEventListener("input", () => setInputInvalid(dom.email, false));
  dom.password.addEventListener("input", () => {
    setInputInvalid(dom.password, false);
    setInputInvalid(dom.passwordConfirm, false);
  });
  dom.passwordConfirm.addEventListener("input", () => setInputInvalid(dom.passwordConfirm, false));
  dom.legalCheck.addEventListener("change", () => {
    dom.legalCheckWrap.classList.remove("is-bad");
    dom.legalCheck.setAttribute("aria-invalid", "false");
  });
  dom.pwToggle.addEventListener("click", () => setFieldVisible(dom.password, dom.pwToggle, dom.password.type === "password"));
  dom.pwConfirmToggle.addEventListener("click", () =>
    setFieldVisible(dom.passwordConfirm, dom.pwConfirmToggle, dom.passwordConfirm.type === "password")
  );
  dom.switchBtn.addEventListener("click", () =>
    authMode === "claim-handle" ? ctx.onSignedOut() : openAuthModal(authMode === "login" ? "signup" : "login")
  );

  dom.socialBtns.forEach((btn) =>
    btn.addEventListener("click", async () => {
      const provider = btn.dataset.social;
      setFormError(dom.error, "");
      dom.socialBtns.forEach((b) => (b.disabled = true));
      try {
        const backend = await ctx.getBackend();
        if (!backend) return setFormError(dom.error, "Not connected.");
        setLegalCarryover(authMode === "signup" && dom.legalCheck.checked);
        ctx.setOAuthPending(true);
        const { data, error } = await backend.auth.signIn.social({ provider, callbackURL: `${location.origin}/` });
        if (error || !data?.url) {
          ctx.setOAuthPending(false);
          setLegalCarryover(false);
          return setFormError(dom.error, friendlyAuthError(error || { code: "PROVIDER_NOT_FOUND" }, provider));
        }
        window.location.assign(data.url);
      } catch (err) {
        ctx.setOAuthPending(false);
        setLegalCarryover(false);
        setFormError(dom.error, friendlyAuthError(err, provider));
      } finally {
        dom.socialBtns.forEach((b) => (b.disabled = false));
      }
    })
  );

  dom.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setFormError(dom.error, "");
    dom.submit.disabled = true;
    try {
      const backend = await ctx.getBackend();
      if (!backend) return setFormError(dom.error, "Not connected.");

      const requireConsent = () => {
        if (dom.legalCheck.checked) return true;
        dom.legalCheckWrap.classList.add("is-bad");
        dom.legalCheck.setAttribute("aria-invalid", "true");
        dom.legalCheck.focus();
        setFormError(dom.error, "Accept Terms & Privacy to continue.");
        return false;
      };

      if (authMode === "claim-handle") {
        const handle = normalizeHandle(dom.handle.value);
        if ((await checker.ensureAvailable(handle)) !== "available") return setFormError(dom.error, "Username not available.");
        if (!requireConsent()) return;
        const profile = await claimOrUpdateHandle(ctx.getAccessToken, "/api/claim-handle", {
          handle,
          acceptedTerms: true,
          termsVersion: LEGAL_VERSION,
        });
        setLegalCarryover(false);
        dom.form.reset();
        ctx.closeModal("auth-modal", true);
        ctx.onSignedIn(ctx.getUser(), profile);
        return;
      }

      let signupHandle = "";
      if (authMode === "signup") {
        const handle = normalizeHandle(dom.handle.value);
        if ((await checker.ensureAvailable(handle)) !== "available") return setFormError(dom.error, "Username not available.");
        signupHandle = handle;
      }

      const email = dom.email.value.trim();
      const password = dom.password.value;
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setInputInvalid(dom.email, true);
        return setFormError(dom.error, "Invalid email.");
      }
      if (password.length < 8) {
        setInputInvalid(dom.password, true);
        return setFormError(dom.error, "8+ characters.");
      }
      if (authMode === "signup") {
        if (dom.passwordConfirm.value !== password) {
          setInputInvalid(dom.passwordConfirm, true);
          dom.passwordConfirm.focus();
          return setFormError(dom.error, "Passwords do not match.");
        }
        if (!requireConsent()) return;
      }

      let user = null;
      let profile = null;
      if (authMode === "signup") {
        const { data, error } = await backend.auth.signUp.email({ email, password, name: signupHandle });
        if (error) return setFormError(dom.error, friendlyAuthError(error));
        const signInData = data?.session ? null : (await backend.auth.signIn.email({ email, password })).data || null;
        user = data?.user || data?.session?.user || signInData?.user || signInData?.session?.user;
        if (!user) return setFormError(dom.error, "Check your email.");
        profile = await claimOrUpdateHandle(ctx.getAccessToken, "/api/claim-handle", {
          handle: signupHandle,
          acceptedTerms: true,
          termsVersion: LEGAL_VERSION,
        });
      } else {
        const { data, error } = await backend.auth.signIn.email({ email, password });
        if (error) return setFormError(dom.error, friendlyAuthError(error));
        user = data?.user || data?.session?.user;
        if (!user) return setFormError(dom.error, "Try again.");
        const { data: prof } = await backend.from("profiles").select("id, handle, avatar_color").eq("id", user.id).maybeSingle();
        profile = prof || null;
        if (!profile) {
          dom.form.reset();
          ctx.onSignedIn(user, null);
          return openAuthModal("claim-handle");
        }
      }

      dom.form.reset();
      ctx.closeModal("auth-modal", true);
      ctx.onSignedIn(user, profile);
    } catch (err) {
      setFormError(dom.error, friendlyAuthError(err));
    } finally {
      dom.submit.disabled = false;
    }
  });
}

export function openAuthModal(mode, errObj = null) {
  checker.reset();
  authMode = mode === "signup" || mode === "claim-handle" ? mode : "login";
  const isSignup = authMode === "signup";
  const isClaim = authMode === "claim-handle";
  const needsCheckbox = isSignup || isClaim;

  dom.title.textContent = isClaim ? "Username" : isSignup ? "Sign up" : "Log in";
  dom.submit.textContent = isClaim ? "Continue" : isSignup ? "Sign up" : "Log in";
  dom.switchBtn.textContent = isClaim ? "Log out" : isSignup ? "Log in" : "Sign up";

  dom.closeBtn.classList.toggle("hidden", isClaim);
  dom.socialWrap.classList.toggle("hidden", isClaim);
  dom.handleWrap.classList.toggle("hidden", !needsCheckbox);
  dom.emailWrap.classList.toggle("hidden", isClaim);
  dom.passwordWrap.classList.toggle("hidden", isClaim);
  dom.confirmWrap.classList.toggle("hidden", !isSignup);
  dom.legalCheckWrap.classList.toggle("hidden", !needsCheckbox);
  dom.legalNote.classList.toggle("hidden", needsCheckbox);
  dom.legalCheckWrap.classList.remove("is-bad");
  dom.legalCheck.setAttribute("aria-invalid", "false");
  dom.legalCheck.checked = isClaim ? hasLegalCarryover() : false;

  dom.password.autocomplete = isSignup ? "new-password" : "current-password";
  dom.passwordConfirm.value = "";
  setFieldVisible(dom.password, dom.pwToggle, false);
  setFieldVisible(dom.passwordConfirm, dom.pwConfirmToggle, false);
  setInputInvalid(dom.email, false);
  setInputInvalid(dom.password, false);
  setInputInvalid(dom.passwordConfirm, false);
  setFormError(dom.error, errObj ? friendlyAuthError(errObj) : "");
  ctx.getBackend().catch(() => {});

  if (isClaim) {
    const suggested = suggestHandle(ctx.getUser());
    dom.handle.value = suggested;
    ctx.openModal("auth-modal", dom.handle);
    if (suggested) checker.run(suggested);
  } else if (isSignup) {
    ctx.openModal("auth-modal", dom.handle);
    if (dom.handle.value) checker.onInput();
  } else {
    ctx.openModal("auth-modal", dom.email);
  }
}
