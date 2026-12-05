/* src/ui.js
 * Core initial-load UI primitives shared across the shell and lazy routes:
 * safe DOM builder, homepage icons, avatars, game cards, and lazy CSS loader.
 */

export const AVATAR_COLORS = [
  { id: "blue", c1: "#2563eb", c2: "#1e3a8a" },
  { id: "violet", c1: "#7c3aed", c2: "#4c1d95" },
  { id: "pink", c1: "#db2777", c2: "#831843" },
  { id: "orange", c1: "#ea580c", c2: "#7c2d12" },
  { id: "emerald", c1: "#059669", c2: "#064e3b" },
  { id: "cyan", c1: "#0891b2", c2: "#164e63" },
  { id: "indigo", c1: "#4f46e5", c2: "#312e81" },
  { id: "amber", c1: "#d97706", c2: "#78350f" },
];

export const ICO_PLAY = '<path d="M5.2 2.8L13.2 8L5.2 13.2V2.8Z" fill="currentColor"/>';
export const ICO_HEART_FILL = '<path d="M8 13.5L2.4 8.2A3.6 3.6 0 0 1 7.6 3.2L8 3.6L8.4 3.2A3.6 3.6 0 0 1 13.6 8.2L8 13.5Z" fill="currentColor"/>';
export const ICO_HOME = '<path d="M2.5 7.2L8 2.5L13.5 7.2V13C13.5 13.4 13.2 13.7 12.8 13.7H9.8V10.2C9.8 9.8 9.5 9.5 9.1 9.5H6.9C6.5 9.5 6.2 9.8 6.2 10.2V13.7H3.2C2.8 13.7 2.5 13.4 2.5 13V7.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>';
export const ICO_DESKTOP = '<rect x="1.8" y="2.8" width="12.4" height="8.2" rx="1.4" stroke="currentColor" stroke-width="1.4"/><path d="M5.6 13.5H10.4M8 11V13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>';

export function svgIcon(path, size = 14, cls = "") {
  const c = cls ? ` class="${cls}"` : "";
  return `<svg${c} width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true">${path || ""}</svg>`;
}

export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "cls") node.className = v;
      else if (k === "html") node.innerHTML = v;
      else if (k === "text") node.textContent = String(v);
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (k === "data") for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      else if (k in node && k !== "list" && k !== "type") node[k] = v;
      else node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const ch of children) {
    if (ch == null || ch === false) continue;
    node.append(typeof ch === "string" || typeof ch === "number" ? String(ch) : ch);
  }
  return node;
}

export function setActiveGroup(nodes, dataKey, value, attr = "aria-selected") {
  nodes.forEach((n) => {
    const active = n.dataset[dataKey] === value;
    n.classList.toggle("active", active);
    if (attr) n.setAttribute(attr, String(active));
  });
}

const cssLoads = new Map();
export function loadCss(href) {
  if (!href) return Promise.resolve();
  const existing = document.querySelector(`link[rel="stylesheet"][href="${href}"]`);
  if (existing) {
    if (existing.sheet) return Promise.resolve();
    if (!cssLoads.has(href)) {
      cssLoads.set(
        href,
        new Promise((resolve, reject) => {
          existing.addEventListener("load", resolve, { once: true });
          existing.addEventListener("error", () => { cssLoads.delete(href); reject(new Error(`Failed to load ${href}`)); }, { once: true });
        })
      );
    }
    return cssLoads.get(href);
  }
  if (!cssLoads.has(href)) {
    cssLoads.set(
      href,
      new Promise((resolve, reject) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        link.onload = resolve;
        link.onerror = () => {
          cssLoads.delete(href);
          reject(new Error(`Failed to load ${href}`));
        };
        document.head.appendChild(link);
      })
    );
  }
  return cssLoads.get(href);
}

function hashStr(str) {
  let h = 2166136261;
  const s = String(str || "u");
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function resolveAvatarColor(handle, colorId = "") {
  return (colorId && AVATAR_COLORS.find((c) => c.id === colorId)) ||
    AVATAR_COLORS[hashStr(String(handle || "u").toLowerCase()) % AVATAR_COLORS.length];
}

export function applyAvatarStyle(node, handle, colorId = "") {
  if (!node) return;
  const h = String(handle || "U");
  node.textContent = h.charAt(0).toUpperCase();
  const { c1, c2 } = resolveAvatarColor(h, colorId);
  node.style.background = `linear-gradient(135deg, ${c1}, ${c2})`;
  node.style.borderColor = "rgba(255,255,255,0.16)";
  node.style.color = "#ffffff";
}

export function formatCount(n) {
  const num = Math.max(0, Number(n || 0));
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(num));
}

let defaultCoverUrl = "";
export function proceduralCoverUrl() {
  if (!defaultCoverUrl) {
    defaultCoverUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1b202b"/><stop offset="100%" stop-color="#0f1219"/></linearGradient><radialGradient id="s" cx=".22" cy=".18" r=".85"><stop offset="0%" stop-color="rgba(255,255,255,.06)"/><stop offset="100%" stop-color="rgba(255,255,255,0)"/></radialGradient></defs><rect width="320" height="180" fill="url(#b)"/><rect width="320" height="180" fill="url(#s)"/></svg>'
    )}`;
  }
  return defaultCoverUrl;
}

export function renderGameCard(game, opts = {}) {
  const playHref = opts.href || `/play/${encodeURIComponent(game.slug)}`;
  const handle = game.creator_handle || "";
  const plays = Number(game.play_count || 0);
  const likes = Number(game.like_count || 0);

  const av = handle ? el("span", { cls: "avatar avatar-sm" }) : null;
  if (av) applyAvatarStyle(av, handle, game.creator_color || "");

  const metrics =
    plays > 0 || likes > 0
      ? el(
          "span",
          { cls: "game-card-metrics" },
          plays > 0 && el("span", { cls: "card-metric", html: `${svgIcon(ICO_PLAY, 11)}${formatCount(plays)}` }),
          likes > 0 && el("span", { cls: "card-metric", html: `${svgIcon(ICO_HEART_FILL, 11)}${formatCount(likes)}` })
        )
      : null;

  return el(
    "article",
    { cls: "game-card" },
    el(
      "a",
      { cls: "game-card-thumb", href: playHref, "aria-label": game.name },
      el("img", {
        cls: "game-card-img",
        alt: "",
        width: 480,
        height: 270,
        loading: opts.eager ? "eager" : "lazy",
        fetchpriority: opts.eager ? "high" : null,
        decoding: "async",
        src: game.thumbnail || proceduralCoverUrl(),
      }),
      el("span", { cls: "game-dim-pill", text: (game.dimension || "2d").toUpperCase() }),
      el("span", { cls: "game-play-circle", "aria-hidden": "true", html: svgIcon(ICO_PLAY, 16) })
    ),
    el(
      "div",
      { cls: "game-card-meta" },
      av && el("a", { cls: "game-card-av-link", href: `/profile/${encodeURIComponent(handle)}`, "aria-label": handle }, av),
      el(
        "div",
        { cls: "game-card-info" },
        el("a", { cls: "game-card-title", href: playHref, text: game.name }),
        (handle || metrics) &&
          el(
            "div",
            { cls: "game-card-sub" },
            handle && el("a", { cls: "game-card-creator", href: `/profile/${encodeURIComponent(handle)}`, text: handle }),
            metrics
          )
      )
    )
  );
}
