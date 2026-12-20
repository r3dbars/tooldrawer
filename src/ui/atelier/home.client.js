import { mountWalk } from "./walk.js";
import { installFeedback } from "../craft/feedback.js";
import { installSkip } from "../craft/skip.js";
import { installSeek } from "../craft/seek.js";
import { suggestions } from "../craft/suggestions.js";
import { browseTools } from "../browse-tools.js";
import { copySetupText } from "../setup-copy.js";
import { selectForCopy } from "../../connectors.js";
import { takeAudio } from "../handoff.js";
import { startMetrics, metric, control, reportError } from "../metrics.js";
import { classifyIntent } from "../../tools/intent-category.js";
import { formatTime } from "../components/clock.js";
import { rank } from "./rank.client.js";
import { audioArt, compareArt } from "./visuals.client.js";
import waves from "./waves.json";
import icons from "./icons.json";

const tools = JSON.parse(document.getElementById("catalog").textContent);
installSkip();
installSeek();
const cue = installFeedback(document.querySelector("header nav"));
startMetrics("home");
void takeAudio().catch((err) => reportError("storage", err, { err_site: "file_handoff" }));
document.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (!link) return;
  if (link.dataset.deeplink) metric("action_taken", "install_open", {target:link.dataset.deeplink});
  const tool = tools.find(t => link.pathname === t.path && link.origin === location.origin);
  if (tool) metric("action_taken", "tool_card", {tool:tool.id});
});
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const demos = [
  {
    id: "voice",
    caption: "Voice",
    format: "WAV",
    line: "Turn a script into a voiceover.",
    clip: "speech/v1/af_heart-radio",
    seconds: 6.475,
    text: ["A tiny radio sat on the windowsill.", "Every morning at seven, it played the sound of the sea."],
    split: 2.875,
  },
  {
    id: "transcribe",
    caption: "Transcript",
    format: "TXT",
    line: "Turn a recording into text you can edit.",
    clip: "podcast",
    seconds: 4.575,
    text: ["We started this podcast in a closet.", "Now we have a studio."],
    split: 3,
  },
  {
    id: "cutout",
    caption: "Cutout",
    labels: ["Scene", "Cutout"],
    subject: "daisy",
    format: "PNG",
    line: "Remove a photo’s background.",
  },
  {
    id: "clean-audio",
    caption: "Clean audio",
    format: "WAV",
    line: "Cut background noise from a recording.",
    clip: "original",
    seconds: 4.735,
  },
  {
    id: "upscale",
    caption: "Upscale",
    labels: ["1×", "3×"],
    subject: "butterfly",
    format: "PNG",
    line: "Triple the width and height of an image.",
  },
].map((d) => ({ ...tools.find((t) => t.id === d.id), ...d }));
const demo = $("#demo");
const walk = new URLSearchParams(location.search).get("walk") !== "0";
const play = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 4.8v14.4l12-7.2Z"/></svg>';
const pause = '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14" stroke-width="4"/></svg>';
let index = -1,
  stop = () => {},
  timer;
function notify(message) {
  clearTimeout(timer);
  $("#notice").textContent = message;
  timer = setTimeout(() => ($("#notice").textContent = ""), 3200);
}

$("#collection").innerHTML = demos
  .map(
    (d) => `
  <a class="item" data-tool="${d.id}" data-tool-card href="${d.path}">${icons[d.id]}<span>${d.name}<small>${d.line}</small></span>
  <span class="format">${d.format}</span><span class="launch">↗</span></a>`,
  )
  .join("");
function mountChooser() {
  $("#chooser").innerHTML = demos
    .map(
      (d, i) => `
    <button type="button" data-index="${i}" aria-label="Preview ${d.name}">
      ${icons[d.id]}<span>${d.caption}</span>
    </button>`,
    )
    .join("");
  $("#chooser").addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    const n = +button.dataset.index;
    if (n !== index) control("atelier.sample_choose", { tool: demos[n]?.id, index: n + 1 });
    select(n);
  });
  $("#chooser").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? demos.length - 1 : index + (e.key === "ArrowRight" ? 1 : -1);
    const n = (next + demos.length) % demos.length;
    if (n !== index) control("atelier.sample_choose", { tool: demos[n].id, index: n + 1 });
    select(next);
    $("#chooser [aria-pressed=true]").focus({ preventScroll: true });
  });
  for (const button of $$("[data-step]"))
    button.onclick = () => {
      control("atelier.sample_step", { direction: Number(button.dataset.step) > 0 ? "forward" : "backward" });
      select(index + Number(button.dataset.step));
    };

  // Leave horizontal drags on the comparison and waveform to their range inputs.
  let swipe;
  demo.addEventListener(
    "touchstart",
    (e) => {
      swipe = e.touches.length === 1 && e.target.matches(".art canvas") ? e.touches[0] : null;
    },
    { passive: true },
  );
  demo.addEventListener(
    "touchend",
    (e) => {
      if (!swipe) return;
      const finger = e.changedTouches[0],
        dx = finger.clientX - swipe.clientX,
        dy = finger.clientY - swipe.clientY;
      swipe = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > 2 * Math.abs(dy)) {
        control("atelier.sample_swipe", { direction: dx < 0 ? "forward" : "backward" });
        select(index + Math.sign(-dx));
      }
    },
    { passive: true },
  );
  select(0, true);
}

function select(n, fromHash = false) {
  n = (n + demos.length) % demos.length;
  if (!fromHash && location.hash.startsWith("#show-")) history.replaceState(null, "", "#show-" + demos[n].id);
  if (n === index) return;
  stop();
  index = n;
  const d = demos[n];
  $("#position").textContent = n + 1 + " / " + demos.length;
  for (const button of $$("[data-index]")) button.setAttribute("aria-pressed", +button.dataset.index === n);
  demo.replaceChildren(makeDemo(d));
  stop = bindDemo(d, demo);
}

function makeDemo(d) {
  const art = d.labels
    ? `<div class="compare ${d.id}" style="--cut:50%">
     <canvas aria-hidden="true"></canvas><div class="original"><canvas aria-hidden="true"></canvas></div>
     <span class="divide" aria-hidden="true"></span>
     <input type="range" min="0" max="100" value="50" aria-label="Compare ${d.subject} illustration before and after" aria-valuetext="50% original">
   </div>`
    : `<button class="art" aria-label="Play ${d.name} illustration" tabindex="-1"><canvas aria-hidden="true"></canvas></button>`;
  const article = document.createElement("article");
  article.innerHTML = `
    ${art}
    <div class="description">
      <h3 aria-live="polite"><a href="${d.path}">${d.name} <span class="launch">↗</span></a></h3>
      ${
        d.labels
          ? `<p>Drag to compare the ${d.subject} illustration.</p><div class="legend">${d.labels[0]}<span>⟷</span>${d.labels[1]}</div>
        <button class="secondary zoom" ${walk ? "" : 'id="zoom"'} aria-pressed="false">Close-up</button>`
          : `
        ${
          d.text
            ? `<p class="lines">${d.text.map((line) => `<span>${line}</span>`).join(" ")}</p>`
            : '<div class="options"><button aria-pressed="true">Original</button><button aria-pressed="false">Cleaned</button></div>'
        }
        <div class="player">
          <button class="listen" aria-label="Play ${d.name} sample">${play}</button>
          <div class="track"><canvas aria-hidden="true"></canvas>
            <input type="range" min="0" max="1000" step="1" value="0" aria-label="Seek in ${d.name} sample">
          </div>
          <time></time>
        </div>`
      }
      <a class="try-example" href="${d.path}#example">Try this example <span aria-hidden="true">→</span></a>
    </div>`;
  return article;
}

function bindDemo(d, root) {
  return d.labels ? comparison(d, root) : audioDemo(d, root);
}

function comparison(d, root) {
  const box = root.querySelector(".compare"),
    range = box.querySelector("input"),
    zoom = root.querySelector(".zoom");
  range.oninput = () => {
    box.style.setProperty("--cut", range.value + "%");
    range.setAttribute("aria-valuetext", range.value + "% original");
  };
  // A native range jumps on touch-down, even at the start of a vertical scroll.
  let pointer, pointerEnd = -Infinity;
  // One event per gesture: a pointer drag or tap on the picture, or a keyboard change.
  // index is where the divider ended, in percent of the width.
  const compared = (drag, ms) =>
    control("atelier.sample_compare_drag", { tool: d.id, drag, ...(drag ? { drag_ms: ms } : {}), index: +range.value });
  range.addEventListener("change", (e) => {
    if (e.isTrusted && performance.now() - pointerEnd > 400) compared(false);
  });
  const follow = (x) => {
    const r = box.getBoundingClientRect();
    range.value = Math.round((x - r.left) * 100 / r.width);
    range.oninput();
  };
  box.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    const dragging = e.pointerType === "mouse";
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging, at: performance.now() };
    box.setPointerCapture(e.pointerId);
    if (dragging) {
      range.focus({preventScroll: true});
      follow(e.clientX);
    }
  };
  box.onpointermove = (e) => {
    if (e.pointerId !== pointer?.id) return;
    if (!pointer.dragging) {
      const dx = Math.abs(e.clientX - pointer.x);
      const dy = Math.abs(e.clientY - pointer.y);
      if (Math.max(dx, dy) < 5) return;
      if (dy >= dx) { pointer = null; return; }
      pointer.dragging = true;
    }
    follow(e.clientX);
  };
  box.onpointerup = (e) => {
    if (e.pointerId === pointer?.id) {
      follow(e.clientX);
      pointerEnd = performance.now();
      compared(pointer.dragging, pointerEnd - pointer.at);
    }
    pointer = null;
  };
  box.onlostpointercapture = box.onpointercancel = () => (pointer = null);
  zoom.onclick = () => {
    const on = box.classList.toggle("enlarged");
    control("atelier.sample_zoom", { tool: d.id, on });
    zoom.setAttribute("aria-pressed", on);
    zoom.textContent = on ? "Zoom out" : "Close-up";
  };
  if (!box.querySelector("canvas").getContext("2d")) {
    box.hidden = zoom.hidden = root.querySelector(".legend").hidden = true;
    root.querySelector(".description p").textContent = "Open the tool to try the " + d.subject + " example.";
    return () => {};
  }
  return compareArt(box, d);
}

let pauseCurrent;
function audioDemo(d, root) {
  const button = root.querySelector(".listen"),
    seek = root.querySelector(".track input"),
    clock = root.querySelector(".player time");
  const canvas = root.querySelector(".track canvas"),
    ctx = canvas.getContext("2d");
  const scene = ctx && audioArt(root.querySelector(".art canvas"), d);
  if (!ctx) {
    root.querySelector(".art").hidden = true;
    seek.style.opacity = "1";
  }
  root.querySelector(".art").onclick = () => button.click();
  const lines = root.querySelectorAll(".lines span"),
    choices = root.querySelectorAll(".options button"),
    result = root.querySelector(".sample-result");
  let audio,
    frame,
    lastColumn,
    elapsed = 0,
    duration = d.seconds,
    cleaned = false,
    disposed = false;
  const url = () => "/examples/" + (cleaned ? "clean" : d.clip) + ".mp3";
  const offset = () => (cleaned ? 0.01 : 0);
  const mode = matchMedia("(prefers-color-scheme: dark)");
  function draw() {
    if (!ctx) return;
    const color = getComputedStyle(canvas);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (walk) {
      ctx.fillStyle = color.color;
      ctx.globalAlpha = 0.18;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
      ctx.fillRect(0, 0, canvas.width * elapsed / duration, canvas.height);
      return;
    }
    const data = waves[url()];
    const w = canvas.width / 64,
      h = canvas.height / 7;
    const gap = Math.max(1, w * 0.24);
    const position = (64 * elapsed) / duration;
    for (let x = 0; x < 64; x++) {
      const cursor = elapsed > 0 && x === Math.floor(position);
      ctx.fillStyle = cursor ? color.getPropertyValue("--cursor") : color.color;
      for (let y = 0; y < 7; y++) {
        const level = data[x] - Math.abs(3 - y) * 2;

        ctx.globalAlpha = cursor ? 1 : level < 1 ? 0.085 : x < position ? 0.96 : 0.32 + 0.065 * level;
        ctx.beginPath();
        ctx.roundRect(x * w + gap / 2, y * h + gap / 2, w - gap, h - gap, Math.min(w, h) * 0.21);
        ctx.fill();
      }
    }
  }
  const resize = new ResizeObserver(() => {
    canvas.width = Math.max(128, Math.round(canvas.clientWidth * devicePixelRatio));
    canvas.height = Math.max(28, Math.round(canvas.clientHeight * devicePixelRatio));
    draw();
  });
  resize.observe(canvas);
  mode.addEventListener("change", draw);
  function paint() {
    const playing = audio && !audio.paused;
    const label = playing ? "Pause" : "Play";
    if (button.dataset.action !== label) {
      button.dataset.action = label;
      root.querySelector(".art").setAttribute("aria-label", label + " " + d.name + " illustration");
      button.innerHTML = playing ? pause : play;
      button.setAttribute("aria-label", label + " " + d.name + " sample");
    }
    if (audio) {
      if (isFinite(audio.duration)) duration = audio.duration;
      elapsed = Math.max(0, audio.currentTime - offset());
    }
    scene?.update(elapsed, playing, waves[url()], cleaned);
    seek.value = (1000 * elapsed) / duration;
    seek.setAttribute("aria-valuetext", elapsed.toFixed(1) + " seconds of " + duration.toFixed(1));
    clock.textContent = formatTime(Math.round(duration - elapsed));
    lines.forEach((line, i) =>
      line.classList.toggle("lit", elapsed > 0 && (elapsed >= d.split ? 1 : 0) === i),
    );
    const column = Math.ceil((64 * elapsed) / duration);
    if (column !== lastColumn) draw();
    lastColumn = column;
    cancelAnimationFrame(frame);
    if (playing) frame = requestAnimationFrame(paint);
  }
  function clear() {
    cancelAnimationFrame(frame);
    if (!audio) return;
    const old = audio;
    audio = null;
    old.onended = old.onerror = null;
    old.pause();
    old.removeAttribute("src");
    old.load();
  }
  function start() {
    if (result) result.hidden = true;
    if (pauseCurrent !== suspend) pauseCurrent?.();
    pauseCurrent = suspend;
    if (!audio) {
      audio = new Audio(url());
      audio.currentTime = elapsed + offset();
      audio.onended = () => {
        clear();
        elapsed = 0;
        paint();
        if (result) result.hidden = choices.length > 0 && !cleaned;
      };
    }
    const active = audio;
    active.play().catch((error) => {
      if (active !== audio || disposed || error.name === "AbortError") return;
      reportError("playback", error, { tool: d.id });
      clear();
      paint();
      notify("Couldn’t play that sample. Try again.");
    });
    paint();
  }
  button.onclick = () => {
    control("atelier.sample_play", { tool: d.id, on: !audio || audio.paused });
    if (!audio || audio.paused) start();
    else {
      audio.pause();
      paint();
    }
  };
  // One seek event per gesture: the first input marks where it started, change ends it.
  let seekFrom;
  seek.addEventListener("change", () => {
    if (!seekFrom) return;
    const { at, from, inputs } = seekFrom;
    seekFrom = null;
    const to = (duration * seek.value) / 1000;
    control("atelier.sample_seek", {
      tool: d.id, position_s: to, jump_s: Math.abs(to - from), direction: to >= from ? "forward" : "backward",
      drag: inputs > 1, ...(inputs > 1 ? { drag_ms: performance.now() - at } : {}),
    });
  });
  seek.oninput = () => {
    if (seekFrom) seekFrom.inputs++;
    else seekFrom = { at: performance.now(), from: elapsed, inputs: 1 };
    if (result) result.hidden = true;
    elapsed = (duration * seek.value) / 1000;
    if (elapsed >= duration && !audio) elapsed = duration - 0.01;
    if (audio) audio.currentTime = elapsed + offset();
    paint();
  };
  choices.forEach(
    (choice, i) =>
      (choice.onclick = () => {
        if (cleaned === !!i) return;
        control("atelier.sample_clean", { tool: d.id, on: !!i });
        if (result) result.hidden = true;
        const resume = audio && !audio.paused;
        clear();
        cleaned = !!i;
        lastColumn = null;
        choices.forEach((btn) => btn.setAttribute("aria-pressed", btn === choice));
        if (resume) start();
        else paint();
      }),
  );
  paint();
  const suspend = () => {
    if (audio) {
      audio.pause();
      paint();
    }
  };
  window.addEventListener("pagehide", suspend);
  return () => {
    if (pauseCurrent === suspend) pauseCurrent = null;
    scene?.destroy();
    disposed = true;
    clear();
    resize.disconnect();
    mode.removeEventListener("change", draw);
    window.removeEventListener("pagehide", suspend);
  };
}
const find = $("#find"),
  input = $("#find input"),
  results = $("#results"),
  modal = $("#addModal");
let current = 0,
  spoken;
const status = document.createElement("p");
status.setAttribute("role", "status");
status.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
find.append(status);
const hint = document.createElement("p");
hint.className = "find-hint";
hint.textContent = "Suggested tools";
hint.hidden = true;
results.before(hint);
input.setAttribute("aria-controls", "results");
function say(text) {
  clearTimeout(spoken);
  status.textContent = "";
  spoken = setTimeout(() => (status.textContent = text), 250);
}
let searchPending = false;
input.addEventListener("input", () => { searchPending = true; });
function reportSearch() {
  if (!searchPending || !input.value.trim()) return;
  searchPending = false;
  const matches = results.querySelectorAll("a").length;
  metric("action_taken", matches ? "search_hit" : "search_empty", {matches, intent: classifyIntent(input.value)});
}
input.addEventListener("blur", reportSearch);
input.addEventListener("keydown", e => { if (e.key === "Enter") reportSearch(); });
function displayResults() {
  current = 0;
  const found = rank(tools, input.value, { suggest: true });
  // A job no tool can finish says so, then offers any related tool.
  const limit = found.boundary;
  const list = limit ? tools.filter(t => limit.instead.includes(t.id)) : found;
  hint.textContent = limit ? limit.message : "Suggested tools";
  hint.hidden = !limit && !list.suggested;
  results.replaceChildren(
    ...list.map((tool) => {
      const link = document.createElement("a");
      link.href = tool.path;
      const img = new Image(24, 24);
      img.alt = "";
      img.src = "/art/flat/" + tool.id + ".svg";
      link.append(img, tool.name);
      const category = document.createElement("small");
      category.textContent = (!input.value.trim() && suggestions.find(s => s.id === tool.id)?.label) || tool.category;
      link.append(category);
      return link;
    }),
  );
  if (!list.length && !limit) results.textContent = "No matching tools. Try “audio” or “image”.";
  results.scrollTop = 0;
  highlight(0);
  say(
    !list.length
      ? limit?.message || "No matching tools."
      : `${limit ? limit.message + " " : list.suggested ? "Suggested: " : ""}${list.length} ${list.length === 1 ? "tool" : "tools"}. ${list[0].name} selected. Use the up and down arrows to choose. Press Enter to open.`,
  );
}
function highlight(n, announce) {
  const rows = results.querySelectorAll("a");
  if (!rows.length) return;
  rows[current]?.classList.remove("active");
  rows[current]?.removeAttribute("aria-current");
  current = (n + rows.length) % rows.length;
  const row = rows[current];
  row.classList.add("active");
  row.setAttribute("aria-current", "true");
  row.scrollIntoView({ block: "nearest" });
  if (announce) say(`${row.firstChild.nextSibling.textContent}, ${row.querySelector("small").textContent}, ${current + 1} of ${rows.length}`);
}
input.oninput = displayResults;
find.querySelector(".browse").onclick = (e) => browseTools(e, input.value);
input.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (find.open) control("atelier.search_close");
    find.close();
    return;
  }
  if (e.key === "Enter") results.querySelectorAll("a")[current]?.click();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    highlight(current + (e.key === "ArrowDown" ? 1 : -1), true);
  }
};
// how: the control label for what opened search, when a person asked for it.
function showFind(how) {
  if (typeof how === "string" && !find.open) control(how);
  input.value = "";
  find.showModal();
  displayResults();
  input.focus();
}
$("[data-search]").onclick = () => showFind("atelier.search_open");
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $(".td-ask kbd").textContent = "Ctrl K";
document.addEventListener("keydown", (e) => {
  if (e.isComposing || $("dialog[open]") || e.target.matches("input,textarea,[contenteditable]")) return;
  const commandK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
  // "/" is plain typing: skip it with modifiers, inside editors or selects, during IME and over open popovers.
  const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !e.defaultPrevented && e.keyCode !== 229
    && !e.target.isContentEditable && !e.target.closest?.("select,[role=textbox],[role=searchbox],[role=combobox]")
    && !("popover" in HTMLElement.prototype && $("#device").matches(":popover-open"));
  if (commandK || slash) {
    e.preventDefault();
    showFind("atelier.search_shortcut");
  }
});
for (const dialog of $$("dialog")) {
  // Search closes are counted; the setup dialog keeps its existing setup metrics.
  const close = () => {
    if (dialog === find && find.open) control("atelier.search_close");
    dialog.close();
  };
  dialog.querySelector("[data-close]").onclick = close;
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      close();
  };
}
find.addEventListener("cancel", () => control("atelier.search_close"));

const tabs = $$("[data-host]");
function choose(host) {
  metric("action_taken", "setup_host", {target:host});
  tabs.forEach((btn) => {
    const on = btn.dataset.host === host;
    btn.setAttribute("aria-selected", on);
    btn.tabIndex = on ? 0 : -1;
  });
  const focused = document.activeElement;
  $$("#addModal [data-panel]").forEach((panel) => (panel.hidden = panel.dataset.panel !== host));
  $(".first-prompt").hidden = true;
  // A button in the old panel, such as "Show ChatGPT setup", is hidden now: keep focus in the dialog.
  if (focused !== document.body && modal.contains(focused) && !focused.checkVisibility())
    tabs.find((btn) => btn.dataset.host === host)?.focus({ preventScroll: true });
  modal.scrollTop = 0;
  history.replaceState(null, "", "#add-" + host);
}
tabs.forEach((tab, i) => {
  tab.onclick = () => choose(tab.dataset.host);
  tab.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const index =
      e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : i + (e.key === "ArrowRight" ? 1 : -1);
    const next = tabs[(index + tabs.length) % tabs.length];
    next.click();
    next.focus();
  };
});
modal.onclose = () => {
  if (location.hash.startsWith("#add")) history.replaceState(null, "", location.pathname + location.search);
};
$("[data-switch-chatgpt]").onclick = () => choose("chatgpt");
$("[data-all-code]").onclick = () => choose("code");
const urlText = $("[data-mcp-text]").textContent;
$$("[data-web-drawer]").forEach(link => link.onclick = event => {
  event.preventDefault();
  modal.close();
  showFind();
});
for (const b of $$("[data-copy],[data-copy-on-open],[data-copy-prompt],[data-snippet]")) {
  b.onclick = async () => {
    const text =
      b.dataset.snippet ||
      (b.hasAttribute("data-copy-prompt")
        ? $(".first-prompt blockquote").textContent
        : b.closest(".cli-row")?.querySelector("code").textContent || urlText);
    const target = b.dataset.copy || (b.dataset.snippet ? "snippet" : b.hasAttribute("data-copy-prompt") ? "prompt" : "mcp");
    try {
      if (b.hasAttribute("data-copy-on-open") && !$("#copyHelp").hidden) return;
      await copySetupText(text, modal);
      if (target === "mcp") $("#copyHelp").hidden = true;
      if (b.dataset.snippet) b.closest("[data-panel]").querySelector("[data-manual]").hidden = true;
      cue("success");
      metric("action_taken", "copied", {target});
      if (b.hasAttribute("data-copy-on-open")) return;
      const label = b.querySelector("[data-label]") || b;
      if (label.dataset.busy) return;
      const old = label.textContent;
      label.dataset.busy = "true";
      label.textContent = "Copied";
      setTimeout(() => {
        label.textContent = old;
        delete label.dataset.busy;
      }, 1400);
    } catch (err) {
      reportError("output", err);
      metric("action_taken", "copy_failed", {target});
      if (!modal.open) return;
      let field;
      if (target === "mcp") {
        $("#copyHelp").hidden = false;
        field = $("[data-mcp-text]");
      } else if (b.dataset.snippet) {
        const manual = b.closest("[data-panel]").querySelector("[data-manual]");
        manual.hidden = false;
        field = manual.querySelector(".manual-value");
        field.textContent = text;
      } else {
        field = b.closest(".cli-row")?.querySelector("code") || $(".first-prompt blockquote");
        field.tabIndex = -1;
      }
      selectForCopy(field);
    }
  };
}
// Ids from the original tour that old links may still point at. "connect" opens setup instead,
// and any id this page also uses (such as "drawer") stays here.
const tourIds = new Set([
  "again",
  "audio-sample",
  "edit-demo",
  "examples",
  "hide-address",
  "redact-sample",
  "narrate",
  "voice",
  "lemon",
  "receipts",
  "more-tools",
]);
function toTour(hash) {
  const params = new URLSearchParams(location.search);
  if (params.get("tour") === "1") return;
  params.set("tour", "1");
  location.replace("/?" + params + "#" + hash);
}
function navigate() {
  let hash = location.hash.slice(1);
  if (hash === "find") {
    history.replaceState(history.state, "", location.pathname + location.search);
    $("[data-search]").focus();
    showFind("atelier.search_link");
    return;
  }
  if (hash === "drawer") {
    $("#drawer").focus({preventScroll:true});
    if (walk) $("#drawer").scrollIntoView();
  }
  if (walk && hash === "why") $("#why").scrollIntoView();
  if (hash === "connect") {
    // Open setup unless another dialog, such as search, is already in use.
    if ($("dialog[open]:not(#addModal)")) return;
    hash = "add";
  }
  if (/^add(?:-(claude|agents|code|chatgpt))?$/.test(hash)) {
    if (!modal.open) { modal.showModal(); metric("action_taken", "setup"); }
    choose(hash.slice(4) || "claude");
    return;
  }
  if (modal.open) modal.close();
  if (hash.startsWith("show-")) {
    const selected = demos.findIndex((d) => hash === "show-" + d.id);
    if (selected >= 0) {
      if (walk) document.getElementById(hash).scrollIntoView();
      else {
        select(selected, true);
        $("#stage").scrollIntoView({ block: "nearest" });
      }
    }
  }
  if (["how", "explainer"].includes(hash)) $("#faq").scrollIntoView();
  if (
    (hash === "story" || hash.startsWith("story-") || tourIds.has(hash)) &&
    !document.getElementById(hash)
  )
    toTour(hash);
}
if (walk) mountWalk(demo, demos, makeDemo, bindDemo);
else mountChooser();
navigate();
addEventListener("hashchange", navigate);
const device = $("#device");
device.addEventListener("toggle", () => {
  if (!device.matches(":popover-open")) return;
  const anchor = $("[popovertarget]").getBoundingClientRect();
  device.style.left = Math.max(12, Math.min(innerWidth - device.offsetWidth - 12, anchor.left - 16)) + "px";
  device.style.top =
    (anchor.bottom + device.offsetHeight + 16 < innerHeight
      ? anchor.bottom + 8
      : Math.max(12, anchor.top - device.offsetHeight - 8)) + "px";
});
function stash(file) {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("no idb"));
      return;
    }
    const token = crypto.randomUUID();
    let expired = false,
      tx;
    const timer = setTimeout(() => {
      expired = true;
      try {
        tx?.abort();
      } catch {}
      reject(new Error("Storage timed out"));
    }, 30000);
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error);
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        if (expired) {
          db.close();
          return;
        }
        tx = db.transaction("files", "readwrite");
        tx.objectStore("files").put(
          { token, file, name: file.name, type: file.type, savedAt: Date.now() },
          "audio",
        );
        tx.oncomplete = () => {
          clearTimeout(timer);
          db.close();
          resolve(token);
        };
        tx.onabort = () => {
          clearTimeout(timer);
          db.close();
          reject(tx.error);
        };
      } catch (err) {
        clearTimeout(timer);
        db.close();
        reject(err);
      }
    };
  });
}
const drop = $("#drop");
window.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  if (!$("dialog[open]")) drop.classList.add("show");
});
window.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) drop.classList.remove("show");
});
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  drop.classList.remove("show");
  if ($("dialog[open]")) return;
  const file = [...e.dataTransfer.files].find(
    (f) => /^(audio|video)\//.test(f.type) || /\.(mp3|mp4|m4a|wav|aac|ogg|webm|opus|flac|mov)$/i.test(f.name),
  );
  if (!file) return notify("Drop an audio or video file to transcribe.");
  try {
    location.href = "/transcribe#handoff=" + (await stash(file));
  } catch (err) {
    reportError("storage", err, { tool: "transcribe", err_site: "file_handoff" });
    notify("Open Speech to Text and choose your file directly.");
  }
});
