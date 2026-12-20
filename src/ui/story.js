import { csv } from "../tools/formats.js";
import { initTourClip, syncBars } from "./tour-clip.js";
import { pageTimeline } from "./scroll-motion.js";
import { cue } from "./sfx.js";
import { control, reportError } from "./metrics.js";
import { editShape } from "../telemetry/vocab.js";

// Fixed labels from src/telemetry/controls/home.js. interaction.js reports a
// trusted click on a tagged element, so those presses need no explicit call.
const tag = (el, id) => { if (el && id && !el.dataset.tdControl) el.dataset.tdControl = id; };
const TRY_TOOL = {
  "/edit-audio": "home.try_edit_audio",
  "/redact": "home.try_redact",
  "/voice": "home.try_voice",
  "/cutout": "home.try_cutout",
  "/spreadsheet": "home.try_spreadsheet",
};
// The two sample takes, as voice labels: heart.mp3 and george.mp3.
const TAKE_VOICES = ["af_heart", "bm_george"];

// One event per slider gesture: a pointer drag or a key press ends with
// "change". Telemetry never runs on the per-frame input path beyond a timestamp.
export function gesture(input, emit) {
  let from = null, began = 0, dragging = false;
  const startAt = (drag) => {
    if (from !== null) return;
    from = Number(input.value);
    began = performance.now();
    dragging = drag;
  };
  input.addEventListener("pointerdown", () => { from = null; startAt(true); }, { passive: true });
  // A tap that leaves the value unchanged fires no "change".
  input.addEventListener("pointerup", () => setTimeout(() => {
    if (from !== null && Number(input.value) === from) from = null;
  }), { passive: true });
  // Keys move the value before "input", so take the start on keydown.
  input.addEventListener("keydown", () => startAt(false), { passive: true });
  input.addEventListener("input", () => startAt(false), { passive: true });
  input.addEventListener("change", () => {
    if (from === null) return;
    const to = Number(input.value);
    emit(from, to, dragging, performance.now() - began);
    from = null;
  });
}

export function initStory(onComplete) {
  const $ = (s) => stage.querySelector(s);
  const all = (s) => [...stage.querySelectorAll(s)];
  const stage = document.getElementById("story");
  const main = document.scrollingElement;
  const mast = document.querySelector(".mast");
  const pitch = $(".pitch");
  const again = $("#again");
  const welcome = document.querySelector(".welcome");
  let completed = false;
  // Story milestones: the furthest moment reached, sent once a scroll burst
  // settles instead of once per revealed message.
  let furthest = -1, reported = -1, momentTimer = 0;
  function reached(index) {
    if (index <= furthest) return;
    furthest = index;
    clearTimeout(momentTimer);
    momentTimer = setTimeout(() => {
      if (furthest <= reported) return;
      reported = furthest;
      control("home.story_moment", { index: furthest, count: entries.length });
    }, 1500);
  }
  const config = { rows: JSON.parse(stage.querySelector(".slips").dataset.rows) };
  const opening = $(".opening");
  const openingType = $(".opening .type");
  const bridgePath = $(".bridge-path");
  const bridge = $(".bridge");
  const connectBold = $(".connect b");
  const connectStatus = $(".connection-status");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const entries = all(".enter");
  const scroll = (top) => window.scrollTo({ top, behavior: motion.matches ? "instant" : "smooth" });
  const go = (el) => scroll(main.scrollTop + el.getBoundingClientRect().top - mast.offsetHeight - 6);
  function pop() { if (active.paused && clip.audio.paused) cue("tick"); }
  function click() { cue("close"); }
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
  const sparksEl = $(".sparks");
  const sparksFrag = document.createDocumentFragment();
  for (let i = 0; i < 18; i++) {
    const spark = document.createElement("i");
    spark.style.cssText = `--a:${i * 137}deg;--d:${1.7 + (i % 5) * 0.56}em;--delay:${(i % 4) * 21}ms`;
    sparksFrag.appendChild(spark);
  }
  sparksEl.appendChild(sparksFrag);
  // Reserve each line from the beginning. Revealing letters never moves the scroll target.
  for (const el of all(".type")) {
    const line = el.textContent;
    const label = document.createElement("span");
    label.className = "reader";
    label.textContent = line;
    const glyphs = document.createElement("span");
    glyphs.setAttribute("aria-hidden", "true");
    for (let i = 0; i < line.length; i++) {
      const glyph = document.createElement("span");
      glyph.textContent = line[i];
      glyphs.appendChild(glyph);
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
      const audible = (count % 4 === 1 || count === glyphs.length) && inView(bubble);
      while (index < count) glyphs[index++].className = "ink";
      if (count % 4 === 1 && audible) cue("tick");
      if (index < glyphs.length) later(ms, advance);
      else {
        el.classList.remove("typing");
        bubble.classList.add("sent");
        if (audible) cue("click");
        later(170, done);
      }
    }
    advance();
  }
  function inView(el) {
    const bounds = el.getBoundingClientRect();
    const top = layout ? layout.mast : mast.offsetHeight;
    return bounds.top < innerHeight && bounds.bottom > top;
  }
  let started = false;
  function intro() {
    if (motion.matches) {
      finishIntro();
      return;
    }
    opening.classList.add("intro");
    type(openingType, 26, () => {
      opening.classList.add("waiting");
      later(920, () => {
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
  let isLit = false;
  let advanceTimer;
  function connect(byScroll) {
    if (joined) return;
    joined = true;
    if (byScroll === true) control("home.story_connected");
    if (opening.classList.contains("intro")) {
      cancelTimers();
      openingType.classList.remove("typing");
      finishIntro();
    }
    bridge.classList.add("on");
    const contact = () => {
      if (inView(bridge)) click();
      isLit = true;
      bridge.classList.add("lit");
      connectBold.textContent = connectStatus.textContent = "ToolDrawer opens in chat.";
      frame();
    };
    if (motion.matches) contact();
    else later(320, contact);
  }
  function reveal(item, visible) {
    if (item.closest("#lemon")) prepareLemon();
    item.classList.add("shown");
    const prompt = item.querySelector(".type");
    if (prompt && !motion.matches && visible) {
      item.classList.add("writing");
      type(prompt, 27, () => {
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
  const holdRate = .58;
  let layout, holdAnimation, offset = 0, scheduled = 0;
  let atTools = main.hasAttribute("data-at-tools");
  // The tour changes size on rotation, font load and example changes. Measure
  // it then, before revealing anything. Scrolling only needs the viewport.
  function measure() {
    if (!main.dataset.arrival) return;
    atTools = main.hasAttribute("data-at-tools");
    const y = scrollY;
    const position = el => el.getBoundingClientRect().top + y;
    const start = position(opening), mastHeight = mast.offsetHeight;
    const hold = motion.matches ? 0 : parseFloat(getComputedStyle(again).marginTop);
    const rangeStart = start - mastHeight;
    const rangeChanged = !layout || layout.hold !== hold || layout.start - layout.mast !== rangeStart;
    const items = [];
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (item.closest("[hidden]")) continue;
      const box = item.getBoundingClientRect();
      items.push({
        item,
        top: box.top + y,
        bottom: box.bottom + y,
        inAgain: again.contains(item),
        shown: item.classList.contains("shown"),
      });
    }
    layout = {
      mast: mastHeight,
      start,
      pitch: position(pitch),
      end: position(welcome),
      // Offsets are relative to .opening and exclude the scrolling transform.
      connector: start + bridgePath.offsetTop + bridgePath.offsetHeight,
      hold,
      items,
    };
    // The label changes while the plug is moving. Restarting the timeline on
    // that resize flashes its resting position for one frame in mobile Safari.
    if (rangeChanged) {
      holdAnimation?.cancel();
      holdAnimation = null;
      offset = Math.min(Math.max(0, y - rangeStart) * holdRate, hold);
      bridgePath.style.transform = "translateY(" + offset + "px)";
    }
    if (rangeChanged && hold > 0) {
      try {
        const timeline = pageTimeline();
        if (timeline) holdAnimation = bridgePath.animate(
          [{ transform: "translateY(0)" }, { transform: "translateY(" + hold + "px)" }],
          { timeline, rangeStart: rangeStart + "px", rangeEnd: rangeStart + hold / holdRate + "px", fill: "both" },
        );
      } catch {
        // A partially supported timeline still has the event-driven path.
      }
    }
    frame();
  }
  function frame() {
    if (!layout || main.dataset.arrival !== "tour") return;
    const y = scrollY, top = y + layout.mast, bottom = y + innerHeight;
    const height = bottom - top;
    const progress = Math.max(0, top - layout.start);
    if (!completed && layout.pitch < bottom - 50) {
      completed = true;
      onComplete();
    }
    const nextAtTools = layout.end <= top + 1;
    if (atTools !== nextAtTools) {
      atTools = nextAtTools;
      main.toggleAttribute("data-at-tools", nextAtTools);
    }
    if (!started && layout.start < bottom - Math.min(180, height * .3)) {
      started = true;
      intro();
    }
    const hold = Math.min(progress * holdRate, layout.hold);
    if (!holdAnimation && hold !== offset) {
      offset = hold;
      bridgePath.style.transform = "translateY(" + hold + "px)";
    }
    // On short screens let the connector scroll into view before it snaps shut.
    if (!joined && progress > Math.min(80, height * .12) &&
        layout.connector + hold <= bottom + 8) connect(true);
    const isReduced = motion.matches;
    const items = layout.items;
    const revealLine = bottom - 50;
    for (let i = 0; i < items.length; i++) {
      const entry = items[i];
      if (entry.shown || entry.top >= revealLine) continue;
      const item = entry.item;
      if (item.classList.contains("shown")) { entry.shown = true; continue; }
      if (entry.top > top && !isReduced) {
        if (entry.inAgain && !isLit) continue;
        if (item.previousElementSibling?.classList.contains("writing")) continue;
      }
      entry.shown = true;
      reveal(item, entry.bottom > top);
      reached(entries.indexOf(item));
    }
  }
  function onScroll() {
    if (scheduled || !layout || main.dataset.arrival !== "tour") return;
    if (atTools && scrollY + layout.mast >= layout.end - 1) return;
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      frame();
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  main.addEventListener("focusin", (e) => {
    const item = e.target.closest(".enter");
    if (item && !item.classList.contains("shown")) item.classList.add("shown");
  });
  tag(bridge, "home.demo_connect");
  bridge.onclick = () => {
    connect();
    clearTimeout(advanceTimer);
    if (motion.matches || isLit) go(again);
    else advanceTimer = later(820, () => go(again));
  };
  // A swipe or wheel takes priority over the optional tap-to-advance.
  for (const event of ["wheel", "touchstart", "keydown"])
    main.addEventListener(event, () => clearTimeout(advanceTimer), { passive: true });
  // The main tour works by scrolling. Open extra examples only on request.
  const examples = $(".extra-examples");
  const examplesAnchor = $("#examples");
  const choicePanels = all(".previews button").map(choice => [choice, document.getElementById(choice.getAttribute("aria-controls"))]);
  function selectExample(target) {
    const selected = target?.closest(".extra-examples section");
    examples.hidden = !selected;
    for (let i = 0; i < choicePanels.length; i++) {
      const [choice, panel] = choicePanels[i];
      const on = panel === selected;
      choice.setAttribute("aria-expanded", String(on));
      panel.hidden = !on;
    }
    pause();
    measure();
  }
  for (let i = 0; i < choicePanels.length; i++) {
    const [choice, panel] = choicePanels[i];
    choice.onclick = () => {
      control("home.example", { index: i, on: panel.hidden });
      selectExample(panel.hidden ? panel : null);
      if (!panel.hidden) {
        panel.focus({ preventScroll: true });
        go(panel);
      }
    };
  }
  tag($(".all-examples"), "home.examples_all");
  $(".all-examples").onclick = () => {
    const choice = $('.previews [aria-expanded="true"]');
    selectExample(null);
    choice.focus({ preventScroll: true });
    go(examplesAnchor);
  };
  // Only the button contains the address. The underlying illustration is already
  // masked, so the exported pixels never contain the original text.
  const mask = $(".mask-address");
  const saveCopy = $(".redact-save");
  const maskStatus = $(".redact-status");
  const redactInstruction = $(".redact-instruction");
  let copyUrl;
  tag(saveCopy, "home.demo_mask_save");
  function setMasked(hidden) {
    mask.setAttribute("aria-pressed", String(hidden));
    redactInstruction.textContent = hidden ? "Address hidden. Tap to undo." : "Tap the address to hide it.";
    maskStatus.textContent = hidden ? "Check before sharing" : "Sample screenshot";
    saveCopy.removeAttribute("href");
    saveCopy.setAttribute("aria-disabled", "true");
    if (hidden) prepareCopy();
  }
  async function prepareCopy() {
    try {
      if (!copyUrl) {
        const image = new Image();
        const svg = new XMLSerializer().serializeToString($(".order svg"));
        image.src = "data:image/svg+xml," + encodeURIComponent(svg);
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = 880;
        canvas.height = 436;
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        copyUrl = canvas.toDataURL("image/png");
      }
      if (mask.getAttribute("aria-pressed") !== "true") return;
      saveCopy.href = copyUrl;
      saveCopy.setAttribute("aria-disabled", "false");
    } catch (err) {
      reportError("export", err);
      if (mask.getAttribute("aria-pressed") === "true")
        maskStatus.textContent = "Couldn’t prepare the copy.";
    }
  }
  mask.onclick = () => {
    const hidden = mask.getAttribute("aria-pressed") !== "true";
    control("home.demo_mask", { on: hidden });
    setMasked(hidden);
    pop();
  };

  // Going straight to the real tool is also a completed tour.
  for (const link of all("#edit-demo a, .try-tool")) {
    tag(link, TRY_TOOL[link.getAttribute("href")]);
    link.addEventListener("click", onComplete);
  }
  tag($(".explore"), "home.tour_explore");
  const slider = $(".wipe input");
  const wipeEl = slider.parentElement;
  let lastSplit = slider.value;
  slider.oninput = () => {
    const val = slider.value;
    if (val === lastSplit) return;
    lastSplit = val;
    wipeEl.style.setProperty("--split", val + "%");
    slider.setAttribute("aria-valuetext", val + "% original");
  };
  gesture(slider, (from, to, drag, ms) =>
    control("home.demo_wipe", { index: to, direction: to < from ? "backward" : "forward", drag, drag_ms: ms }));

  // Preserve transparency in the exported PNG while keeping the embedded image small.
  const lemon = $(".wipe img");
  const downloadLemon = $("#download-lemon");
  tag(downloadLemon, "home.demo_lemon_save");
  async function exportLemon() {
    await lemon.decode();
    const c = document.createElement("canvas");
    c.width = lemon.naturalWidth;
    c.height = lemon.naturalHeight;
    c.getContext("2d").drawImage(lemon, 0, 0);
    c.toBlob((blob) => {
      if (blob) downloadLemon.href = URL.createObjectURL(blob);
    });
  }
  // Wait for the photo step so a returning visitor never downloads demo media.
  let preparing = false;
  function prepareLemon() {
    if (preparing) return;
    preparing = true;
    lemon.loading = "eager";
    exportLemon().catch(err => {
      reportError("export", err);
      downloadLemon.hidden = true;
    });
  }

  const tbody = $("tbody");
  const sumEl = $("#sum");
  const amountError = $("#amount-error");
  const csvLink = $(".csv");
  tag(csvLink, "home.demo_csv");
  const amounts = config.rows.map(([, shop, date, total], index) => {
    const row = tbody.insertRow();
    row.insertCell().textContent = shop;
    row.insertCell().textContent = date.slice(0, 5);
    const field = document.createElement("input");
    field.inputMode = "decimal";
    field.setAttribute("aria-label", shop + " amount in dollars");
    field.value = total;
    field.maxLength = 7;
    field.oninput = updateSheet;
    // One edit event per editing session, with lengths only.
    let before = field.value;
    field.addEventListener("focus", () => { before = field.value; });
    field.onchange = () => {
      control("home.demo_amount", { index, ...editShape(before, field.value) });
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
      const invalidStr = String(!valid);
      if (field.getAttribute("aria-invalid") !== invalidStr) field.setAttribute("aria-invalid", invalidStr);
      const value = valid ? Number(field.value) : NaN;
      cents += Math.round(value * 100);
      return [source, shop, date, value.toFixed(2)];
    });
    const valid = Number.isFinite(cents);
    sumEl.textContent = valid ? "$" + (cents / 100).toFixed(2) : "-";
    amountError.textContent = valid ? "" : "Enter an amount from 0 to 9999.99.";
    csvLink.setAttribute("aria-disabled", !valid);
    if (valid)
      csvLink.href =
        "data:text/csv;charset=utf-8," +
        encodeURIComponent("\ufeff" + csv([["Source", "Merchant", "Date", "Total"], ...rows]));
    else csvLink.removeAttribute("href");
  }
  updateSheet();
  const clip = initTourClip($("#audio-sample"));
  const voiceEl = $("#voice");
  const takes = all("#voice audio");
  clip.audio.onplay = () => active.pause();
  const voiceChoice = $("#voice-choice");
  const play = $("#play");
  const seek = $("#seek");
  const save = $("#download-audio");
  tag(save, "home.demo_voice_save");
  const error = $("#error");
  const timeEl = $("time");
  const barsEl = $(".bars");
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
  const barsFrag = document.createDocumentFragment();
  const bars = levels[0].map(() => {
    const bar = document.createElement("i");
    barsFrag.appendChild(bar);
    return bar;
  });
  barsEl.appendChild(barsFrag);
  let active = takes[0];
  let lastPlaying = null, lastSeekVal = "", lastSeekText = "", lastTimeText = "", lastPlayedCount = 0;
  function time() {
    const duration = Number.isFinite(active.duration) ? active.duration : active === takes[0] ? 7 : 8;
    const pct = active.ended ? 0 : active.currentTime / duration;
    const seekVal = String(Math.round(1000 * pct));
    if (seekVal !== lastSeekVal) seek.value = lastSeekVal = seekVal;
    const seekText = Math.round(duration * pct) + " of " + Math.round(duration) + " seconds";
    if (seekText !== lastSeekText) {
      lastSeekText = seekText;
      seek.setAttribute("aria-valuetext", seekText);
    }
    const rem = Math.round(duration * (1 - pct));
    const timeText = rem >= 0 && rem < 10 ? "0:0" + rem : "0:" + rem;
    if (timeText !== lastTimeText) timeEl.textContent = lastTimeText = timeText;
    lastPlayedCount = syncBars(bars, lastPlayedCount, pct);
  }
  function playback() {
    const playing = !active.paused;
    if (playing !== lastPlaying) {
      lastPlaying = playing;
      voiceEl.classList.toggle("playing", playing);
      play.setAttribute("aria-label", playing ? "Pause voiceover" : "Play voiceover");
    }
    time();
  }
  async function start() {
    error.textContent = "";
    clip.audio.pause();
    const track = active;
    if (track.error) track.load();
    try {
      await track.play();
    } catch (e) {
      if (e?.name !== "AbortError") reportError("playback", e);
      if (track === active && e.name !== "AbortError")
        error.textContent = "Can’t play here. Save the MP3 to listen.";
      playback();
    }
  }
  function select(i) {
    const resume = !active.paused;
    active.pause();
    active.currentTime = 0;
    active = takes[i];
    const lv = levels[i];
    for (let k = 0; k < bars.length; k++) bars[k].style.height = lv[k] + "px";
    voiceChoice.selectedIndex = i;
    save.href = active.src;
    save.download = i ? "lemonade-george.mp3" : "lemonade-heart.mp3";
    error.textContent = "";
    playback();
    if (resume) start();
  }
  voiceChoice.onchange = () => {
    control("home.demo_voice", { voice_id: TAKE_VOICES[voiceChoice.selectedIndex] || "other" });
    select(voiceChoice.selectedIndex);
  };
  takes.forEach((audio) => {
    const onEvent = () => { if (audio === active) playback(); };
    for (const event of ["playing", "pause", "ended", "loadedmetadata", "timeupdate"])
      audio.addEventListener(event, onEvent);
    audio.onerror = () => {
      if (active === audio) {
        reportError("playback", audio.error, { err_site: "story_player" });
        error.textContent = "Audio unavailable. Try playing it again.";
        playback();
      }
    };
  });
  select(0);

  // Keep the short preview with whichever message the visitor played.
  let source;
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.target === source && !entry.isIntersecting) active.pause();
    }
  });
  play.onclick = event => {
    source = event.currentTarget;
    visibility.disconnect();
    visibility.observe(source);
    control("home.demo_play", { on: active.paused });
    if (!active.paused) return active.pause();
    start();
  };
  seek.oninput = () => {
    const duration = active.duration || (active === takes[0] ? 7 : 8);
    lastSeekVal = seek.value;
    active.currentTime = (duration * seek.value) / 1000;
    time();
  };
  gesture(seek, (from, to, drag, ms) => {
    const duration = active.duration || (active === takes[0] ? 7 : 8);
    const at = (duration * to) / 1000, jump = (duration * Math.abs(to - from)) / 1000;
    control("home.demo_seek", {
      position_s: Math.round(at * 10) / 10,
      jump_s: Math.round(jump * 10) / 10,
      direction: to < from ? "backward" : "forward",
      drag,
      drag_ms: ms,
    });
  });
  function pause() {
    active.pause();
    clip.audio.pause();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });
  function replay() {
    cancelTimers();
    active.pause();
    select(0);
    clip.reset();
    selectExample(null);
    setMasked(false);
    lastSplit = "";
    slider.value = 50;
    slider.oninput();
    amounts.forEach((field, i) => (field.value = config.rows[i][3]));
    updateSheet();
    joined = false;
    isLit = false;
    bridge.classList.remove("on", "lit");
    connectStatus.textContent = "";
    connectBold.textContent = "Scroll to try it";
    // Reset the viewport before evaluating which messages are already in view.
    window.scrollTo({ top: main.scrollTop + opening.getBoundingClientRect().top - mast.offsetHeight - 6, behavior: "instant" });
    opening.classList.remove("intro", "ready", "waiting", "replied");
    entries.forEach((el) => el.classList.remove("shown", "writing"));
    all(".typing,.ink,.sent").forEach((el) => el.classList.remove("typing", "ink", "sent"));
    started = false;
    furthest = reported = -1;
    clearTimeout(momentTimer);
    measure();
  }
  tag($(".restart"), "home.demo_restart");
  $(".restart").onclick = () => {
    stage.focus({ preventScroll: true });
    replay();
  };
  motion.addEventListener("change", () => {
    if (motion.matches) {
      cancelTimers();
      finishIntro();
      all(".typing,.writing").forEach((el) => el.classList.remove("typing", "writing"));
      if (joined && !isLit) {
        joined = false;
        connect();
      }
    }
    measure();
  });
  const dialog = $("#script");
  for (const button of all(".file")) tag(button, "home.demo_script");
  tag(dialog.querySelector(".close"), "home.demo_script_close");
  for (const button of all(".file")) button.onclick = () => {
    document.querySelectorAll("audio").forEach(clip => clip.pause());
    dialog.showModal();
  };
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) {
      control("home.demo_script_dismiss");
      dialog.close();
    }
  };
  measure();
  const resize = new ResizeObserver(measure);
  for (const element of [stage, mast, opening, bridge]) resize.observe(element);
  return {
    start: frame,
    selectExample,
    replay,
    pause,
    stop() {
      holdAnimation?.cancel();
      holdAnimation = null;
      layout = null;
      cancelAnimationFrame(scheduled);
      scheduled = 0;
      cancelTimers();
      clearTimeout(momentTimer);
      visibility.disconnect();
      pause();
    },
  };
}
