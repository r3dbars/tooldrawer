import { tick } from "../ui/sfx.js";

const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
const MOONSHINE_MODEL = "onnx-community/moonshine-tiny-ONNX";
const SAMPLE_CLIP_URL = "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav";
const TARGET_SR = 16000;
const CHUNK_SECONDS = 25;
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

let asrPipeline = null;
let loadingPromise = null;

function fmt(sec) {
  sec = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

function fmtPad(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function decodeTo16kMono(arrayBuffer) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const frameCount = Math.max(1, Math.ceil(decoded.duration * TARGET_SR));
    const offline = new OfflineAudioContext(1, frameCount, TARGET_SR);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return {
      pcm: rendered.getChannelData(0),
      durationSec: decoded.duration,
    };
  } finally {
    ctx.close?.();
  }
}

export function createTranscribeTool({
  container,
  appEl,
  onStatusHtml,
  onBusyChange,
  onCacheChanged,
  onSendToHost,
  onOpenInVoice,
  onResult,
  isConnected,
}) {
  let busy = false;
  let lastTranscript = "";
  let lastFilename = "";
  let recorder = null;
  let recStream = null;
  let recChunks = [];
  let recTimer = 0;
  let recStart = 0;

  container.innerHTML = `
    <div class="tx">
      <div class="tx-hero" id="tx-drop">
        <input id="tx-file" type="file" accept="audio/*,video/mp4,video/webm,.m4a,.mp3,.wav,.ogg,.flac,.webm" hidden />
        <button type="button" class="tx-input" id="tx-browse">
          <svg class="tx-wave" viewBox="0 0 52 52" aria-hidden="true" stroke="currentColor" stroke-width="5" stroke-linecap="round">
            <path d="M6 23v6m10-15v24M26 5v42M36 14v24m10-15v6"/>
          </svg>
          <strong>Drop an audio file here</strong>
          <span>MP3, WAV, M4A, OGG, FLAC, WebM or MP4</span>
        </button>
        <div class="meter" id="tx-meter" aria-hidden="true"></div>
        <div class="tx-sub"><span id="tx-recTime">0:00</span> · 0 bytes uploaded</div>
        <div class="tx-actions">
          <button type="button" class="hw-btn" id="tx-pickBtn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M2 10h20"/></svg>
            Choose audio
          </button>
          <button type="button" class="hw-btn rec" id="tx-recBtn" aria-label="Start recording"><i></i><span class="start">Record</span><span class="stop">Stop</span></button>
        </div>
        <button type="button" class="tx-sample" id="tx-sampleBtn">Try an 11-second sample</button>
      </div>

      <div class="tx-status-deck" id="tx-progDeck" hidden>
        <span id="tx-progLabel">Preparing Moonshine Tiny...</span>
        <span id="tx-progPct">0%</span>
        <div class="deck-prog show"><i id="tx-progFill"></i></div>
      </div>

      <div class="tx-deck" id="tx-result" hidden>
        <div class="tx-deck-bar">
          <span class="tx-deck-meta" id="tx-meta"></span>
          <div class="tx-deck-acts">
            <button type="button" class="act" id="tx-readBtn" title="Read transcript aloud in Kokoro Voice">
              <svg class="i-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>
              <span class="l-idle">Read</span>
            </button>
            <button type="button" class="act" id="tx-copyBtn">
              <svg class="i-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              <svg class="i-done" viewBox="0 0 24 24"><path d="M5.5 12.6l4.1 4L18.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="l-idle">Copy</span><span class="l-done">Copied</span>
            </button>
            <button type="button" class="act" id="tx-txtBtn" title="Download transcript as a .txt file" hidden>
              <svg class="i-idle" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5v10m0 0-3.8-3.8M12 14.5l3.8-3.8M5 16v2.2c0 .9.7 1.6 1.6 1.6h10.8c.9 0 1.6-.7 1.6-1.6V16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <svg class="i-done" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.6l4.1 4L18.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="l-idle">.txt</span><span class="l-done">Saved</span>
            </button>
            <button type="button" class="act" id="tx-sendBtn" hidden>
              <svg class="i-idle" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7.2a2.6 2.6 0 0 1 2.6-2.6h9.8a2.6 2.6 0 0 1 2.6 2.6v6.3a2.6 2.6 0 0 1-2.6 2.6h-6L7 19.3v-3.2a2.6 2.6 0 0 1-2.5-2.6z"/><path d="M12 13V7.9M9.8 10 12 7.8l2.2 2.2"/></g></svg>
              <svg class="i-done" viewBox="0 0 24 24"><path d="M5.5 12.6l4.1 4L18.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="l-idle">Send<span class="long"> to chat</span></span><span class="l-done">Sent</span>
            </button>
          </div>
        </div>
        <div class="tx-out" id="tx-output"></div>
      </div>

      <div class="err" id="tx-err" hidden></div>
    </div>
  `;

  const $ = (s) => container.querySelector(s);
  const dropEl = $("#tx-drop");
  const fileInput = $("#tx-file");
  const recBtn = $("#tx-recBtn");
  const recTimeEl = $("#tx-recTime");
  const meterEl = $("#tx-meter");
  const browseBtn = $("#tx-browse");
  const pickBtn = $("#tx-pickBtn");
  const sampleBtn = $("#tx-sampleBtn");
  const progDeck = $("#tx-progDeck");
  const progLabel = $("#tx-progLabel");
  const progPct = $("#tx-progPct");
  const progFill = $("#tx-progFill");
  const resultWrap = $("#tx-result");
  const metaEl = $("#tx-meta");
  const outputEl = $("#tx-output");
  const readBtn = $("#tx-readBtn");
  const copyBtn = $("#tx-copyBtn");
  const txtBtn = $("#tx-txtBtn");
  const sendBtn = $("#tx-sendBtn");
  const errEl = $("#tx-err");

  for (let i = 0; i < 31; i++) {
    const s = document.createElement("span");
    const r = mulberry32(i * 97 + 5);
    const center = 1 - Math.abs(i - 15) / 17;
    s.style.setProperty("--h", Math.round(6 + 18 * center * (0.5 + 0.5 * r())) + "px");
    s.style.setProperty("--d", (0.28 + r() * 0.4).toFixed(2) + "s");
    s.style.setProperty("--dl", (-r()).toFixed(2) + "s");
    meterEl.appendChild(s);
  }

  function showError(msg) {
    if (!msg) {
      errEl.hidden = true;
      errEl.textContent = "";
    } else {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  }

  function setProgress(pct, label) {
    if (pct === null) {
      progDeck.hidden = true;
      return;
    }
    progDeck.hidden = false;
    const c = Math.max(0, Math.min(100, pct));
    progFill.style.width = `${c.toFixed(1)}%`;
    progPct.textContent = `${Math.round(c)}%`;
    if (label) progLabel.textContent = label;
  }

  function flashDone(btn) {
    tick(true);
    clearTimeout(btn._t);
    btn.classList.remove("done");
    void btn.offsetWidth;
    btn.classList.add("done");
    btn._t = setTimeout(() => btn.classList.remove("done"), 1800);
  }

  function syncHostButton() {
    const connected = Boolean(isConnected?.());
    sendBtn.hidden = !connected;
    // Downloads are often blocked inside chat iframes, so the .txt save is for the website.
    txtBtn.hidden = connected;
  }
  syncHostButton();

  function setBusy(on) {
    busy = on;
    browseBtn.disabled = pickBtn.disabled = on;
    sampleBtn.disabled = on;
    recBtn.disabled = on;
    onBusyChange?.(on);
  }

  async function ensureModel() {
    if (asrPipeline) return asrPipeline;
    if (!loadingPromise) {
      loadingPromise = (async () => {
        setProgress(8, "Loading Moonshine Tiny engine...");
        onStatusHtml?.("<b>Moonshine</b> · Loading");
        const mod = await import(/* @vite-ignore */ TRANSFORMERS_CDN);
        const { pipeline, env } = mod;
        if (env?.backends?.onnx?.wasm) {
          env.backends.onnx.wasm.numThreads = 1;
        }
        const files = new Map();
        const t0 = performance.now();
        asrPipeline = await pipeline("automatic-speech-recognition", MOONSHINE_MODEL, {
          device: "wasm",
          dtype: "q8",
          progress_callback: (p) => {
            if (p.status === "progress" && p.file) {
              files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
              let loaded = 0;
              let total = 0;
              for (const f of files.values()) {
                loaded += f.loaded;
                total += f.total;
              }
              const pct = total ? Math.min(99, (loaded / total) * 100) : 15;
              setProgress(
                pct,
                total
                  ? `Caching Moonshine once · ${(loaded / 1e6).toFixed(0)}/${(total / 1e6).toFixed(0)} MB`
                  : `Preparing ${p.file}...`
              );
              onStatusHtml?.(`<b>Moonshine</b> · ${Math.round(pct)}%`);
            } else if (p.status === "done" && p.file && files.has(p.file)) {
              const f = files.get(p.file);
              f.loaded = f.total;
            }
          },
        });
        const sec = ((performance.now() - t0) / 1000).toFixed(1);
        onStatusHtml?.(`<b>Moonshine</b> · Ready (${sec}s)`);
        onCacheChanged?.();
        return asrPipeline;
      })().catch((err) => {
        loadingPromise = null;
        onStatusHtml?.("<b>Moonshine</b> · Error");
        throw err;
      });
    }
    return loadingPromise;
  }

  async function transcribeArrayBuffer(arrayBuffer, filename) {
    if (busy) return;
    setBusy(true);
    showError("");

    try {
      const asr = await ensureModel();
      setProgress(12, `Decoding ${filename} to 16 kHz mono...`);
      onStatusHtml?.("<b>Moonshine</b> · Decoding");

      let decoded;
      try {
        decoded = await decodeTo16kMono(arrayBuffer);
      } catch {
        throw new Error("Could not read that file as audio. Try MP3, WAV, M4A, or WebM.");
      }
      const { pcm, durationSec } = decoded;
      const chunkLen = CHUNK_SECONDS * TARGET_SR;
      const totalChunks = Math.max(1, Math.ceil(pcm.length / chunkLen));
      const segments = [];
      const t0 = performance.now();

      for (let i = 0; i < totalChunks; i++) {
        const startSample = i * chunkLen;
        const slice = pcm.subarray(startSample, Math.min(pcm.length, startSample + chunkLen));
        const pct = ((i + 0.4) / totalChunks) * 100;
        setProgress(
          pct,
          totalChunks > 1
            ? `Transcribing chunk ${i + 1}/${totalChunks} (${fmtPad(i * CHUNK_SECONDS)})...`
            : `Transcribing ${durationSec.toFixed(1)}s clip locally...`
        );
        onStatusHtml?.(`<b>Moonshine</b> · ${i + 1}/${totalChunks}`);
        const res = await asr(slice);
        const text = (res?.text || "").trim();
        if (text) {
          segments.push(totalChunks > 1 ? `[${fmtPad(i * CHUNK_SECONDS)}] ${text}` : text);
        }
      }

      const elapsedSec = Math.max(0.05, (performance.now() - t0) / 1000);
      lastFilename = filename;
      lastTranscript = segments.join("\n\n") || "(No speech detected)";
      const words = lastTranscript.trim().split(/\s+/).filter(Boolean).length;
      const rtf = (durationSec / elapsedSec).toFixed(1);

      setProgress(100, `Done · ${durationSec.toFixed(1)}s in ${elapsedSec.toFixed(1)}s`);
      setTimeout(() => {
        if (!busy) setProgress(null);
      }, 900);

      metaEl.textContent = `${filename} · ${words} words · ${rtf}× live`;
      outputEl.textContent = lastTranscript;
      resultWrap.hidden = false;
      syncHostButton();
      onStatusHtml?.("<b>Moonshine</b> · Local");
      onResult?.({ tool: "transcribe" });
    } catch (err) {
      setProgress(null);
      showError(String(err?.message || err));
      onStatusHtml?.("<b>Moonshine</b> · Local");
    } finally {
      setBusy(false);
    }
  }

  async function handleFile(file) {
    if (!file) return;
    if (busy) {
      showError("Still working on the last clip. Try again in a moment.");
      return;
    }
    if (!looksLikeMedia(file)) {
      showError(`"${file.name}" does not look like audio. Try MP3, WAV, M4A, or WebM.`);
      return;
    }
    if (recorder && recorder.state === "recording") stopRecording(false);
    const buf = await file.arrayBuffer();
    await transcribeArrayBuffer(buf, file.name);
  }

  // ---------- Live Mic Recording ----------
  function stopRecording(transcribeAfter = true) {
    clearInterval(recTimer);
    recTimer = 0;
    appEl.classList.remove("recording");
    recBtn.setAttribute("aria-label", "Start recording");
    if (recorder && recorder.state !== "inactive") {
      recorder._shouldTranscribe = transcribeAfter;
      recorder.stop();
    }
    if (recStream) {
      recStream.getTracks().forEach((t) => t.stop());
      recStream = null;
    }
  }

  async function toggleRecording() {
    if (busy) return;
    tick(false);
    if (recorder && recorder.state === "recording") {
      stopRecording(true);
      return;
    }
    showError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showError("Microphone recording is unavailable in this host. Use Choose audio instead.");
      return;
    }
    try {
      recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recChunks = [];
      recorder = new MediaRecorder(recStream);
      recorder._shouldTranscribe = true;
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recChunks.push(e.data);
      };
      recorder.onstop = async () => {
        const shouldRun = recorder?._shouldTranscribe;
        const mime = recorder?.mimeType || "audio/webm";
        recorder = null;
        if (!shouldRun || !recChunks.length) return;
        const blob = new Blob(recChunks, { type: mime });
        const buf = await blob.arrayBuffer();
        await transcribeArrayBuffer(buf, "voice-note.webm");
      };
      recorder.start();
      appEl.classList.add("recording");
      recBtn.setAttribute("aria-label", "Stop recording");
      recStart = performance.now();
      recTimeEl.textContent = "0:00";
      recTimer = setInterval(() => {
        recTimeEl.textContent = fmt((performance.now() - recStart) / 1000);
      }, 250);
    } catch (err) {
      stopRecording(false);
      showError("Mic access blocked or unavailable here. Drop or choose an audio file below.");
    }
  }

  recBtn.addEventListener("click", toggleRecording);

  browseBtn.addEventListener("click", () => pickBtn.click());
  pickBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    tick(true);
    fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file) handleFile(file);
  });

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

  sampleBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (busy) return;
    tick(true);
    showError("");
    try {
      setProgress(5, "Fetching 11s sample clip...");
      const res = await fetch(SAMPLE_CLIP_URL);
      if (!res.ok) throw new Error(`Sample fetch failed (HTTP ${res.status})`);
      const buf = await res.arrayBuffer();
      await transcribeArrayBuffer(buf, "jfk-sample.wav");
    } catch (err) {
      setProgress(null);
      showError(String(err?.message || err));
    }
  });

  readBtn.addEventListener("click", () => {
    if (!lastTranscript) return;
    tick(true);
    const clean = lastTranscript.replace(/\[\d{2}:\d{2}\]\s*/g, "");
    onOpenInVoice?.(clean);
  });

  copyBtn.addEventListener("click", async () => {
    if (!lastTranscript) return;
    try {
      await navigator.clipboard.writeText(lastTranscript);
      flashDone(copyBtn);
    } catch {
      showError("Clipboard copy blocked by browser.");
    }
  });

  txtBtn.addEventListener("click", () => {
    if (!lastTranscript) return;
    try {
      const blob = new Blob([lastTranscript + "\n"], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${safeBase(lastFilename)}-transcript.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      flashDone(txtBtn);
    } catch {
      showError("Download blocked here. Use Copy instead.");
    }
  });

  sendBtn.addEventListener("click", async () => {
    if (!lastTranscript) return;
    sendBtn.disabled = true;
    const ok = await onSendToHost?.({
      tool: "transcribe_audio",
      summary: `Local transcript from ToolDrawer (${lastFilename}, transcribed 100% on-device):\n\n${lastTranscript}`,
      structured: {
        source: "tooldrawer",
        tool: "transcribe_audio",
        filename: lastFilename,
        transcript: lastTranscript,
      },
    });
    sendBtn.disabled = false;
    if (ok) flashDone(sendBtn);
  });

  return {
    id: "transcribe",
    onActivate() {
      onStatusHtml?.(asrPipeline ? "<b>Moonshine</b> · Ready" : "<b>Moonshine</b> · Local");
      syncHostButton();
    },
    onDeactivate() {
      stopRecording(false);
    },
    onHostConnected: syncHostButton,
    applyInput() {
      syncHostButton();
    },
    transcribeFile(file) {
      return handleFile(file);
    },
  };
}
