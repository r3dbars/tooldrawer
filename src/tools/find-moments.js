// Find Video Moments browser UI module.
// Scans a video locally with TinyCLIP ViT-40M-32 in a Web Worker, ranks
// highlights immediately, and answers follow-up plain-English or reference-photo
// queries in <50 ms without re-scanning the video.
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
import { workerLoad } from "./worker-load.js";
import { mediaError, playFailed, trackScrub } from "./transport.js";
import { actionKey } from "../ui/components/controls.js";
import { formatTime } from "../ui/components/clock.js";
import { control, firstValue, reportError } from "../ui/metrics.js";
import {
  CLIP_SIZE,
  DEFAULT_TOP,
  adaptiveFps,
  formatChapters,
  formatTimestamp,
  rankHighlightMoments,
  rankQueryMoments,
  rgbToClipTensor,
  sampleTimestamps,
} from "./find-moments/core.js";
import {
  captureFramePng,
  createWorkerClient,
  isAbortError,
  loadVideoMetadata,
  rasterReferenceImage,
  resolveOrigin,
  seekVideo,
  trimMomentClip,
  tryDecodeAudioRms,
} from "./find-moments/media.js";

const BATCH_SIZE = 8;
const CLIP_PAD_OPTIONS = [2, 5, 10];
const THUMB_W = 160;
const THUMB_H = 90;

function isImageFile(file) {
  return Boolean(
    file &&
      (String(file.type || "").startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || "")),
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

  ctx.status("Loading video search model…", 0.02);

  const workspaceController = new AbortController();
  const wsSignal = workspaceController.signal;
  signal.addEventListener("abort", () => workspaceController.abort(signal.reason), { once: true });

  let modelInitProgress = 0;
  const workerClient = createWorkerClient(wsSignal, (msg) => {
    if (signal.aborted) return;
    if (msg.stage === "model_fetch") {
      load.fetching(msg.transfer);
      modelInitProgress = msg.fraction ?? 0;
      ctx.status("Downloading video search model…", 0.02 + modelInitProgress * 0.28, msg.transfer);
    } else if (msg.stage === "model_session") {
      load.fetched();
      ctx.status("Starting video search model…", 0.32);
    }
  });
  ctx.cleanup(() => {
    workspaceController.abort(Object.assign(new Error("Cancelled"), { name: "AbortError", code: "aborted" }));
    workerClient.terminate();
  });

  const scanUrl = URL.createObjectURL(file);
  const scanVideo = el("video");
  scanVideo.muted = true;
  scanVideo.playsInline = true;
  scanVideo.preload = "auto";

  const clipCanvas = document.createElement("canvas");
  clipCanvas.width = CLIP_SIZE;
  clipCanvas.height = CLIP_SIZE;
  const clipCtx = clipCanvas.getContext("2d", { willReadFrequently: true });
  clipCtx.imageSmoothingEnabled = true;
  clipCtx.imageSmoothingQuality = "high";

  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = THUMB_W;
  thumbCanvas.height = THUMB_H;
  const thumbCtx = thumbCanvas.getContext("2d");

  let frames = [];
  let duration = 0;
  let sampledFps = 1;

  const load = workerLoad("find-moments", signal);
  try {
    // Only init failures belong to the model. Metadata can fail independently.
    const [, meta] = await Promise.all([
      workerClient.call("init", { base: resolveOrigin() + "/edit-video-runtime/" }).then(load.ready, error => {
        load.fail(error);
        throw error;
      }),
      loadVideoMetadata(scanVideo, scanUrl, signal),
    ]);
    signal.throwIfAborted();

    duration = meta.duration;
    sampledFps = adaptiveFps(duration);
    const step = 1 / sampledFps;
    const timestamps = sampleTimestamps(duration, sampledFps);

    const audioPromise = tryDecodeAudioRms(file, timestamps, step, signal);

    ctx.status("Scanning video…", 0.35);
    const batchPixels = new Float32Array(BATCH_SIZE * 3 * CLIP_SIZE * CLIP_SIZE);
    let batchMeta = [];
    let batchCount = 0;

    async function flushBatch() {
      if (!batchCount) return;
      const sendCount = batchCount;
      const payload = new Float32Array(sendCount * 3 * CLIP_SIZE * CLIP_SIZE);
      payload.set(batchPixels.subarray(0, payload.length));
      const metaList = batchMeta;
      batchCount = 0;
      batchMeta = [];

      const { embeddings, dim } = await workerClient.call(
        "encodeFrames",
        { frames: payload, count: sendCount },
        [payload.buffer],
      );
      signal.throwIfAborted();

      load.firstInfer();
      for (let i = 0; i < sendCount; i++) {
        frames.push({
          t: metaList[i].t,
          thumb: metaList[i].thumb,
          embedding: embeddings.slice(i * dim, (i + 1) * dim),
          audioRms: null,
        });
      }
    }

    for (let i = 0; i < timestamps.length; i++) {
      signal.throwIfAborted();
      const t = timestamps[i];
      await seekVideo(scanVideo, t, signal);
      signal.throwIfAborted();

      // Always full-frame resize 224x224 (fit: fill), never center-crop.
      clipCtx.drawImage(scanVideo, 0, 0, CLIP_SIZE, CLIP_SIZE);
      const rgba = clipCtx.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE).data;
      const tensor = rgbToClipTensor(rgba, CLIP_SIZE, CLIP_SIZE);
      batchPixels.set(tensor, batchCount * tensor.length);

      thumbCtx.drawImage(scanVideo, 0, 0, THUMB_W, THUMB_H);
      const thumb = thumbCanvas.toDataURL("image/jpeg", 0.72);

      batchMeta.push({ t, thumb });
      batchCount++;

      if (batchCount >= BATCH_SIZE || i === timestamps.length - 1) {
        await flushBatch();
      }
      ctx.status("Scanning video…", 0.35 + 0.63 * ((i + 1) / timestamps.length));
      await nextTask();
    }

    const audioRms = await audioPromise;
    signal.throwIfAborted();
    if (Array.isArray(audioRms) && audioRms.length === frames.length) {
      for (let i = 0; i < frames.length; i++) {
        frames[i].audioRms = audioRms[i];
      }
    }
  } finally {
    load.close();
    scanVideo.removeAttribute("src");
    scanVideo.load();
    URL.revokeObjectURL(scanUrl);
    clipCanvas.width = clipCanvas.height = 0;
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
    runImageSearch(imgFile);
  });

  // Search bar row
  const searchForm = el("form", "fm-search");
  const inputWrap = el("div", "fm-input-wrap");
  const queryInput = el("input", "fm-query");
  queryInput.type = "search";
  queryInput.placeholder = "Describe a moment, e.g. holding up a red shoe";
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

  const refChipRow = el("div");
  refChipRow.hidden = true;

  // Player + gold-pinned timeline
  const stage = el("div", "fm-stage");
  const videoBox = el("div", "fm-video-box");
  const player = el("video", "fm-video");
  player.playsInline = true;
  player.preload = "metadata";
  player.src = ctx.url(file);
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
  trackScrub(scrub, player);

  const playhead = el("div", "fm-playhead");
  const pinsLayer = el("div", "fm-pins");
  timeline.append(track, scrub, playhead, pinsLayer);

  const clockEl = el("span", "fm-clock", `0:00 / ${formatTime(duration)}`);
  transportBar.append(playBtn, timeline, clockEl);
  stage.append(videoBox, transportBar);

  // Summary, clip window selector, cards, export bar
  const summaryRow = el("div", "fm-summary");
  const summaryText = el("span");
  const summaryRight = el("div", "fm-summary-right");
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
      state.moments = rankCurrentMoments();
      state.selectedIndex = Math.min(state.selectedIndex, Math.max(0, state.moments.length - 1));
      renderResults();
    };
    padBar.append(btn);
    return btn;
  });
  const summaryMeta = el("span");
  summaryRight.append(padBar, summaryMeta);
  summaryRow.append(summaryText, summaryRight);

  const listEl = el("div", "fm-list");
  const exportBar = el("div", "fm-exports");

  let copyTimer;
  const copyBtn = button("Copy timestamps", async () => {
    const chapters = formatChapters(state.moments);
    if (!chapters) return;
    clearTimeout(copyTimer);
    try {
      await copyResult(chapters, "timestamps");
      copyBtn.textContent = "Copied";
    } catch {
      copyBtn.textContent = "Copy failed";
    }
    copyTimer = setTimeout(() => { copyBtn.textContent = "Copy timestamps"; }, 1800);
  });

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

  const sendBtn = button("Send to chat", async () => {
    if (sendBtn.ariaBusy === "true") return;
    control("host.send_context", { tool: ctx.tool?.id });
    sendBtn.ariaBusy = "true";
    sendBtn.textContent = "Sending…";
    const chapters = formatChapters(state.moments);
    const ok = await ctx.onSendToHost({
      summary: chapters || "No matching moments found.",
      structured: {
        mode: state.mode,
        query: state.query || null,
        durationSec: Math.round(duration * 100) / 100,
        moments: state.moments.map(({ frameIndex: _unused, ...rest }) => rest),
      },
    });
    sendBtn.ariaBusy = "false";
    sendBtn.textContent = ok ? "Sent" : "Use Copy";
  });
  if (!ctx.isStandalone?.()) {
    sendBtn.dataset.share = "";
    sendBtn.hidden = !ctx.isConnected?.();
    exportBar.append(sendBtn);
  }

  root.append(searchForm, refChipRow, stage, summaryRow, listEl, exportBar);

  // ---- Playback wiring ----
  let rafId = 0;
  function syncClock() {
    const cur = Number.isFinite(player.currentTime) ? player.currentTime : 0;
    const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : duration;
    const pct = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    progressBar.style.width = `${(pct * 100).toFixed(2)}%`;
    playhead.style.left = `${(pct * 100).toFixed(2)}%`;
    const sliderVal = Math.round(pct * 1000);
    if (scrub.valueAsNumber !== sliderVal) scrub.value = sliderVal;
    const elapsed = formatTime(cur);
    const total = formatTime(dur);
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
    try {
      await player.play();
    } catch (err) {
      playFailed(err);
      player.controls = true;
    }
  }

  playBtn.onclick = togglePlay;
  player.onclick = togglePlay;
  player.addEventListener("loadedmetadata", syncClock);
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
    const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : duration;
    if (dur > 0) {
      player.currentTime = (dur * scrub.valueAsNumber) / 1000;
      syncClock();
    }
  };

  ctx.cleanup(() => {
    cancelAnimationFrame(rafId);
    clearTimeout(copyTimer);
    player.pause();
  });

  let cardRefs = [];
  let markerRefs = [];

  function syncSelection() {
    for (let i = 0; i < cardRefs.length; i++) {
      const selected = i === state.selectedIndex;
      const { card, mainBtn, footer } = cardRefs[i];
      card.classList.toggle("is-selected", selected);
      mainBtn.setAttribute("aria-pressed", selected ? "true" : "false");
      footer.hidden = !selected;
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
    syncSelection();
    try {
      player.currentTime = moment.start;
      syncClock();
      if (autoPlay) await player.play();
    } catch (err) {
      playFailed(err);
    }
  }

  // ---- Rendering ----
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
      pin.setAttribute("aria-label", `Jump to moment ${idx + 1} at ${formatTimestamp(m.start)} (${m.reason})`);
      pin.title = `${formatTimestamp(m.start)} · ${m.reason}`;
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
    if (state.mode === "highlights") {
      summaryText.textContent = count ? `${count} best moments found` : "No standout moments detected";
    } else if (state.mode === "image") {
      summaryText.textContent = count
        ? `${count} matching ${count === 1 ? "moment" : "moments"} for reference photo`
        : "No close visual match for this photo";
    } else {
      summaryText.textContent = count
        ? `${count} ${count === 1 ? "moment" : "moments"} matching “${state.query}”`
        : `No close matches for “${state.query}”`;
    }
    summaryMeta.textContent = `${frames.length} ${frames.length === 1 ? "scene" : "scenes"} checked`;

    copyBtn.disabled = count === 0;
    saveJsonBtn.disabled = count === 0;
    sendBtn.disabled = count === 0;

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
      thumbImg.alt = `Frame at ${formatTimestamp(m.peakSec)}`;
      const rankBadge = el("span", "fm-rank", `#${m.rank}`);
      thumbWrap.append(thumbImg, rankBadge);

      const body = el("div", "fm-card-body");
      const top = el("div", "fm-card-top");
      const timeRange = el("span", "fm-time", `${formatTimestamp(m.start)} – ${formatTimestamp(m.end)}`);
      const badge = el("span", m.confidence === "high" ? "fm-badge is-high" : "fm-badge", m.reason);
      top.append(timeRange, badge);
      body.append(top);

      mainBtn.append(thumbWrap, body);

      const footer = el("div", "fm-card-footer");
      footer.hidden = !selected;

      const actionsRow = el("div", "fm-card-actions");
      const clipNote = el("div", "fm-clip-note");
      clipNote.hidden = true;

      const saveFrameBtn = button("Save frame", async () => {
        saveFrameBtn.disabled = true;
        const prev = saveFrameBtn.textContent;
        saveFrameBtn.textContent = "Saving…";
        try {
          const pngBlob = await captureFramePng(player, m.peakSec, wsSignal);
          if (!wsSignal.aborted && pngBlob) {
            const stamp = formatTimestamp(m.peakSec).replaceAll(":", "m") + "s";
            save(pngBlob, outputName(file.name, `frame-${stamp}.png`, `frame-${stamp}.png`));
          }
        } catch (err) {
          if (!isAbortError(err, wsSignal)) {
            clipNote.textContent = "Could not save this frame. Try playing the video first.";
            clipNote.hidden = false;
          }
        } finally {
          if (!wsSignal.aborted) {
            saveFrameBtn.disabled = false;
            saveFrameBtn.textContent = prev;
          }
        }
      });

      const saveClipBtn = button("Save clip", async () => {
        saveClipBtn.disabled = true;
        clipNote.hidden = true;
        const prev = saveClipBtn.textContent;
        saveClipBtn.textContent = "Saving clip…";
        try {
          const trimmed = await trimMomentClip(file, m.start, m.end, wsSignal);
          if (wsSignal.aborted) return;
          if (trimmed) {
            const stamp = formatTimestamp(m.start).replaceAll(":", "m") + "s";
            save(
              trimmed.blob,
              outputName(file.name, `moment-${m.rank}-${stamp}.${trimmed.ext}`, `moment-${m.rank}.${trimmed.ext}`),
            );
          } else {
            clipNote.textContent = "Clip trim isn't supported in this browser. Use Save frame or Copy timestamps.";
            clipNote.hidden = false;
          }
        } catch (err) {
          if (!isAbortError(err, wsSignal)) {
            clipNote.textContent = "Could not trim this clip here. Try Save frame or Copy timestamps.";
            clipNote.hidden = false;
          }
        } finally {
          if (!wsSignal.aborted) {
            saveClipBtn.disabled = false;
            saveClipBtn.textContent = prev;
          }
        }
      });

      actionsRow.append(saveFrameBtn, saveClipBtn);
      footer.append(actionsRow, clipNote);

      card.append(mainBtn, footer);
      listEl.append(card);
      cardRefs.push({ card, mainBtn, footer });
    });
  }

  // ---- Search handlers (instant <50 ms using live worker!) ----
  let searchGen = 0;

  function showBestMoments() {
    searchGen++;
    state.searching = false;
    findBtn.disabled = false;
    state.mode = "highlights";
    state.query = "";
    state.refPhotoName = "";
    state.refPhotoPreview = "";
    state.lastQueryEmbed = null;
    state.moments = rankCurrentMoments();
    state.selectedIndex = 0;
    renderResults();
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
      const { embeddings } = await workerClient.call("encodeText", { queries: [q] }, [], wsSignal);
      if (wsSignal.aborted || gen !== searchGen) return;
      state.mode = "query";
      state.query = q;
      state.refPhotoName = "";
      state.refPhotoPreview = "";
      state.lastQueryEmbed = embeddings;
      state.moments = rankCurrentMoments();
      state.selectedIndex = 0;
      renderResults();
      if (state.moments.length) {
        player.currentTime = state.moments[0].start;
        syncClock();
      }
    } catch (err) {
      if (!isAbortError(err, wsSignal) && gen === searchGen) {
        reportError("model_infer", err, { tool: "find-moments" });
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
      const { pixels, preview } = await rasterReferenceImage(photoFile);
      if (wsSignal.aborted || gen !== searchGen) return;
      const { embedding } = await workerClient.call("encodeImage", { pixels }, [pixels.buffer], wsSignal);
      if (wsSignal.aborted || gen !== searchGen) return;
      state.mode = "image";
      state.query = "";
      queryInput.value = "";
      state.refPhotoName = photoFile.name;
      state.refPhotoPreview = preview;
      state.lastQueryEmbed = embedding;
      state.moments = rankCurrentMoments();
      state.selectedIndex = 0;
      renderResults();
      if (state.moments.length) {
        player.currentTime = state.moments[0].start;
        syncClock();
      }
    } catch (err) {
      if (!isAbortError(err, wsSignal) && gen === searchGen) {
        reportError("input_decode", err, { tool: "find-moments" });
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
