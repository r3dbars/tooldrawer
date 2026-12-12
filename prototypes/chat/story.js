const $ = (s) => document.querySelector(s);
const all = (s) => [...document.querySelectorAll(s)];
const main = $("main");
const stage = $(".stage");
const opening = $(".opening");
const bridge = $(".bridge");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const entries = all(".enter");
const tape = $(".tape");
const check = $(".checker");
const original = $(".compare");
const scroll = (top) => main.scrollTo({ top, behavior: motion.matches ? "instant" : "smooth" });
const go = (el) => scroll(main.scrollTop + el.getBoundingClientRect().top - main.getBoundingClientRect().top - 12);
// The speaker controls both the recordings and the synthesized cues.
const speaker = $("#sound");
let context, effects;
let sound = false;
let explicitMute = false;
function setSound(enabled) {
  sound = enabled;
  speaker.setAttribute("aria-pressed", String(sound));
  speaker.title = sound ? "Mute demo" : "Unmute demo";
  for (const take of takes) take.muted = !sound;
  if (effects) effects.gain.value = Number(sound);
}
function enableCues() {
  if (!window.AudioContext) return;
  try {
    if (!context) {
      context = new AudioContext();
      effects = context.createGain();
      effects.connect(context.destination);
    }
    context.resume().catch(() => {});
  } catch {
    // A host can block Web Audio while still allowing the HTML audio player.
  }
}
function tone(from, to, duration, volume, delay = 0) {
  if (!sound || !effects || context.state !== "running" || document.hidden || $("dialog").open || !active.paused)
    return;
  const t = context.currentTime + delay;
  const oscillator = context.createOscillator(),
    gain = context.createGain();
  oscillator.frequency.setValueAtTime(from, t);
  oscillator.frequency.exponentialRampToValueAtTime(to, t + duration);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  oscillator.connect(gain).connect(effects);
  oscillator.start(t);
  oscillator.stop(t + duration + 0.01);
}
function pop() {
  tone(425, 795, 0.13, 0.045);
}
function click() {
  tone(1640, 122, 0.042, 0.125);
  tone(290, 65, 0.085, 0.11, 0.024);
  tone(880, 880, 0.25, 0.042, 0.08);
  tone(1320, 1320, 0.31, 0.032, 0.145);
}
speaker.onclick = () => {
  if (!sound) enableCues();
  setSound(!sound);
  explicitMute = !sound;
  if (sound && main.scrollTop < 15 && active.paused && !motion.matches) replay();
  else if (sound) pop();
};
const pending = new Set();
function later(wait, fn) {
  const id = setTimeout(() => {
    pending.delete(id);
    fn();
  }, wait);
  pending.add(id);
  return id;
}
function cancelTimers() {
  pending.forEach(clearTimeout);
  pending.clear();
}
for (let i = 0; i < 18; i++) {
  const spark = document.createElement("i");
  spark.style.setProperty("--a", i * 137 + "deg");
  spark.style.setProperty("--d", 1.7 + (i % 5) * 0.56 + "em");
  spark.style.setProperty("--delay", (i % 4) * 21 + "ms");
  $(".sparks").append(spark);
}
// Reserve each line from the beginning, including the file. Revealing letters never moves the scroll target.
for (const el of all(".type")) {
  const line = el.textContent;
  const label = document.createElement("span");
  label.className = "reader";
  label.textContent = line;
  const glyphs = document.createElement("span");
  glyphs.setAttribute("aria-hidden", "true");
  for (const letter of line) {
    const glyph = document.createElement("span");
    glyph.textContent = letter;
    glyphs.append(glyph);
  }
  el.replaceChildren(label, glyphs);
}
function type(el, ms, done) {
  const bubble = el.closest(".ask");
  const glyphs = el.lastChild.children;
  let index = 0;
  const start = performance.now();
  el.classList.add("typing");
  function advance() {
    const count = Math.min(glyphs.length, 1 + Math.floor((performance.now() - start) / ms));
    while (index < count) glyphs[index++].className = "ink";
    if (index % 2 === 1 && inView(bubble)) tone(470 + (index % 5) * 88, 95, 0.037, 0.037);
    if (index < glyphs.length) later(ms, advance);
    else {
      el.classList.remove("typing");
      bubble.classList.add("sent");
      if (inView(bubble)) tone(350, 101, 0.095, 0.09);
      later(170, done);
    }
  }
  advance();
}
function inView(el) {
  const bounds = el.getBoundingClientRect(),
    viewport = main.getBoundingClientRect();
  return bounds.top < viewport.bottom && bounds.bottom > viewport.top;
}
function intro() {
  if (motion.matches) {
    finishIntro();
    return;
  }
  opening.classList.add("intro");
  type($(".opening .type"), 43, () => {
    opening.classList.add("waiting");
    later(1260, () => {
      opening.classList.add("replied");
      pop();
      later(540, finishIntro);
    });
  });
}
function finishIntro() {
  opening.classList.remove("intro", "waiting", "replied");
  opening.classList.add("ready");
}
let joined = false;
let advanceTimer;
function connect() {
  if (joined) return;
  joined = true;
  if (opening.classList.contains("intro")) {
    cancelTimers();
    $(".opening .type").classList.remove("typing");
    finishIntro();
  }
  bridge.classList.add("on");
  const contact = () => {
    if (inView(bridge)) click();
    bridge.classList.add("lit");
    $(".connect b").textContent = "ToolDrawer connected";
    $(".connect use").setAttribute("href", "#tick");
    frame();
  };
  if (motion.matches) contact();
  else later(320, contact);
}
function reveal(item) {
  item.classList.add("shown");
  const prompt = item.querySelector(".type");
  if (prompt && !motion.matches && inView(item)) {
    item.classList.add("writing");
    type(prompt, item.closest("#again") ? 34 : 27, () => {
      item.classList.remove("writing");
      frame();
    });
  }
  if (item.classList.contains("answer") && !motion.matches) {
    later(830, () => {
      if (inView(item)) pop();
    });
  }
}
function frame() {
  const { top, bottom, height } = main.getBoundingClientRect();
  const progress = main.scrollTop;
  main.classList.toggle("scrolled", progress > 16);
  const hold = motion.matches ? 0 : Math.min(125, height * 0.16);
  main.style.setProperty("--hold-space", hold + "px");
  bridge.style.setProperty("--hold", Math.min(progress * 0.58, hold) + "px");
  if (progress > Math.min(80, height * 0.12)) connect();
  for (const item of entries) {
    if (item.classList.contains("shown")) continue;
    const y = item.getBoundingClientRect().top;
    if (y >= bottom - 50) continue;
    if (y > top && !motion.matches) {
      if (item.closest("#again") && !bridge.classList.contains("lit")) continue;
      if (item.previousElementSibling?.classList.contains("writing")) continue;
    }
    reveal(item);
  }
  if (motion.matches) return;
  const rect = tape.getBoundingClientRect();
  if (rect.bottom > top && rect.top < bottom)
    tape.style.setProperty("--drift", Math.round(((rect.top + rect.bottom - top - bottom) / height) * 15) + "px");
}
main.addEventListener("scroll", frame, { passive: true });
main.addEventListener("focusin", (e) => {
  const item = e.target.closest(".enter");
  if (item && !item.classList.contains("shown")) item.classList.add("shown");
});
bridge.onclick = () => {
  connect();
  clearTimeout(advanceTimer);
  if (motion.matches || bridge.classList.contains("lit")) go($("#again"));
  else advanceTimer = later(820, () => go($("#again")));
};
// A swipe or wheel takes priority over the optional tap-to-advance.
for (const event of ["wheel", "touchstart", "keydown"])
  main.addEventListener(event, () => clearTimeout(advanceTimer), { passive: true });
$(".guide").onclick = $(".learn").onclick = () => go($("#how"));
$(".checker .original").src = $("#lemon .photo img").src;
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
const amounts = config.rows.map(([, shop, date, total]) => {
  const row = $("tbody").insertRow();
  row.insertCell().textContent = shop;
  row.insertCell().textContent = date.slice(0, 5);
  const field = document.createElement("input");
  field.inputMode = "decimal";
  field.setAttribute("aria-label", shop + " amount in dollars");
  field.value = total;
  field.maxLength = 7;
  field.oninput = updateSheet;
  field.onchange = () => {
    if (field.getAttribute("aria-invalid") === "false") field.value = Number(field.value).toFixed(2);
  };
  row.insertCell().append(field);
  return field;
});
function updateSheet() {
  let cents = 0;
  const rows = config.rows.map(([source, shop, date], i) => {
    const field = amounts[i];
    const valid = /^\d{1,4}(\.\d{0,2})?$/.test(field.value);
    field.setAttribute("aria-invalid", !valid);
    const value = valid ? Number(field.value) : NaN;
    cents += Math.round(value * 100);
    return [source, shop, date, value.toFixed(2)];
  });
  const valid = Number.isFinite(cents);
  $("#sum").textContent = valid ? "$" + (cents / 100).toFixed(2) : "—";
  $("#amount-error").textContent = valid ? "" : "Enter an amount from 0 to 9999.99.";
  const link = $(".csv");
  link.setAttribute("aria-disabled", !valid);
  if (valid)
    link.href =
      "data:text/csv;charset=utf-8," +
      encodeURIComponent("\ufeff" + csv([["Source", "Merchant", "Date", "Total"], ...rows]));
  else link.removeAttribute("href");
}
updateSheet();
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
  $("#sample").classList.toggle("playing", playing);
  $("#sample").setAttribute("aria-label", playing ? "Pause lemonade ad" : "Play lemonade ad");
  $("#sample-error").textContent = error.textContent;
  play.setAttribute("aria-label", playing ? "Pause voiceover" : "Play voiceover");
  time();
}
async function start() {
  error.textContent = "";
  $("#sample-error").textContent = "";
  const track = active;
  if (track.error) track.load();
  try {
    await track.play();
  } catch (e) {
    if (track === active && e.name !== "AbortError")
      error.textContent = "Can’t play here. Save the MP3 or open the standalone demo.";
    playback();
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
    if (active === audio) {
      error.textContent = "Audio unavailable. Try playing it again.";
      playback();
    }
  };
});
select(0);
setSound(false);
play.onclick = $("#sample").onclick = () => {
  if (!active.paused) return active.pause();
  // A first Play gesture opts in to audio. An explicit mute persists across takes.
  if (!sound && !explicitMute) {
    enableCues();
    setSound(true);
  }
  start();
};
seek.oninput = () => {
  if (Number.isFinite(active.duration)) active.currentTime = (active.duration * seek.value) / 1000;
  time();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) active.pause();
});
function replay() {
  cancelTimers();
  active.pause();
  $("#copy-result").textContent = "";
  select(0);
  if (check.getAttribute("aria-pressed") === "true") check.click();
  amounts.forEach((field, i) => (field.value = config.rows[i][3]));
  updateSheet();
  joined = false;
  bridge.classList.remove("on", "lit");
  $(".connect b").textContent = "Scroll to connect ToolDrawer";
  $(".connect use").setAttribute("href", "#next");
  main.scrollTop = 0;
  opening.classList.remove("ready", "waiting", "replied");
  entries.forEach((el) => el.classList.remove("shown", "writing"));
  all(".typing,.ink,.sent").forEach((el) => el.classList.remove("typing", "ink", "sent"));
  intro();
  frame();
}
$(".restart").onclick = () => {
  main.focus({ preventScroll: true });
  replay();
};
motion.addEventListener("change", () => {
  if (motion.matches) {
    cancelTimers();
    finishIntro();
    all(".typing,.writing").forEach((el) => el.classList.remove("typing", "writing"));
    if (joined && !bridge.classList.contains("lit")) {
      joined = false;
      connect();
    }
  }
  frame();
});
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
async function copyText(element, result) {
  try {
    await navigator.clipboard.writeText(element.textContent.trim());
    result.textContent = "Copied.";
  } catch {
    element.focus();
    window.getSelection().selectAllChildren(element);
    result.textContent = "Copy the selected text to continue.";
  }
}
copy.onclick = () => copyText(code, statusText);
for (const button of all(".requests button")) {
  button.onclick = () => copyText(button, $("#copy-result"));
}
const filter = $("#filter");
const results = $("#results");
function populateLibrary() {
  for (const tool of config.tools) {
    const link = document.createElement("a");
    link.href = tool.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const icon = new Image();
    icon.alt = "";
    icon.src = tool.icon;
    const text = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = tool.name;
    text.append(name, tool.tagline);
    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    arrow.setAttribute("class", "icon");
    arrow.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(arrow.namespaceURI, "use");
    use.setAttribute("href", "#external");
    arrow.append(use);
    link.append(icon, text, arrow);
    results.append(link);
  }
}
function searchTools() {
  const words = filter.value.trim().toLowerCase().split(/\s+/);
  let count = 0;
  for (const [i, tool] of config.tools.entries()) {
    const show = words.every((word) => tool.search.includes(word));
    results.children[i].hidden = !show;
    if (show) count++;
  }
  $("#matches").textContent = count
    ? count + (count === 1 ? " tool" : " tools") + " · Each opens in a new tab"
    : "No matches. Try “audio” or “photo”.";
  $("#reset").hidden = count > 0;
  results.scrollTop = 0;
}
function resetSearch() {
  filter.value = "";
  searchTools();
}
filter.oninput = searchTools;
$("#reset").onclick = () => {
  resetSearch();
  filter.focus();
};
function show(view) {
  active.pause();
  const views = { setup: "Add ToolDrawer", script: "script.txt", library: "All tools" };
  $("#title").textContent = views[view];
  for (const key of Object.keys(views)) $("#" + key).hidden = key !== view;
  dialog.classList.toggle("catalog", view === "library");
  if (view === "library") {
    if (!results.children.length) populateLibrary();
    resetSearch();
  }
  dialog.showModal();
  if (view === "library" && matchMedia("(pointer: fine)").matches) filter.focus();
}
choose("chatgpt");
all(".file").forEach((b) => (b.onclick = () => show("script")));
all(".add").forEach((b) => (b.onclick = () => show("setup")));
all(".browse").forEach((b) => (b.onclick = () => show("library")));
$(".close").onclick = () => dialog.close();
dialog.onclick = (e) => {
  const r = dialog.getBoundingClientRect();
  if (
    e.target === dialog &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    dialog.close();
};
// A review link opens the explainer directly. The normal demo always starts at the first message.
const review = stage.dataset.review || location.hash.slice(1);
if (["how", "more-tools"].includes(review)) {
  finishIntro();
  frame();
  const openGuide = () => {
    main.scrollTop +=
      document.getElementById(review).getBoundingClientRect().top - main.getBoundingClientRect().top;
    frame();
  };
  openGuide();
  const offset = main.scrollTop;
  document.fonts.ready.then(() => {
    if (Math.abs(main.scrollTop - offset) < 2) openGuide();
  });
} else {
  intro();
  frame();
}
new ResizeObserver(frame).observe(main);
