import { csv } from "../tools/formats.js";
import { cue } from "./sfx.js";

export function initStory(onComplete) {
  const $ = (s) => stage.querySelector(s);
  const all = (s) => [...stage.querySelectorAll(s)];
  const stage = document.getElementById("story");
  const main = document.scrollingElement;
  const mast = document.querySelector(".mast");
  const pitch = $(".pitch h2");
  const drawer = document.getElementById("drawer");
  let completed = false;
  const config = { rows: JSON.parse(stage.querySelector(".slips").dataset.rows) };
  const opening = $(".opening");
  const bridge = $(".bridge");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const entries = all(".enter");
  const scroll = (top) => window.scrollTo({ top, behavior: motion.matches ? "instant" : "smooth" });
  const go = (el) => scroll(main.scrollTop + el.getBoundingClientRect().top - mast.offsetHeight - 6);
  function pop() { if (active.paused) cue("tick"); }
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
      if (index % 4 === 1 && inView(bubble)) cue("tick");
      if (index < glyphs.length) later(ms, advance);
      else {
        el.classList.remove("typing");
        bubble.classList.add("sent");
        if (inView(bubble)) cue("click");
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
      $(".connect b").textContent = $(".connection-status").textContent = "ToolDrawer connected";
      $(".connect use").setAttribute("href", "#tick");
      frame();
    };
    if (motion.matches) contact();
    else later(320, contact);
  }
  function reveal(item) {
    if (item.closest("#lemon")) prepareLemon();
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
    // A hidden walkthrough has zero-size rectangles, not visible messages.
    if (main.dataset.arrival !== "tour") {
      clearTimeout(advanceTimer);
      return;
    }
    const top = mast.offsetHeight, bottom = innerHeight, height = bottom - top;
    if (!completed && pitch.getBoundingClientRect().top < bottom - 50) {
      completed = true;
      onComplete();
    }
    const atTools = drawer.getBoundingClientRect().top <= top + height * .35;
    main.toggleAttribute("data-at-tools", atTools);
    const progress = Math.max(0, top - opening.getBoundingClientRect().top);
    if (!started && opening.getBoundingClientRect().top < bottom - Math.min(180, height * .3)) {
      started = true;
      intro();
    }
    const hold = motion.matches ? 0 : Math.min(125, height * 0.16);
    stage.style.setProperty("--hold-space", hold + "px");
    bridge.style.setProperty("--hold", Math.min(progress * 0.58, hold) + "px");
    // On short screens let the connector scroll into view before it snaps shut.
    if (!joined && progress > Math.min(80, height * 0.12) &&
        bridge.getBoundingClientRect().bottom <= bottom + 8) connect();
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
  }
  window.addEventListener("scroll", frame, { passive: true });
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
  const takes = all("audio");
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
  play.onclick = $("#sample").onclick = event => {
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
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) active.pause();
  });
  function replay() {
    cancelTimers();
    active.pause();
    $("#copy-result").textContent = "";
    select(0);
    slider.value = 50;
    slider.oninput();
    amounts.forEach((field, i) => (field.value = config.rows[i][3]));
    updateSheet();
    joined = false;
    bridge.classList.remove("on", "lit");
    $(".connection-status").textContent = "";
    $(".connect b").textContent = "Scroll to connect ToolDrawer";
    $(".connect use").setAttribute("href", "#next");
    // Reset the viewport before evaluating which messages are already in view.
    window.scrollTo({ top: main.scrollTop + opening.getBoundingClientRect().top - mast.offsetHeight - 6, behavior: "instant" });
    opening.classList.remove("ready", "waiting", "replied");
    entries.forEach((el) => el.classList.remove("shown", "writing"));
    all(".typing,.ink,.sent").forEach((el) => el.classList.remove("typing", "ink", "sent"));
    started = false;
    frame();
  }
  $(".restart").onclick = () => {
    $(".file").focus({ preventScroll: true });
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

  for (const button of all(".requests button")) {
    button.onclick = () => copyText(button, $("#copy-result"));
  }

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
  frame();
  new ResizeObserver(frame).observe(stage);
  return {
    replay,
    pause: () => active.pause(),
    stop() {
      cancelTimers();
      visibility.disconnect();
      active.pause();
    },
  };
}
