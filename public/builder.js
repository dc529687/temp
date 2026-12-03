/* builder.js — Studio panel resizing, auto-growing chat input, model dropdown, and play toggle */
const chatPane = document.getElementById("chat-pane");
const chatFeed = document.getElementById("chat-feed");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const modelBtn = document.getElementById("model-btn");
const modelLabel = document.getElementById("model-label");
const modelMenu = document.getElementById("model-menu");
const workspacePane = document.getElementById("workspace-pane");
const bottomPane = document.getElementById("bottom-pane");
const splitV = document.getElementById("split-v");
const splitH = document.getElementById("split-h");
const playBtn = document.getElementById("play-btn");
const iconPlay = document.getElementById("icon-play");
const iconStop = document.getElementById("icon-stop");
let isPlaying = false;

function wireDrag(handle, onMove) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.classList.add("dragging");
    const stop = () => {
      handle.classList.remove("dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
  });
}

wireDrag(splitV, (e) => {
  const pct = Math.max(18, Math.min(60, (e.clientX / window.innerWidth) * 100));
  chatPane.style.width = `${pct}%`;
});

wireDrag(splitH, (e) => {
  const rect = workspacePane.getBoundingClientRect();
  const h = Math.max(80, Math.min(rect.height * 0.65, rect.bottom - e.clientY));
  bottomPane.style.height = `${h}px`;
});

function autoResizeInput() {
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 220)}px`;
}

chatInput.addEventListener("input", autoResizeInput);

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;

  const msg = document.createElement("div");
  msg.className = "chat-msg";
  msg.textContent = text;
  chatFeed.appendChild(msg);
  chatFeed.scrollTop = chatFeed.scrollHeight;

  chatInput.value = "";
  autoResizeInput();
});

chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    chatForm.requestSubmit();
  }
});

modelBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const isHidden = modelMenu.classList.toggle("hidden");
  modelBtn.setAttribute("aria-expanded", String(!isHidden));
});

modelMenu.querySelectorAll(".model-option").forEach((opt) => {
  opt.addEventListener("click", () => {
    modelMenu.querySelectorAll(".model-option").forEach((o) => {
      o.classList.remove("active");
      o.setAttribute("aria-selected", "false");
    });
    opt.classList.add("active");
    opt.setAttribute("aria-selected", "true");
    modelLabel.textContent = opt.textContent;
    modelMenu.classList.add("hidden");
    modelBtn.setAttribute("aria-expanded", "false");
  });
});

document.addEventListener("click", (e) => {
  if (!modelMenu.contains(e.target) && e.target !== modelBtn) {
    modelMenu.classList.add("hidden");
    modelBtn.setAttribute("aria-expanded", "false");
  }
});

playBtn.addEventListener("click", () => {
  isPlaying = !isPlaying;
  playBtn.classList.toggle("is-playing", isPlaying);
  playBtn.setAttribute("aria-label", isPlaying ? "Stop" : "Play");
  playBtn.setAttribute("aria-pressed", String(isPlaying));
  iconPlay.classList.toggle("hidden", isPlaying);
  iconStop.classList.toggle("hidden", !isPlaying);
});
