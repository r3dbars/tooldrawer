import { allowDownload, sampleBucket } from "./model-storage.js";
import { handheld } from "./device.js";
import { processingMeter, showTransfer } from "../ui/components/model-progress.js";
import { inputKeys, textExports, recovery, progressPanel, setProgressFill, flashDone as confirmAction, glyph as icon, revealSendError } from "../ui/components/controls.js";
import { audioFallback, NO_AUDIO_TRACK } from "./mp4-audio.js";
import { reviewPlayer, bindReviewPlayer, formatTime as fmt } from "../ui/components/review.js";
import { copyResult, editGuard, fadeMore, focusIfLost } from "./controls.js";
import { begin, fileRejected, firstValue, inputGiven, metric, outcome, reportError, control as tdControl } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";
import { canCompile, loadsEarly, recordBlock } from "./capabilities.js";
import { cutsInSteps, sameSamples, speechSpan, firstCut, decodeFailure } from "./transcribe-chunks.js";
import { mixInSteps } from "./mono.js";
import { CHECKING, UNCHECKED } from "./check-text.js";
import { assetBase } from "./asset-base.js";
import { exampleLanding } from "../search-paths.js";
import { DOWNLOAD_SIZE } from "./drawers.js";
import { MAX_FILE_MB, MAX_RECORDING_MINUTES } from "./limits.js";
import { outputName, resetPicker, save } from "./controls.js";
import { quoteReview } from "./quote-review.js";
import { tick } from "../ui/sfx.js";

import { createEngine, modelError, helperCount } from "./engine.js";

// JFK inaugural address, 11 s. Same public sample as Xenova/transformers.js-docs
// (resolve/main/jfk.wav), downmixed to the model's 16 kHz mono input rate.
// Standalone /transcribe#example and task pages offer the homepage podcast clip instead.
const SAMPLES = {
  "jfk-sample.wav": { url: assetBase + "/examples/jfk.wav", label: typeof __SITE_BUILD__ !== "undefined" ? "Try a sample" : "Try an 11-second sample", meta: "Sample" },
  "podcast-sample.mp3": { url: assetBase + "/examples/podcast.mp3", label: "Try a podcast sample", meta: "Podcast sample" },
};
const TARGET_SR = 16000;
// Moonshine cannot read less than about 0.06 s, and 0.1 s holds no word. The CLI has the same floor.
const MIN_SAMPLES = 1600;
// A file this large can take a second or more to decode, about four minutes of
// ordinary MP3. Its opening is worth hearing while the rest decodes.
const LONG_BYTES = 4e6;
function fmtPad(seconds) {
  const t = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}
const MEDIA_EXT = /\.(mp3|m4a|mp4|m4v|mov|wav|wave|ogg|oga|opus|flac|aac|webm|caf|aif|aiff|weba|3gp|amr)$/i;

function looksLikeMedia(file) {
  return /^(audio|video)\//.test(file?.type || "") || MEDIA_EXT.test(file?.name || "");
}


// Let the page draw and answer taps between two steps of long work. Unlike a
// timer, a message is not slowed down in a background tab.
const breathe = () => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    resolve();
  };
  port2.postMessage(0);
});

async function decodeTo16kMono(arrayBuffer, blob) {
  // Decode at the model rate, avoiding the extra device-rate buffer and
  // full-length offline render. The original Blob stays local for replay.
  const offline = new OfflineAudioContext(1, 1, TARGET_SR);
  let decoded;
  try {
    decoded = await offline.decodeAudioData(arrayBuffer);
  } catch (err) {
    // WebKit refuses some camera videos (an iPhone .mov) but decodes their
    // AAC track on its own. decodeAudioData detaches arrayBuffer, so re-read
    // from the Blob only on this fallback path instead of cloning up front.
    const fallbackBytes = blob ? await blob.arrayBuffer().catch(() => null) : null;
    const adts = fallbackBytes ? audioFallback(fallbackBytes) : null;
    if (!adts) throw err;
    decoded = await new OfflineAudioContext(1, 1, TARGET_SR).decodeAudioData(adts);
  }
  return mixInSteps(decoded, breathe);
}

// Asked for when the tool opens. One failed request can be a passing drop, so try twice.
const loadWavInput = () => import("./wav-input.js");
const wavInput = () => loadWavInput().catch(loadWavInput).catch(() => { throw Error(UNCHECKED); });

export function createTranscribeTool({
  container,
  appEl,
  onStatus,
  onBusyChange,
  onCacheChanged,
  onSendToHost,
  browserLink,
  isStandalone,
  loadModel,
  onOpenInVoice,
  onResult,
  isConnected,
  grokVoice,
}) {
  let busy = false;
  let lastTranscript = "", hasTranscript = false, edited = false;
  let lastFilename = "", lastLabel = "";
  let recorder = null;
  let recStream = null;
  // Grok Bot cards cannot compile WebAssembly. There the same Moonshine model
  // runs in plain JavaScript (src/tools/moonshine-js): a blob worker on
  // desktop, the card itself on iPhone. See docs/local-runtime-plan.md.
  const restricted = typeof __SITE_BUILD__ === "undefined" && globalThis.self !== globalThis.top && !canCompile();
  const javascript = () => restricted && !!grokVoice?.localSpeech && grokVoice.matches();
  const engine = createEngine("transcribe", { tool: "transcribe", ...restricted && grokVoice?.localSpeech && {
    frame: (signal, assets) => grokVoice.localSpeech(signal, /iPhone/.test(navigator.userAgent) || navigator.platform === "iPhone", assets),
  } });
  let helpers = [];
  // Helpers a finished job left loaded. The next long recording takes them, or
  // they close after a minute like any idle engine.
  let spare = [];
  function dropSpare() {
    for (const helper of spare) helper.clear();
    spare = [];
  }
  // What was heard of a recording before Stop, and the engine run still going for it.
  let heard = null, hearing = Promise.resolve();
  let job, micTimer, failedTake;
  let micRevision = 0;
  let resultRevision = 0, sending = false;
  let recTimer = 0;
  let recStart = 0;
  let recLimit = 0;

  const toolId = "transcribe";
  const speech = { tool: toolId, model_id: "moonshine", backend: "wasm" };
  const site = typeof __SITE_BUILD__ !== "undefined";
  const sample = '<button type="button" class="tx-sample" id="tx-sampleBtn"></button>';
  container.innerHTML = `
    <div class="tx">
      <div class="tx-hero" id="tx-drop">
        <input id="tx-file" type="file" accept="audio/*,video/*,.m4a,.mp3,.wav,.ogg,.flac,.webm,.mp4,.mov" hidden />
        <input id="tx-capture" type="file" accept="audio/*" capture="user" hidden />
        <div class="tx-screen">
          <div class="meter" id="tx-meter" aria-hidden="true"></div>
          <span class="tx-sub">Recording <span id="tx-recTime" role="timer">0:00</span></span>
          ${site ? `<p id="tx-formats">Turn English audio or video into text you can copy or download.</p>` : `
            <div class="tx-intake-copy">
              <span id="tx-formats">Audio or video · English</span>
              <small class="tx-size">About ${DOWNLOAD_SIZE.transcribe} on first use</small>
              ${sample}
            </div>`}
        </div>
        ${inputKeys("tx", site ? "Choose file" : "Choose audio")}
        ${site ? `<div class="tx-foot">
          <span>${icon("M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 15v2")}Audio stays on this device</span>
          ${sample}
        </div>` : ""}
      </div>

      <span id="tx-status" role="status" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden"></span>
      ${progressPanel("tx")}

      <div id="tx-draft" class="tx-out" hidden></div>
      <div class="tx-deck" id="tx-result" role="region" aria-label="Transcript" hidden>
        <div class="tx-deck-bar">
          <span class="tx-deck-meta" id="tx-meta"></span>
          <div class="tx-edit-actions">
            <button type="button" class="ghost" id="tx-edit">Edit text</button>
            <button type="button" class="ghost" id="tx-edit-cancel" hidden>Cancel edit</button>
          </div>
        </div>
        ${reviewPlayer("tx")}
        <div class="tx-read">
          <textarea id="tx-editor" aria-label="Edit transcript" rows="6" hidden></textarea>
          <div class="tx-out" id="tx-output" tabindex="0"></div>
        </div>
        ${textExports("tx", site ? "Save TXT" : "TXT", { share: !site, compact: !site })}
      </div>

      <div class="err" role="alert" id="tx-err" hidden></div>
      ${recovery("tx", "Recording kept in this tab", "Transcribe again")}
    </div>
  `;

  const root = container.querySelector(".tx");
  const $ = (s) => root.querySelector(s);
  const dropEl = $("#tx-drop");
  let fileInput = $("#tx-file"), pickerTimer, pickerBlur;
  // Some chat hosts refuse the microphone inside the card without asking (Grok
  // Bot on iPhone). A phone can still record through its own capture screen,
  // which needs no microphone permission in the card. iOS only offers video
  // capture to web pages; the transcript uses the sound track.
  let captureInput = $("#tx-capture");
  const phone = handheld();
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel") captureInput.accept = "video/*";
  const canCapture = () => phone && !isStandalone();
  let micBlocked = false;
  const recBtn = $("#tx-recBtn");
  const recTimeEl = $("#tx-recTime");
  const meterEl = $("#tx-meter");
  const pickBtn = $("#tx-pickBtn");
  const sampleBtn = $("#tx-sampleBtn");
  const status = $("#tx-status");
  const progDeck = $("#tx-progDeck");
  // The web status and controls share one row so the input never jumps.
  if (site) $(".tx-actions").after(progDeck);
  const progLabel = $("#tx-progLabel");
  const meter = site ? processingMeter(progLabel, "transcribe") : null;
  const progPct = $("#tx-progPct");
  const progFill = $("#tx-progFill");
  const cancelBtn = $("#tx-cancel");
  const resultWrap = $("#tx-result");
  const metaEl = $("#tx-meta");
  const { audio, waveform, clearAudio, load } = bindReviewPlayer($("#tx-listen"), msg => showError(msg, "alert", "replay"), site);
  // Fixed labels for the capture and replay controls a person used. No text,
  // names or positions.
  const control = action => metric("audio_control", action, { tool: "transcribe" });
  const forRun = () => outcome("audio_control", "transcribe");
  // Replay reports bind to the run that produced the transcript. The app's own
  // pauses (recording starts, the tool closes) are not counted.
  let replay, listening = false, autoPause = false;
  const pauseReplay = () => {
    autoPause ||= !audio.paused;
    audio.pause();
  };
  audio.addEventListener("play", () => {
    if (errorSource === "replay") showError("");
    autoPause = false;
    listening = true;
    replay?.("play");
  });
  audio.addEventListener("pause", () => {
    // Reaching the end pauses first. The ended listener reports that.
    if (audio.ended) return;
    listening = false;
    if (autoPause) autoPause = false;
    else replay?.("pause");
  });
  audio.addEventListener("ended", () => {
    if (listening) replay?.("end");
    listening = false;
  });
  // One seek per release or key press. The player moves the range itself
  // for arrow keys, so those never reach change.
  const seek = $("#tx-listen input");
  seek.addEventListener("change", () => replay?.("seek"));
  seek.addEventListener("keydown", e => {
    if (e.defaultPrevented && !e.repeat && (e.key === "ArrowLeft" || e.key === "ArrowRight")) replay?.("seek");
  });
  const draft = $("#tx-draft");
  const outputEl = $("#tx-output");
  fadeMore(outputEl);
  // Each paragraph's time plays the original from there, so a name or number
  // can be checked by ear. The text, Copy and TXT stay the same.
  function showTranscript(text) {
    outputEl.replaceChildren(...text.split(/^(\[\d{2,}:\d{2}\])/m).map(part => {
      const at = /^\[(\d+):(\d{2})\]$/.exec(part);
      if (!at) return part;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tx-at";
      button.textContent = part;
      button.setAttribute("aria-label", "Play from " + part.slice(1, -1));
      button.onclick = () => {
        audio.currentTime = Number(at[1]) * 60 + Number(at[2]);
        replay?.("seek");
        if (audio.paused && !audio.starting) $("#tx-play").click();
      };
      return button;
    }));
  }
  const edit = $("#tx-edit"), editor = $("#tx-editor");
  const cancelEdit = $("#tx-edit-cancel");
  function editing(on) {
    // Stay at the words on screen. The two boxes differ a little in height, so keep the share of the way down.
    const [from, to] = on ? [outputEl, editor] : [editor, outputEl];
    const place = from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight) || 0;
    // Same height, so nothing below moves.
    if (on) editor.style.height = outputEl.offsetHeight + "px";
    editor.hidden = cancelEdit.hidden = !on;
    outputEl.hidden = on;
    edit.textContent = on ? "Save edits" : "Edit text";
    if (on) {
      editor.value = lastTranscript;
      // The caret goes to the start of a word near the top of the view.
      const at = Math.round(place * editor.value.length), caret = place ? editor.value.lastIndexOf(" ", at) + 1 : 0;
      editor.setSelectionRange?.(caret, caret);
      editor.focus({ preventScroll: true });
      // A short frame may expose only the first line with the caret.
      if (globalThis.innerHeight < 420) editor.scrollIntoView?.({ block: "nearest" });
    } else editor.value = "";
    to.scrollTop = place * Math.max(0, to.scrollHeight - to.clientHeight);
  }
  function closeEditor() {
    editing(false);
    updateMeta();
    edit.focus();
    edit.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }
  edit.onclick = () => {
    if (editor.hidden) {
      editing(true);
      updateMeta();
      return;
    }
    // One event per editing session, with sizes only.
    tdControl("transcribe.edit_save", { tool: toolId, ...editShape(lastTranscript, editor.value) });
    if (editor.value !== lastTranscript) {
      showTranscript(lastTranscript = editor.value);
      edited = true;
      for (const btn of exportButtons) btn.classList.remove("done");
      review?.refresh();
    }
    closeEditor();
  };
  function discardEdits() {
    tdControl("transcribe.edit_cancel", { tool: toolId, ...editShape(lastTranscript, editor.value) });
    closeEditor();
  }
  cancelEdit.onclick = discardEdits;
  editor.onkeydown = e => {
    if (e.isComposing) return;
    const saveEdits = e.key === "Enter" && (e.metaKey || e.ctrlKey);
    if (!saveEdits && e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (saveEdits) edit.click();
    else discardEdits();
  };
  // Retry can bring back the same words. A response from before the retry
  // must not select them or unlock a newer Copy or TXT request.
  let exportRevision = 0, actionsDisabled = true;
  function resetExports() {
    exportRevision++;
    copyBtn.disabled = txtBtn.disabled = actionsDisabled;
  }
  // A long name is cut short. The word count never is.
  function showMeta(name, count = "") {
    metaEl.replaceChildren(...[name, count].map(text => {
      const part = document.createElement("span");
      part.textContent = text;
      return part;
    }));
    metaEl.title = name;
  }
  function updateMeta() {
    const count = lastTranscript.replace(/\[\d+:\d+\]/g, "").split(/\s+/).filter(Boolean).length;
    showMeta(lastLabel, ` · ${count} ${count === 1 ? "word" : "words"}`);
    actionsDisabled = !count || !editor.hidden;
    resetExports();
    for (const button of nextTools.children) button.disabled = actionsDisabled;
    if (sendBtn) sendBtn.disabled = actionsDisabled || sending;
    return count;
  }
  // Only chat shows the quote check, so the website leaves its code out.
  const review = typeof __SITE_BUILD__ === "undefined" ? quoteReview(() => lastTranscript) : null;
  if (review) $(".tx-deck-acts").after(review);
  const nextTools = document.createElement("div");
  nextTools.className = "tx-next";
  if (!site) {
    function addAction(label, action, id) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "act";
      button.dataset.tdControl = id;
      button.textContent = label;
      button.onclick = action;
      nextTools.append(button);
      return button;
    }
    if (onOpenInVoice) {
      const read = addAction("Read aloud", () => {
        tick(true);
        onOpenInVoice(lastTranscript.replace(/\[\d{2,}:\d{2}\]\s*/g, ""));
      }, "transcribe.open_voice");
      read.id = "tx-readBtn";
    }
    if (nextTools.childElementCount) resultWrap.append(nextTools);
  }
  const copyBtn = $("#tx-copyBtn");
  const txtBtn = $("#tx-txtBtn");
  const sendBtn = $("#tx-sendBtn");
  const exportButtons = root.querySelectorAll(".tx-deck-acts button");
  const errEl = $("#tx-err");

  // The idle waveform is decorative. During capture, show only actual mic levels.
  let meterContext, meterTimer;
  const bars = Array.from({ length: 55 }, (_, i) => {
    const bar = document.createElement("i");
    bar.style.height = 5 + Math.abs(Math.sin(i * .27) * Math.cos(i * 8)) * 41 + "px";
    meterEl.append(bar);
    return bar;
  });
  function monitor(stream) {
    try {
      const ctx = meterContext = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      const levels = bars.map(() => 0);
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      meterTimer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        let peak = 0;
        for (const n of data) peak = Math.max(peak, Math.abs(n));
        levels.shift();
        levels.push(Math.min(1, Math.sqrt(peak * 4)));
        bars.forEach((bar, i) => bar.style.setProperty("--level", levels[i]));
      }, 65);
    } catch (err) {
      // Recording still works without Web Audio.
      reportError("record", err, { tool: toolId });
    }
  }

  let errorSource;
  function showError(msg, role = "alert", source) {
    errorSource = source;
    if (!msg) {
      errEl.hidden = true;
      errEl.textContent = "";
      errEl.setAttribute("role", "alert");
      // Send and Copy errors belong beside the transcript again.
      if (!site && recoveryPanel.nextElementSibling === resultWrap) {
        resultWrap.after(errEl);
        errEl.after(recoveryPanel);
      }
    } else {
      announce("");
      errEl.setAttribute("role", role);
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  }

  // A chat can expose WebAssembly while forbidding compilation. Check a valid
  // empty module before requesting the mic, reading a file or fetching weights.
  function canTranscribeHere() {
    if (isStandalone() || canCompile() || javascript()) return true;
    recordBlock("transcribe", "wasm-blocked");
    showError("This chat blocks local transcription. Open ");
    errEl.append(browserLink(), " in your browser to record or choose audio there.");
    return false;
  }

  function announce(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function setProgress(pct, label, announcement = label, work) {
    if (pct === null) {
      meter?.reset();
      if (meter) progLabel.replaceChildren();
      draft.hidden = true;
      draft.textContent = "";
      progDeck.hidden = true;
      return;
    }
    if (!progDeck.hidden) pct = Math.max(pct, +progPct.getAttribute("aria-valuenow"));
    progDeck.hidden = false;
    cancelBtn.hidden = false;
    if (meter) {
      progPct.hidden = true;
      meter.update(label, work?.fraction, work?.singlePassUnits);
      announce(announcement);
      return;
    }
    setProgressFill(progFill, pct, progPct);
    if (label) {
      progLabel.textContent = label;
      announce(announcement);
    }
  }

  function flashDone(btn) {
    tick(true);
    confirmAction(btn, status);
  }

  function syncHostButton() {
    if (sendBtn) sendBtn.hidden = !isConnected?.();
  }
  syncHostButton();

  function resetActions() {
    resultRevision++;
    if (sendBtn) sending = sendBtn.disabled = false;
    for (const btn of exportButtons) btn.classList.remove("done");
  }

  const busyNote = "Finish the current recording or transcription first.";
  function setBusy(on) {
    busy = on;
    if (!on && hasTranscript) resultWrap.hidden = false;
    // That notice only applies while intake is locked.
    if (!on && errEl.textContent === busyNote) showError("");
    dropEl.setAttribute("aria-busy", on);
    pickBtn.disabled = on;
    sampleBtn.disabled = on;
    recBtn.disabled = on;
    onBusyChange?.(on);
  }

  // A recording stays until the person uses or discards it. A file or the
  // sample is only offered again when it was not the problem.
  const recoveryPanel = $("#tx-recovery"), [keptNote, retryBtn, discardBtn] = recoveryPanel.children;
  const recordingNote = keptNote.textContent, recordingRetry = retryBtn.textContent;
  function keepTake(take) {
    failedTake = take;
    recoveryPanel.hidden = !take;
    if (!take) return;
    keptNote.textContent = take.kind ? recordingNote : take.blob ? "Your file is still here" : "";
    retryBtn.textContent = take.kind ? recordingRetry : "Retry";
    discardBtn.hidden = !take.kind;
  }
  retryBtn.onclick = () => {
    if (failedTake) void transcribe(failedTake.blob, failedTake.name, failedTake.kind, {retry:true}, failedTake.via);
  };
  discardBtn.onclick = () => {
    if (failedTake) forRun()("take_discard");
    keepTake(null);
    showError("");
    announce("Recording discarded");
    recBtn.focus();
  };

  function cancelJob() {
    if (!job) return;
    const { take } = job;
    job.abort();
    job = null;
    engine.cancel();
    for (const helper of helpers) helper.clear();
    setBusy(false);
    setProgress(null);
    sourceStatus();
    // Cancelling the work keeps a finished recording until it is used or discarded.
    keepTake(take);
  }
  cancelBtn.addEventListener("click", () => {
    if (job) cancelJob();
    else {
      // A cancelled job already ends its run. Record which take was given up.
      if (recorder || busy) control(recorder ? "record_discard" : "mic_cancel");
      stopRecording();
    }
    // Cancel hides itself. Keep keyboard focus on the next take.
    recBtn.focus();
    announce("Cancelled");
  });

  function sourceStatus() {
    onStatus?.(engine.ready ? "Ready on this device" : "Your recording stays on this device");
  }

  const ask = editGuard("transcribe");
  function replacementError(message) {
    // Restoring a long transcript can push the explanation and Retry off
    // the bottom of the card. Keep them by Choose audio on a failed import.
    if (!site && hasTranscript) {
      resultWrap.before(errEl);
      resultWrap.before(recoveryPanel);
    }
    showError(hasTranscript ? message + " Your previous transcript is still here." : message);
  }
  // via: how a file arrived when the caller knows (drop, other). Never sent as text.
  async function transcribe(source, filename, kind, extra, via, confirmed = false) {
    if (busy || recorder || !canTranscribeHere()) return;
    if (!confirmed && (edited || (!editor.hidden && editor.value !== lastTranscript))) {
      // A finished microphone take must also survive choosing Keep editing.
      if (kind === "mic") keepTake({ blob: source, name: filename, kind });
      return ask("Replace your corrected transcript? Copy it or download a TXT first to keep your changes.",
        () => transcribe(source, filename, kind, extra, via, true), "Replace transcript");
    }
    if (typeof __SITE_BUILD__ !== "undefined" && !engine.ready && !allowDownload("transcribe")) return;
    // Time to first value: a retry keeps the clock of a take with no words yet.
    inputGiven(toolId, kind === "mic" ? kind : !source ? "sample" : via || "file", { keep: !!extra?.retry });
    const warmStart = engine.ready;
    // Moonshine runs on the CPU, in WebAssembly or (Grok Bot) plain JavaScript.
    const backend = speech.backend = javascript() ? "javascript" : "wasm";
    const firstWords = () => firstValue(toolId, "first_words", { warm: warmStart, model_id: "moonshine", backend });
    showError("");
    // Keep the last result and its recording together until a new one is
    // ready. A bad file, a cancelled run or a failed model can then go back.
    pauseReplay();
    keepTake(null);
    // Moonshine runs on the CPU. Name it so a run never inherits another tool's backend.
    const finish = begin("transcribe", kind || (source ? "file" : "sample"), { warm: engine.ready, backend, ...extra });
    const stats = {stage:"read",model:"moonshine",backend,chunks:0,empty:0,mb:0};
    let processed = 0, compute = 0, mark = performance.now();
    // Whether a failure was already reported where it happened. The engine
    // times the speech model load and reports its own failures.
    let reported = false;
    const fromSample = !source;
    const sampleInfo = fromSample ? SAMPLES[filename] : null;
    let cacheToRepair;
    const take = kind ? { blob: source, name: filename, kind } : null;
    const again = { blob: source, name: filename, via };
    const current = job = Object.assign(new AbortController(), { take }), mine = helpers = [];
    // Workers with nothing to do wait here until chunks arrive or one is handed back.
    let ring, more;
    const call = () => {
      ring?.();
      more = new Promise(resolve => { ring = resolve; });
    };
    call();
    current.signal.addEventListener("abort", call, { once: true });
    const early = kind === "mic" && !extra?.retry ? heard : null;
    heard = null;
    let pcm, done = false;
    setBusy(true);
    showError("");
    resetExports();
    resultWrap.hidden = true;
    let failure = source ? "Could not read the file. Try choosing it again." :
      "Could not load the sample. Check your connection or choose a file.";
    // A stuck read or decode ends with an honest error instead of spinning forever.
    const expire = () => {
      if (job !== current) return;
      reportError(stats.stage === "decode" ? "input_decode" : fromSample ? "network" : "input_read",
        Object.assign(new Error("Reading audio timed out"), { name: "TimeoutError" }), { tool: toolId, backend });
      finish("timeout",stats);
      cancelJob();
      keepTake(take ?? (fromSample ? again : null));
      replacementError(failure);
    }, limit = 45000 + (source?.size || 0) / 2000; // Reading and decoding are local: give a large file 0.5 s more per MB.
    let timeout = setTimeout(expire, limit);
    try {
      setProgress(3, !source ? "Fetching sample…" : kind ? "Reading audio…" : CHECKING);
      if (source && !kind) {
        // The check may still have to download. Then reading gets its full time.
        const reading = failure;
        failure = UNCHECKED;
        const problem = await (await wavInput()).recordingHeaderProblem(source);
        if (job !== current) return;
        failure = reading;
        clearTimeout(timeout);
        timeout = setTimeout(expire, limit);
        setProgress(3, "Reading audio…");
        if (problem) {
          stats.stage = "decode";
          failure = problem;
          throw new DOMException(problem, "EncodingError");
        }
      }
      // Load while reading and decoding. A take's load began with the recording.
      engine.preload(kind !== "mic" || !!extra?.retry);
      let sampleCache, sampleCopy;
      const sampleUrl = sampleInfo?.url;
      if (!source) {
        try {
          sampleCache = await caches.open(sampleBucket);
          source = await sampleCache.match(sampleUrl);
          if (source) cacheToRepair = sampleCache;
        } catch (err) {
          // Storage is optional.
          reportError("storage", err, { tool: toolId, err_site: "sample_cache" });
        }
        if (job !== current) return;
        if (!source) {
          const res = await fetch(sampleUrl, { signal: current.signal });
          if (!res.ok) throw Object.assign(new Error("Sample unavailable"), { status: res.status });
          source = res;
          if (sampleCache && res.status === 200) sampleCopy = res.clone();
        }
      }
      if (source instanceof Response) source = await source.blob();
      if (job !== current) return;
      if (source.size > MAX_FILE_MB * 2 ** 20) {
        failure = `This file is over ${MAX_FILE_MB} MB. Choose a shorter recording or an audio-only copy.`;
        throw Object.assign(new Error("File too large to read"), { code: "too_large" });
      }
      const segments = [], texts = [], queue = [];
      let cuts = [0], head = 0, totalChunks = Infinity, durationSec, round = 0, before = 0, decoded = false;
      let heardAudio = false;
      let shown = 0;
      // The number of chunks is unknown until the whole file is decoded.
      const counted = () => totalChunks < Infinity;
      const share = next => {
        for (let i = cuts.length - 1; i < next.length - 1; i++) {
          if (texts[i] === undefined) queue.push(i);
          else before += (next[i + 1] - next[i]) / TARGET_SR;
        }
        cuts = next;
        call();
      };
      // Show the earliest chunk still in progress.
      const processing = () => {
        if (!counted()) return setProgress(6, "Decoding audio…");
        // Completed audio duration includes helpers, excluding the overlapping preview.
        if (meter) setProgress(0, "Transcribing", "Transcribing", totalChunks > 1
          ? { fraction: (before + processed) / durationSec } : { singlePassUnits: durationSec });
        else setProgress(45 + 55 * shown / totalChunks, totalChunks > 1
          ? `Transcribing · ${shown + 1} of ${totalChunks}`
          : "Transcribing…", "Transcribing");
        onStatus?.({ strong: "Transcribing", rest: ` · ${shown + 1}/${totalChunks}` });
      };
      const flush = () => {
        for (; texts[shown] !== undefined; shown++) {
          const text = texts[shown];
          if (text) segments.push(totalChunks > 1 ? `[${fmtPad(cuts[shown] / TARGET_SR)}] ${text}` : text);
        }
        if (shown < totalChunks) {
          if (segments.length) {
            // Follow the newest words, unless someone has scrolled back to read.
            const atEnd = draft.hidden || draft.scrollHeight - draft.scrollTop - draft.clientHeight < 8;
            draft.hidden = false;
            draft.textContent = segments.join("\n\n");
            if (atEnd) draft.scrollTop = draft.scrollHeight;
            firstWords();
          }
          if (engine.ready) processing();
        }
      };
      // Chunks are independent. Helper workers can take later ones while the
      // draft still fills in order, so the transcript matches a single worker.
      // Helpers start once the weights are cached and only load from cache.
      // A single short chunk finishes before a helper could load. Count the
      // chunks left after the main worker's next one; the preview adds no helper.
      const assist = () => {
        // The JavaScript engine has no cached-weights warm-up for helpers.
        for (let n = backend === "javascript" ? 0 : helperCount(counted() ? queue.length - 2 : Infinity) - mine.length; n-- > 0;) {
          const helper = spare.pop() || createEngine("transcribe", { tool: "transcribe" });
          mine.push(helper);
          helper.warm(true).then(() => listen(helper))
            .catch(err => reportError("run", err, { ...speech, fallback: true }));
        }
      };
      const work = async eng => {
        const main = eng === engine;
        while (queue.length && job === current) {
          const i = queue.shift(), turn = round;
          if (main && engine.ready) assist();
          const from = i < 0 ? 0 : cuts[i], to = i < 0 ? head : cuts[i + 1];
          heardAudio = true;
          const seconds = (to - from) / TARGET_SR;
          let began = performance.now(), res;
          if (counted()) stats.stage = engine.ready ? "infer" : "load";
          try {
            // Each run gets its own copy: the worker detaches the buffer it is sent.
            const hear = (from, to) => eng.run(pcm.slice(from, to), main ? event => {
              // The JavaScript engine reports how far it got through this chunk.
              if (event.phase === "infer") {
                if (!meter && job === current && i === shown) setProgress(45 + 55 * (shown + Math.min(1, event.fraction || 0)) / totalChunks);
                return;
              }
              if(event.mb) stats.mb = Math.max(stats.mb,Math.round(event.mb));
              if(event.phase === "ready") {
                if (counted()) stats.stage = "infer";
                for (const k of ["load_ms","import_ms","init_ms","download_ms","verify_ms","transfer_kb","mirror_fallback","threads","fallback_reason"])
                  if (event[k] != null) stats[k] = typeof event[k] === "number" ? Math.round(event[k]) : event[k];
                began = performance.now();
              }
              if (job !== current) return;
              if (event.phase === "ready") {
                onCacheChanged?.();
                processing();
                assist();
              } else if (typeof __SITE_BUILD__ !== "undefined" && event.transfer) {
                progDeck.hidden = cancelBtn.hidden = false;
                progPct.hidden = true;
                progPct.removeAttribute("aria-valuenow");
                meter.reset();
                showTransfer(progLabel, event.transfer);
              } else {
                const mb = Math.round(event.mb || 0);
                // A card without Web Crypto checks the download natively, with no byte counts.
                setProgress(8 + Math.min(35, mb), mb ? `Loading speech model · ${mb} MB` : event.phase === "buffered-download"
                  ? "Loading speech model…" : "Preparing transcription…", "Loading speech model");
                onStatus?.({ strong: "Loading", rest: " · speech model" });
              }
            } : undefined);
            res = await hear(from, to);
            // Nothing was heard. Listen again to the part that stands out, a stricter part each time.
            for (let part = .35; part < 1 && i >= 0 && job === current && !res.text.trim(); part += .25) {
              const span = speechSpan(pcm.subarray(from, to), TARGET_SR, part);
              if (span) res = await hear(from + span[0], from + span[1]);
            }
          } catch (error) {
            // The engine already reported this failure (model_load failed
            // with its stage during a cold load, else the error itself) and
            // marks a cancel. Main and helper engines both report.
            if (main) {
              reported = true;
              if (!counted()) stats.stage = error?.stage === "model_infer" ? "infer" : "load";
              throw error;
            }
            // A failed helper returns its chunk to the main engine.
            if (turn === round) queue.unshift(i);
            return;
          } finally {
            if (!main) call();
          }
          if (job !== current) return;
          if (turn !== round) continue;
          stats.execution = engine.execution;
          if (i < 0) {
            const text = res.text.trim();
            if (text && !segments.length && texts[0] === undefined) {
              draft.hidden = false;
              draft.textContent = `[${fmtPad(0)}] ${text}`;
              firstWords();
            }
            continue;
          }
          compute += performance.now()-began;
          processed += seconds;
          stats.compute_ms = Math.round(compute);
          stats.processed_s = Math.round(processed);
          stats.processed_ms = Math.round(processed * 1000);
          stats.chunks++;
          if (!(texts[i] = res.text.trim())) stats.empty++;
          flush();
        }
      };
      // Keep one worker busy until every chunk has its text.
      const listen = async eng => {
        while (job === current && (eng === engine || eng.ready)) {
          await work(eng);
          if (job !== current || shown >= totalChunks) return;
          // Another worker still holds a chunk, or the file is still decoding.
          if (!queue.length) await more;
        }
      };
      const main = hearing.then(() => {
        // Start from what was heard before Stop. Its first words need no preview.
        if (job === current && early?.pcm) {
          pcm = early.pcm;
          head = early.cuts[1];
          texts.push(...early.texts);
          share(early.cuts);
          flush();
        }
        return listen(engine);
      });
      // Its failure is handled below, once this job waits for it.
      main.catch(() => {});

      const long = !early && backend === "wasm" && source.size >= LONG_BYTES && helperCount(2) > 0;
      if (long) {
        if (engine.ready) assist();
        // The first tenth of most files decodes on its own to the same samples,
        // so its chunks can be heard while the whole file decodes.
        source.slice(0, Math.round(source.size / 10)).arrayBuffer().then(decodeTo16kMono).then(async opening => {
          const next = await cutsInSteps(opening, TARGET_SR, breathe, true);
          if (job !== current || decoded) return;
          pcm = opening;
          head = firstCut(pcm, TARGET_SR, pcm.length);
          if (head) queue.push(-1);
          share(next);
        }).catch(() => {}); // An MP4 with its index at the end waits for the whole file.
      }
      let buffer = await source.arrayBuffer();
      if (job !== current) return;
      stats.read_ms = Math.round(performance.now() - mark);
      mark = performance.now();
      failure = "Could not read that file as audio. Try MP3, WAV, M4A, MP4, MOV or WebM.";
      processing();
      stats.stage = "decode";
      const problem = (await wavInput())?.wavProblem(buffer);
      if (job !== current) return;
      if (problem) {
        failure = problem;
        throw new DOMException(failure, "EncodingError");
      }
      const decoding = decodeTo16kMono(buffer, source);
      // The encoded bytes are no longer needed. The Blob stays for replay.
      buffer = null;
      // A model that cannot load ends the job without waiting for the decoder.
      const whole = await Promise.race([decoding, new Promise((_, reject) => { main.catch(reject); })]);
      stats.decode_ms = Math.round(performance.now() - mark);
      clearTimeout(timeout);
      // Nothing more is taken from an early decode. Let a run begun before Stop end first.
      decoded = true;
      await hearing;
      if (job !== current) return;
      if (sampleCopy) sampleCache.put(sampleUrl, sampleCopy).catch(err => reportError("storage", err, { tool: toolId, err_site: "sample_cache" }));
      const all = await cutsInSteps(whole, TARGET_SR, breathe);
      if (job !== current) return;
      failure = null;
      durationSec = whole.length / TARGET_SR;
      stats.audio_s = Math.round(durationSec);
      stats.stage = "load";
      const short = whole.length < MIN_SAMPLES;
      // An accidental tap needs no model. Stop its early load.
      if (short && !engine.ready) engine.cancel();
      // Keep what was heard early only if the whole file has the same samples and cuts there.
      if (cuts.some((cut, i) => cut !== all[i]) || !await sameSamples(pcm, whole, cuts.at(-1), breathe)) {
        round++;
        shown = processed = before = queue.length = texts.length = segments.length = 0;
        stats.chunks = stats.empty = 0;
        cuts = [0];
      }
      if (job !== current) return;
      pcm = whole;
      totalChunks = short ? 0 : all.length - 1;
      // A long clip first previews its opening seconds (-1) as a draft. The
      // first chunk still runs whole, so the transcript is unchanged.
      if (!head && totalChunks > 1 && (head = firstCut(pcm, TARGET_SR, all[1]))) queue.unshift(-1);
      if (totalChunks) share(all);
      else call();
      if (engine.ready && totalChunks) processing();
      await main;
      if (job !== current) return;
      done = true;
      // The words are the best sign that the job is done. Do not hold them for the meter.
      meter?.finish();
      resetActions();
      editing(false);
      edited = false;
      if (review) {
        review.open = false;
        review.querySelector("textarea").value = "";
      }
      if (source instanceof Blob) {
        load(source, durationSec);
        waveform(whole);
        replay = forRun();
        autoPause = listening = false;
      } else clearAudio();
      hasTranscript = true;
      lastFilename = filename;
      lastTranscript = segments.join("\n\n");
      lastLabel = site && kind === "mic" ? "Recording" : sampleInfo?.meta || filename;
      const words = updateMeta();
      if (!words) showMeta(lastLabel);
      if (site) $(".tx-deck-acts").hidden = !words;
      edit.hidden = !words;
      showTranscript(lastTranscript || "No speech detected. Try another file or recording.");
      if (words) firstWords();
      if (review) {
        review.hidden = !words;
        review.refresh();
      }
      resultWrap.hidden = false;
      syncHostButton();
      // Avoid shifting the action buttons under a finger after the result appears.
      setProgress(null);
      progLabel.textContent = "Done";
      announce(words ? "Transcript ready" : outputEl.textContent);
      stats.words = words;
      stats.silent = !heardAudio || undefined;
      finish(words ? "ready" : "empty",stats);
      onResult?.({ tool: container.dataset.panel });
    } catch (err) {
      if (job !== current) return;
      // The model can fail while the file still decodes. Its own message fits then.
      if (reported) failure = null;
      else if ([NO_AUDIO_TRACK, UNCHECKED].includes(err?.message)) failure = err.message;
      // Retry should fetch a new copy only when the saved audio itself failed.
      if (failure && cacheToRepair) cacheToRepair.delete(sampleInfo.url).catch(error =>
        reportError("storage", error, { tool: toolId, err_site: "sample_cache" }));
      // Report the original error before it becomes a message. Model and
      // chunk failures were reported where they happened.
      let cause = err;
      if (!reported) {
        if (stats.stage === "decode") {
          cause = decodeFailure(err);
          reportError("input_decode", cause, { tool: toolId, backend });
        } else if (stats.stage === "read") reportError(fromSample ? "network" : "input_read", err, { tool: toolId, backend });
        else reportError("run", err, speech);
      }
      // Audio that could not be read or decoded needs no model. Stop its early
      // load, or an opening chunk still being heard.
      if (failure) engine.cancel();
      setProgress(null);
      // With a `failure` of its own, the file could not be read or decoded.
      keepTake(take ?? (fromSample || !failure || failure === UNCHECKED ? again : null));
      finish("failed",stats,cause);
      if (!failure) recordBlock("transcribe", "model-run");
      replacementError(failure || modelError(err, isStandalone() || "linked"));
      if (!failure && !isStandalone()) errEl.append(" Open ", browserLink(), " to try in a browser.");
    } finally {
      finish("cancelled",stats);
      clearTimeout(timeout);
      for (const helper of mine) {
        if (!done || !helper.ready) helper.clear();
        else {
          helper.deactivate();
          spare.push(helper);
        }
      }
      // The engine keeps this job's callbacks until the next one. Free the samples now.
      pcm = null;
      call();
      if (job === current) {
        job = null;
        setBusy(false);
        onStatus?.("Your recording stays on this device");
        if (!container.hidden) focusIfLost(done ? outputEl : !recoveryPanel.hidden && retryBtn);
      }
    }
  }

  function handleFile(file, via) {
    if (!file) return;
    if (busy || recorder) {
      showError(busyNote);
      return;
    }
    // Refuse a known bad selection before clearing a result or loading speech.
    if (file.size === 0) {
      fileRejected(toolId, "empty_input");
      return replacementError("Empty file. Choose another copy.");
    }
    if (!looksLikeMedia(file)) {
      fileRejected(toolId, "unsupported_format");
      control("file_unsupported");
      return replacementError("Choose an audio or video file such as MP3, WAV, M4A, MP4, MOV or WebM.");
    }
    if (file.size > MAX_FILE_MB * 2 ** 20) {
      fileRejected(toolId, "too_large");
      return replacementError(`This file is over ${MAX_FILE_MB} MB. Choose a shorter recording or an audio-only copy.`);
    }
    return transcribe(file, file.name, undefined, undefined, via);
  }

  // ---------- Live Mic Recording ----------
  // On a computer, hear a long recording while the person is still speaking, so
  // little is left to do after Stop. Only chunks that nothing said later can
  // change are heard, and the job keeps them only if the finished recording has
  // the same samples there. Decode less often as the recording grows.
  async function hearAlong(recording, parts) {
    const mine = heard = { pcm: null, cuts: [0], texts: [] };
    const live = () => recorder === recording && recording.state === "recording" && heard === mine;
    for (let due = 30; ;) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      // The type is only known once the recorder runs. WebM can be decoded as it grows.
      if (!live() || !/webm/.test(recording.mimeType)) return;
      const seconds = (performance.now() - recStart) / 1000;
      if (seconds < due || !engine.ready) continue;
      due = Math.max(seconds + 25, seconds * 1.1);
      const written = new Promise(resolve => recording.addEventListener("dataavailable", resolve, { once: true }));
      recording.requestData();
      await written;
      const opening = await decodeTo16kMono(await new Blob(parts).arrayBuffer());
      const cuts = await cutsInSteps(opening, TARGET_SR, breathe, true);
      const same = mine.cuts.every((cut, i) => cut === cuts[i]) && await sameSamples(mine.pcm, opening, mine.cuts.at(-1), breathe);
      if (!same || !live()) return;
      mine.pcm = opening;
      for (let i = mine.cuts.length - 1; i < cuts.length - 1 && live(); i++) {
        mine.cuts.push(cuts[i + 1]);
        // A chunk with no words is left for the job, which tries it a second way.
        hearing = engine.run(opening.slice(cuts[i], cuts[i + 1])).then(({ text }) => {
          mine.texts[i] = text.trim() || undefined;
        }, () => {});
        await hearing;
      }
    }
  }
  function stopRecording(finish = false) {
    micRevision++;
    clearTimeout(micTimer);
    clearInterval(recTimer);
    clearTimeout(recLimit);
    clearInterval(meterTimer);
    meterContext?.close().catch(() => {});
    meterContext = null;
    recTimer = 0;
    appEl.classList.remove("recording");
    recBtn.setAttribute("aria-label", "Start recording");
    sampleBtn.hidden = false;
    progPct.after(cancelBtn);
    // Invalidate cancelled takes before stop queues its final data and stop events.
    const take = recorder;
    if (!finish) recorder = null;
    try {
      if (take && take.state !== "inactive") take.stop();
    } catch (err) {
      reportError("record", err, { tool: toolId });
      recorder = null;
      if (finish) showError("Could not finish recording. Try again or choose a file.");
    }
    recStream?.getTracks().forEach(t => t.stop());
    recStream = null;
    setBusy(!!recorder);
    setProgress(recorder ? 0 : null, "Finishing recording…");
    if (recorder) micTimer = setTimeout(() => {
      stopRecording();
      showError("Recording timed out. Try again or choose a file.");
    }, 10000);
  }

  async function toggleRecording() {
    if (busy) return;
    if (recorder) {
      control("record_stop");
      stopRecording(true);
      return;
    }
    if (!canTranscribeHere()) return;
    if (typeof __SITE_BUILD__ !== "undefined" && !engine.ready && !allowDownload("transcribe")) return;
    showError("");
    pauseReplay();
    if (micBlocked) return openCapture();
    metric("action_taken", "mic_request");
    const policy = document.permissionsPolicy || document.featurePolicy;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" ||
        policy?.allowsFeature?.("microphone") === false) {
      metric("action_taken", "mic_unavailable");
      reportError("record", { name: "NotSupportedError", message: "Microphone recording unavailable", code: "mic_unavailable" }, { tool: toolId });
      if (canCapture()) return useCapture();
      showError("Microphone recording is unavailable in this host. Choose a file instead.");
      return;
    }
    const request = ++micRevision;
    micTimer = setTimeout(() => {
      if (request !== micRevision) return;
      stopRecording();
      metric("action_taken", "mic_timeout");
      reportError("record", { name: "TimeoutError", message: "Microphone permission timed out", code: "timeout" }, { tool: toolId });
      showError("Microphone permission timed out. Try again or choose a file.");
    }, 45000);
    setBusy(true);
    setProgress(0, "Waiting for microphone…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (micRevision !== request) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      recStream = stream;
      const recChunks = [];
      let capped = false;
      const recording = recorder = new MediaRecorder(stream);
      recording.ondataavailable = e => {
        if (e.data?.size) recChunks.push(e.data);
      };
      const interrupt = event => {
        if (recorder !== recording) return;
        stopRecording();
        metric("issue","recording_interrupted",{tool:"transcribe"});
        // A recorder error carries the reason. An ended track or early stop does not.
        reportError("record", event?.error ?? { name: "Error", message: "Recording stopped unexpectedly", code: "mic_unavailable" }, { tool: toolId });
        showError("Recording stopped unexpectedly. Try again or choose a file.");
      };
      recording.onerror = interrupt;
      for (const track of stream.getAudioTracks()) {
        if (track.readyState === "ended") return interrupt();
        track.addEventListener("ended", () => {
          if (recStream === stream) interrupt();
        }, { once: true });
      }
      recording.onstop = () => {
        if (recorder !== recording) return;
        // The recorder can stop before the track's ended event. Only Stop submits a take.
        if (recStream === stream) return interrupt();
        stopRecording();
        if (!recChunks.length) {
          reportError("record", { name: "Error", message: "No audio captured", code: "empty_input" }, { tool: toolId });
          return showError("No audio captured. Try recording a longer clip.");
        }
        const type = recChunks[0].type || recording.mimeType || "audio/webm";
        const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        void transcribe(new Blob(recChunks, { type }), `voice-note.${ext}`, "mic");
        // Say why the take ended. Transcribe has cleared old notes by now; a failure replaces this one.
        if (capped) showError(`Recording stopped at ${MAX_RECORDING_MINUTES} minutes. Transcribing what you recorded.`);
      };
      // Replay can start again while the microphone prompt is open.
      pauseReplay();
      recorder.start();
      // Recording commits to a transcript. Load the model while the person speaks.
      engine.preload();
      heard = null;
      if (helperCount(2) > 0 && !javascript()) hearAlong(recording, recChunks).catch(() => {});
      monitor(stream);
      metric("action_taken", "mic_started");
      keepTake(null);
      appEl.classList.add("recording");
      announce("Recording started");
      recBtn.setAttribute("aria-label", "Stop recording");
      sampleBtn.hidden = true;
      // Stop should land where Record was, even if the user taps twice.
      recBtn.before(cancelBtn);
      recStart = performance.now();
      recTimeEl.textContent = "0:00";
      recTimer = setInterval(() => {
        recTimeEl.textContent = fmt((performance.now() - recStart) / 1000);
      }, 250);
      // An unattended recording keeps growing in memory. Stop it and keep the take.
      recLimit = setTimeout(() => {
        if (recorder !== recording) return;
        capped = true;
        stopRecording(true);
      }, MAX_RECORDING_MINUTES * 60000);
    } catch (err) {
      if (request !== micRevision) return;
      stopRecording();
      metric("action_taken", err?.name === "NotAllowedError" ? "mic_denied" : "mic_unavailable");
      reportError("record", err?.name === "NotAllowedError"
        ? { name: err.name, message: err.message, code: "mic_denied" } : err, { tool: toolId });
      if (canCapture() && err?.name === "NotAllowedError") useCapture();
      else showError(err?.name === "NotAllowedError"
        ? "Microphone access blocked. Allow it in your app or browser, or choose a file."
        : "Microphone unavailable. Try again or choose a file.");
    } finally {
      if (request === micRevision) {
        clearTimeout(micTimer);
        setProgress(null);
        setBusy(false);
        if (recorder) pickBtn.disabled = sampleBtn.disabled = true;
      }
    }
  }

  recBtn.addEventListener("click", toggleRecording);

  function clearPickerWatch() {
    clearTimeout(pickerTimer);
    pickerTimer = 0;
    if (pickerBlur) {
      globalThis.removeEventListener?.("blur", pickerBlur);
      pickerBlur = null;
    }
  }
  function pickerHelp(soft = false) {
    showError("No file picker? Open ", soft ? "status" : "alert");
    errEl.append(browserLink(), " in your browser.");
  }
  function chooseAudio() {
    if (!canTranscribeHere()) return;
    clearPickerWatch();
    showError("");
    try {
      let blurred = false;
      if (!isStandalone() && typeof globalThis.addEventListener === "function") {
        pickerBlur = () => {
          blurred = true;
          clearPickerWatch();
        };
        globalThis.addEventListener("blur", pickerBlur, { once: true });
      }
      fileInput.click();
      // Load the model while the person finds their file, if opening did not.
      if (typeof __SITE_BUILD__ !== "undefined" && loadsEarly()) loadModel?.();
      control("pick_file");
      if (!isStandalone()) pickerTimer = setTimeout(() => {
        clearPickerWatch();
        if (!blurred && document.hasFocus?.() !== false && !busy && !recorder && !container.hidden && errEl.hidden) {
          pickerHelp(true);
        }
      }, 2500);
    } catch (err) {
      clearPickerWatch();
      reportError("input_read", err, { tool: toolId });
      pickerHelp();
    }
  }
  // From here on Record opens the phone's recorder. Try it now; if the tap no
  // longer counts as a user gesture, the next tap on Record opens it.
  function useCapture() {
    micBlocked = true;
    showError(captureInput.accept === "video/*"
      ? "This chat blocks the microphone, so Record uses your camera to capture sound. Only the audio is transcribed."
      : "This chat blocks the microphone, so Record uses your phone's recorder.");
    openCapture();
  }
  function openCapture() {
    try {
      captureInput.click();
      metric("action_taken", "mic_capture");
    } catch (err) {
      reportError("record", err, { tool: toolId });
    }
  }
  captureInput.onchange = () => {
    const file = captureInput.files?.[0];
    captureInput.value = "";
    if (!file || container.hidden) return;
    if (busy || recorder) {
      showError(busyNote);
      return;
    }
    // iOS names a capture with a long generated id; show it as a recording.
    const ext = file.name.match(/\.(\w{2,4})$/)?.[1]?.toLowerCase() || (captureInput.accept === "video/*" ? "mov" : "m4a");
    void transcribe(file, `recording.${ext}`, "mic");
  };
  fileInput.oncancel = () => {
    clearPickerWatch();
    control("pick_cancel");
    if (errEl.querySelector("a")) showError("");
  };
  pickBtn.addEventListener("click", chooseAudio);

  fileInput.onchange = () => {
    clearPickerWatch();
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file && !container.hidden) handleFile(file);
  };

  dropEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropEl.classList.add("drag");
  });
  dropEl.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && dropEl.contains(e.relatedTarget)) return;
    dropEl.classList.remove("drag");
  });
  dropEl.addEventListener("drop", (e) => {
    // preventDefault marks the drop as handled so the page-wide drop zone skips it.
    e.preventDefault();
    dropEl.classList.remove("drag");
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFile(file, "drop");
  });

  const sampleName = () => exampleLanding() ? "podcast-sample.mp3" : "jfk-sample.wav";
  const syncSample = () => { sampleBtn.textContent = SAMPLES[sampleName()].label; };
  syncSample();
  sampleBtn.addEventListener("click", () => {
    if (busy || recorder) return;
    tick(true);
    void transcribe(null, sampleName());
  });

  async function exportTranscript(button) {
    if (!lastTranscript || resultWrap.hidden || button.disabled) return;
    const revision = exportRevision;
    const start = document.activeElement, foreground = document.hasFocus();
    const focused = start === button;
    // Some frames never report focus. Hold back only if it moved after the press.
    const canSelect = () => revision === exportRevision && (!foreground || document.hasFocus()) &&
      [document.body, button, start].includes(document.activeElement);
    button.disabled = true;
    button.classList.remove("done");
    try {
      if (button === copyBtn) {
        showError("");
        await copyResult(lastTranscript, "result", canSelect);
      } else {
        const blob = new Blob([lastTranscript + "\n"], { type: "text/plain;charset=utf-8" });
        if (!await save(blob, outputName(lastFilename, "transcript.txt"))) return;
      }
      if (revision !== exportRevision) return;
      if (button === txtBtn && errorSource === "download") showError("");
      edited = false;
      flashDone(button);
    } catch (err) {
      // copyResult reports its own failures.
      if (button === txtBtn) reportError("export", err, { tool: toolId });
      if (revision !== exportRevision) return;
      if (button === copyBtn) {
        if (canSelect()) {
          outputEl.focus();
          window.getSelection()?.selectAllChildren(outputEl);
        }
        showError("Clipboard blocked. Use your device’s Copy command on the transcript.");
      } else showError("Saving is blocked here. Use Copy instead.", "alert", "download");
    } finally {
      if (revision === exportRevision) {
        button.disabled = false;
        if (focused) focusIfLost(button);
      }
    }
  }
  copyBtn.addEventListener("click", () => exportTranscript(copyBtn));
  txtBtn.addEventListener("click", () => exportTranscript(txtBtn));

  if (typeof __SITE_BUILD__ === "undefined") sendBtn.addEventListener("click", async () => {
    if (!lastTranscript || resultWrap.hidden || sendBtn.disabled || !isConnected?.()) return;
    // Copy and TXT already report each tap. A send the host can't take reports nothing.
    forRun()("share");
    const revision = resultRevision;
    showError("");
    sendBtn.classList.remove("done");
    sending = sendBtn.disabled = true;
    const sent = lastTranscript;
    // sendSilentContext() in app.js never rejects, and reports a failure itself.
    const ok = await onSendToHost?.({
      tool: "transcribe_audio",
      summary: `Local transcript from ToolDrawer:\n\n${lastTranscript}`,
      structured: { source: "tooldrawer", tool: "transcribe_audio", transcript: lastTranscript },
    });
    if (revision !== resultRevision) return;
    sending = false;
    sendBtn.disabled = actionsDisabled;
    if (sent !== lastTranscript) return;
    if (ok) flashDone(sendBtn);
    else {
      showError("Could not send to chat. Use Copy and paste the transcript into chat.");
      revealSendError(errEl);
    }
  });

  return {
    get modelReady() { return engine.ready; },
    get modelBusy() { return busy || !!recorder; },
    // For the website's model line. savedOnly: read the copy on this device and
    // download nothing. Resolves true, false when the model did not start, or
    // undefined when there was nothing to do.
    preloadModel: typeof __SITE_BUILD__ === "undefined" ? undefined : async (report, signal, savedOnly) => {
      if (busy || recorder || engine.ready || !canTranscribeHere()) return;
      const cancel = () => { if (!busy && !recorder) engine.clear(); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await (savedOnly ? engine.warm()
          : engine.preload(true, event => { if (event.transfer) report(event.transfer); }, { background: true }));
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    onHashChange: syncSample,
    onActivate() {
      syncSample();
      container.parentElement.querySelector("main[hidden] > .tx")?.remove();
      if (!root.parentNode) container.prepend(root);
      if (typeof __SITE_BUILD__ === "undefined") void engine.warm();
      sourceStatus();
      syncHostButton();
      loadWavInput().then(m => m.warmRecordingCheck(), () => {});
    },
    onDeactivate() {
      resetExports();
      pauseReplay();
      clearPickerWatch();
      fileInput = resetPicker(fileInput);
      captureInput = resetPicker(captureInput);
      if (errEl.querySelector("a")) showError("");
      // Keep a pending send locked until the host replies or a new recording starts.
      cancelJob();
      dropSpare();
      engine.deactivate();
      stopRecording();
      announce("");
    },
    onHostConnected: syncHostButton,
    applyInput() {
      syncHostButton();
    },
    dispose() { resetExports(); cancelJob(); dropSpare(); clearAudio(); keepTake(null); engine.clear(); },
    get isRecording() { return !!recorder; },
    clearCache() {
      cancelJob();
      dropSpare();
      engine.clear();
      sourceStatus();
    },
    acceptFiles([file], { via } = {}) {
      return handleFile(file, via);
    },
  };
}
