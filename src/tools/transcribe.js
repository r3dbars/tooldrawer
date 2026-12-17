import { copyResult } from "./controls.js";
import { begin, metric } from "../ui/metrics.js";
import { pastedCaptions } from "./pasted-captions.js";
import { youtubeId, videoUrl } from "../youtube.js";
import { youtubeForm, captionView } from "./youtube.js";
import { canCompile, recordBlock } from "./capabilities.js";
import { speechCuts } from "./transcribe-chunks.js";
import { mixMono } from "./mono.js";
import { assetBase } from "./asset-base.js";
import { resetPicker, save } from "./controls.js";
import { quoteReview } from "./quote-review.js";
import { tick } from "../ui/sfx.js";

import { createEngine, modelError, helperCount } from "./engine.js";

// JFK inaugural address, 11 s. Same public sample as Xenova/transformers.js-docs
// (resolve/main/jfk.wav), downmixed to the model's 16 kHz mono input rate.
// Standalone /transcribe#example offers the homepage podcast clip instead.
const SAMPLES = {
  "jfk-sample.wav": { url: assetBase + "/examples/jfk.wav", label: typeof __SITE_BUILD__ !== "undefined" ? "Try a sample" : "Try an 11-second sample", meta: "Sample" },
  ...typeof __SITE_BUILD__ !== "undefined" && { "podcast-sample.mp3": { url: assetBase + "/examples/podcast.mp3", label: "Try a podcast sample", meta: "Podcast sample" } },
};
const TARGET_SR = 16000;

const MEDIA_EXT = /\.(mp3|m4a|mp4|m4v|mov|wav|wave|ogg|oga|opus|flac|aac|webm|caf|aif|aiff|weba|3gp|amr)$/i;

function looksLikeMedia(file) {
  return /^(audio|video)\//.test(file?.type || "") || MEDIA_EXT.test(file?.name || "");
}

function safeBase(name) {
  const base = String(name || "transcript")
    .replace(/\.[^.]+$/, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "transcript";
}

function fmt(sec) {
  sec = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

function fmtPad(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

async function decodeTo16kMono(arrayBuffer) {
  // Decode at the model rate, avoiding the extra device-rate buffer and
  // full-length offline render. The original Blob stays local for replay.
  const offline = new OfflineAudioContext(1, 1, TARGET_SR);
  const decoded = await offline.decodeAudioData(arrayBuffer);
  return mixMono(decoded);
}

export function createTranscribeTool({
  container,
  appEl,
  onStatusHtml,
  onBusyChange,
  onCacheChanged,
  onSendToHost,
  browserLink,
  mountTabAudio,
  isStandalone,
  onOpenInVoice,
  openLocal,
  onResult,
  isConnected,
}) {
  let busy = false, tabAudio;
  let lastTranscript = "", hasTranscript = false;
  let video;
  let lastFilename = "";
  let recorder = null;
  let recStream = null;
  const engine = createEngine("transcribe");
  let helpers = [];
  let job, micTimer, failedTake;
  let micRevision = 0;
  let resultRevision = 0, sending = false;
  let recTimer = 0;
  let recStart = 0;

  const icon = (path, cls = "i-idle") =>
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const check = icon("m4 12 5 5L20 6", "i-done");

  const youtube = container.dataset.panel === "youtube";
  const site = typeof __SITE_BUILD__ !== "undefined";
  const simple = site && !youtube;
  const sample = '<button type="button" class="tx-sample" id="tx-sampleBtn"></button>';
  container.innerHTML = `
    <div class="tx">
      ${youtubeForm}
      <div class="tx-hero" id="tx-drop">
        <input id="tx-file" type="file" accept="audio/*,video/*,.m4a,.mp3,.wav,.ogg,.flac,.webm,.mp4,.mov" hidden />
        <div class="tx-screen">
          <div class="meter" id="tx-meter" aria-hidden="true"></div>
          <span class="tx-sub">Recording <span id="tx-recTime" role="timer">0:00</span></span>
          ${site ? `<p id="tx-formats">Turn English audio or video into text you can copy or download.</p>` : `
            <div class="tx-intake-copy">
              <span id="tx-formats">Audio or video · English</span>
              <small class="tx-size">About 50 MB on first use</small>
              ${sample}
            </div>`}
        </div>
        <div class="transport tx-actions">
          <button type="button" class="tx-key" id="tx-pickBtn" aria-describedby="tx-formats">
            <span class="cap" id="tx-browse">${icon("M2 7V5h7l2 2h11v12H2z")}${site ? "Choose file" : "Choose audio"}</span>
          </button>
          <button type="button" class="tx-key" id="tx-recBtn" aria-label="Start recording">
            <span class="cap"><i></i><span class="start">Record</span><span class="stop">Stop</span></span>
          </button>
        </div>
        ${site ? `<div class="tx-foot">
          <span>${icon("M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 15v2")}Audio stays on this device</span>
          ${sample}
        </div>` : ""}
      </div>

      <span id="tx-status" role="status" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden"></span>
      <div class="tx-status-deck" id="tx-progDeck" hidden>
        <span id="tx-progLabel"></span>
        <span id="tx-progPct" role="progressbar" aria-labelledby="tx-progLabel">0%</span>
        <button type="button" class="ghost" id="tx-cancel">Cancel</button>
        <div class="deck-prog show"><i id="tx-progFill"></i></div>
      </div>

      <div id="tx-draft" class="tx-out" hidden></div>
      <div class="tx-deck" id="tx-result" role="region" aria-label="Transcript" hidden>
        <div class="tx-deck-bar">
          <span class="tx-deck-meta" id="tx-meta"></span>
          <div class="tx-edit-actions">
            <button type="button" class="ghost" id="tx-edit">Edit text</button>
            <button type="button" class="ghost" id="tx-edit-cancel" hidden>Cancel edit</button>
          </div>
        </div>
        <div id="tx-listen" hidden>
          <audio preload="metadata" id="tx-original"></audio>
          <button type="button" id="tx-play" aria-label="Play recording">${icon("M7 4v16l13-8z")}${icon("M8 5v14M16 5v14","pause")}</button>
          <div class="tx-seek"><canvas width="700" height="88" aria-hidden="true"></canvas>
            <input type="range" value="0" min="0" step=".01" aria-label="Recording position">
          </div>
          <span></span>
        </div>
        <textarea id="tx-editor" aria-label="Edit transcript" rows="6" hidden></textarea>
        <div class="tx-out" id="tx-output" tabindex="0"></div>
        <div class="tx-deck-acts">
          <button type="button" class="act" id="tx-copyBtn">
            ${icon("M11 9h8q2 0 2 2v8q0 2-2 2h-8q-2 0-2-2v-8q0-2 2-2ZM5 15q-2 0-2-2V5q0-2 2-2h8q2 0 2 2")}
            ${check}
            <span class="l-idle">Copy</span><span class="l-done">Copied</span>
          </button>
          <button type="button" class="act" id="tx-txtBtn" title="Download transcript as a .txt file">
            ${icon("M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4")}
            ${check}
            <span class="l-idle">${simple ? "Download TXT" : "TXT"}</span><span class="l-done">Saved</span>
          </button>
          ${site ? "" : `<button type="button" class="act" id="tx-sendBtn" title="Send transcript text to chat" hidden>
            ${icon("M3 6q0-2 2-2h14q2 0 2 2v9q0 2-2 2h-8l-5 4v-4H5q-2 0-2-2zM12 14V7m-3 3 3-3 3 3")}
            ${check}
            <span class="l-idle">Send to chat</span><span class="l-done">Sent</span>
          </button>`}
        </div>
      </div>

      <div class="err" role="alert" id="tx-err" hidden></div>
      <div id="tx-recovery" hidden>
        <span>Recording kept in this tab</span>
        <button class="hw-btn" type="button" id="tx-retry">Retry recording</button>
        <button class="ghost" type="button" id="tx-discard">Discard</button>
      </div>
    </div>
  `;

  const root = container.querySelector(".tx");
  const $ = (s) => root.querySelector(s);
  const dropEl = $("#tx-drop");
  const usePaste = $("#yt-use");
  const pasted = $("#yt-paste"), importer = $("#yt-import"), issue = $("#yt-issue");
  const form = $("#yt-form"), link = $("#yt-url"), submit = $("#yt-submit");
  let fileInput = $("#tx-file"), pickerTimer;
  const recBtn = $("#tx-recBtn");
  const recTimeEl = $("#tx-recTime");
  const meterEl = $("#tx-meter");
  const pickBtn = $("#tx-pickBtn");
  const sampleBtn = $("#tx-sampleBtn");
  const status = $("#tx-status");
  const progDeck = $("#tx-progDeck");
  // The web status and controls share one row so the input never jumps.
  if (simple) $(".tx-actions").after(progDeck);
  const progLabel = $("#tx-progLabel");
  const progPct = $("#tx-progPct");
  const progFill = $("#tx-progFill");
  const cancelBtn = $("#tx-cancel");
  const resultWrap = $("#tx-result");
  const metaEl = $("#tx-meta");
  const audio = $("#tx-original");
  const listen = $("#tx-listen"), play = $("#tx-play"), seek = $(".tx-seek input");
  const clock = $("#tx-listen span");
  const canvas = $(".tx-seek canvas");
  const unplayed = simple ? "#89898f" : "#eee5ff";
  let ctx, frame, painted;
  function waveform(pcm) {
    ctx = canvas.getContext("2d");
    if (!ctx) return;
    painted = 0;
    ctx.clearRect(0, 0, 700, 88);
    ctx.fillStyle = unplayed;
    const step = pcm.length / 70;
    const stride = Math.max(1, Math.floor(step / 400));
    for (let i = 0; i < 70; i++) {
      let peak = 0;
      for (let j = Math.floor(i * step); j < (i + 1) * step && j < pcm.length; j += stride)
        peak = Math.max(peak, Math.abs(pcm[j]));
      const h = 3 + 40 * Math.sqrt(Math.min(1, peak));
      ctx.fillRect(i * 10, 44 - h, 5, 2 * h);
    }
  }
  // Tint the cached waveform without retaining the decoded audio.
  function position() {
    seek.value = audio.currentTime;
    if (!simple || !ctx) return;
    const x = Math.round(canvas.width * seek.valueAsNumber / +seek.max);
    if (x === painted) return;
    ctx.globalCompositeOperation = "source-atop";
    if (x < painted) {
      ctx.fillStyle = unplayed;
      ctx.fillRect(x, 0, painted - x, canvas.height);
    }
    ctx.fillStyle = getComputedStyle(canvas).color;
    ctx.fillRect(0, 0, x, canvas.height);
    ctx.globalCompositeOperation = "source-over";
    painted = x;
  }
  function animate() {
    position();
    if (!audio.paused) frame = requestAnimationFrame(animate);
  }
  play.onclick = () => {
    if (audio.paused) audio.play().catch(e => {
      if (e.name !== "AbortError") showError("Could not play this recording.");
    });
    else audio.pause();
  };
  function syncPlayback() {
    play.classList.toggle("playing", !audio.paused);
    play.setAttribute("aria-label", audio.paused ? "Play recording" : "Pause recording");
    cancelAnimationFrame(frame);
    if (simple && !audio.paused) animate();
  }
  audio.onplay = audio.onpause = syncPlayback;
  function updateTime() {
    position();
    const elapsed = fmt(audio.currentTime), total = fmt(+seek.max);
    clock.textContent = simple ? elapsed + " / " + total : fmt(+seek.max - audio.currentTime);
    seek.setAttribute("aria-valuetext", elapsed + " of " + total);
  }
  audio.ontimeupdate = updateTime;
  function seekRecording() {
    audio.currentTime = seek.valueAsNumber;
    updateTime();
  }
  seek.oninput = seekRecording;
  if (simple) seek.onkeydown = event => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    seek.valueAsNumber += event.key === "ArrowRight" ? 5 : -5;
    seekRecording();
  };
  function clearAudio() {
    audio.pause();
    syncPlayback();
    if (audio.hasAttribute("src")) {
      URL.revokeObjectURL(audio.src);
      audio.removeAttribute("src");
      audio.load();
    }
    listen.hidden = true;
  }
  audio.onerror = () => { if (audio.error) clearAudio(); };
  const draft = $("#tx-draft");
  const outputEl = $("#tx-output");
  const edit = $("#tx-edit"), editor = $("#tx-editor");
  const cancelEdit = $("#tx-edit-cancel");
  function editing(on) {
    editor.hidden = cancelEdit.hidden = !on;
    outputEl.hidden = on || !!video;
    edit.textContent = on ? "Save edits" : "Edit text";
    if (on) {
      editor.value = lastTranscript;
      editor.focus();
    } else editor.value = "";
  }
  function closeEditor() {
    editing(false);
    updateMeta();
    edit.focus();
  }
  edit.onclick = () => {
    if (editor.hidden) {
      editing(true);
      updateMeta();
      return;
    }
    if (editor.value !== lastTranscript) {
      lastTranscript = outputEl.textContent = editor.value;
      for (const btn of exportButtons) btn.classList.remove("done");
      review.refresh();
    }
    closeEditor();
  };
  cancelEdit.onclick = closeEditor;
  editor.onkeydown = e => {
    if (e.isComposing) return;
    const saveEdits = e.key === "Enter" && (e.metaKey || e.ctrlKey);
    if (!saveEdits && e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (saveEdits) edit.click();
    else closeEditor();
  };
  function updateMeta(label = SAMPLES[lastFilename]?.meta || lastFilename) {
    const count = lastTranscript.replace(/\[\d+:\d+\]/g, "").split(/\s+/).filter(Boolean).length;
    metaEl.textContent = `${label} · ${count} ${count === 1 ? "word" : "words"}`;
    const actionsDisabled = !count || !editor.hidden;
    for (const button of [copyBtn, txtBtn, ...nextTools.children]) button.disabled = actionsDisabled;
    if (sendBtn) sendBtn.disabled = actionsDisabled || sending;
    return count;
  }
  const review = quoteReview(() => lastTranscript);
  if (!simple) $(".tx-deck-acts").after(review);
  const nextTools = document.createElement("div");
  nextTools.className = "tx-next";
  if (!simple) {
    resultWrap.append(nextTools);
    function addAction(label, action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "act";
      button.textContent = label;
      button.onclick = action;
      nextTools.append(button);
      return button;
    }
    if (onOpenInVoice) {
      const read = addAction("Read aloud", () => {
        tick(true);
        onOpenInVoice(lastTranscript.replace(/\[\d{2,}:\d{2}\]\s*/g, ""));
      });
      read.id = "tx-readBtn";
    }
    addAction("Redact", () => openLocal("redact", { text: lastTranscript }));
    addAction("Sort notes", () => openLocal("cluster", { text: lastTranscript.replace(/([.!?])\s+/g, "$1\n") }));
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
    } catch { /* Recording still works without Web Audio. */ }
  }

  function showError(msg) {
    if (!msg) {
      errEl.hidden = true;
      errEl.textContent = "";
    } else {
      announce("");
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  }

  // A chat can expose WebAssembly while forbidding compilation. Check a valid
  // empty module before requesting the mic, reading a file or fetching weights.
  function canTranscribeHere() {
    if (isStandalone() || canCompile()) return true;
    recordBlock("transcribe", "wasm-blocked");
    showError("This chat blocks local transcription. Open ");
    errEl.append(browserLink(), " in your browser to record or choose audio there.");
    return false;
  }

  function announce(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function setProgress(pct, label, announcement = label) {
    if (pct === null) {
      draft.hidden = true;
      draft.textContent = "";
      progDeck.hidden = true;
      return;
    }
    if (!progDeck.hidden) pct = Math.max(pct, +progPct.getAttribute("aria-valuenow"));
    progDeck.hidden = false;
    progPct.hidden = pct === 0;
    cancelBtn.hidden = false;
    const c = Math.max(0, Math.min(100, pct));
    progFill.style.width = `${c.toFixed(1)}%`;
    progPct.textContent = `${Math.round(c)}%`;
    progPct.setAttribute("aria-valuenow", Math.round(c));
    if (label) {
      progLabel.textContent = label;
      announce(announcement);
    }
  }

  function flashDone(btn) {
    tick(true);
    clearTimeout(btn._t);
    btn.classList.remove("done");
    void btn.offsetWidth;
    btn.classList.add("done");
    const message = btn.querySelector(".l-done").textContent;
    announce(message);
    btn._t = setTimeout(() => {
      btn.classList.remove("done");
      if (status.textContent === message) announce("");
    }, 1800);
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

  function setBusy(on) {
    busy = on;
    dropEl.setAttribute("aria-busy", on);
    pickBtn.disabled = on;
    sampleBtn.disabled = on;
    recBtn.disabled = on;
    usePaste.disabled = pasted.disabled = link.disabled = submit.disabled = on || !!recorder;
    syncTab();
    onBusyChange?.(on);
  }

  const recovery = $("#tx-recovery");
  function keepTake(take) {
    failedTake = take;
    recovery.hidden = !take;
  }
  $("#tx-retry").onclick = () => {
    if (failedTake) void transcribe(failedTake.blob, failedTake.name, failedTake.kind, {retry:true});
  };
  $("#tx-discard").onclick = () => {
    keepTake(null);
    showError("");
    announce("Recording discarded");
    recBtn.focus();
  };

  function cancelJob() {
    if (!job) return;
    job.abort();
    job = null;
    engine.cancel();
    for (const helper of helpers) helper.clear();
    setBusy(false);
    setProgress(null);
    sourceStatus();
  }
  cancelBtn.addEventListener("click", () => {
    if (job) cancelJob();
    else stopRecording();
    if (simple) recBtn.focus();
    announce("Cancelled");
  });

  function sourceStatus() {
    onStatusHtml?.(!form.hidden ? "<b>YouTube</b> · Online" :
      engine.ready ? "<b>Moonshine</b> · Ready" : "<b>Moonshine</b> · Local");
  }

  // Never present the previous video's actions under a new link.
  function syncResult() {
    resultWrap.hidden = !hasTranscript || (youtube && youtubeId(link.value) !== resultId);
  }
  let importId, resultId;
  function syncTab() {
    tabAudio?.update(importId, busy || !!recorder);
  }
  if (youtube) mountTabAudio?.({
    form, importer, browserLink, videoUrl, announce, ready: transcribe,
    canStart: () => !busy && !recorder,
    lock(on) {
      setBusy(on);
      if (on) {
        resultWrap.hidden = true;
        showError("");
        issue.hidden = true;
        onStatusHtml?.("<b>Tab audio</b> · Local");
      } else {
        syncResult();
        sourceStatus();
      }
    },
  }).then(control => {
    tabAudio = control;
    syncTab();
  }).catch(() => {}); // Captions and paste still work without tab sharing.
  function syncLink() {
    issue.hidden = true;
    const id = youtubeId(link.value);
    if (importId !== id) {
      if (importId) {
        pasted.value = "";
        importer.open = false;
      }
      importId = id;
      syncTab();
      const slot = $("#yt-open");
      slot.replaceChildren();
      if (id) {
        const open = browserLink();
        open.href = videoUrl(id);
        open.textContent = "Open video on YouTube";
        slot.append(open);
      }
    }
    showError("");
    syncResult();
  }
  link.oninput = syncLink;

  function displayCaptions(id, data) {
    importer.open = false;
    issue.hidden = true;
    showError("");
    for (const cue of data.cues) if (cue.ms != null) cue.time = fmtPad(cue.ms / 1000);
    const view = captionView(id, data, browserLink);
    clearAudio();
    video = videoUrl(id);
    editing(false);
    edit.hidden = true;
    for (const button of [copyBtn, txtBtn, ...nextTools.children]) button.disabled = false;
    resultId = id;
    lastFilename = id;
    hasTranscript = true;
    lastTranscript = data.cues.map(c => c.time ? `[${c.time}] ${c.text}` : c.text).join("\n");
    outputEl.textContent = lastTranscript;
    outputEl.hidden = true;
    $(".yt-view")?.remove();
    outputEl.before(view);
    metaEl.textContent = "Full transcript";
    review.open = false;
    review.querySelector("textarea").value = "";
    review.hidden = false;
    review.refresh();
    resultWrap.hidden = false;
    syncHostButton();
    announce("Transcript ready");
    onResult?.({ tool: container.dataset.panel });
  }

  // Only an intentional paste starts lookup. Chat input, deep links and
  // typed edits remain previews until the user explicitly submits them.
  link.addEventListener("paste", event => {
    const id = youtubeId(event.clipboardData?.getData("text/plain"));
    if (!id || busy || recorder) return;
    event.preventDefault();
    event.stopPropagation();
    link.value = videoUrl(id);
    link.blur();
    form.requestSubmit();
  });

  // A complete timestamped paste is already ready to review.
  form.addEventListener("paste", event => {
    const text = event.clipboardData?.getData("text/plain");
    if (!busy && !pasted.value && importId && text && /^\s*\[?\d{1,3}:\d{2}/m.test(text)) {
      event.preventDefault();
      importer.open = true;
      pasted.value = text;
      $("#yt-use").click();
    }
  });
  $("#yt-use").onclick = () => {
    if (busy || recorder) return;
    const id = youtubeId(link.value);
    if (!id) {
      showError("Enter the video link first.");
      link.focus();
      return;
    }
    const finish = begin("youtube", "paste");
    const cues = pastedCaptions(pasted.value);
    if (!cues.length) {
      finish("empty");
      issue.textContent = "Paste transcript text up to 500,000 characters.";
      issue.hidden = false;
      pasted.focus();
      return;
    }
    resetActions();
    displayCaptions(id, { title: "YouTube transcript", pasted: true, cues });
    finish("ready");
    $(".yt-view input").focus({ preventScroll: true });
    resultWrap.scrollIntoView({ block: "nearest" });
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || recorder) return;
    const id = youtubeId(link.value);
    if (!id) {
      showError("Paste an HTTPS link to a YouTube video, Short or live recording.");
      link.focus();
      return;
    }
    link.value = videoUrl(id);
    syncLink();
    const current = job = new AbortController();
    setBusy(true);
    resetActions();
    resultWrap.hidden = true;
    showError("");
    setProgress(0, "Looking for captions…");
    progPct.hidden = true;
    const finish = begin("youtube", "captions");
    let reason = "failed", info = {stage:"read"};
    const timeout = setTimeout(() => current.abort(), 18000);
    let failure = "Couldn’t load captions. Try again or paste the transcript below.";
    try {
      const response = await fetch(assetBase + "/api/youtube/" + id, {
        signal: current.signal, credentials: "omit", referrerPolicy: "no-referrer",
      });
      const data = await response.json().catch(() => null);
      info.status = response.status;
      if (!response.ok || !data?.cues?.length) {
        info.error = ["no_captions","lookup_blocked","busy","video_unavailable"].includes(data?.error) ? data.error : data ? "other" : "bad_json";
        if (data?.cues && !data.cues.length) reason = "empty";
        if (data?.error === "no_captions") reason = "empty";
        if (data?.error === "lookup_blocked") reason = "blocked";
        if (data?.error === "busy") failure = "Too many requests. Try again in a minute.";
        if (data?.error === "lookup_blocked") failure = "YouTube blocked the lookup. Try an option below.";
        if (data?.error === "no_captions") failure = "No public captions found. Try an option below.";
        if (data?.error === "video_unavailable") failure = "YouTube couldn’t open this video. Check the link.";
        throw Error();
      }
      if (job !== current) return;
      if (current.signal.aborted) throw Error();
      displayCaptions(id, data);
      finish("ready", {cues:data.cues.length});
    } catch {
      finish(job !== current ? "cancelled" : current.signal.aborted ? "timeout" : reason, info);
      if (job === current) {
        issue.textContent = failure;
        issue.hidden = false;
        importer.open = true;
      }
    } finally {
      finish("cancelled");
      clearTimeout(timeout);
      if (job === current) {
        job = null;
        setProgress(null);
        setBusy(false);
      }
    }
  };

  async function transcribe(source, filename, kind, extra) {
    if (busy || recorder || !canTranscribeHere()) return;
    showError("");
    hasTranscript = false;
    lastTranscript = "";
    clearAudio();
    video = null;
    resultId = importId;
    editing(false);
    $(".yt-view")?.remove();
    outputEl.hidden = false;
    keepTake(null);
    const finish = begin(youtube ? "youtube" : "transcribe",kind || (source ? "file" : "sample"),{warm:engine.ready,...extra});
    const stats = {stage:"read",model:"moonshine",backend:"wasm",chunks:0,empty:0,mb:0};
    let processed = 0, compute = 0, mark = performance.now();
    const take = kind ? { blob: source, name: filename, kind } : null;
    const current = job = new AbortController(), mine = helpers = [];
    setBusy(true);
    showError("");
    resetActions();
    resultWrap.hidden = true;
    review.open = false;
    review.querySelector("textarea").value = "";
    review.refresh();
    let failure = source ? "Could not read the file. Try choosing it again." :
      "Could not load the sample. Check your connection or choose a file.";
    const timeout = setTimeout(() => {
      if (job !== current) return;
      finish("timeout",stats);
      cancelJob();
      keepTake(take);
      showError(failure);
    }, 45000);
    try {
      setProgress(3, source ? "Reading audio…" : "Fetching sample…");
      let sampleCache, sampleCopy;
      const sampleUrl = SAMPLES[filename]?.url;
      if (!source) {
        try {
          sampleCache = await caches.open("tooldrawer-sample-v1");
          source = await sampleCache.match(sampleUrl);
        } catch { /* Storage is optional. */ }
        if (job !== current) return;
        if (!source) {
          const res = await fetch(sampleUrl, { signal: current.signal });
          if (!res.ok) throw new Error("Sample unavailable");
          source = res;
          if (sampleCache && res.status === 200) sampleCopy = res.clone();
        }
      }
      if (source instanceof Response) source = await source.blob();
      if (job !== current) return;
      const buffer = await source.arrayBuffer();
      if (job !== current) return;
      stats.read_ms = Math.round(performance.now() - mark);
      mark = performance.now();
      failure = "Could not read that file as audio. Try MP3, WAV, M4A or WebM.";
      setProgress(6, "Decoding audio…");
      stats.stage = "decode";
      const pcm = await decodeTo16kMono(buffer);
      stats.decode_ms = Math.round(performance.now() - mark);
      clearTimeout(timeout);
      if (job !== current) return;
      if (sampleCopy) sampleCache.put(sampleUrl, sampleCopy).catch(() => {});
      failure = null;
      const durationSec = pcm.length / TARGET_SR;
      waveform(pcm);
      stats.audio_s = Math.round(durationSec);
      stats.stage = "load";
      const cuts = speechCuts(pcm, TARGET_SR);
      const totalChunks = cuts.length - 1;
      const segments = [];
      let heardAudio = false;
      // Chunks are independent. Helper workers can take later ones while the
      // draft still fills in order, so the transcript matches a single worker.
      const queue = Array.from({ length: totalChunks }, (_, i) => i), texts = [];
      let shown = 0, wake;
      // Show the earliest chunk still in progress.
      const processing = () => {
        setProgress(45 + 55 * shown / totalChunks, totalChunks > 1
          ? `Transcribing · ${shown + 1} of ${totalChunks}`
          : "Transcribing…", "Transcribing");
        onStatusHtml?.(`<b>Moonshine</b> · ${shown + 1}/${totalChunks}`);
      };
      const flush = () => {
        for (; texts[shown] !== undefined; shown++) {
          const text = texts[shown];
          if (text) segments.push(totalChunks > 1 ? `[${fmtPad(cuts[shown] / TARGET_SR)}] ${text}` : text);
        }
        if (shown < totalChunks) {
          if (segments.length) {
            draft.hidden = false;
            draft.textContent = segments.join("\n\n");
          }
          if (engine.ready) processing();
        }
      };
      // Helpers start once the weights are cached and only load from cache.
      // A single short chunk finishes before a helper could load.
      let assist = () => {
        assist = () => {};
        for (let n = helperCount(queue.length - 1); n--;) {
          const helper = createEngine("transcribe");
          mine.push(helper);
          helper.warm(true).then(() => helper.ready && job === current && work(helper)).catch(() => {});
        }
      };
      const work = async eng => {
        const main = eng === engine;
        while (queue.length && job === current) {
          const i = queue.shift();
          if (main && engine.ready) assist();
          // A single chunk can transfer its buffer directly. Longer clips still
          // need independent slices so the worker doesn't detach later samples.
          let slice = totalChunks === 1 ? pcm : pcm.slice(cuts[i], cuts[i + 1]);
          if (kind === "tab") slice = tabAudio.trim(slice, TARGET_SR);
          if (!slice) {
            texts[i] = null;
            flush();
            continue;
          }
          heardAudio = true;
          const seconds = slice.length / TARGET_SR;
          let began = performance.now(), res;
          stats.stage = engine.ready ? "infer" : "load";
          try {
            res = await eng.run(slice, main ? event => {
              if(event.mb) stats.mb = Math.max(stats.mb,Math.round(event.mb));
              if(event.phase === "ready") {
                stats.stage = "infer";
                for (const k of ["load_ms","import_ms","init_ms","download_ms","verify_ms","transfer_kb","mirror_fallback","threads"])
                  if (event[k] != null) stats[k] = typeof event[k] === "number" ? Math.round(event[k]) : event[k];
                began = performance.now();
              }
              if (job !== current) return;
              if (event.phase === "ready") {
                onCacheChanged?.();
                processing();
                assist();
              } else {
                const mb = Math.round(event.mb || 0);
                setProgress(8 + Math.min(35, mb), mb ? `Loading speech model · ${mb} MB` : "Preparing transcription…", "Loading speech model");
                onStatusHtml?.("<b>Moonshine</b> · Loading");
              }
            } : undefined);
          } catch (error) {
            if (main) throw error;
            // A failed helper returns its chunk to the main engine.
            return queue.unshift(i);
          } finally {
            if (!main) wake?.();
          }
          if (job !== current) return;
          stats.execution = engine.execution;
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
      if (engine.ready) processing();
      for (;;) {
        await work(engine);
        if (job !== current || shown >= totalChunks) break;
        // A helper still holds a chunk. Wait for its text or its hand-back.
        if (!queue.length) await new Promise(resolve => { wake = resolve; });
      }
      if (job !== current) return;
      if (kind === "tab" && !heardAudio) {
        setProgress(null);
        finish("empty",stats);
        showError("No sound captured. Share tab audio and play the video.");
        return;
      }
      if (source instanceof Blob) {
        audio.src = URL.createObjectURL(source);
        // MediaRecorder files can lack a finite duration in their metadata.
        seek.max = durationSec;
        updateTime();
        listen.hidden = false;
      }
      hasTranscript = true;
      lastFilename = filename;
      lastTranscript = segments.join("\n\n");
      const label = simple && kind === "mic" ? "Recording" : SAMPLES[filename]?.meta || filename;
      const words = updateMeta(label);
      if (!words) metaEl.textContent = label;
      if (simple) $(".tx-deck-acts").hidden = !words;
      edit.hidden = simple || !words;
      outputEl.textContent = lastTranscript || "No speech detected. Try another recording.";
      review.hidden = !words;
      review.refresh();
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
      setProgress(null);
      keepTake(take);
      finish("failed",stats,err);
      if (!failure) recordBlock("transcribe", "model-run");
      showError(failure || modelError(err));
      if (!failure && !isStandalone()) errEl.append(" Open ", browserLink(), " to try in a browser.");
    } finally {
      finish("cancelled",stats);
      clearTimeout(timeout);
      for (const helper of mine) helper.clear();
      if (job === current) {
        job = null;
        setBusy(false);
        onStatusHtml?.("<b>Moonshine</b> · Local");
      }
    }
  }

  function handleFile(file) {
    if (!file) return;
    if (busy || recorder) {
      showError("Finish the current recording or transcription first.");
      return;
    }
    if (!looksLikeMedia(file)) {
      showError("Choose an audio file such as MP3, WAV, M4A or WebM.");
      return;
    }
    return transcribe(file, file.name);
  }

  // ---------- Live Mic Recording ----------
  function stopRecording(finish = false) {
    micRevision++;
    clearTimeout(micTimer);
    clearInterval(recTimer);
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
    } catch {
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
      stopRecording(true);
      return;
    }
    if (!canTranscribeHere()) return;
    showError("");
    audio.pause();
    metric("action_taken", "mic_request");
    const policy = document.permissionsPolicy || document.featurePolicy;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" ||
        policy?.allowsFeature?.("microphone") === false) {
      metric("action_taken", "mic_unavailable");
      showError("Microphone recording is unavailable in this host. Choose a file instead.");
      return;
    }
    const request = ++micRevision;
    micTimer = setTimeout(() => {
      if (request !== micRevision) return;
      stopRecording();
      metric("action_taken", "mic_timeout");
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
      const recording = recorder = new MediaRecorder(stream);
      recording.ondataavailable = e => {
        if (e.data?.size) recChunks.push(e.data);
      };
      const interrupt = () => {
        if (recorder !== recording) return;
        stopRecording();
        metric("issue","recording_interrupted",{tool:"transcribe"});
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
        if (!recChunks.length) return showError("No audio captured. Try recording a longer clip.");
        const type = recChunks[0].type || recording.mimeType || "audio/webm";
        const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        void transcribe(new Blob(recChunks, { type }), `voice-note.${ext}`, "mic");
      };
      recorder.start();
      monitor(stream);
      metric("action_taken", "mic_started");
      keepTake(null);
      appEl.classList.add("recording");
      announce("Recording started");
      recBtn.setAttribute("aria-label", "Stop recording");
      sampleBtn.hidden = true;
      // Stop should land where Record was, even if the user taps twice.
      if (simple) recBtn.before(cancelBtn);
      else recBtn.after(cancelBtn);
      recStart = performance.now();
      recTimeEl.textContent = "0:00";
      recTimer = setInterval(() => {
        recTimeEl.textContent = fmt((performance.now() - recStart) / 1000);
      }, 250);
    } catch (err) {
      if (request !== micRevision) return;
      stopRecording();
      metric("action_taken", err?.name === "NotAllowedError" ? "mic_denied" : "mic_unavailable");
      showError(err?.name === "NotAllowedError"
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

  function pickerHelp() {
    showError("No file picker? Open ");
    errEl.append(browserLink(), " in your browser.");
  }
  function chooseAudio() {
    if (!canTranscribeHere()) return;
    clearTimeout(pickerTimer);
    showError("");
    try {
      fileInput.click();
      if (!isStandalone()) pickerTimer = setTimeout(() => {
        if (!busy && !recorder && !container.hidden && errEl.hidden) pickerHelp();
      }, 1000);
    } catch {
      pickerHelp();
    }
  }
  fileInput.oncancel = () => {
    clearTimeout(pickerTimer);
    if (errEl.querySelector("a")) showError("");
  };
  pickBtn.addEventListener("click", chooseAudio);

  fileInput.onchange = () => {
    clearTimeout(pickerTimer);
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
    if (file) handleFile(file);
  });

  const sampleName = () => typeof __SITE_BUILD__ !== "undefined" && location.hash === "#example" ? "podcast-sample.mp3" : "jfk-sample.wav";
  const syncSample = () => { sampleBtn.textContent = SAMPLES[sampleName()].label; };
  syncSample();
  sampleBtn.addEventListener("click", () => {
    if (busy || recorder) return;
    tick(true);
    void transcribe(null, sampleName());
  });

  copyBtn.addEventListener("click", async () => {
    if (!lastTranscript || resultWrap.hidden) return;
    const revision = resultRevision;
    showError("");
    copyBtn.classList.remove("done");
    try {
      const text = lastTranscript;
      await copyResult(text);
      if (text === lastTranscript && revision === resultRevision) flashDone(copyBtn);
    } catch {
      if (revision !== resultRevision) return;
      if (video) outputEl.hidden = false;
      window.getSelection()?.selectAllChildren(outputEl);
      showError("Clipboard blocked. Use your device’s Copy command on the transcript.");
    }
  });

  txtBtn.addEventListener("click", async () => {
    if (!lastTranscript || resultWrap.hidden) return;
    try {
      const text = lastTranscript;
      const blob = new Blob([text + "\n"], { type: "text/plain;charset=utf-8" });
      const revision = resultRevision;
      if (await save(blob, `${safeBase(lastFilename)}-transcript.txt`) && resultRevision === revision && text === lastTranscript) flashDone(txtBtn);
    } catch {
      showError("Download blocked here. Use Copy instead.");
    }
  });

  if (typeof __SITE_BUILD__ === "undefined") sendBtn.addEventListener("click", async () => {
    if (!lastTranscript || resultWrap.hidden || sendBtn.disabled || !isConnected?.()) return;
    const revision = resultRevision;
    showError("");
    sendBtn.classList.remove("done");
    sending = sendBtn.disabled = true;
    const sent = lastTranscript;
    let ok;
    try {
      ok = await onSendToHost?.({
        tool: youtube ? "youtube_transcript" : "transcribe_audio",
        summary: `${video ? "YouTube captions from " + video : "Local transcript from ToolDrawer"}:\n\n${lastTranscript}`,
        structured: { source: "tooldrawer", tool: youtube ? "youtube_transcript" : "transcribe_audio", transcript: lastTranscript, ...(video && { video }) },
      });
    } catch { /* Host may reject context updates. */ }
    if (revision !== resultRevision) return;
    sending = false;
    sendBtn.disabled = copyBtn.disabled;
    if (sent !== lastTranscript) return;
    if (ok) flashDone(sendBtn);
    else showError("Could not send to chat. Use Copy and paste the transcript into chat.");
  });

  // Only one input surface per tool. Keep drafts when switching tools,
  // without leaving a second set of transcript control IDs in the document.
  if (youtube) {
    dropEl.remove();
    form.hidden = false;
  } else form.remove();

  return {
    id: container.dataset.panel,
    get modelReady() { return engine.ready; },
    onHashChange: syncSample,
    onActivate() {
      syncSample();
      container.parentElement.querySelector("main[hidden] > .tx")?.remove();
      if (!root.parentNode) container.prepend(root);
      if (!youtube) void engine.warm();
      sourceStatus();
      syncHostButton();
    },
    onDeactivate() {
      audio.pause();
      tabAudio?.cancel?.();
      clearTimeout(pickerTimer);
      fileInput = resetPicker(fileInput);
      if (errEl.querySelector("a")) showError("");
      // Keep a pending send locked until the host replies or a new recording starts.
      cancelJob();
      engine.deactivate();
      stopRecording();
      announce("");
    },
    onHostConnected: syncHostButton,
    applyInput({ text } = {}) {
      if (youtube && text && youtubeId(text)) {
        if (busy || recorder) return false;
        audio.pause();
        link.value = text;
        syncLink();
      }
      syncHostButton();
    },
    dispose() { tabAudio?.cancel?.(); cancelJob(); clearAudio(); keepTake(null); engine.clear(); },
    get isRecording() { return !!recorder || (busy && !job); },
    clearCache() {
      cancelJob();
      engine.clear();
      sourceStatus();
    },
    handoffFailed() {
      if (!busy && !recorder) showError("Could not open the dropped audio. Choose the file again here.");
    },
    transcribeFile(file) {
      return handleFile(file);
    },
  };
}
