// Find Video Moments browser UI module.
// Scans a video locally with TinyCLIP ViT-40M-32 in a Web Worker, ranks
// highlights immediately, and answers follow-up plain-English or reference-photo
// queries without re-scanning the video.
// No default exports.
import { el, button, save, copyResult, scrollSafe, resetPicker, nextTask } from "./controls.js";
import { outputName } from "./output-name.js";
import { limitedDevice } from "./device.js";
import { checkWhole } from "./edit-video/cut-short.js";
import { incompleteImage } from "./image-copy.js";
import { workerLoad } from "./worker-load.js";
import { arrowSeek, mediaError, playFailed, trackScrub } from "./transport.js";
import { actionKey } from "../ui/components/controls.js";
import { formatClipTime, formatTenths } from "../ui/components/clip-clock.js";
import { control, firstValue, reportError } from "../ui/metrics.js";
import {
  DEFAULT_TOP,
  adaptiveFps,
  formatChapters,
  formatMomentsCsv,
  formatTimestamp,
  publicMoment,
  rankHighlightMoments,
  rankQueryMoments,
  sampleTimestamps,
} from "./find-moments/core.js";
import {
  captureFramePng, createWorkerClient, fileSpan, findCut, pictureSince, isAbortError, loadVideoMetadata, pictureAt,
  rasterReferenceImage, resolveOrigin, showAt, trimMomentClip, watchJumps,
} from "./find-moments/media.js";
import { savePrepared } from "./find-moments/save.js";
import { scanFrames } from "./find-moments/scan.js";
import { beforeCut, exactMoments, restTimes, sharpen } from "./find-moments/scene.js";
import { PAUSE_SVG, PHOTO_SVG, PLAY_SVG, drawMarkers, hasDraggedImage, isImageFile, placeMarker } from "./find-moments/view.js";
import { nextSteps, resultFile } from "./next-steps.js";
import { heicAdvice } from "./studio-recovery.js";

// Seconds kept around a moment. Zero is Exact: only the scene itself.
const CLIP_PAD_OPTIONS = [0, 2, 5, 10];
const NO_TRIM = "Clip trim isn't supported in this browser. Use Save frame or Copy timestamps.";
const THUMB_W = 160;
const THUMB_H = 90;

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
  let duration = 0, start = 0, ratio;
  let sampledFps = 1;

  let load, workerClient;
  try {
    // Reject broken and overlong files before starting a model download.
    const meta = await loadVideoMetadata(player, ctx.url(file), wsSignal, () => fileSpan(file));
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
        ctx.status("Preparing model…");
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
    ratio = meta.width / meta.height;
    sampledFps = adaptiveFps(duration);
    const step = 1 / sampledFps;
    const timestamps = sampleTimestamps(duration, sampledFps);

    frames = await scanFrames(file, player, timestamps, step, {
      signal: wsSignal,
      ready: initialized ? undefined : ready,
      encode: (frames, count) => workerClient.call("encodeFrames", { frames, count }, [frames.buffer]),
      onBatch: () => load.firstInfer(),
      pictureAt: t => pictureAt(file, t),
      pictureSince: t => pictureSince(file, t),
      thumbnail(draw) {
        draw(thumbCtx, thumbCanvas.width, thumbCanvas.height);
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
    padPicked: false,
    moments: [],
    selectedIndex: 0,
    selectedPeak: null,
  };

  function rankCurrentMoments() {
    const found = rankMoments();
    return state.padSec ? found : exactMoments(frames, found, duration, state.mode === "highlights");
  }

  function rankMoments() {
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
  queryInput.placeholder = file._momentsSample ? "Try “red sneaker”" : "Describe what you’d see";
  queryInput.setAttribute("aria-label", "Describe what you’d see in this video");
  // On a touch screen the cursor here opens the typing bar over the moments. Play waits instead.
  const touch = globalThis.matchMedia?.("(pointer: coarse)").matches;
  if (!touch) queryInput.setAttribute("data-focus-result", "");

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
  videoBox.style.setProperty("--ratio", ratio);
  const jumps = watchJumps(player, t => pictureSince(file, t - start, start), wsSignal);
  player.currentTime = start;
  player.muted = false;
  videoBox.append(player);

  const transportBar = el("div", "fm-transport");
  const playBtn = el("button", "fm-play");
  playBtn.type = "button";
  playBtn.innerHTML = PLAY_SVG;
  playBtn.setAttribute("aria-label", "Play");
  if (touch) playBtn.setAttribute("data-focus-result", "");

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
  trackScrub(scrub, { duration, get currentTime() { return jumps.time - start; } });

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
    const btn = el("button", "fm-pad-btn", sec ? `±${sec}s` : "Exact");
    btn.type = "button";
    btn.setAttribute("aria-pressed", state.padSec === sec ? "true" : "false");
    btn.setAttribute("aria-label", sec ? `Clip window plus or minus ${sec} seconds` : "Exact clip, only the scene");
    btn.onclick = () => {
      state.padPicked = true;
      if (state.padSec === sec) return;
      setPad(sec);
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
  function setPad(sec) {
    state.padSec = sec;
    padButtons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(CLIP_PAD_OPTIONS[i] === sec)));
  }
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
  const onCuts = m => sharpen(m, (from, to, sceneLast) => findCut(file, from, to, sceneLast, wsSignal));
  // One clip at a time, whichever key asked. Two at once can run a phone out of memory.
  let lastClip = Promise.resolve();
  function makeClip(m, signal) {
    const turn = lastClip.then(async () => {
      signal.throwIfAborted();
      await onCuts(m);
      const trimmed = await trimMomentClip(file, m.start, m.end, signal, player);
      if (!trimmed) return null;
      const stamp = formatTimestamp(m.start).replaceAll(":", "m") + "s";
      return { blob: trimmed.blob, name: outputName(file.name, `moment-${m.rank}-${stamp}.${trimmed.ext}`, `moment-${m.rank}.${trimmed.ext}`) };
    });
    // A cancelled clip never keeps the next one waiting.
    lastClip = Promise.race([turn, new Promise(done => signal.addEventListener("abort", done, { once: true }))]).catch(() => {});
    return turn;
  }
  function saveMoment(label, busy, failed, prepare) {
    const btn = button(label, async () => {
      const m = chosen();
      if (!m || btn.disabled || btn.ariaBusy === "true") return;
      const { signal } = actions, focused = document.activeElement === btn;
      // A switched off key loses the keyboard's place. Chat also opens its question beside the key in use.
      const refocus = () => { if (focused && document.activeElement === document.body) btn.focus({ preventScroll: true }); };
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
        if (output) {
          btn.disabled = false;
          refocus();
          await savePrepared(() => save(output.blob, output.name, btn), label, signal, say);
        } else say(NO_TRIM);
      } catch (err) {
        if (!isAbortError(err, signal)) say(failed);
      } finally {
        signal.removeEventListener("abort", reset);
        if (!signal.aborted) {
          reset();
          refocus();
        }
      }
    });
    return btn;
  }
  const saveFrameBtn = saveMoment("Save frame", "Saving…", "Could not save this frame. Try playing the video first.", async (_m, signal) => {
    // The picture on screen, wherever the line is. A clip that just stopped may still be moving there.
    await stopping;
    await jumps.done();
    const { blob, time } = await captureFramePng(player, signal);
    const stamp = formatTimestamp(time - start).replaceAll(":", "m") + "s";
    return { blob, name: outputName(file.name, `frame-${stamp}.png`, `frame-${stamp}.png`) };
  });
  const saveClipBtn = saveMoment("Save clip", "Saving clip…", "Could not trim this clip here. Try Save frame or Copy timestamps.", makeClip);

  // One key for every clip, one file each. A chat asks about each file, so only the website has it.
  const saveAllBtn = button("", saveAll);
  saveAllBtn.classList.add("fm-all", "fm-copy");
  saveAllBtn.hidden = true;
  // Cancel stands where Save clip was, as wide, so nothing moves.
  let stopSaving;
  const stopBtn = button("Cancel", () => stopSaving?.abort());
  stopBtn.classList.add("fm-copy");
  stopBtn.setAttribute("data-room", "Save clip");
  stopBtn.hidden = true;
  function showSaveAll() {
    if (stopSaving) return;
    const count = state.moments.length;
    saveAllBtn.hidden = count < 2 || !ctx.isStandalone?.();
    saveAllBtn.textContent = `Save all ${count} clips`;
    saveAllBtn.setAttribute("data-room", `Saving ${count} of ${count}…`);
  }
  async function saveAll() {
    if (stopSaving) return;
    const clips = state.moments, visit = actions.signal, missed = [];
    const stop = stopSaving = new AbortController(), abort = () => stop.abort();
    visit.addEventListener("abort", abort, { once: true });
    say("");
    saveAllBtn.ariaBusy = "true";
    saveClipBtn.hidden = true;
    stopBtn.hidden = false;
    try {
      for (const [i, m] of clips.entries()) {
        // The last clip's "Download started" would cover the count.
        if (saveAllBtn.dataset) delete saveAllBtn.dataset.saved;
        saveAllBtn.textContent = `Saving ${i + 1} of ${clips.length}…`;
        const clip = await makeClip(m, stop.signal).catch(() => null);
        if (stop.signal.aborted) return;
        if (clip) await save(clip.blob, clip.name, saveAllBtn);
        else missed.push("#" + m.rank);
      }
      if (missed.length) say(`Could not save ${missed.join(", ")}. Try Save frame or Copy timestamps.`);
    } catch {
      say("Could not save these clips. Try Save clip.");
    } finally {
      visit.removeEventListener("abort", abort);
      const focused = document.activeElement === stopBtn;
      stopSaving = null;
      saveAllBtn.ariaBusy = "false";
      stopBtn.hidden = true;
      saveClipBtn.hidden = false;
      showSaveAll();
      if (focused) saveClipBtn.focus({ preventScroll: true });
    }
  }
  const saveRow = el("div", "fm-saves");
  saveRow.append(padBar, saveClipBtn, stopBtn, saveFrameBtn, saveAllBtn, clipNote);

  // The chosen clip goes straight into the next tool. The scan stays here for the way back.
  const steps = [
    { id: "add-captions", label: "Add captions" },
    { id: "reframe-video", label: "Reframe" },
  ];
  const nextRow = nextSteps(ctx, steps, async step => {
    const { signal } = actions, key = nextRow.children[steps.indexOf(step)];
    const reset = () => { key.textContent = step.label; };
    signal.addEventListener("abort", reset, { once: true });
    player.pause();
    say("");
    key.textContent = "Opening…";
    try {
      const clip = await makeClip(chosen(), signal);
      if (clip) return resultFile(clip.blob, clip.name);
      say(NO_TRIM);
    } catch (err) {
      if (!isAbortError(err, signal)) say("Could not open this clip. Try Save clip.");
    } finally {
      // After leaving, the key may already be opening a newer clip.
      signal.removeEventListener("abort", reset);
      if (!signal.aborted) reset();
    }
  });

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

  // Holds its width while it says Copied, so Save list stays put.
  copyBtn.classList.add("fm-copy");
  copyBtn.setAttribute("data-room", "Copy timestamps");

  // Exact ends are a guess until their cuts are found. Whatever leaves the page waits for that.
  const settled = async found => { for (const m of found) await onCuts(m); };
  const saveListBtn = button("Save list", async () => {
    if (saveListBtn.ariaBusy === "true") return;
    const { signal } = actions, found = state.moments;
    saveListBtn.ariaBusy = "true";
    say("");
    try {
      await settled(found);
      if (signal.aborted) return;
      const csv = new Blob([formatMomentsCsv(found)], { type: "text/csv" });
      await savePrepared(() => save(csv, outputName(file.name, "moments.csv"), saveListBtn), "Save list", signal, say);
    } catch {
      if (!signal.aborted) say("Could not prepare this list. Press Save list to try again.");
    } finally {
      saveListBtn.ariaBusy = "false";
    }
  });

  exportBar.append(copyBtn, saveListBtn);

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
      if (!state.padSec) await settled(snapshot);
      ok = await ctx.onSendToHost?.({
        summary: formatChapters(snapshot),
        structured: {
          mode: state.mode,
          query: state.query || null,
          durationSec: Math.round(duration * 100) / 100,
          moments: snapshot.map(publicMoment),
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

  root.append(searchForm, searchNote, refChipRow, stage, summaryRow, saveRow, ...(nextRow ? [nextRow] : []), listEl, exportBar);

  // ---- Playback wiring ----
  let rafId = 0;
  // A paused player rests on the moment's best frame, the one on its card.
  // Play then starts from the beginning of the clip.
  let resting = false;
  const bestAt = m => frames[m.frameIndex]?.at ?? m.peakSec;
  // Playing a moment stops where its clip stops. Moving the line drops that,
  // and so does stopping there: the next press of Play carries on.
  let inClip = false, stopping;
  const pastClip = () => player.currentTime - start >= chosen()?.end;
  function stopAtClipEnd() {
    if (!inClip || player.paused || !pastClip()) return;
    inClip = false;
    player.pause();
    stopping = carryOn(chosen(), player.currentTime).catch(() => {});
  }
  // An exact clip can start before its cuts are found. Waiting would use up the press that lets
  // a phone play sound, so play from the guess and move to the real start once it is known.
  async function followStart(m) {
    const from = m.start;
    await onCuts(m);
    if (inClip && m === chosen() && m.start !== from && player.currentTime - start < Math.max(m.start, from + 1)) player.currentTime = start + m.start;
  }
  // At a guessed end, hold. Then play on if the scene does. At the real end the player already
  // shows the next scene, and Save frame would save it, so go back into the clip. A browser can still
  // show the next scene there, so look, and go back further if it does.
  async function carryOn(m, at) {
    await onCuts(m);
    if (m !== chosen() || !player.paused || Math.abs(player.currentTime - at) > 0.1) return;
    if (pastClip()) {
      for (const t of m.end < duration ? restTimes(m, bestAt(m)) : []) {
        const pixels = await showAt(player, start + t, wsSignal);
        const moved = m !== chosen() || !player.paused || Math.abs(player.currentTime - start - t) > 0.01;
        if (moved || beforeCut(m, pixels)) return;
      }
      return;
    }
    inClip = true;
    player.play().catch(playFailed);
  }
  function restOnMoment() {
    const m = chosen();
    resting = Boolean(m) && player.paused;
    if (!m) return;
    inClip = !resting;
    player.currentTime = start + (resting ? bestAt(m) : m.start);
    if (inClip) followStart(m);
    syncClock();
  }
  function syncClock() {
    const cur = Math.max(0, Math.min(duration, jumps.time - start));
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
    stopAtClipEnd();
    syncClock();
    if (!player.paused) rafId = requestAnimationFrame(tickPlayback);
  }

  async function togglePlay() {
    if (!player.paused) {
      player.pause();
      return;
    }
    if (resting) {
      player.currentTime = start + chosen().start;
      followStart(chosen());
    } else if (player.duration - player.currentTime < 0.1) player.currentTime = start; // Stopped just short of the end: start over.
    // A clip shortened while paused can already be over.
    inClip = resting || (inClip && !pastClip());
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
  // Animation frames stop in a hidden tab. This does not.
  player.addEventListener("timeupdate", stopAtClipEnd);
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
    resting = inClip = false;
    player.currentTime = start + (duration * scrub.valueAsNumber) / 1000;
    syncClock();
  };

  arrowSeek(scrub, {
    at: () => jumps.time - start,
    length: () => duration,
    go: (seconds) => { player.currentTime = start + seconds; syncClock(); },
  });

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
    inClip = true;
    try {
      player.currentTime = start + moment.start;
      followStart(moment);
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
    const tenth = Math.round(t * 10) / 10;
    return duration >= 1 && !Number.isInteger(tenth) ? formatTenths(tenth) : formatClipTime(duration >= 1 ? tenth : t, duration);
  }
  const clipTimes = m => `${clipTime(m.start)} – ${clipTime(m.end)}`;

  // Exact clips show at once with ends near the cut. Then each moves onto the cut, the chosen one first.
  async function showCuts() {
    const found = state.moments;
    for (const m of new Set([chosen(), ...found])) {
      await onCuts(m);
      if (found !== state.moments || wsSignal.aborted) return;
      const { timeRange } = cardRefs[found.indexOf(m)], { span, pin } = markerRefs[found.indexOf(m)];
      timeRange.textContent = clipTimes(m);
      placeMarker(span, pin, m, duration, clipTime);
    }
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
    markerRefs = drawMarkers(spansLayer, pinsLayer, state.moments, state.selectedIndex, duration, clipTime, idx => jumpToMoment(idx, true));
  }

  function renderResults() {
    renderRefChip();
    renderTimelineMarkers();
    bestChip.setAttribute("aria-pressed", state.mode === "highlights" ? "true" : "false");

    const count = state.moments.length;
    const best = state.mode === "highlights";
    // Too weak to call found, or nothing at all. The closest cards stay, each marked as possible.
    // Someone may have typed words that are said in the video, so say what a search looks at.
    if (state.mode === "query" && (state.moments[0]?.confidence ?? "low") === "low") summaryText.textContent = "No clear match. It looks at pictures, not speech.";
    else if (count) summaryText.textContent = `${count} ${best ? "best " : ""}${count === 1 ? "moment" : "moments"} found`;
    else if (best) summaryText.textContent = "No standout moments detected";
    else summaryText.textContent = "No close visual match for this photo";

    copyBtn.disabled = count === 0;
    for (const btn of [saveClipBtn, saveFrameBtn]) btn.disabled = !count || (btn.disabled && btn.ariaBusy === "true");
    showSaveAll();
    if (nextRow) nextRow.hidden = !count;
    say("");
    searchNote.textContent = "";
    saveListBtn.disabled = count === 0;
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
      const timeRange = el("span", "fm-time", clipTimes(m));
      top.append(timeRange);
      // The order already ranks the moments. Only a doubtful match needs a word.
      if (state.mode !== "highlights" && m.confidence === "low") top.append(el("span", "fm-badge", m.reason));
      body.append(top);

      mainBtn.append(thumbWrap, body);

      card.append(mainBtn);
      listEl.append(card);
      cardRefs.push({ card, mainBtn, timeRange });
    });
    if (!state.padSec) showCuts();
  }

  // ---- Search handlers ----
  let searchGen = 0;
  let lastAsk = Promise.resolve();

  // The last search wins. Each waits for the one before it, so of several typed
  // during a slow search only the last reaches the model.
  function ask(gen, type, payload, transfer) {
    const turn = lastAsk.then(() => gen === searchGen ? workerClient.call(type, payload, transfer, actions.signal) : null);
    lastAsk = turn.catch(() => {});
    return turn;
  }

  // Find stays pressable, because a disabled one stops Enter as well.
  function searching(on) {
    findBtn.ariaBusy = String(on);
  }

  function showMatches(embedding) {
    state.lastQueryEmbed = embedding;
    // A search asks for one thing, so its clip is just that. A choice made by hand stays.
    if (!state.padPicked) setPad(embedding ? 0 : 2);
    state.moments = rankCurrentMoments();
    state.selectedIndex = 0;
    state.selectedPeak = null;
    resting = false;
    renderResults();
    restOnMoment();
  }

  function stopSearch() {
    searchGen++;
    searching(false);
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
    searching(true);
    try {
      const found = await ask(gen, "encodeText", { queries: [q] }, []);
      if (wsSignal.aborted || gen !== searchGen) return;
      state.mode = "query";
      state.query = q;
      state.refPhotoName = "";
      state.refPhotoPreview = "";
      showMatches(found.embeddings);
    } catch (err) {
      if (!isAbortError(err, wsSignal) && gen === searchGen) {
        reportError("model_infer", err, { tool: "find-moments" });
        searchNote.textContent = "Could not search for that. Press Find to try again.";
      }
    } finally {
      if (gen === searchGen) searching(false);
    }
  }

  async function runImageSearch(photoFile) {
    if (!photoFile || wsSignal.aborted) return;
    const gen = ++searchGen;
    searching(true);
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
      const found = await ask(gen, "encodeImage", { pixels }, [pixels.buffer]);
      if (wsSignal.aborted || gen !== searchGen) return;
      state.mode = "image";
      state.query = "";
      queryInput.value = "";
      state.refPhotoName = photoFile.name;
      state.refPhotoPreview = preview;
      showMatches(found.embedding);
    } catch (err) {
      if (!isAbortError(err, wsSignal) && gen === searchGen) {
        reportError("input_decode", err, { tool: "find-moments" });
        searchNote.textContent = err?.name === "HeicUnsupportedError"
          ? heicAdvice
          : "Could not match this photo. Try a JPG, PNG, WebP or HEIC.";
      }
    } finally {
      if (gen === searchGen) searching(false);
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
  restOnMoment();
  ctx.measure?.("find_moments_results", state.moments.length || 1, state.moments.length ? 0 : 1);
  ctx.show(root);
}
