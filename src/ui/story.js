import { csv } from "../tools/formats.js";

export function initStory(stage) {
  const $ = (s) => stage.querySelector(s);
  const all = (s) => [...stage.querySelectorAll(s)];
  const config = { rows: JSON.parse($("[data-rows]").dataset.rows) };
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

  play.onclick = () => {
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
  return {
    prepareLemon,
    pause: () => active.pause(),
    reset() {
      active.pause();
      select(0);
      slider.value = 50;
      slider.oninput();
      amounts.forEach((field, i) => (field.value = config.rows[i][3]));
      updateSheet();
    },
  };
}
