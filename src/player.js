/* src/player.js
 * Fast, icon-first public Game Player (/play/:slug): zero-waterfall prefetch,
 * non-blocking social/rail loading, strict 3s play count, Likes, Comments, Remixes, Leaderboards.
 */
import {
  buildGameHtml,
  createGameIframe,
  decodeStored,
  destroyGameIframe,
  loadGameSave,
  loadRuntimeJs,
  persistGameSave,
  preconnectThree,
} from "./engine.js";
import { applyAvatarStyle, el, formatCount, ICO_PLAY, proceduralCoverUrl, setActiveGroup, svgIcon } from "./ui.js";
import {
  formatRelativeTime,
  formatScore,
  ICO_COMMENT,
  ICO_FS,
  ICO_HEART,
  ICO_REMIX,
  ICO_RESTART,
  ICO_TRASH,
  ICO_TROPHY,
  showToast,
} from "./ui-lazy.js";

const ICO_PAUSE = '<rect x="3.5" y="3" width="3.2" height="10" rx="1" fill="currentColor"/><rect x="9.3" y="3" width="3.2" height="10" rx="1" fill="currentColor"/>';
const ICO_SHARE = '<path d="M6.5 9.5L9.5 6.5M7 4.5L8.2 3.3A2.8 2.8 0 0 1 12.2 7.3L11 8.5M9 11.5L7.8 12.7A2.8 2.8 0 0 1 3.8 8.7L5 7.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
const ICO_ARROW = '<path d="M3 8H13M9 4L13 8L9 12" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';

const PLAYER_HTML = `
  <div class="play-page">
    <div class="play-primary">
      <div id="play-stage-wrap" class="play-stage-wrap">
        <div id="play-stage" class="play-stage"></div>
        <div class="play-toolbar">
          <div class="play-toolbar-left">
            <button id="pl-restart" type="button" class="icon-btn play-icon-btn" aria-label="Restart" title="Restart">${svgIcon(ICO_RESTART, 15)}</button>
            <button id="pl-pause" type="button" class="icon-btn play-icon-btn" aria-label="Pause" aria-pressed="false" title="Pause">
              <span id="pl-ico-pause">${svgIcon(ICO_PAUSE, 14)}</span>
              <span id="pl-ico-play" class="hidden">${svgIcon(ICO_PLAY, 14)}</span>
            </button>
            <button id="pl-mute" type="button" class="icon-btn play-icon-btn" aria-label="Mute" aria-pressed="false" title="Sound">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 6H5.5L9.5 3V13L5.5 10H2.5V6Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path id="pl-mute-waves" d="M11.8 5.5C12.8 6.8 12.8 9.2 11.8 10.5M13.5 3.8C15 6.1 15 9.9 13.5 12.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            </button>
          </div>
          <div class="play-toolbar-right">
            <button id="pl-share" type="button" class="icon-btn play-icon-btn" aria-label="Copy link" title="Copy link">${svgIcon(ICO_SHARE, 15)}</button>
            <button id="pl-fs" type="button" class="icon-btn play-icon-btn" aria-label="Fullscreen" aria-pressed="false" title="Fullscreen">${svgIcon(ICO_FS, 15)}</button>
          </div>
        </div>
      </div>

      <div class="play-details">
        <div class="play-title-row">
          <h1 id="pl-title" class="play-title"></h1>
          <span id="pl-dim" class="game-dim-pill is-inline">2D</span>
          <a id="pl-remix-origin" class="remix-origin-pill hidden" href="/">${svgIcon(ICO_REMIX, 12)}<span id="pl-remix-origin-name"></span></a>
        </div>
        <div class="play-creator-bar">
          <div class="play-creator-left">
            <a id="pl-creator-link" class="play-creator-link" href="/">
              <span id="pl-creator-av" class="avatar avatar-md"></span>
              <span id="pl-creator-handle" class="play-creator-handle"></span>
            </a>
            <button id="pl-follow-btn" type="button" class="h-btn h-btn-solid hidden">Follow</button>
          </div>
          <div class="play-social-actions">
            <span id="pl-best-pill" class="play-stat-pill is-best hidden" title="Personal best" aria-label="Personal best">${svgIcon(ICO_TROPHY, 13)}<span id="pl-best-score">0</span></span>
            <span class="play-stat-pill" title="Plays" aria-label="Plays">${svgIcon(ICO_PLAY, 13)}<span id="pl-plays-count">0</span></span>
            <button id="pl-like-btn" type="button" class="action-pill" aria-label="Like" aria-pressed="false" title="Like">${svgIcon(ICO_HEART, 14, "heart-ico")}<span id="pl-like-count">0</span></button>
            <button id="pl-remix-btn" type="button" class="action-pill" aria-label="Remix" title="Remix">${svgIcon(ICO_REMIX, 14)}<span id="pl-remix-count">0</span></button>
          </div>
        </div>
      </div>

      <section class="play-community" aria-label="Community">
        <div class="community-head">
          <div class="segmented" role="tablist" aria-label="Community">
            <button type="button" class="seg-btn active" data-ctab="comments" role="tab" aria-selected="true" aria-controls="panel-comments">${svgIcon(ICO_COMMENT, 13)}<span>Comments</span><span id="pl-comments-count" class="tab-count">0</span></button>
            <button id="pl-tab-leaderboard" type="button" class="seg-btn" data-ctab="leaderboard" role="tab" aria-selected="false" aria-controls="panel-leaderboard">${svgIcon(ICO_TROPHY, 13)}<span>Leaderboard</span><span id="pl-board-count" class="tab-count">0</span></button>
          </div>
        </div>
        <div id="panel-comments" class="community-panel" role="tabpanel">
          <form id="pl-comment-form" class="comment-form" novalidate>
            <span id="pl-comment-av" class="avatar avatar-sm hidden"></span>
            <input id="pl-comment-input" class="comment-input" type="text" maxlength="500" autocomplete="off" aria-label="Comment" />
            <button id="pl-comment-send" type="submit" class="icon-btn comment-send-btn" aria-label="Send" disabled>${svgIcon(ICO_ARROW, 14)}</button>
          </form>
          <div id="pl-comments-list" class="comments-list"></div>
        </div>
        <div id="panel-leaderboard" class="community-panel hidden" role="tabpanel">
          <div id="pl-board-list" class="board-list"></div>
        </div>
      </section>
    </div>
    <aside id="play-rail" class="play-rail hidden" aria-label="Games"><div id="play-rail-list" class="play-rail-list"></div></aside>
  </div>
`;

let ctx = null, initialized = false, activeFrame = null, activeGame = null;
let comments = [], leaderboard = [], communityTab = "comments", loadSeq = 0, lastBoardFetchAt = 0, socialStartedAt = 0;
let isPaused = false, isMuted = false, isFs = false, playCountTimer = null, pendingScore = null;
let playReady = false, playActiveSince = 0, playAccumMs = 0, playSessionRecorded = false, playTickTimer = null;
const sessionCountedSlugs = new Set();
let dom = {};

const $ = (id) => document.getElementById(id);
const postFrame = (msg) => activeFrame?.contentWindow?.postMessage({ __studioHost: true, ...msg }, "*");
const clearPlayTimer = () => { clearTimeout(playCountTimer); playCountTimer = null; };
const isLeaderboardEnabled = () => activeGame?.leaderboard_enabled !== false;
const playSaveScope = () => `play_${ctx?.getSessionUid?.() || "guest"}`;

function isActivelyPlaying() {
  return Boolean(activeGame?.id && playReady && !isPaused && document.visibilityState === "visible" && ctx?.getUser?.() && ctx?.getProfile?.());
}

function stopPlayTick() {
  if (playTickTimer) { clearTimeout(playTickTimer); playTickTimer = null; }
}

function flushPlayHeartbeat(force = false) {
  const targetId = activeGame?.id;
  if (!targetId || !ctx?.getUser?.() || !ctx?.getProfile?.()) return;
  const now = performance.now();
  const totalMs = playAccumMs + (playActiveSince ? Math.max(0, now - playActiveSince) : 0);
  if (!playSessionRecorded) {
    if (totalMs < 3000) return;
    const delta = Math.min(60, Math.max(1, Math.round(totalMs / 1000)));
    playAccumMs = 0;
    playActiveSince = isActivelyPlaying() ? now : 0;
    playSessionRecorded = true;
    ctx.getBackend().then((b) => b?.rpc("record_user_play_heartbeat", { p_project_id: targetId, p_delta_seconds: delta, p_is_new_session: true })).catch(() => {});
    return;
  }
  const threshold = force ? 1000 : 15000;
  if (totalMs < threshold) return;
  const delta = Math.min(60, Math.max(1, Math.round(totalMs / 1000)));
  playAccumMs = 0;
  playActiveSince = isActivelyPlaying() ? now : 0;
  ctx.getBackend().then((b) => b?.rpc("record_user_play_heartbeat", { p_project_id: targetId, p_delta_seconds: delta, p_is_new_session: false })).catch(() => {});
}

function syncPlayClock() {
  const active = isActivelyPlaying();
  if (active) {
    if (!playActiveSince) playActiveSince = performance.now();
    if (!playTickTimer) {
      const elapsed = playAccumMs + Math.max(0, performance.now() - playActiveSince);
      const target = playSessionRecorded ? 15000 : 3000;
      playTickTimer = setTimeout(() => {
        playTickTimer = null;
        flushPlayHeartbeat(false);
        if (isActivelyPlaying()) syncPlayClock();
      }, Math.max(50, target - elapsed));
    }
  } else {
    if (playActiveSince) {
      playAccumMs += Math.max(0, performance.now() - playActiveSince);
      playActiveSince = 0;
    }
    stopPlayTick();
    flushPlayHeartbeat(true);
  }
}

function scheduleStrictPlayCount(slug, seq) {
  clearPlayTimer();
  if (!slug || sessionCountedSlugs.has(slug) || activeGame?.status !== "published") return;
  playCountTimer = setTimeout(async () => {
    playCountTimer = null;
    if (seq !== loadSeq || activeGame?.slug !== slug) return;
    if (document.visibilityState !== "visible") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && seq === loadSeq) scheduleStrictPlayCount(slug, seq);
      }, { once: true });
      return;
    }
    sessionCountedSlugs.add(slug);
    try {
      const headers = {};
      if (ctx?.getUser?.()) {
        const tok = await ctx.getAccessToken();
        if (tok) headers.Authorization = `Bearer ${tok}`;
      }
      const res = await fetch(`/api/play/${encodeURIComponent(slug)}/view`, { method: "POST", headers });
      const body = res.ok ? await res.json().catch(() => null) : null;
      if (body && Number.isFinite(body.play_count) && seq === loadSeq && activeGame?.slug === slug) {
        activeGame.play_count = body.play_count;
        dom.playsCount.textContent = formatCount(body.play_count);
      }
    } catch (_) {}
  }, 3000);
}

function setPaused(next) {
  isPaused = Boolean(next);
  dom.pause.setAttribute("aria-pressed", String(isPaused));
  dom.pause.setAttribute("aria-label", isPaused ? "Play" : "Pause");
  dom.icoPause.classList.toggle("hidden", isPaused);
  dom.icoPlay.classList.toggle("hidden", !isPaused);
  postFrame({ type: "pause", paused: isPaused });
  syncPlayClock();
}

function setMuted(next) {
  isMuted = Boolean(next);
  dom.mute.setAttribute("aria-pressed", String(isMuted));
  dom.mute.setAttribute("aria-label", isMuted ? "Unmute" : "Mute");
  dom.muteWaves.style.opacity = isMuted ? "0.2" : "1";
  postFrame({ type: "mute", muted: isMuted });
}

function setFullscreen(next) {
  isFs = Boolean(next);
  dom.stageWrap.classList.toggle("is-fullscreen", isFs);
  ctx?.setAppFullscreen(isFs);
  dom.fs.setAttribute("aria-pressed", String(isFs));
}

function renderFollowButton(creator) {
  if (!creator?.id) return dom.followBtn.classList.add("hidden");
  const isSelf = Boolean(ctx?.getUser?.()?.id && ctx.getUser().id === creator.id);
  dom.followBtn.classList.remove("hidden");
  const on = !isSelf && Boolean(creator.is_following);
  dom.followBtn.textContent = on ? "Following" : "Follow";
  dom.followBtn.className = `h-btn ${on ? "h-btn-ghost is-following" : "h-btn-solid"}`;
  dom.followBtn.disabled = isSelf;
}

function renderLikeButton() {
  if (!activeGame) return;
  const liked = Boolean(activeGame.is_liked);
  dom.likeBtn.classList.toggle("is-liked", liked);
  dom.likeBtn.setAttribute("aria-pressed", String(liked));
  dom.likeCount.textContent = formatCount(activeGame.like_count || 0);
}

function renderBestScore() {
  const raw = activeGame?.user_best_score;
  const has = raw !== null && raw !== undefined && Number.isFinite(Number(raw));
  dom.bestPill.classList.toggle("hidden", !has);
  if (has) dom.bestScore.textContent = formatScore(raw);
}

function syncLeaderboardVisibility() {
  const enabled = isLeaderboardEnabled();
  dom.lbTabBtn.classList.toggle("hidden", !enabled);
  if (!enabled && communityTab === "leaderboard") setCommunityTab("comments");
}

function syncCommentComposer() {
  const prof = ctx?.getProfile?.();
  dom.commentAv.classList.toggle("hidden", !prof);
  if (prof) applyAvatarStyle(dom.commentAv, prof.handle, prof.avatar_color || "");
}

async function refreshLeaderboardLive() {
  if (!activeGame?.id || !isLeaderboardEnabled()) return;
  const targetId = activeGame.id;
  const seq = loadSeq;
  lastBoardFetchAt = Date.now();
  if (ctx?.getUser?.()) {
    const backend = await ctx.getBackend().catch(() => null);
    if (!backend || seq !== loadSeq || activeGame?.id !== targetId) return;
    const { data, error } = await backend.rpc("get_project_leaderboard", { p_project_id: targetId, p_limit: 20 });
    if (!error && Array.isArray(data) && seq === loadSeq && activeGame?.id === targetId) {
      leaderboard = data;
      renderLeaderboard();
    }
    return;
  }
  const res = await fetch(`/api/play/${encodeURIComponent(activeGame.slug)}/social`).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) : null;
  if (body && Array.isArray(body.leaderboard) && seq === loadSeq && activeGame?.id === targetId) {
    leaderboard = body.leaderboard;
    renderLeaderboard();
  }
}

function setCommunityTab(tab) {
  const enabled = isLeaderboardEnabled();
  communityTab = tab === "leaderboard" && enabled ? "leaderboard" : "comments";
  setActiveGroup(dom.cTabs, "ctab", communityTab);
  dom.panelComments.classList.toggle("hidden", communityTab !== "comments");
  dom.panelBoard.classList.toggle("hidden", !enabled || communityTab !== "leaderboard");
  if (communityTab === "leaderboard" && Date.now() - lastBoardFetchAt > 8000) refreshLeaderboardLive();
}

function renderComments() {
  dom.commentsCount.textContent = formatCount(Math.max(comments.length, Number(activeGame?.comment_count || 0)));
  dom.commentsList.innerHTML = "";
  if (!comments.length) return;
  const viewer = ctx?.getUser?.();
  const ownerId = activeGame?.creator?.id || "";
  const frag = document.createDocumentFragment();
  for (const c of comments) {
    const av = el("span", { cls: "avatar avatar-sm" });
    applyAvatarStyle(av, c.author_handle, c.author_color || "");
    const canDel = Boolean(viewer && (viewer.id === c.author_id || viewer.id === ownerId));
    const delBtn = canDel
      ? el("button", {
          type: "button",
          cls: "icon-btn comment-del",
          "aria-label": "Delete",
          html: svgIcon(ICO_TRASH, 13),
          on: {
            click: async () => {
              delBtn.disabled = true;
              const backend = await ctx.getBackend().catch(() => null);
              if (!backend) { delBtn.disabled = false; return; }
              const { data, error } = await backend.rpc("delete_project_comment", { p_comment_id: c.id });
              if (!error) {
                const r = Array.isArray(data) ? data[0] : data;
                comments = comments.filter((x) => x.id !== c.id);
                if (activeGame && r) activeGame.comment_count = Number(r.comment_count || 0);
                renderComments();
              } else delBtn.disabled = false;
            },
          },
        })
      : null;

    frag.appendChild(
      el(
        "div",
        { cls: "comment-row" },
        el("a", { href: `/profile/${encodeURIComponent(c.author_handle)}` }, av),
        el(
          "div",
          { cls: "comment-body" },
          el(
            "div",
            { cls: "comment-meta" },
            el("a", { cls: "comment-author", href: `/profile/${encodeURIComponent(c.author_handle)}`, text: c.author_handle }),
            el("span", { cls: "comment-time", text: formatRelativeTime(c.created_at) })
          ),
          el("p", { cls: "comment-text", text: c.body })
        ),
        delBtn
      )
    );
  }
  dom.commentsList.appendChild(frag);
}

function renderLeaderboard() {
  const enabled = isLeaderboardEnabled();
  dom.boardCount.textContent = formatCount(enabled ? leaderboard.length : 0);
  dom.boardList.innerHTML = "";
  const viewer = ctx?.getUser?.();
  if (!enabled || !leaderboard.length) return;
  const frag = document.createDocumentFragment();
  for (const e of leaderboard) {
    const r = Number(e.rank || 0);
    const av = el("span", { cls: "avatar avatar-sm" });
    applyAvatarStyle(av, e.handle, e.avatar_color || "");
    frag.appendChild(
      el(
        "div",
        { cls: `board-row${viewer?.id === e.user_id ? " is-self" : ""}` },
        el("span", { cls: `board-rank${r === 1 ? " is-gold" : r === 2 ? " is-silver" : r === 3 ? " is-bronze" : ""}`, text: String(r) }),
        el("a", { cls: "board-user", href: `/profile/${encodeURIComponent(e.handle)}` }, av, el("span", { text: e.handle })),
        el("strong", { cls: "board-score", text: formatScore(e.score) })
      )
    );
  }
  dom.boardList.appendChild(frag);
}

function renderRail(games, currentSlug) {
  dom.railList.innerHTML = "";
  const items = (games || []).filter((g) => g.slug !== currentSlug).slice(0, 8);
  dom.rail.classList.toggle("hidden", !items.length);
  if (!items.length) return;
  const frag = document.createDocumentFragment();
  for (const g of items) {
    frag.appendChild(
      el(
        "a",
        { cls: "rail-card", href: `/play/${encodeURIComponent(g.slug)}` },
        el(
          "div",
          { cls: "rail-thumb" },
          el("img", { src: g.thumbnail || proceduralCoverUrl(), alt: "", loading: "lazy", decoding: "async" }),
          el("span", { cls: "game-dim-pill", text: (g.dimension || "2d").toUpperCase() })
        ),
        el("div", { cls: "rail-body" }, el("div", { cls: "rail-title", text: g.name }), el("div", { cls: "rail-sub", text: g.creator_handle || "" }))
      )
    );
  }
  dom.railList.appendChild(frag);
}

async function handleScoreSubmission(score) {
  if (!activeGame?.id) return;
  if (!ctx?.getUser?.() || !ctx?.getProfile?.()) {
    pendingScore = pendingScore == null ? score : Math.max(pendingScore, score);
    return;
  }
  const targetId = activeGame.id;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend) { postFrame({ type: "scoreErr" }); return; }
  const { data, error } = await backend.rpc("submit_project_score", { p_project_id: targetId, p_score: score });
  if (error) {
    console.warn("[score]", error.message || error);
    postFrame({ type: "scoreErr" });
    return;
  }
  if (activeGame?.id !== targetId) return;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return;
  if (row.score !== null && row.score !== undefined && Number.isFinite(Number(row.score))) {
    activeGame.user_best_score = Number(row.score);
    renderBestScore();
    postFrame({ type: "bestScore", score: activeGame.user_best_score });
  }
  if (typeof row.leaderboard_enabled === "boolean" && activeGame.leaderboard_enabled !== row.leaderboard_enabled) {
    activeGame.leaderboard_enabled = row.leaderboard_enabled;
    syncLeaderboardVisibility();
  }
  if (row.leaderboard_enabled && row.leaderboard_improved) {
    const shown = row.leaderboard_score ?? row.score;
    showToast(row.rank ? `#${row.rank} · ${formatScore(shown)}` : `Best · ${formatScore(shown)}`, "ok");
    await refreshLeaderboardLive();
  } else if (row.improved) {
    showToast(`Best · ${formatScore(row.score)}`, "ok");
  } else if (row.leaderboard_enabled && !leaderboard.length) {
    await refreshLeaderboardLive();
  }
}

async function fetchGameBundle(slug) {
  if (ctx?.getUser?.()) {
    const backend = await ctx.getBackend().catch(() => null);
    if (backend) {
      const { data, error } = await backend.rpc("get_playable_game", { p_slug: slug });
      if (!error && data) {
        return {
          ...data,
          scenes: (data.scenes || []).map((s) => ({ ...s, code: decodeStored("scene", s.code) })),
          assets: (data.assets || []).map((a) => ({ ...a, content: decodeStored(a.kind, a.content) })),
        };
      }
    }
  }
  const pre = await ctx?.consumePrefetch?.(`play:${slug}`);
  if (pre?.game) return pre.game;
  const res = await fetch(`/api/play/${encodeURIComponent(slug)}`);
  return res.ok ? (await res.json().catch(() => null))?.game || null : null;
}

async function fetchSocialData(game) {
  if (!game?.id) return { comments: [], leaderboard: [] };
  const wantBoard = game.leaderboard_enabled !== false;
  if (ctx?.getUser?.()) {
    const backend = await ctx.getBackend().catch(() => null);
    if (backend) {
      const [cRes, bRes] = await Promise.all([
        backend.rpc("get_project_comments", { p_project_id: game.id, p_limit: 40, p_offset: 0 }),
        wantBoard ? backend.rpc("get_project_leaderboard", { p_project_id: game.id, p_limit: 20 }) : Promise.resolve({ error: null, data: [] }),
      ]);
      return {
        comments: !cRes.error && Array.isArray(cRes.data) ? cRes.data : [],
        leaderboard: wantBoard && !bRes.error && Array.isArray(bRes.data) ? bRes.data : [],
      };
    }
  }
  const res = await fetch(`/api/play/${encodeURIComponent(game.slug)}/social`).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => ({})) : {};
  return { comments: Array.isArray(body.comments) ? body.comments : [], leaderboard: wantBoard && Array.isArray(body.leaderboard) ? body.leaderboard : [] };
}

export async function onAuthReady() {
  if (!activeGame) return;
  syncCommentComposer();
  renderFollowButton(activeGame.creator);
  renderComments();
  renderLeaderboard();
  if (!ctx?.getUser?.()) return;
  syncPlayClock();
  const slug = activeGame.slug;
  const seq = loadSeq;
  const backend = await ctx.getBackend().catch(() => null);
  if (!backend || seq !== loadSeq || activeGame?.slug !== slug) return;
  const { data, error } = await backend.rpc("get_playable_game", { p_slug: slug });
  if (error || !data || seq !== loadSeq || activeGame?.slug !== slug) return;
  activeGame.is_liked = Boolean(data.is_liked);
  activeGame.like_count = Number(data.like_count ?? activeGame.like_count);
  if (typeof data.leaderboard_enabled === "boolean") activeGame.leaderboard_enabled = data.leaderboard_enabled;
  if (data.user_best_score !== undefined) activeGame.user_best_score = data.user_best_score;
  if (data.creator && activeGame.creator) activeGame.creator.is_following = Boolean(data.creator.is_following);
  renderLikeButton();
  renderBestScore();
  syncLeaderboardVisibility();
  renderFollowButton(activeGame.creator);
  if (activeGame.user_best_score != null) postFrame({ type: "bestScore", score: Number(activeGame.user_best_score) });

  // Flush any score achieved while auth was settling, and only refresh social data if stale or non-public.
  if (pendingScore != null) {
    const queued = pendingScore;
    pendingScore = null;
    await handleScoreSubmission(queued);
  }
  if (seq !== loadSeq || activeGame?.slug !== slug) return;
  const freshSocial = activeGame.status === "published" && socialStartedAt > 0 && Date.now() - socialStartedAt < 8000;
  if (freshSocial) return;
  const social = await fetchSocialData(activeGame);
  if (seq !== loadSeq || activeGame?.slug !== slug) return;
  comments = social.comments;
  leaderboard = social.leaderboard;
  lastBoardFetchAt = Date.now();
  renderComments();
  renderLeaderboard();
}

export async function openPlayGame(slug) {
  if (!initialized) return false;
  const seq = ++loadSeq;
  leavePlayer();
  loadSeq = seq;

  setPaused(false);
  dom.stage.innerHTML = '<div class="stage-loading"><span class="spinner"></span></div>';
  dom.title.textContent = "";
  dom.followBtn.classList.add("hidden");
  dom.remixOrigin.classList.add("hidden");
  dom.bestPill.classList.add("hidden");
  dom.commentInput.value = "";
  dom.commentSend.disabled = true;
  syncCommentComposer();

  // Start runtime.js, game bundle, and related rail in parallel (zero waterfall!)
  loadRuntimeJs().catch(() => {});
  const railPromise = fetch("/api/catalog?limit=10").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const game = await fetchGameBundle(slug).catch(() => null);
  if (seq !== loadSeq) return true;
  if (!game) {
    if (!ctx.isAuthSettled()) return "pending-auth";
    dom.stage.innerHTML = "";
    return false;
  }

  if (game.dimension === "3d") preconnectThree();
  activeGame = game;
  document.title = game.name;
  dom.title.textContent = game.name;
  dom.dim.textContent = (game.dimension || "2d").toUpperCase();
  dom.playsCount.textContent = formatCount(game.play_count || 0);
  dom.remixCount.textContent = formatCount(game.remix_count || 0);
  renderLikeButton();
  renderBestScore();
  syncLeaderboardVisibility();

  if (game.remixed_from?.slug) {
    dom.remixOrigin.href = `/play/${encodeURIComponent(game.remixed_from.slug)}`;
    dom.remixOriginName.textContent = game.remixed_from.name || game.remixed_from.slug;
    dom.remixOrigin.classList.remove("hidden");
  }

  const creator = game.creator || { id: "", handle: "", avatar_color: "", is_following: false };
  dom.creatorLink.href = `/profile/${encodeURIComponent(creator.handle)}`;
  applyAvatarStyle(dom.creatorAv, creator.handle, creator.avatar_color || "");
  dom.creatorHandle.textContent = creator.handle;
  renderFollowButton(creator);
  setCommunityTab("comments");
  renderComments();
  renderLeaderboard();

  // Load social + rail in background; mount playable game immediately!
  railPromise.then((r) => { if (seq === loadSeq) renderRail(r?.games || [], game.slug); });
  socialStartedAt = Date.now();
  fetchSocialData(game).then((s) => {
    if (seq !== loadSeq) return;
    comments = s.comments;
    leaderboard = s.leaderboard;
    lastBoardFetchAt = Date.now();
    renderComments();
    renderLeaderboard();
  });

  const html = await buildGameHtml({
    project: { dimension: game.dimension },
    scenes: game.scenes || [],
    assets: game.assets || [],
    paused: false,
    muted: isMuted,
    saved: loadGameSave(game.slug, playSaveScope()),
    bestScore: game.user_best_score ?? null,
  });
  if (seq !== loadSeq) return true;

  dom.stage.innerHTML = "";
  activeFrame = createGameIframe(html, game.name);
  dom.stage.appendChild(activeFrame);
  activeFrame.addEventListener("load", () => activeFrame?.focus(), { once: true });
  return true;
}

export function leavePlayer() {
  if (playActiveSince) {
    playAccumMs += Math.max(0, performance.now() - playActiveSince);
    playActiveSince = 0;
  }
  stopPlayTick();
  flushPlayHeartbeat(true);
  playReady = false;
  playAccumMs = 0;
  playSessionRecorded = false;
  pendingScore = null;
  lastBoardFetchAt = 0;
  socialStartedAt = 0;
  loadSeq++;
  clearPlayTimer();
  if (isFs) setFullscreen(false);
  if (activeFrame) { destroyGameIframe(activeFrame); activeFrame = null; }
  activeGame = null;
  comments = [];
  leaderboard = [];
}

export function handlePlayerEscape() {
  if (!isFs) return false;
  setFullscreen(false);
  return true;
}

export function initPlayer(bridge) {
  ctx = bridge;
  if (initialized) return;
  initialized = true;
  bridge.mountEl.innerHTML = PLAYER_HTML;

  dom = {
    stageWrap: $("play-stage-wrap"), stage: $("play-stage"),
    restart: $("pl-restart"), pause: $("pl-pause"), icoPause: $("pl-ico-pause"), icoPlay: $("pl-ico-play"),
    mute: $("pl-mute"), muteWaves: $("pl-mute-waves"), share: $("pl-share"), fs: $("pl-fs"),
    title: $("pl-title"), dim: $("pl-dim"), remixOrigin: $("pl-remix-origin"), remixOriginName: $("pl-remix-origin-name"),
    creatorLink: $("pl-creator-link"), creatorAv: $("pl-creator-av"), creatorHandle: $("pl-creator-handle"),
    followBtn: $("pl-follow-btn"), bestPill: $("pl-best-pill"), bestScore: $("pl-best-score"), playsCount: $("pl-plays-count"),
    likeBtn: $("pl-like-btn"), likeCount: $("pl-like-count"), remixBtn: $("pl-remix-btn"), remixCount: $("pl-remix-count"),
    cTabs: document.querySelectorAll("[data-ctab]"), lbTabBtn: $("pl-tab-leaderboard"), commentsCount: $("pl-comments-count"), boardCount: $("pl-board-count"),
    panelComments: $("panel-comments"), panelBoard: $("panel-leaderboard"),
    commentForm: $("pl-comment-form"), commentAv: $("pl-comment-av"), commentInput: $("pl-comment-input"),
    commentSend: $("pl-comment-send"), commentsList: $("pl-comments-list"), boardList: $("pl-board-list"),
    rail: $("play-rail"), railList: $("play-rail-list"),
  };

  dom.restart.addEventListener("click", () => { dom.restart.blur(); setPaused(false); postFrame({ type: "restart" }); activeFrame?.focus(); });
  dom.pause.addEventListener("click", () => { dom.pause.blur(); setPaused(!isPaused); });
  dom.mute.addEventListener("click", () => { dom.mute.blur(); setMuted(!isMuted); });
  dom.share.addEventListener("click", async () => { await navigator.clipboard.writeText(location.href).catch(() => {}); showToast("Copied", "ok"); });
  dom.fs.addEventListener("click", () => { dom.fs.blur(); setFullscreen(!isFs); });
  dom.cTabs.forEach((b) => b.addEventListener("click", () => setCommunityTab(b.dataset.ctab)));

  dom.followBtn.addEventListener("click", async () => {
    const c = activeGame?.creator;
    if (!c || ctx?.getUser?.()?.id === c.id) return;
    dom.followBtn.disabled = true;
    try {
      const out = await ctx.toggleFollow(c.id, c.handle, c.is_following);
      if (out) { c.is_following = out.following; renderFollowButton(c); }
    } finally { dom.followBtn.disabled = Boolean(ctx?.getUser?.()?.id === c.id); }
  });

  dom.likeBtn.addEventListener("click", async () => {
    if (!activeGame?.id) return;
    if (!ctx.getUser() || !ctx.getProfile()) return ctx.openAuth();
    const prevL = Boolean(activeGame.is_liked), prevC = Number(activeGame.like_count || 0);
    activeGame.is_liked = !prevL;
    activeGame.like_count = Math.max(0, prevC + (prevL ? -1 : 1));
    renderLikeButton();
    dom.likeBtn.disabled = true;
    try {
      const backend = await ctx.getBackend();
      const { data, error } = await backend.rpc("toggle_project_like", { p_project_id: activeGame.id });
      if (error) throw error;
      const r = Array.isArray(data) ? data[0] : data;
      if (r) { activeGame.is_liked = Boolean(r.liked); activeGame.like_count = Number(r.like_count || 0); renderLikeButton(); }
    } catch {
      activeGame.is_liked = prevL; activeGame.like_count = prevC; renderLikeButton();
    } finally { dom.likeBtn.disabled = false; }
  });

  dom.remixBtn.addEventListener("click", async () => {
    if (!activeGame?.slug) return;
    if (!ctx.getUser() || !ctx.getProfile()) return ctx.openAuth();
    dom.remixBtn.disabled = true;
    try {
      const backend = await ctx.getBackend();
      const { data, error } = await backend.rpc("remix_project", { p_source_slug: activeGame.slug });
      if (error) throw new Error(error.message || "Error");
      const created = Array.isArray(data) ? data[0] : data;
      if (!created?.slug) throw new Error("Error");
      activeGame.remix_count = Number(activeGame.remix_count || 0) + 1;
      dom.remixCount.textContent = formatCount(activeGame.remix_count);
      showToast("Remixed", "ok");
      if (ctx.isMobile()) {
        const prof = ctx.getProfile();
        if (prof?.handle) ctx.navigate(`/profile/${encodeURIComponent(prof.handle)}`);
      } else ctx.navigate(`/studio/${encodeURIComponent(created.slug)}`);
    } catch (err) {
      showToast(err?.message || "Error", "error");
    } finally { dom.remixBtn.disabled = false; }
  });

  dom.commentInput.addEventListener("focus", () => {
    if (!ctx.getUser() || !ctx.getProfile()) { dom.commentInput.blur(); ctx.openAuth(); }
  });
  dom.commentInput.addEventListener("input", () => { dom.commentSend.disabled = !dom.commentInput.value.trim(); });

  dom.commentForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeGame?.id) return;
    if (!ctx.getUser() || !ctx.getProfile()) return ctx.openAuth();
    const text = dom.commentInput.value.trim();
    if (!text) return;
    dom.commentSend.disabled = dom.commentInput.disabled = true;
    try {
      const backend = await ctx.getBackend();
      const { data, error } = await backend.rpc("add_project_comment", { p_project_id: activeGame.id, p_body: text });
      if (error) throw new Error(error.message || "Error");
      const row = Array.isArray(data) ? data[0] : data;
      if (row) {
        comments = [row, ...comments];
        activeGame.comment_count = Number(row.comment_count || comments.length);
        dom.commentInput.value = "";
        renderComments();
      }
    } catch (err) {
      showToast(err?.message === "RATE_LIMITED" ? "Wait a moment" : "Error", "error");
    } finally {
      dom.commentInput.disabled = false;
      dom.commentSend.disabled = !dom.commentInput.value.trim();
    }
  });

  document.addEventListener("visibilitychange", () => { if (activeGame) syncPlayClock(); });
  window.addEventListener("pagehide", () => {
    if (!activeGame) return;
    if (playActiveSince) { playAccumMs += Math.max(0, performance.now() - playActiveSince); playActiveSince = 0; }
    stopPlayTick();
    flushPlayHeartbeat(true);
  });

  window.addEventListener("message", (e) => {
    if (!activeFrame || e.source !== activeFrame.contentWindow || !e.data?.__studio) return;
    if (e.data.type === "ready" && activeGame) {
      playReady = true;
      scheduleStrictPlayCount(activeGame.slug, loadSeq);
      syncPlayClock();
    } else if (e.data.type === "escape" && isFs) setFullscreen(false);
    else if (e.data.type === "save" && activeGame?.slug) persistGameSave(activeGame.slug, e.data.key, e.data.value, playSaveScope());
    else if (e.data.type === "score" && typeof e.data.score === "number") handleScoreSubmission(e.data.score);
  });
}
