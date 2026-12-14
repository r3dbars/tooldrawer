import { csv } from "../tools/formats.js";
import { initTourClip } from "./tour-clip.js";
import { pageTimeline } from "./scroll-motion.js";
import { cue } from "./sfx.js";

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
  const config = { rows: JSON.parse(stage.querySelector(".slips").dataset.rows) };
  const opening = $(".opening");
  const bridgePath = $(".bridge-path");
  const bridge = $(".bridge");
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
  for (let i = 0; i < 18; i++) {
    const spark = document.createElement("i");
    spark.style.setProperty("--a", i * 137 + "deg");
    spark.style.setProperty("--d", 1.7 + (i % 5) * 0.56 + "em");
    spark.style.setProperty("--delay", (i % 4) * 21 + "ms");
    $(".sparks").append(spark);
  }
  // Reserve each line from the beginning. Revealing letters never moves the scroll target.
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
    const bounds = el.getBoundingClientRect(),
      viewport = { top: mast.offsetHeight, bottom: innerHeight };
    return bounds.top < viewport.bottom && bounds.bottom > viewport.top;
  }
  let started = false;
  function intro() {
    if (motion.matches) {
      finishIntro();
      return;
    }
    opening.classList.add("intro");
    type($(".opening .type"), 26, () => {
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
      $(".connect b").textContent = $(".connection-status").textContent = "ToolDrawer opens in chat.";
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
  // The tour changes size on rotation, font load and example changes. Measure
  // it then, before revealing anything. Scrolling only needs the viewport.
  function measure() {
    if (!main.dataset.arrival) return;
    const y = scrollY;
    const position = el => el.getBoundingClientRect().top + y;
    const start = position(opening), mastHeight = mast.offsetHeight;
    const hold = motion.matches ? 0 : parseFloat(getComputedStyle(again).marginTop);
    const rangeStart = start - mastHeight;
    const rangeChanged = !layout || layout.hold !== hold || layout.start - layout.mast !== rangeStart;
    layout = {
      mast: mastHeight,
      start,
      pitch: position(pitch),
      end: position(welcome),
      // Offsets are relative to .opening and exclude the scrolling transform.
      connector: start + bridgePath.offsetTop + bridgePath.offsetHeight,
      hold,
      items: entries.filter(el => !el.closest("[hidden]")).map(item => {
        const box = item.getBoundingClientRect();
        return { item, top: box.top + y, bottom: box.bottom + y };
      }),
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
    const atTools = layout.end <= top + 1;
    if (main.hasAttribute("data-at-tools") !== atTools) main.toggleAttribute("data-at-tools", atTools);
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
        layout.connector + hold <= bottom + 8) connect();
    for (const entry of layout.items) {
      const { item } = entry;
      if (entry.top >= bottom - 50 || item.classList.contains("shown")) continue;
      if (entry.top > top && !motion.matches) {
        if (again.contains(item) && !bridge.classList.contains("lit")) continue;
        if (item.previousElementSibling?.classList.contains("writing")) continue;
      }
      reveal(item, entry.bottom > top);
    }
  }
  function onScroll() {
    if (scheduled || !layout || main.dataset.arrival !== "tour") return;
    if (main.hasAttribute("data-at-tools") && scrollY + layout.mast >= layout.end - 1) return;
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
  bridge.onclick = () => {
    connect();
    clearTimeout(advanceTimer);
    if (motion.matches || bridge.classList.contains("lit")) go($("#again"));
    else advanceTimer = later(820, () => go($("#again")));
  };
  // A swipe or wheel takes priority over the optional tap-to-advance.
  for (const event of ["wheel", "touchstart", "keydown"])
    main.addEventListener(event, () => clearTimeout(advanceTimer), { passive: true });
  // The main tour works by scrolling. Open extra examples only on request.
  const examples = $(".extra-examples");
  const choices = all(".previews button");
  function selectExample(target) {
    const selected = target?.closest(".extra-examples section");
    examples.hidden = !selected;
    for (const choice of choices) {
      const panel = document.getElementById(choice.getAttribute("aria-controls"));
      choice.setAttribute("aria-expanded", String(panel === selected));
      panel.hidden = panel !== selected;
    }
    pause();
    measure();
  }
  for (const choice of choices) choice.onclick = () => {
    const panel = document.getElementById(choice.getAttribute("aria-controls"));
    selectExample(panel.hidden ? panel : null);
    if (!panel.hidden) {
      panel.focus({ preventScroll: true });
      go(panel);
    }
  };
  $(".all-examples").onclick = () => {
    const choice = $('.previews [aria-expanded="true"]');
    selectExample(null);
    choice.focus({ preventScroll: true });
    go($("#examples"));
  };
  // Only the button contains the address. The underlying illustration is already
  // masked, so the exported pixels never contain the original text.
  const mask = $(".mask-address");
  const saveCopy = $(".redact-save");
  const maskStatus = $(".redact-status");
  let copyUrl;
  function setMasked(hidden) {
    mask.setAttribute("aria-pressed", String(hidden));
    $(".redact-instruction").textContent = hidden ? "Address hidden. Tap to undo." : "Tap the address to hide it.";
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
    } catch {
      if (mask.getAttribute("aria-pressed") === "true")
        maskStatus.textContent = "Couldn’t prepare the copy.";
    }
  }
  mask.onclick = () => {
    setMasked(mask.getAttribute("aria-pressed") !== "true");
    pop();
  };

  // Going straight to the real tool is also a completed tour.
  for (const link of all("#edit-demo a, .try-tool")) link.addEventListener("click", onComplete);
  const slider = $(".wipe input");
  slider.oninput = () => {
    slider.parentElement.style.setProperty("--split", slider.value + "%");
    slider.setAttribute("aria-valuetext", slider.value + "% original");
  };

  // Preserve transparency in the exported PNG while keeping the embedded image small.
  const lemon = $(".wipe img");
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
  // Wait for the photo step so a returning visitor never downloads demo media.
  let preparing = false;
  function prepareLemon() {
    if (preparing) return;
    preparing = true;
    lemon.loading = "eager";
    exportLemon().catch(() => { $("#download-lemon").hidden = true; });
  }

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
    $("#sum").textContent = valid ? "$" + (cents / 100).toFixed(2) : "-";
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
  const clip = initTourClip($("#audio-sample"));
  const takes = all("#voice audio");
  clip.audio.onplay = () => active.pause();
  const voiceChoice = $("#voice-choice");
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
    clip.audio.pause();
    const track = active;
    if (track.error) track.load();
    try {
      await track.play();
    } catch (e) {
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
    bars.forEach((bar, k) => (bar.style.height = levels[i][k] + "px"));
    voiceChoice.selectedIndex = i;
    save.href = active.src;
    save.download = i ? "lemonade-george.mp3" : "lemonade-heart.mp3";
    error.textContent = "";
    playback();
    if (resume) start();
  }
  voiceChoice.onchange = () => select(voiceChoice.selectedIndex);
  takes.forEach((audio) => {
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
    if (!active.paused) return active.pause();
    start();
  };
  seek.oninput = () => {
    const duration = active.duration || (active === takes[0] ? 7 : 8);
    active.currentTime = (duration * seek.value) / 1000;
    time();
  };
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
    slider.value = 50;
    slider.oninput();
    amounts.forEach((field, i) => (field.value = config.rows[i][3]));
    updateSheet();
    joined = false;
    bridge.classList.remove("on", "lit");
    $(".connection-status").textContent = "";
    $(".connect b").textContent = "Scroll to try it";
    // Reset the viewport before evaluating which messages are already in view.
    window.scrollTo({ top: main.scrollTop + opening.getBoundingClientRect().top - mast.offsetHeight - 6, behavior: "instant" });
    opening.classList.remove("intro", "ready", "waiting", "replied");
    entries.forEach((el) => el.classList.remove("shown", "writing"));
    all(".typing,.ink,.sent").forEach((el) => el.classList.remove("typing", "ink", "sent"));
    started = false;
    measure();
  }
  $(".restart").onclick = () => {
    stage.focus({ preventScroll: true });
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
    measure();
  });
  const dialog = $("#script");
  for (const button of all(".file")) button.onclick = () => {
    document.querySelectorAll("audio").forEach(clip => clip.pause());
    dialog.showModal();
  };
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close();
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
      visibility.disconnect();
      pause();
    },
  };
}
