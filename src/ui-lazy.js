/* src/ui-lazy.js
 * Shared UI helpers & multi-route icons loaded ONLY by lazy routes (never on initial / load).
 */
import { el } from "./ui.js";

if (typeof document !== "undefined" && typeof __LAZY_CSS__ === "string" && __LAZY_CSS__ && !document.getElementById("ui-lazy-css")) {
  const st = document.createElement("style");
  st.id = "ui-lazy-css";
  st.textContent = __LAZY_CSS__;
  document.head.appendChild(st);
}

export const ICO_HEART = '<path d="M8 13.5L2.4 8.2A3.6 3.6 0 0 1 7.6 3.2L8 3.6L8.4 3.2A3.6 3.6 0 0 1 13.6 8.2L8 13.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>';
export const ICO_COMMENT = '<path d="M2.5 3.5H13.5V10.8H6.5L3.5 13.2V10.8H2.5V3.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>';
export const ICO_REMIX = '<circle cx="4.5" cy="3.5" r="1.8" stroke="currentColor" stroke-width="1.4"/><circle cx="11.5" cy="3.5" r="1.8" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="12.5" r="1.8" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 5.3V7C4.5 8.2 5.4 9 6.6 9H9.4C10.6 9 11.5 8.2 11.5 7V5.3M8 9V10.7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>';
export const ICO_TROPHY = '<path d="M5 2.5H11V6.5A3 3 0 0 1 5 6.5V2.5ZM5 3.5H2.8V5.5A2.2 2.2 0 0 0 5 7.5M11 3.5H13.2V5.5A2.2 2.2 0 0 1 11 7.5M8 9.5V13M5.5 13H10.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>';
export const ICO_TRASH = '<path d="M2 4H14M5.3 4V2.7A1.3 1.3 0 0 1 6.7 1.3H9.3A1.3 1.3 0 0 1 10.7 2.7V4M12.7 4L12 13.3A1.3 1.3 0 0 1 10.7 14.7H5.3A1.3 1.3 0 0 1 4 13.3L3.3 4M6.7 7.3V11.3M9.3 7.3V11.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>';
export const ICO_RESTART = '<path d="M13 8A5 5 0 1 1 11.4 4.3M13 3V6.2H9.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
export const ICO_FS = '<path d="M2.5 6V3.5C2.5 2.95 2.95 2.5 3.5 2.5H6M10 2.5H12.5C13.05 2.5 13.5 2.95 13.5 3.5V6M13.5 10V12.5C13.5 13.05 13.05 13.5 12.5 13.5H10M6 13.5H3.5C2.95 13.5 2.5 13.05 2.5 12.5V10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>';
export const ICO_X = '<path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>';

export function setFormError(node, msg) {
  node.textContent = msg || "";
  node.classList.toggle("hidden", !msg);
}

export function formatScore(v) {
  const n = Number(v);
  return Number.isFinite(n)
    ? Number.isInteger(n)
      ? n.toLocaleString()
      : n.toLocaleString(undefined, { maximumFractionDigits: 2 })
    : "0";
}

export function formatRelativeTime(iso) {
  const diff = Math.max(0, Date.now() - Date.parse(iso || ""));
  if (!Number.isFinite(diff)) return "";
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

let toastTimer = null;
export function showToast(message, kind = "info") {
  let node = document.getElementById("app-toast");
  if (!node) {
    node = el("div", { id: "app-toast", cls: "app-toast", role: "status", "aria-live": "polite" });
    document.body.appendChild(node);
  }
  clearTimeout(toastTimer);
  node.textContent = String(message || "");
  node.className = `app-toast is-visible${kind === "error" ? " is-error" : kind === "ok" ? " is-ok" : ""}`;
  toastTimer = setTimeout(() => node.classList.remove("is-visible"), 2000);
}
