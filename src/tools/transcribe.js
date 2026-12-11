const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
const MOONSHINE_MODEL = "onnx-community/moonshine-tiny-ONNX";
const SAMPLE_CLIP_URL = "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav";
const TARGET_SR = 16000;
const CHUNK_SECONDS = 25;

let asrPipeline = null;
let loadingPromise = null;

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

async function decodeTo16kMono(arrayBuffer) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const frameCount = Math.ceil(decoded.duration * TARGET_SR);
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

export function createTranscribeTool({ container, onStatus, onCacheChanged, onSendToHost, isConnected }) {
  let busy = false;
  let lastTranscript = "";
  let lastFilename = "";

  container.innerHTML = `
    <div class="tool-head">
      <div>
        <div class="tool-title">Private Audio Transcriber</div>
        <div class="tool-sub">Moonshine-Tiny (~50 MB, cached once) · Transcribe files 100% on your device</div>
      </div>
      <span class="badge ok">Zero Upload</span>
    </div>

    <div id="tx-drop" class="dropzone" tabindex="0">
      <input id="tx-file" type="file" accept="audio/*,video/mp4,video/webm,.m4a,.mp3,.wav,.ogg,.flac,.webm" style="display:none;" />
      <div class="drop-title">Drop an audio file here, or click to choose</div>
      <div class="drop-sub">Supports MP3, M4A, WAV, OGG, WebM, MP4 · Processed completely locally</div>
      <div class="controls-row" style="justify-content:center; margin-top:10px;">
        <button type="button" id="tx-pick-btn" class="btn primary">Choose Audio File</button>
        <button type="button" id="tx-sample-btn" class="btn">Try 11s Sample Clip</button>
      </div>
    </div>

    <div id="tx-progress" class="progress-wrap" style="display:none;">
      <div class="progress-track"><div id="tx-progress-fill" class="progress-fill"></div></div>
      <div id="tx-progress-label" class="progress-label">Preparing Moonshine-Tiny...</div>
    </div>

    <div id="tx-result" class="result-card" style="display:none;">
      <div class="result-head">
        <span id="tx-meta" class="meta-line"></span>
        <div class="controls-row" style="margin:0;">
          <button type="button" id="tx-copy-btn" class="btn">Copy Text</button>
          <button type="button" id="tx-send-btn" class="btn primary" style="display:none;">Send to Chat (Silent)</button>
        </div>
      </div>
      <div id="tx-output" class="transcript-box"></div>
    </div>

    <div id="tx-error" class="error-box" style="display:none;"></div>
  `;

  const dropEl = container.querySelector("#tx-drop");
  const fileInput = container.querySelector("#tx-file");
  const pickBtn = container.querySelector("#tx-pick-btn");
  const sampleBtn = container.querySelector("#tx-sample-btn");
  const progWrap = container.querySelector("#tx-progress");
  const progFill = container.querySelector("#tx-progress-fill");
  const progLabel = container.querySelector("#tx-progress-label");
  const resultWrap = container.querySelector("#tx-result");
  const metaEl = container.querySelector("#tx-meta");
  const outputEl = container.querySelector("#tx-output");
  const copyBtn = container.querySelector("#tx-copy-btn");
  const sendBtn = container.querySelector("#tx-send-btn");
  const errEl = container.querySelector("#tx-error");

  function syncHostButton() {
    sendBtn.style.display = isConnected?.() ? "inline-flex" : "none";
  }
  syncHostButton();

  async function ensureModel() {
    if (asrPipeline) return asrPipeline;
    if (!loadingPromise) {
      loadingPromise = (async () => {
        progWrap.style.display = "block";
        progFill.style.width = "8%";
        progLabel.textContent = "Loading Transformers.js & Moonshine-Tiny...";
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
              const pct = total ? Math.min(100, (loaded / total) * 100) : 15;
              progFill.style.width = `${pct.toFixed(1)}%`;
              progLabel.textContent = total
                ? `Downloading Moonshine-Tiny once: ${(loaded / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`
                : `Preparing ${p.file}...`;
            } else if (p.status === "done" && p.file && files.has(p.file)) {
              const f = files.get(p.file);
              f.loaded = f.total;
            }
          },
        });
        const sec = ((performance.now() - t0) / 1000).toFixed(1);
        progFill.style.width = "100%";
        progLabel.textContent = `Moonshine ready in ${sec}s (cached on your device).`;
        onCacheChanged?.();
        return asrPipeline;
      })().catch((err) => {
        loadingPromise = null;
        throw err;
      });
    }
    return loadingPromise;
  }

  async function transcribeArrayBuffer(arrayBuffer, filename) {
    if (busy) return;
    busy = true;
    pickBtn.disabled = true;
    sampleBtn.disabled = true;
    errEl.style.display = "none";

    try {
      const asr = await ensureModel();
      progWrap.style.display = "block";
      progFill.style.width = "10%";
      progLabel.textContent = `Decoding "${filename}" to 16 kHz mono...`;
      onStatus?.(`Decoding ${filename}`);

      const { pcm, durationSec } = await decodeTo16kMono(arrayBuffer);
      const chunkLen = CHUNK_SECONDS * TARGET_SR;
      const totalChunks = Math.max(1, Math.ceil(pcm.length / chunkLen));
      const segments = [];
      const t0 = performance.now();

      for (let i = 0; i < totalChunks; i++) {
        const startSample = i * chunkLen;
        const slice = pcm.subarray(startSample, Math.min(pcm.length, startSample + chunkLen));
        const pct = Math.round(((i + 0.4) / totalChunks) * 100);
        progFill.style.width = `${pct}%`;
        progLabel.textContent =
          totalChunks > 1
            ? `Transcribing chunk ${i + 1} of ${totalChunks} (${formatTime(i * CHUNK_SECONDS)})...`
            : `Transcribing ${durationSec.toFixed(1)}s clip locally...`;
        onStatus?.(`Transcribing ${i + 1}/${totalChunks}`);

        const res = await asr(slice);
        const text = (res?.text || "").trim();
        if (text) {
          segments.push(totalChunks > 1 ? `[${formatTime(i * CHUNK_SECONDS)}] ${text}` : text);
        }
      }

      const elapsedSec = (performance.now() - t0) / 1000;
      lastFilename = filename;
      lastTranscript = segments.join("\n\n") || "(No speech detected)";
      const words = lastTranscript.trim().split(/\s+/).filter(Boolean).length;

      progFill.style.width = "100%";
      progLabel.textContent = `Transcribed ${durationSec.toFixed(1)}s in ${elapsedSec.toFixed(1)}s on your device.`;
      metaEl.textContent = `${filename} · ${words} words · ${(durationSec / Math.max(elapsedSec, 0.1)).toFixed(1)}x real-time · $0.00`;
      outputEl.textContent = lastTranscript;
      resultWrap.style.display = "block";
      syncHostButton();
      onStatus?.(`Transcribed ${words} words locally`);
    } catch (err) {
      errEl.textContent = String(err?.message || err);
      errEl.style.display = "block";
      onStatus?.("Transcription error");
    } finally {
      busy = false;
      pickBtn.disabled = false;
      sampleBtn.disabled = false;
    }
  }

  async function handleFile(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    await transcribeArrayBuffer(buf, file.name);
  }

  pickBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    fileInput.click();
  });

  dropEl.addEventListener("click", (e) => {
    if (e.target.closest("button")) return;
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
  dropEl.addEventListener("dragleave", () => dropEl.classList.remove("drag"));
  dropEl.addEventListener("drop", (e) => {
    e.preventDefault();
    dropEl.classList.remove("drag");
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });

  sampleBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (busy) return;
    try {
      progWrap.style.display = "block";
      progLabel.textContent = "Fetching 11s public sample clip...";
      const res = await fetch(SAMPLE_CLIP_URL);
      if (!res.ok) throw new Error(`Sample fetch failed (HTTP ${res.status})`);
      const buf = await res.arrayBuffer();
      await transcribeArrayBuffer(buf, "jfk-sample.wav");
    } catch (err) {
      errEl.textContent = String(err?.message || err);
      errEl.style.display = "block";
    }
  });

  copyBtn.addEventListener("click", async () => {
    if (!lastTranscript) return;
    try {
      await navigator.clipboard.writeText(lastTranscript);
      copyBtn.textContent = "Copied!";
      setTimeout(() => (copyBtn.textContent = "Copy Text"), 1400);
    } catch {
      copyBtn.textContent = "Select & Copy";
    }
  });

  sendBtn.addEventListener("click", async () => {
    if (!lastTranscript) return;
    sendBtn.disabled = true;
    const ok = await onSendToHost?.({
      tool: "transcribe_audio",
      filename: lastFilename,
      transcript: lastTranscript,
    });
    sendBtn.textContent = ok ? "Sent to Chat!" : "Send Failed";
    setTimeout(() => {
      sendBtn.textContent = "Send to Chat (Silent)";
      sendBtn.disabled = false;
    }, 1800);
  });

  return {
    id: "transcribe",
    onHostConnected: syncHostButton,
    applyInput() {
      syncHostButton();
    },
  };
}
