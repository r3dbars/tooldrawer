const $ = (s) => document.querySelector(s);
const all = (s) => [...document.querySelectorAll(s)];
const main = $("main");
const bridge = $(".bridge");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const entries = all(".enter");
const tape = $(".tape");
const wipe = $(".wipe");
const slider = $("#reveal");
const outline = $(".outline");
const check = $(".checker");
const original = $(".compare");
const boot = $("#boot .answer");
const scroll = (top) => main.scrollTo({ top, behavior: motion.matches ? "instant" : "smooth" });
let joined = false;
let advancing = false;
let comparing = false;

function join(value) {
  if (joined === value) return;
  joined = value;
  bridge.classList.toggle("on", value);
  $(".connect b").textContent = value ? "ToolDrawer connected" : "Scroll to connect ToolDrawer";
  $(".connect use").setAttribute("href", value ? "#tick" : "#next");
}
function split(value, animate = false) {
  slider.value = value;
  wipe.style.setProperty("--time", animate ? ".52s" : "0s");
  wipe.style.setProperty("--split", 100 - value + "%");
  $(".divider").hidden = value === 0 || value === 100;
  outline.textContent = value === 0 ? "Compare photo" : "Show drawing";
  slider.setAttribute("aria-valuetext", value + "% photo");
}
function frame() {
  const { top, bottom, height } = main.getBoundingClientRect();
  const progress = main.scrollTop;
  main.classList.toggle("scrolled", progress > 16);
  if (progress > Math.min(80, height * 0.12)) advancing = false;
  join(advancing || progress > Math.min(80, height * 0.12));
  // Let the cable stay in view while the conversation moves behind it.
  const hold = motion.matches ? 0 : Math.min(125, height * 0.16);
  main.style.setProperty("--hold-space", hold + "px");
  bridge.style.setProperty("--hold", Math.min(progress * 0.58, hold) + "px");
  for (const item of entries) {
    if (!item.classList.contains("shown") && item.getBoundingClientRect().top < bottom - 36)
      item.classList.add("shown");
  }
  if (motion.matches) return;
  const rect = tape.getBoundingClientRect();
  if (rect.bottom > top && rect.top < bottom)
    tape.style.setProperty("--drift", Math.round(((rect.top + rect.bottom - top - bottom) / height) * 15) + "px");
  if (!comparing && boot.classList.contains("shown")) {
    const ratio = Math.min(1, Math.max(0, (bottom - wipe.getBoundingClientRect().top) / (height * 0.53)));
    split(Math.round(100 - ratio * 58));
  }
}
main.addEventListener("scroll", frame, { passive: true });
main.addEventListener("scrollend", () => {
  advancing = false;
  frame();
});
new ResizeObserver(frame).observe(main);
motion.addEventListener("change", () => {
  if (!comparing) split(42);
  frame();
});
bridge.onclick = () => {
  advancing = !joined;
  join(true);
  scroll(main.scrollTop + $("#again").getBoundingClientRect().top - main.getBoundingClientRect().top - 12);
};
$(".checker .original").src = $("#lemon .photo img").src;
$(".wipe .original").src = $("#boot .photo img").src;
$("#download-boot").href = $(".wipe img").src;
check.onclick = original.onclick = () => {
  const show = check.getAttribute("aria-pressed") === "false";
  check.setAttribute("aria-pressed", show);
  original.textContent = show ? "Show cutout" : "Show original";
  check.setAttribute("aria-label", original.textContent + " lemon photo");
};
// Preserve transparency in the exported PNG while keeping the embedded image small.
const lemon = $(".checker img");
async function exportLemon() {
  await lemon.decode();
  const c = document.createElement("canvas");
  c.width = lemon.naturalWidth;
  c.height = lemon.naturalHeight;
  c.getContext("2d").drawImage(lemon, 0, 0);
  c.toBlob((blob) => {
    if (blob) $("#download-lemon").href = URL.createObjectURL(blob);
  });
}
exportLemon();
slider.oninput = () => {
  comparing = true;
  split(+slider.value);
};
slider.onpointerdown = () => {
  comparing = true;
};
outline.onclick = () => {
  comparing = true;
  split(+slider.value === 0 ? 50 : 0, true);
};

const takes = all("audio");
const choices = all(".voices button");
const play = $("#play");
const seek = $("#seek");
const save = $("#download-audio");
const error = $("#error");
// RMS levels from 40 equal slices of each exported ToolDrawer Voice take.
const levels = [
  [
    4, 17, 44, 28, 30, 26, 23, 17, 14, 18, 31, 27, 24, 23, 13, 8, 4, 4, 4, 6, 41, 27, 27, 27, 15, 5, 35, 15, 23,
    12, 4, 39, 28, 31, 22, 27, 14, 6, 4, 4,
  ],
  [
    4, 44, 36, 25, 38, 42, 35, 28, 11, 32, 32, 33, 37, 37, 18, 8, 4, 4, 4, 39, 37, 23, 44, 34, 6, 36, 26, 41, 28,
    11, 37, 36, 42, 36, 28, 37, 25, 10, 4, 4,
  ],
];
const bars = levels[0].map(() => {
  const bar = document.createElement("i");

  $(".bars").append(bar);
  return bar;
});
let active = takes[0];
function time() {
  const duration = Number.isFinite(active.duration) ? active.duration : active === takes[0] ? 7 : 8;
  const pct = active.ended ? 0 : active.currentTime / duration;
  seek.value = Math.round(1000 * pct);
  seek.setAttribute("aria-valuetext", Math.round(duration * pct) + " of " + Math.round(duration) + " seconds");
  $("time").textContent = "0:" + String(Math.round(duration * (1 - pct))).padStart(2, "0");
  bars.forEach((b, i) => b.classList.toggle("played", i / bars.length < pct));
}
function playback() {
  const playing = !active.paused;
  $("#voice").classList.toggle("playing", playing);
  play.setAttribute("aria-label", playing ? "Pause voiceover" : "Play voiceover");
  time();
}
async function start() {
  error.textContent = "";
  const track = active;
  if (track.error) track.load();
  try {
    await track.play();
  } catch (e) {
    if (track === active && e.name !== "AbortError")
      error.textContent = "Can’t play here. Save the MP3 or open the standalone demo.";
  }
}
function select(i) {
  const resume = !active.paused;
  active.pause();
  active.currentTime = 0;
  active = takes[i];
  bars.forEach((bar, k) => (bar.style.height = levels[i][k] + "px"));
  choices.forEach((button, k) => button.setAttribute("aria-pressed", i === k));
  save.href = active.src;
  save.download = i ? "lemonade-george.mp3" : "lemonade-heart.mp3";
  error.textContent = "";
  playback();
  if (resume) start();
}
takes.forEach((audio, i) => {
  choices[i].onclick = () => {
    if (active !== audio) select(i);
  };
  for (const event of ["playing", "pause", "ended", "loadedmetadata", "timeupdate"])
    audio.addEventListener(event, playback);
  audio.onerror = () => {
    if (active === audio) error.textContent = "Audio unavailable. Try playing it again.";
  };
});
select(0);
play.onclick = () => (active.paused ? start() : active.pause());
seek.oninput = () => {
  if (Number.isFinite(active.duration)) active.currentTime = (active.duration * seek.value) / 1000;
  time();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) active.pause();
});
$(".restart").onclick = () => {
  active.pause();
  select(0);
  if (check.getAttribute("aria-pressed") === "true") check.click();
  comparing = false;
  split(42);
  advancing = false;
  main.scrollTop = 0;
  main.focus({ preventScroll: true });
  entries.forEach((el) => el.classList.remove("shown"));
  frame();
};

const dialog = $("dialog");
const copy = $("#copy");
const openHost = $("#setup a");
const code = $("#setup code");
const statusText = $("#status");
function choose(host) {
  all("[data-host]").forEach((b) => b.setAttribute("aria-pressed", host === b.dataset.host));
  const cli = host === "codex";
  $("#instructions").textContent = cli ? "Run this in Terminal, then restart Codex." : config.setup[host].steps;
  code.textContent = cli ? config.codex : config.url;
  copy.textContent = cli ? "Copy command" : "Copy MCP URL";
  statusText.textContent = "";
  openHost.hidden = cli;
  if (!cli) {
    openHost.href = config[host];
    openHost.textContent = host === "claude" ? "Open Claude" : "Open ChatGPT";
  }
}
all("[data-host]").forEach((button) => (button.onclick = () => choose(button.dataset.host)));
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(code.textContent);
    statusText.textContent = "Copied.";
  } catch {
    code.focus();
    window.getSelection().selectAllChildren(code);
    statusText.textContent = "Copy the selected text to continue.";
  }
};
function show(setup) {
  active.pause();
  $("#title").textContent = setup ? "Add ToolDrawer" : "script.txt";
  $("#setup").hidden = !setup;
  $("#script").hidden = setup;
  dialog.showModal();
}
choose("chatgpt");
all(".file").forEach((b) => (b.onclick = () => show(false)));
all(".add").forEach((b) => (b.onclick = () => show(true)));
$(".close").onclick = () => dialog.close();
dialog.onclick = (e) => {
  const r = dialog.getBoundingClientRect();
  if (
    e.target === dialog &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    dialog.close();
};
frame();
