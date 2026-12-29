// Find Video Moments browser UI module.
// Scans a video locally with TinyCLIP ViT-40M-32 in a Web Worker, ranks
// highlights immediately, and answers follow-up plain-English or reference-photo
// queries without re-scanning the video.
// No default exports.
import {
  el,
  button,
  save,
  copyResult,
  outputName,
  scrollSafe,
  resetPicker,
  nextTask,
} from "./controls.js";
import { limitedDevice } from "./device.js";
import { checkWhole } from "./edit-video/cut-short.js";
import { incompleteImage } from "./image-copy.js";
import { workerLoad } from "./worker-load.js";
import { mediaError, playFailed, trackScrub } from "./transport.js";
import { actionKey } from "../ui/components/controls.js";
import { formatClipTime, formatTenths } from "../ui/components/clip-clock.js";
import { control, firstValue, reportError } from "../ui/metrics.js";
import {
  DEFAULT_TOP,
  adaptiveFps,
  formatChapters,
  formatTimestamp,
  rankHighlightMoments,
  rankQueryMoments,
  sampleTimestamps,
} from "./find-moments/core.js";
import {
  captureFramePng,
  createWorkerClient,
  isAbortError,
  loadVideoMetadata,
  rasterReferenceImage,
  resolveOrigin,
  trimMomentClip,
} from "./find-moments/media.js";
import { scanFrames } from "./find-moments/scan.js";
import { heicAdvice } from "./studio-recovery.js";

const CLIP_PAD_OPTIONS = [2, 5, 10];
const THUMB_W = 160;
const THUMB_H = 90;

function isImageFile(file) {
  return Boolean(
    file &&
      (String(file.type || "").startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name || "")),
  );
}

function hasDraggedImage(event) {
  const items = Array.from(event.dataTransfer?.items || []);
  if (items.some((item) => item.kind === "file" && String(item.type || "").startsWith("image/"))) {
    return true;
  }
  const files = Array.from(event.dataTransfer?.files || []);
  return files.some(isImageFile);
}

const PLAY_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.5 5.4a1.6 1.6 0 0 1 2.4-1.4l11 6.6a1.6 1.6 0 0 1 0 2.8l-11 6.6a1.6 1.6 0 0 1-2.4-1.4Z"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.2"/></svg>';
const PHOTO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-6 6-3-3-4 4"/></svg>';

export async function runFindMoments(ctx, files) {
  const file = files[0];
  const { signal } = ctx;
  signal.throwIfAborted();

  ctx.status("Opening your video…");
  await checkWhole(file);
  signal.throwIfAborted();

  const workspaceController = new AbortController();
  const wsSignal = workspaceController.signal;
  signal.addEventListener("abort", () => workspaceController.abort(signal.reason), { once: true });

  // Keep the same decoder and clock for scanning and playback.
  const player = el("video", "fm-video");
  player.muted = player.playsInline = true;
  player.preload = "auto";
  ctx.cleanup(() => {
    player.pause();
    player.removeAttribute("src");
    player.load();
  });

  const thumbCanvas = document.createElement("canvas");
  const thumbCtx = thumbCanvas.getContext("2d");

  let frames = [];
  let duration = 0, start = 0;
  let sampledFps = 1;

  let load, workerClient;
  try {
    // Reject broken and overlong files before starting a model download.
    const meta = await loadVideoMetadata(player, ctx.url(file), wsSignal);
    wsSignal.throwIfAborted();
    ctx.status("Preparing model…");
    load = workerLoad("find-moments", signal);
    // After the weights arrive, prepare at most one batch during session setup.
    // A worker without a session progress event simply waits for init as before.
    let sessionStarting;
    const starting = new Promise(resolve => { sessionStarting = resolve; });
    workerClient = createWorkerClient(wsSignal, (msg) => {
      if (signal.aborted) return;
      if (msg.stage === "model_fetch") {
        load.fetching(msg.transfer);
        // One bar for the download, then one for the scan. Neither goes back.
        if (msg.transfer) ctx.status("Downloading model…", msg.fraction, msg.transfer);
      } else if (msg.stage === "model_session") {
        load.fetched();
        if (!limitedDevice()) sessionStarting();
      }
    });
    ctx.cleanup(() => {
      workspaceController.abort(Object.assign(new Error("Cancelled"), { name: "AbortError", code: "aborted" }));
      workerClient.terminate();
    });

    let initialized = false;
    const ready = workerClient.call("init", { base: resolveOrigin() + "/edit-video-runtime/" }).then(() => {
      load.ready();
      initialized = true;
      if (!wsSignal.aborted) ctx.status("Scanning video…", 0);
    }, error => {
      load.fail(error);
      workspaceController.abort(error);
      throw error;
    });
    await Promise.race([starting, ready]);
    wsSignal.throwIfAborted();

    const scale = Math.min(THUMB_W / meta.width, THUMB_H / meta.height);
    thumbCanvas.width = Math.max(1, Math.round(meta.width * scale));
    thumbCanvas.height = Math.max(1, Math.round(meta.height * scale));
    duration = meta.duration;
    start = meta.start;
    sampledFps = adaptiveFps(duration);
    const step = 1 / sampledFps;
    const timestamps = sampleTimestamps(duration, sampledFps);

    frames = await scanFrames(file, player, timestamps, step, {
      signal: wsSignal,
      ready: initialized ? undefined : ready,
      encode: (frames, count) => workerClient.call("encodeFrames", { frames, count }, [frames.buffer]),
      onBatch: () => load.firstInfer(),
      thumbnail() {
        thumbCtx.drawImage(player, 0, 0, thumbCanvas.width, thumbCanvas.height);
        return thumbCanvas.toDataURL("image/jpeg", 0.72);
      },
      onFrame(fraction) {
        if (initialized) ctx.status("Scanning video…", fraction);
        return nextTask();
      },
    });
  } finally {
    load?.close();
    thumbCanvas.width = thumbCanvas.height = 0;
  }

  signal.throwIfAborted();
  if (typeof ctx.firstValue === "function") ctx.firstValue("first_result");
  else firstValue(ctx.tool?.id, "first_result");

  // ---- Interactive single-use workspace ----
  const root = el("div", "fm");

  let state = {
    mode: "highlights",
    query: "",
    refPhotoName: "",
    refPhotoPreview: "",
    lastQueryEmbed: null,
    padSec: 2,
    moments: [],
    selectedIndex: 0,
    selectedPeak: null,
    searching: false,
  };

  function rankCurrentMoments() {
    if (state.mode === "query" && state.lastQueryEmbed) {
      return rankQueryMoments(frames, state.lastQueryEmbed, {
        top: DEFAULT_TOP,
        padSec: state.padSec,
        minScore: 0.16,
        durationSec: duration,
        fps: sampledFps,
        matchMode: "text",
        query: state.query,
      });
    }
    if (state.mode === "image" && state.lastQueryEmbed) {
      return rankQueryMoments(frames, state.lastQueryEmbed, {
        top: DEFAULT_TOP,
        padSec: state.padSec,
        minScore: 0.35,
        durationSec: duration,
        fps: sampledFps,
        matchMode: "image",
      });
    }
    return rankHighlightMoments(frames, {
      top: DEFAULT_TOP,
      padSec: state.padSec,
      durationSec: duration,
    });
  }

  state.moments = rankCurrentMoments();

  // Reference photo drag-and-drop protection: intercept image drops so studio.js
  // doesn't reset the scanned video workspace.
  root.addEventListener("dragover", (event) => {
    if (!hasDraggedImage(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    root.classList.add("is-photo-drag");
  });
  root.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && root.contains(event.relatedTarget)) return;
    root.classList.remove("is-photo-drag");
  });
  root.addEventListener("drop", (event) => {
    root.classList.remove("is-photo-drag");
    const dropped = Array.from(event.dataTransfer?.files || []);
    const imgFile = dropped.find(isImageFile);
    if (!imgFile) return;
    event.preventDefault();
    event.stopPropagation();
    if (dropped.length > 1) {
      searchNote.textContent = "Choose one file at a time.";
      return;
    }
    runImageSearch(imgFile);
  });

  // Search bar row
  const searchForm = el("form", "fm-search");
  const inputWrap = el("div", "fm-input-wrap");
  const queryInput = el("input", "fm-query");
  queryInput.type = "search";
  queryInput.placeholder = file._momentsSample ? "Try “red sneaker”" : "Describe a moment";
  queryInput.setAttribute("aria-label", "Describe a moment to find in this video");
  queryInput.setAttribute("data-focus-result", "");

  let photoInput = el("input");
  photoInput.type = "file";
  photoInput.accept = "image/*";
  photoInput.hidden = true;

  const photoBtn = el("button", "fm-photo-btn");
  photoBtn.type = "button";
  photoBtn.innerHTML = PHOTO_SVG;
  photoBtn.setAttribute("aria-label", "Match a reference photo");
  photoBtn.setAttribute("aria-pressed", "false");
  photoBtn.title = "Match a reference photo";
  photoBtn.onclick = () => photoInput.click();

  inputWrap.append(queryInput, photoBtn);

  const searchActions = el("div", "fm-search-actions");
  const keyRow = el("div", "transport td-keys");
  const findBtn = actionKey("Find", { primary: true });
  findBtn.type = "submit";
  keyRow.append(findBtn);

  const bestChip = el("button", "fm-chip", "Best moments");
  bestChip.type = "button";
  bestChip.setAttribute("aria-pressed", "true");

  searchActions.append(keyRow, bestChip);
  searchForm.append(inputWrap, searchActions, photoInput);

  // A failed search keeps the last results, so say beside the field that they are not new.
  const searchNote = el("p", "fm-clip-note");
  searchNote.setAttribute("role", "status");

  const refChipRow = el("div");
  refChipRow.hidden = true;

  // Player + pinned timeline
  const stage = el("div", "fm-stage");
  const videoBox = el("div", "fm-video-box");
  player.currentTime = start;
  player.muted = false;
  videoBox.append(player);

  const transportBar = el("div", "fm-transport");
  const playBtn = el("button", "fm-play");
  playBtn.type = "button";
  playBtn.innerHTML = PLAY_SVG;
  playBtn.setAttribute("aria-label", "Play");

  const timeline = el("div", "fm-timeline");
  const track = el("div", "fm-track");
  const progressBar = el("div", "fm-progress");
  const spansLayer = el("div", "fm-spans");
  track.append(progressBar, spansLayer);

  const scrub = el("input", "fm-scrub");
  scrub.type = "range";
  scrub.min = 0;
  scrub.max = 1000;
  scrub.value = 0;
  scrub.setAttribute("aria-label", "Seek video");
  scrollSafe(scrub);
  trackScrub(scrub, { duration, get currentTime() { return player.currentTime - start; } });

  const playhead = el("div", "fm-playhead");
  const pinsLayer = el("div", "fm-pins");
  timeline.append(track, scrub, playhead, pinsLayer);

  const clockEl = el("span", "fm-clock", `${formatClipTime(0, duration)} / ${formatClipTime(duration)}`);
  transportBar.append(playBtn, timeline, clockEl);
  stage.append(videoBox, transportBar);

  // Summary, clip window selector, cards, export bar
  const summaryRow = el("div", "fm-summary");
  const summaryText = el("span");
  const padBar = el("div", "fm-pad-bar");
  padBar.setAttribute("role", "group");
  padBar.setAttribute("aria-label", "Clip window");
  const padLabel = el("span", "fm-pad-label", "Clip");
  padBar.append(padLabel);
  const padButtons = CLIP_PAD_OPTIONS.map((sec) => {
    const btn = el("button", "fm-pad-btn", `±${sec}s`);
    btn.type = "button";
    btn.setAttribute("aria-pressed", state.padSec === sec ? "true" : "false");
    btn.setAttribute("aria-label", `Clip window plus or minus ${sec} seconds`);
    btn.onclick = () => {
      if (state.padSec === sec) return;
      state.padSec = sec;
      for (let i = 0; i < CLIP_PAD_OPTIONS.length; i++) {
        padButtons[i].setAttribute("aria-pressed", CLIP_PAD_OPTIONS[i] === sec ? "true" : "false");
      }
      // Padding can merge separate hits and change their ranks. Keep the
      // chosen scene, even when shortening the window separates it again.
      const peak = state.selectedPeak ?? chosen()?.peakSec;
      state.moments = rankCurrentMoments();
      const exact = state.moments.findIndex(m => m.peakSec === peak);
      state.selectedIndex = exact >= 0 ? exact : Math.max(0, state.moments.findIndex(m => m.start <= peak && peak < m.end));
      renderResults();
      if (resting) restOnMoment();
    };
    padBar.append(btn);
    return btn;
  });
  summaryRow.append(summaryText);

  // One pair of save buttons for the highlighted moment, beside the clip length.
  // Inside the cards they opened and closed with each choice and moved the list.
  const chosen = () => state.moments[state.selectedIndex];
  const clipNote = el("p", "fm-clip-note");
  clipNote.setAttribute("role", "status");
  const say = message => { clipNote.textContent = message; };
  // The scan belongs to the result. Searches and saves only belong to
  // the current visit, even when a cancelled replacement brings it back.
  let actions = new AbortController();
  ctx.cleanup(() => actions.abort());
  function saveMoment(label, busy, failed, prepare) {
    const btn = button(label, async () => {
      const m = chosen();
      if (!m || btn.disabled) return;
      const { signal } = actions;
      const reset = () => {
        btn.ariaBusy = "false";
        btn.disabled = !chosen();
        btn.textContent = label;
      };
      say("");
      btn.ariaBusy = "true";
      btn.disabled = true;
      btn.textContent = busy;
      signal.addEventListener("abort", reset, { once: true });
      try {
        const output = await prepare(m, signal);
        if (signal.aborted) return;
        if (output) await save(output.blob, output.name);
        else say("Clip trim isn't supported in this browser. Use Save frame or Copy timestamps.");
      } catch (err) {
        if (!isAbortError(err, signal)) say(failed);
      } finally {
        signal.removeEventListener("abort", reset);
        if (!signal.aborted) reset();
      }
    });
    return btn;
  }
  const saveFrameBtn = saveMoment("Save frame", "Saving…", "Could not save this frame. Try playing the video first.", async (m, signal) => {
    const blob = await captureFramePng(player.src, m.peakSec, signal);
    if (!blob) throw new Error("No frame to save");
    const stamp = formatTimestamp(m.peakSec).replaceAll(":", "m") + "s";
    return { blob, name: outputName(file.name, `frame-${stamp}.png`, `frame-${stamp}.png`) };
  });
  const saveClipBtn = saveMoment("Save clip", "Saving clip…", "Could not trim this clip here. Try Save frame or Copy timestamps.", async (m, signal) => {
    const trimmed = await trimMomentClip(file, m.start, m.end, signal, player);
    if (!trimmed) return null;
    const stamp = formatTimestamp(m.start).replaceAll(":", "m") + "s";
    const name = outputName(file.name, `moment-${m.rank}-${stamp}.${trimmed.ext}`, `moment-${m.rank}.${trimmed.ext}`);
    return { blob: trimmed.blob, name };
  });
  const saveRow = el("div", "fm-saves");
  saveRow.append(padBar, saveClipBtn, saveFrameBtn, clipNote);

  const listEl = el("div", "fm-list");
  const exportBar = el("div", "fm-exports");

  let copyTimer;
  const copyBtn = button("Copy timestamps", async () => {
    const { signal } = actions;
    const snapshot = state.moments;
    const chapters = formatChapters(snapshot);
    if (!chapters) return;
    clearTimeout(copyTimer);
    try {
      await copyResult(chapters, "result");
      if (signal.aborted || snapshot !== state.moments) return;
      copyBtn.textContent = "Copied";
    } catch {
      if (signal.aborted || snapshot !== state.moments) return;
      copyBtn.textContent = "Copy failed";
    }
    copyTimer = setTimeout(() => { copyBtn.textContent = "Copy timestamps"; }, 1800);
  });

  // Holds its width while it says Copied, so Save JSON stays put.
  copyBtn.classList.add("fm-copy");
  copyBtn.setAttribute("data-room", "Copy timestamps");

  const saveJsonBtn = button("Save JSON", () => {
    const payload = {
      tool: "find-moments",
      source: file.name,
      mode: state.mode,
      ...(state.query ? { query: state.query } : {}),
      durationSec: Math.round(duration * 100) / 100,
      sampledFrames: frames.length,
      moments: state.moments.map(({ frameIndex: _unused, ...rest }) => rest),
      chapters: formatChapters(state.moments),
    };
    save(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
      outputName(file.name, "moments.json", "moments.json"),
    );
  });

  exportBar.append(copyBtn, saveJsonBtn);

  let sendTimer;
  function resetSend() {
    if (sendBtn.ariaBusy === "true") return;
    clearTimeout(sendTimer);
    sendBtn.disabled = !state.moments.length;
    sendBtn.textContent = "Send to chat";
  }
  const sendBtn = button("Send to chat", async () => {
    if (sendBtn.disabled || sendBtn.hidden || !sendBtn.isConnected || wsSignal.aborted) return;
    const snapshot = state.moments;
    const activation = ctx.activation;
    sendBtn.disabled = true;
    control("host.send_context", { tool: ctx.tool?.id });
    sendBtn.ariaBusy = "true";
    sendBtn.textContent = "Sending…";
    let ok;
    try {
      ok = await ctx.onSendToHost?.({
        summary: formatChapters(snapshot),
        structured: {
          mode: state.mode,
          query: state.query || null,
          durationSec: Math.round(duration * 100) / 100,
          moments: snapshot.map(({ frameIndex: _unused, ...rest }) => rest),
        },
      });
    } catch {
      ok = false;
    }
    if (wsSignal.aborted) return;
    sendBtn.ariaBusy = "false";
    if (!sendBtn.isConnected || snapshot !== state.moments || activation !== ctx.activation) return resetSend();
    sendBtn.textContent = ok ? "Sent" : "Use Copy";
    sendTimer = setTimeout(resetSend, 1800);
  });
  if (!ctx.isStandalone?.()) {
    sendBtn.dataset.share = "";
    sendBtn.hidden = !ctx.isConnected?.();
    exportBar.append(sendBtn);
  }

  root.append(searchForm, searchNote, refChipRow, stage, summaryRow, saveRow, listEl, exportBar);

  // ---- Playback wiring ----
  let rafId = 0;
  // A paused player rests on the moment's best frame, the one on its card.
  // Play then starts from the beginning of the clip.
  let resting = false;
  function restOnMoment() {
    const m = chosen();
    resting = Boolean(m) && player.paused;
    if (!m) return;
    player.currentTime = start + (resting ? m.peakSec : m.start);
    syncClock();
  }
  function syncClock() {
    const cur = Math.max(0, Math.min(duration, player.currentTime - start));
    const pct = cur / duration;
    progressBar.style.width = `${(pct * 100).toFixed(2)}%`;
    playhead.style.left = `${(pct * 100).toFixed(2)}%`;
    const sliderVal = Math.round(pct * 1000);
    if (scrub.valueAsNumber !== sliderVal) scrub.value = sliderVal;
    const elapsed = formatClipTime(cur, duration);
    const total = formatClipTime(duration);
    clockEl.textContent = `${elapsed} / ${total}`;
    scrub.setAttribute("aria-valuetext", `${elapsed} of ${total}`);
  }

  function tickPlayback() {
    syncClock();
    if (!player.paused) rafId = requestAnimationFrame(tickPlayback);
  }

  async function togglePlay() {
    if (!player.paused) {
      player.pause();
      return;
    }
    if (resting) player.currentTime = start + chosen().start;
    resting = false;
    try {
      await player.play();
    } catch (err) {
      playFailed(err);
      player.controls = true;
    }
  }

  playBtn.onclick = togglePlay;
  player.onclick = togglePlay;
  syncClock();
  player.addEventListener("seeked", syncClock);
  player.addEventListener("play", () => {
    playBtn.innerHTML = PAUSE_SVG;
    playBtn.setAttribute("aria-label", "Pause");
    cancelAnimationFrame(rafId);
    tickPlayback();
  });
  player.addEventListener("pause", () => {
    cancelAnimationFrame(rafId);
    playBtn.innerHTML = PLAY_SVG;
    playBtn.setAttribute("aria-label", "Play");
    syncClock();
  });
  player.addEventListener("error", () => {
    if (player.error && player.isConnected && player.getAttribute("src")) {
      reportError("playback", mediaError(player.error));
    }
  });
  scrub.oninput = () => {
    resting = false;
    player.currentTime = start + (duration * scrub.valueAsNumber) / 1000;
    syncClock();
  };

  ctx.cleanup(() => {
    cancelAnimationFrame(rafId);
    clearTimeout(copyTimer);
    clearTimeout(sendTimer);
  });

  let cardRefs = [];
  let markerRefs = [];

  function syncSelection() {
    for (let i = 0; i < cardRefs.length; i++) {
      const selected = i === state.selectedIndex;
      const { card, mainBtn } = cardRefs[i];
      card.classList.toggle("is-selected", selected);
      mainBtn.setAttribute("aria-pressed", selected ? "true" : "false");
    }
    for (let i = 0; i < markerRefs.length; i++) {
      const selected = i === state.selectedIndex;
      const { span, pin } = markerRefs[i];
      span.classList.toggle("is-active", selected);
      pin.classList.toggle("is-active", selected);
      pin.setAttribute("aria-pressed", selected ? "true" : "false");
    }
  }

  async function jumpToMoment(index, autoPlay = true) {
    const moment = state.moments[index];
    if (!moment) return;
    state.selectedIndex = index;
    state.selectedPeak = moment.peakSec;
    say("");
    syncSelection();
    resting = false;
    try {
      player.currentTime = start + moment.start;
      syncClock();
      if (autoPlay) await player.play();
    } catch (err) {
      playFailed(err);
    }
  }

  // ---- Rendering ----
  // The cards describe the clip that will be saved. Keep half-second
  // sampling boundaries visible, even though chapters use whole seconds.
  function clipTime(t) {
    return duration >= 1 && !Number.isInteger(t) ? formatTenths(t) : formatClipTime(t, duration);
  }

  function renderRefChip() {
    if (state.mode !== "image" || !state.refPhotoPreview) {
      refChipRow.hidden = true;
      refChipRow.replaceChildren();
      photoBtn.setAttribute("aria-pressed", "false");
      return;
    }
    photoBtn.setAttribute("aria-pressed", "true");
    refChipRow.hidden = false;
    const chip = el("div", "fm-ref-chip");
    const img = el("img");
    img.src = state.refPhotoPreview;
    img.alt = "Reference photo";
    const label = el("span", "", `Matching photo: ${state.refPhotoName || "Image"}`);
    const clearBtn = el("button", "fm-ref-clear", "×");
    clearBtn.type = "button";
    clearBtn.setAttribute("aria-label", "Clear reference photo");
    clearBtn.onclick = () => showBestMoments();
    chip.append(img, label, clearBtn);
    refChipRow.replaceChildren(chip);
  }

  function renderTimelineMarkers() {
    spansLayer.replaceChildren();
    pinsLayer.replaceChildren();
    markerRefs = [];
    if (!(duration > 0)) return;

    state.moments.forEach((m, idx) => {
      const selected = idx === state.selectedIndex;
      const startPct = Math.max(0, Math.min(100, (m.start / duration) * 100));
      const endPct = Math.max(startPct + 0.8, Math.min(100, (m.end / duration) * 100));
      const span = el("div", selected ? "fm-span is-active" : "fm-span");
      span.style.left = `${startPct.toFixed(2)}%`;
      span.style.width = `${Math.max(0.8, endPct - startPct).toFixed(2)}%`;
      spansLayer.append(span);

      const pinPct = Math.max(1, Math.min(99, (m.peakSec / duration) * 100));
      const pin = el("button", selected ? "fm-pin is-active" : "fm-pin");
      pin.type = "button";
      pin.style.left = `${pinPct.toFixed(2)}%`;
      pin.setAttribute("aria-pressed", selected ? "true" : "false");
      pin.setAttribute("aria-label", `Jump to moment ${idx + 1} at ${clipTime(m.start)} (${m.reason})`);
      pin.title = `${clipTime(m.start)} · ${m.reason}`;
      pin.onclick = (event) => {
        event.stopPropagation();
        jumpToMoment(idx, true);
      };
      pinsLayer.append(pin);
      markerRefs.push({ span, pin });
    });
  }

  function renderResults() {
    renderRefChip();
    renderTimelineMarkers();
    bestChip.setAttribute("aria-pressed", state.mode === "highlights" ? "true" : "false");

    const count = state.moments.length;
    const best = state.mode === "highlights";
    if (count) summaryText.textContent = `${count} ${best ? "best " : ""}${count === 1 ? "moment" : "moments"} found`;
    else if (best) summaryText.textContent = "No standout moments detected";
    else summaryText.textContent = state.mode === "image" ? "No close visual match for this photo" : "No close matches";

    copyBtn.disabled = count === 0;
    for (const btn of [saveClipBtn, saveFrameBtn]) btn.disabled = !count || btn.ariaBusy === "true";
    say("");
    searchNote.textContent = "";
    saveJsonBtn.disabled = count === 0;
    resetSend();

    listEl.replaceChildren();
    cardRefs = [];
    if (!count) {
      const empty = el(
        "div",
        "fm-empty",
        state.mode === "query"
          ? "Try simpler visual words (colors, objects, actions), match a reference photo, or tap Best moments."
          : "Try describing a specific moment in the search box above.",
      );
      listEl.append(empty);
      return;
    }

    state.moments.forEach((m, idx) => {
      const selected = idx === state.selectedIndex;
      const card = el("article", selected ? "fm-card is-selected" : "fm-card");

      const mainBtn = el("button", "fm-card-main");
      mainBtn.type = "button";
      mainBtn.setAttribute("aria-pressed", selected ? "true" : "false");
      mainBtn.onclick = () => jumpToMoment(idx, true);

      const thumbWrap = el("div", "fm-thumb-wrap");
      const thumbImg = el("img", "fm-thumb");
      thumbImg.src = frames[m.frameIndex]?.thumb || "";
      thumbImg.alt = `Frame at ${clipTime(m.peakSec)}`;
      const rankBadge = el("span", "fm-rank", `#${m.rank}`);
      thumbWrap.append(thumbImg, rankBadge);

      const body = el("div", "fm-card-body");
      const top = el("div", "fm-card-top");
      const timeRange = el("span", "fm-time", `${clipTime(m.start)} – ${clipTime(m.end)}`);
      top.append(timeRange);
      // The order already ranks the moments. Only a doubtful match needs a word.
      if (state.mode !== "highlights" && m.confidence === "low") top.append(el("span", "fm-badge", m.reason));
      body.append(top);

      mainBtn.append(thumbWrap, body);

      card.append(mainBtn);
      listEl.append(card);
      cardRefs.push({ card, mainBtn });
    });
  }

  // ---- Search handlers ----
  let searchGen = 0;

  function showMatches(embedding) {
    state.lastQueryEmbed = embedding;
    state.moments = rankCurrentMoments();
    state.selectedIndex = 0;
    state.selectedPeak = null;
    resting = false;
    renderResults();
    if (embedding) restOnMoment();
  }

  function stopSearch() {
    searchGen++;
    state.searching = false;
    findBtn.disabled = false;
  }

  ctx.onInterrupt?.(() => {
    stopSearch();
    actions.abort();
    actions = new AbortController();
    photoInput = resetPicker(photoInput);
    clearTimeout(copyTimer);
    copyBtn.textContent = "Copy timestamps";
  });

  function showBestMoments() {
    stopSearch();
    state.mode = "highlights";
    state.query = "";
    state.refPhotoName = "";
    state.refPhotoPreview = "";
    showMatches(null);
  }

  async function runTextSearch(rawQuery) {
    const q = String(rawQuery || "").trim();
    if (!q) {
      showBestMoments();
      return;
    }
    if (wsSignal.aborted) return;
    const gen = ++searchGen;
    state.searching = true;
    findBtn.disabled = true;
    try {
      const { embeddings } = await workerClient.call("encodeText", { queries: [q] }, [], actions.signal);
      if (wsSignal.aborted || gen !== searchGen) return;
      state.mode = "query";
      state.query = q;
      state.refPhotoName = "";
      state.refPhotoPreview = "";
      showMatches(embeddings);
    } catch (err) {
      if (!isAbortError(err, wsSignal) && gen === searchGen) {
        reportError("model_infer", err, { tool: "find-moments" });
        searchNote.textContent = "Could not search for that. Press Find to try again.";
      }
    } finally {
      if (gen === searchGen) {
        state.searching = false;
        findBtn.disabled = false;
      }
    }
  }

  async function runImageSearch(photoFile) {
    if (!photoFile || wsSignal.aborted) return;
    const gen = ++searchGen;
    state.searching = true;
    findBtn.disabled = true;
    try {
      const kind = photoFile.size ? await incompleteImage(photoFile) : null;
      if (wsSignal.aborted || gen !== searchGen) return;
      if (!photoFile.size || kind) {
        reportError("input_decode", { code: kind ? "truncated" : "empty_input" }, { tool: "find-moments" });
        searchNote.textContent = kind
          ? `This ${kind} is incomplete. Wait for the copy or download to finish, then choose it again.`
          : "Empty file. Choose another copy.";
        return;
      }
      const { pixels, preview } = await rasterReferenceImage(photoFile, actions.signal);
      if (wsSignal.aborted || gen !== searchGen) return;
      const { embedding } = await workerClient.call("encodeImage", { pixels }, [pixels.buffer], actions.signal);
      if (wsSignal.aborted || gen !== searchGen) return;
      state.mode = "image";
      state.query = "";
      queryInput.value = "";
      state.refPhotoName = photoFile.name;
      state.refPhotoPreview = preview;
      showMatches(embedding);
    } catch (err) {
      if (!isAbortError(err, wsSignal) && gen === searchGen) {
        reportError("input_decode", err, { tool: "find-moments" });
        searchNote.textContent = err?.name === "HeicUnsupportedError"
          ? heicAdvice
          : "Could not match this photo. Try a JPG, PNG, WebP or HEIC.";
      }
    } finally {
      if (gen === searchGen) {
        state.searching = false;
        findBtn.disabled = false;
      }
    }
  }

  searchForm.onsubmit = (event) => {
    event.preventDefault();
    runTextSearch(queryInput.value);
  };
  bestChip.onclick = () => {
    queryInput.value = "";
    showBestMoments();
  };
  photoInput.onchange = () => {
    const picked = photoInput.files?.[0];
    photoInput = resetPicker(photoInput);
    if (picked) runImageSearch(picked);
  };

  renderResults();
  ctx.measure?.("find_moments_results", state.moments.length || 1, state.moments.length ? 0 : 1);
  ctx.show(root);
}
