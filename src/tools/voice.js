const KOKORO_CDN = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js";
const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";

export const KOKORO_VOICES = [
  { id: "af_heart", label: "Heart", region: "US", vibe: "Warm", swatch: "#f59e0b", sample: "Hi, I'm Heart. Warm and natural for everyday reading." },
  { id: "af_bella", label: "Bella", region: "US", vibe: "Clear", swatch: "#38bdf8", sample: "Hi, I'm Bella. Crisp, steady, and easy to scan by ear." },
  { id: "af_nova", label: "Nova", region: "US", vibe: "Bright", swatch: "#34d399", sample: "Hey, I'm Nova. Upbeat and energetic for pitches." },
  { id: "af_sky", label: "Sky", region: "US", vibe: "Airy", swatch: "#a78bfa", sample: "Hi, I'm Sky. Light, relaxed, and conversational." },
  { id: "am_michael", label: "Michael", region: "US", vibe: "Deep", swatch: "#60a5fa", sample: "Hello, I'm Michael. Grounded and clear for long reads." },
  { id: "am_adam", label: "Adam", region: "US", vibe: "Studio", swatch: "#fb7185", sample: "Hey, I'm Adam. Clean studio narration with crisp pacing." },
  { id: "bf_emma", label: "Emma", region: "UK", vibe: "Crisp", swatch: "#2dd4bf", sample: "Hello, I'm Emma. Clean British delivery for essays and notes." },
  { id: "bm_george", label: "George", region: "UK", vibe: "Calm", swatch: "#fbbf24", sample: "Hello, I'm George. Calm, measured, and great for stories." },
];

const PRESETS = [
  {
    label: "Draft check",
    text: "Good writing shows its flaws the second you hear it out loud. If a sentence makes you run out of breath, cut it in half. Everything you are hearing right now was generated on your own device for free.",
  },
  {
    label: "Pitch",
    text: "Most AI tools force you to upload your files and pay twenty dollars a month. Pocket GPU runs open-weight models directly inside Claude, ChatGPT, and your browser on your own hardware. Zero uploads, zero installs, zero cloud cost.",
  },
  {
    label: "Story",
    text: "At six in the morning, the house was quiet except for the coffee maker and a dog waiting by the back door. She opened her laptop, pressed one key, and the whole page came to life.",
  },
];

let ttsInstance = null;
let loadingPromise = null;

function splitSentences(text) {
  return (text.match(/[^.!?\n]+[.!?]*/g) || [])
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

function formatTimecode(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec - Math.floor(sec)) * 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

function concatFloat32(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function computePeaks(pcm, barCount = 72) {
  const peaks = new Float32Array(barCount);
  if (!pcm.length) return peaks;
  const step = Math.max(1, Math.floor(pcm.length / barCount));
  let maxVal = 0.001;
  for (let i = 0; i < barCount; i++) {
    const start = i * step;
    const end = Math.min(pcm.length, start + step);
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const v = pcm[j];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    peaks[i] = rms;
    if (rms > maxVal) maxVal = rms;
  }
  for (let i = 0; i < barCount; i++) {
    peaks[i] = Math.max(0.08, Math.pow(peaks[i] / maxVal, 0.72));
  }
  return peaks;
}

function encodeWav(pcm, sampleRate) {
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeStr(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  let offset = 44;
  for (let i = 0; i < pcm.length; i++, offset += 2) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(offset, clamped * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function createVoiceTool({ container, onStatus, onCacheChanged, playTick }) {
  let selectedVoice = "af_heart";
  let playbackRate = 1.0;
  let currentUrl = null;
  let previewUrl = null;
  let busy = false;
  let peaks = new Float32Array(72);
  let durationSec = 0;
  let timeline = []; // [{ text, start, end }]
  let rafId = null;
  let hoveringRatio = null;
  let dragging = false;
  let lastActiveSentence = -1;

  const audio = new Audio();
  audio.preload = "auto";
  audio.preservesPitch = true;

  const previewAudio = new Audio();
  previewAudio.preload = "auto";

  container.innerHTML = `
    <div class="studio-head">
      <div>
        <div class="tool-title">Kokoro Voice Studio</div>
        <div class="tool-sub">Kokoro-82M (~92 MB, cached once) · Runs privately on your device</div>
      </div>
      <div class="studio-pills">
        <span id="voice-engine-pill" class="badge subtle-badge">Ready on tap</span>
        <span class="badge ok">Zero Upload</span>
      </div>
    </div>

    <div class="editor-shell">
      <div class="editor-bar">
        <div class="preset-row" id="voice-presets"></div>
        <div class="editor-stats" id="voice-stats">0 words · ~0s</div>
      </div>
      <textarea id="voice-text" class="studio-textarea" placeholder="Paste any draft, email, or article to hear it read aloud in a natural studio voice..."></textarea>
    </div>

    <div class="casting-label">
      <span>Voice Casting</span>
      <span class="casting-hint">Click a voice to select · tap speaker to audition</span>
    </div>
    <div class="voice-grid" id="voice-grid"></div>

    <div class="action-bar">
      <button id="voice-speak-btn" class="btn primary lg">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"></polygon></svg>
        <span id="voice-speak-label">Generate & Play</span>
      </button>
      <div class="speed-group" id="voice-speed-group" title="Playback speed">
        <button type="button" class="speed-btn" data-rate="0.85">0.85x</button>
        <button type="button" class="speed-btn active" data-rate="1">1.0x</button>
        <button type="button" class="speed-btn" data-rate="1.15">1.15x</button>
        <button type="button" class="speed-btn" data-rate="1.35">1.35x</button>
        <button type="button" class="speed-btn" data-rate="1.6">1.6x</button>
      </div>
      <button id="voice-clear-btn" class="btn ghost" type="button">Clear</button>
    </div>

    <div id="voice-progress" class="progress-shell" style="display:none;">
      <div class="progress-top">
        <span id="voice-progress-label" class="progress-label">Preparing Kokoro-82M...</span>
        <span id="voice-progress-pct" class="progress-pct">0%</span>
      </div>
      <div class="progress-track"><div id="voice-progress-fill" class="progress-fill"></div></div>
    </div>

    <div id="voice-studio-player" class="player-shell" style="display:none;">
      <div class="player-top">
        <button id="vp-play-btn" class="transport-play" type="button" aria-label="Play or pause">
          <svg id="vp-icon-play" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="7,4 20,12 7,20"></polygon></svg>
          <svg id="vp-icon-pause" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:none;"><rect x="6" y="4" width="4.5" height="16" rx="1"></rect><rect x="13.5" y="4" width="4.5" height="16" rx="1"></rect></svg>
        </button>

        <div class="transport-skips">
          <button id="vp-back-btn" class="icon-btn" type="button" title="Back 5s">-5s</button>
          <button id="vp-fwd-btn" class="icon-btn" type="button" title="Forward 5s">+5s</button>
        </div>

        <div class="wave-wrap">
          <canvas id="vp-wave" class="wave-canvas"></canvas>
          <div id="vp-hover-tip" class="wave-tip" style="display:none;">00:00.0</div>
        </div>

        <div class="transport-right">
          <div id="vp-time" class="timecode">00:00.0 / 00:00.0</div>
          <a id="voice-download" class="icon-btn" download="pocketgpu-voice.wav" title="Download WAV">WAV</a>
        </div>
      </div>

      <div class="follow-shell">
        <div class="follow-head">
          <span>Follow Along · Click any sentence to jump</span>
          <span id="voice-meta" class="meta-inline"></span>
        </div>
        <div id="vp-sentences" class="follow-sentences"></div>
      </div>
    </div>

    <div id="voice-error" class="error-box" style="display:none;"></div>
  `;

  const textEl = container.querySelector("#voice-text");
  const presetsEl = container.querySelector("#voice-presets");
  const statsEl = container.querySelector("#voice-stats");
  const gridEl = container.querySelector("#voice-grid");
  const speakBtn = container.querySelector("#voice-speak-btn");
  const speakLabel = container.querySelector("#voice-speak-label");
  const clearBtn = container.querySelector("#voice-clear-btn");
  const speedGroup = container.querySelector("#voice-speed-group");
  const enginePill = container.querySelector("#voice-engine-pill");
  const progWrap = container.querySelector("#voice-progress");
  const progFill = container.querySelector("#voice-progress-fill");
  const progLabel = container.querySelector("#voice-progress-label");
  const progPct = container.querySelector("#voice-progress-pct");
  const playerShell = container.querySelector("#voice-studio-player");
  const playBtn = container.querySelector("#vp-play-btn");
  const iconPlay = container.querySelector("#vp-icon-play");
  const iconPause = container.querySelector("#vp-icon-pause");
  const backBtn = container.querySelector("#vp-back-btn");
  const fwdBtn = container.querySelector("#vp-fwd-btn");
  const waveCanvas = container.querySelector("#vp-wave");
  const hoverTip = container.querySelector("#vp-hover-tip");
  const timeEl = container.querySelector("#vp-time");
  const dlLink = container.querySelector("#voice-download");
  const metaEl = container.querySelector("#voice-meta");
  const sentencesEl = container.querySelector("#vp-sentences");
  const errEl = container.querySelector("#voice-error");

  textEl.value = PRESETS[0].text;

  function updateStats() {
    const words = textEl.value.trim().split(/\s+/).filter(Boolean).length;
    const estSec = Math.round(words / 2.6);
    statsEl.textContent = `${words} word${words === 1 ? "" : "s"} · ~${estSec}s`;
  }
  updateStats();

  presetsEl.innerHTML = PRESETS.map(
    (p, idx) => `<button type="button" class="preset-chip" data-preset="${idx}">${p.label}</button>`
  ).join("");

  presetsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-preset]");
    if (!btn) return;
    playTick?.(520);
    textEl.value = PRESETS[Number(btn.dataset.preset)].text;
    updateStats();
  });

  textEl.addEventListener("input", updateStats);
  textEl.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      runSpeak();
    }
  });

  clearBtn.addEventListener("click", () => {
    playTick?.(380);
    textEl.value = "";
    textEl.focus();
    updateStats();
  });

  function renderVoices() {
    gridEl.innerHTML = KOKORO_VOICES.map((v) => {
      const active = v.id === selectedVoice;
      return `
      <div class="voice-card ${active ? "active" : ""}" data-voice="${v.id}" role="button" tabindex="0">
        <div class="voice-card-top">
          <span class="voice-avatar" style="--swatch:${v.swatch};">${v.label[0]}</span>
          <div class="voice-info">
            <div class="voice-name">${v.label}</div>
            <div class="voice-detail">${v.region} · ${v.vibe}</div>
          </div>
          <button type="button" class="audition-btn" data-audition="${v.id}" title="Audition ${v.label}" aria-label="Audition ${v.label}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>
          </button>
        </div>
      </div>`;
    }).join("");
  }
  renderVoices();

  gridEl.addEventListener("click", (e) => {
    const audBtn = e.target.closest("button[data-audition]");
    if (audBtn) {
      e.stopPropagation();
      auditionVoice(audBtn.dataset.audition, audBtn);
      return;
    }
    const card = e.target.closest(".voice-card[data-voice]");
    if (!card || busy) return;
    selectedVoice = card.dataset.voice;
    playTick?.(640);
    renderVoices();
  });

  speedGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-rate]");
    if (!btn) return;
    playbackRate = Number(btn.dataset.rate) || 1.0;
    audio.playbackRate = playbackRate;
    playTick?.(580);
    speedGroup.querySelectorAll(".speed-btn").forEach((b) => b.classList.toggle("active", b === btn));
  });

  function setProgress(pct, label) {
    progWrap.style.display = "block";
    const clamped = Math.max(0, Math.min(100, pct));
    progFill.style.width = `${clamped.toFixed(1)}%`;
    progPct.textContent = `${Math.round(clamped)}%`;
    progLabel.textContent = label;
  }

  async function ensureModel() {
    if (ttsInstance) return ttsInstance;
    if (!loadingPromise) {
      loadingPromise = (async () => {
        setProgress(6, "Loading Kokoro studio engine...");
        enginePill.textContent = "Loading...";
        const mod = await import(/* @vite-ignore */ KOKORO_CDN);
        const { KokoroTTS } = mod;
        const files = new Map();
        const t0 = performance.now();
        ttsInstance = await KokoroTTS.from_pretrained(KOKORO_MODEL, {
          dtype: "q8",
          device: "wasm",
          progress_callback: (p) => {
            if (p.status === "progress" && p.file) {
              files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
              let loaded = 0;
              let total = 0;
              for (const f of files.values()) {
                loaded += f.loaded;
                total += f.total;
              }
              const pct = total ? Math.min(99, (loaded / total) * 100) : 14;
              setProgress(
                pct,
                total
                  ? `Downloading Kokoro-82M once: ${(loaded / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`
                  : `Preparing ${p.file}...`
              );
            } else if (p.status === "done" && p.file && files.has(p.file)) {
              const f = files.get(p.file);
              f.loaded = f.total;
            }
          },
        });
        const sec = ((performance.now() - t0) / 1000).toFixed(1);
        setProgress(100, `Kokoro-82M loaded in ${sec}s (cached on your device).`);
        enginePill.textContent = `Warm (${sec}s)`;
        enginePill.className = "badge ok";
        onCacheChanged?.();
        return ttsInstance;
      })().catch((err) => {
        loadingPromise = null;
        enginePill.textContent = "Load failed";
        throw err;
      });
    }
    return loadingPromise;
  }

  async function auditionVoice(voiceId, btnEl) {
    if (busy) return;
    const v = KOKORO_VOICES.find((x) => x.id === voiceId);
    if (!v) return;
    selectedVoice = voiceId;
    renderVoices();
    busy = true;
    speakBtn.disabled = true;
    errEl.style.display = "none";
    try {
      const tts = await ensureModel();
      setProgress(55, `Auditioning ${v.label}...`);
      const out = await tts.generate(v.sample, { voice: v.id });
      const wav = encodeWav(out.audio, out.sampling_rate || 24000);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(wav);
      audio.pause();
      previewAudio.src = previewUrl;
      previewAudio.playbackRate = playbackRate;
      await previewAudio.play();
      setProgress(100, `Auditioning ${v.label} (${v.region} · ${v.vibe})`);
      setTimeout(() => {
        if (!busy) progWrap.style.display = "none";
      }, 1800);
    } catch (err) {
      errEl.textContent = String(err?.message || err);
      errEl.style.display = "block";
    } finally {
      busy = false;
      speakBtn.disabled = false;
      if (btnEl) btnEl.blur();
    }
  }

  function drawWaveform() {
    const rect = waveCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (waveCanvas.width !== w || waveCanvas.height !== h) {
      waveCanvas.width = w;
      waveCanvas.height = h;
    }
    const ctx = waveCanvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    const n = peaks.length;
    const gap = Math.max(1.5 * dpr, w / (n * 3.2));
    const barW = Math.max(2 * dpr, (w - gap * (n - 1)) / n);
    const progressRatio = durationSec > 0 ? Math.min(1, audio.currentTime / durationSec) : 0;
    const voiceObj = KOKORO_VOICES.find((x) => x.id === selectedVoice) || KOKORO_VOICES[0];

    for (let i = 0; i < n; i++) {
      const x = i * (barW + gap);
      const barRatio = (i + 0.5) / n;
      const barH = Math.max(4 * dpr, peaks[i] * (h * 0.82));
      const y = (h - barH) / 2;

      if (barRatio <= progressRatio) {
        ctx.fillStyle = voiceObj.swatch;
      } else if (hoveringRatio !== null && barRatio <= hoveringRatio) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.52)";
      } else {
        ctx.fillStyle = "rgba(100, 116, 139, 0.34)";
      }

      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, Math.min(barW / 2, 3 * dpr));
      ctx.fill();
    }

    // Playhead indicator
    const px = progressRatio * w;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(Math.max(0, px - dpr), 2 * dpr, 2 * dpr, h - 4 * dpr);
  }

  function renderFollowSentences() {
    sentencesEl.innerHTML = timeline
      .map(
        (seg, idx) =>
          `<span class="follow-seg" data-seg="${idx}" title="Jump to ${formatTimecode(seg.start)}">${escapeHtml(seg.text)}</span>`
      )
      .join(" ");
  }

  sentencesEl.addEventListener("click", (e) => {
    const span = e.target.closest(".follow-seg[data-seg]");
    if (!span) return;
    const seg = timeline[Number(span.dataset.seg)];
    if (!seg) return;
    playTick?.(600);
    audio.currentTime = seg.start;
    if (audio.paused) audio.play().catch(() => {});
    syncPlaybackFrame();
  });

  function syncPlaybackFrame() {
    const t = audio.currentTime || 0;
    timeEl.textContent = `${formatTimecode(t)} / ${formatTimecode(durationSec)}`;
    drawWaveform();

    let activeIdx = -1;
    for (let i = 0; i < timeline.length; i++) {
      if (t >= timeline[i].start - 0.04 && t < timeline[i].end + 0.04) {
        activeIdx = i;
        break;
      }
    }
    if (activeIdx !== lastActiveSentence) {
      lastActiveSentence = activeIdx;
      sentencesEl.querySelectorAll(".follow-seg").forEach((el, idx) => {
        el.classList.toggle("active", idx === activeIdx);
        el.classList.toggle("spoken", activeIdx >= 0 && idx < activeIdx);
      });
    }

    if (!audio.paused && !audio.ended) {
      rafId = requestAnimationFrame(syncPlaybackFrame);
    }
  }

  function updatePlayIcons() {
    const playing = !audio.paused && !audio.ended;
    iconPlay.style.display = playing ? "none" : "block";
    iconPause.style.display = playing ? "block" : "none";
    playBtn.classList.toggle("playing", playing);
  }

  audio.addEventListener("play", () => {
    previewAudio.pause();
    updatePlayIcons();
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(syncPlaybackFrame);
  });
  audio.addEventListener("pause", () => {
    updatePlayIcons();
    cancelAnimationFrame(rafId);
    syncPlaybackFrame();
  });
  audio.addEventListener("ended", () => {
    updatePlayIcons();
    cancelAnimationFrame(rafId);
    lastActiveSentence = -1;
    sentencesEl.querySelectorAll(".follow-seg").forEach((el) => {
      el.classList.remove("active");
      el.classList.add("spoken");
    });
    drawWaveform();
  });

  playBtn.addEventListener("click", () => {
    playTick?.(520);
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  });

  backBtn.addEventListener("click", () => {
    playTick?.(440);
    audio.currentTime = Math.max(0, audio.currentTime - 5);
    syncPlaybackFrame();
  });

  fwdBtn.addEventListener("click", () => {
    playTick?.(580);
    audio.currentTime = Math.min(durationSec, audio.currentTime + 5);
    syncPlaybackFrame();
  });

  function ratioFromClientX(clientX) {
    const rect = waveCanvas.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  }

  function scrubTo(clientX) {
    if (!durationSec) return;
    const r = ratioFromClientX(clientX);
    audio.currentTime = r * durationSec;
    syncPlaybackFrame();
  }

  waveCanvas.addEventListener("pointerdown", (e) => {
    dragging = true;
    waveCanvas.setPointerCapture(e.pointerId);
    scrubTo(e.clientX);
  });
  waveCanvas.addEventListener("pointermove", (e) => {
    const r = ratioFromClientX(e.clientX);
    hoveringRatio = r;
    if (durationSec > 0) {
      hoverTip.style.display = "block";
      hoverTip.style.left = `${(r * 100).toFixed(1)}%`;
      hoverTip.textContent = formatTimecode(r * durationSec);
    }
    if (dragging) scrubTo(e.clientX);
    else drawWaveform();
  });
  waveCanvas.addEventListener("pointerup", () => {
    dragging = false;
  });
  waveCanvas.addEventListener("pointerleave", () => {
    hoveringRatio = null;
    hoverTip.style.display = "none";
    if (!dragging) drawWaveform();
  });

  window.addEventListener("resize", () => {
    if (playerShell.style.display !== "none") drawWaveform();
  });

  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    const tag = document.activeElement?.tagName;
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "BUTTON") return;
    if (playerShell.style.display === "none" || !currentUrl) return;
    e.preventDefault();
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  });

  async function runSpeak() {
    const raw = textEl.value.trim();
    if (!raw || busy) return;
    busy = true;
    speakBtn.disabled = true;
    speakLabel.textContent = "Synthesizing...";
    errEl.style.display = "none";
    audio.pause();
    previewAudio.pause();

    try {
      const tts = await ensureModel();
      const sentences = splitSentences(raw);
      if (!sentences.length) throw new Error("Add some words first.");

      const chunks = [];
      const segMeta = [];
      let sampleRate = 24000;
      let cursorSec = 0;
      const t0 = performance.now();

      for (let i = 0; i < sentences.length; i++) {
        const pct = ((i + 0.35) / sentences.length) * 100;
        setProgress(pct, `Speaking sentence ${i + 1} of ${sentences.length}...`);
        onStatus?.(`Synthesizing ${i + 1}/${sentences.length}`);
        const out = await tts.generate(sentences[i], { voice: selectedVoice });
        sampleRate = out.sampling_rate || 24000;
        const segDur = out.audio.length / sampleRate;
        chunks.push(out.audio);
        segMeta.push({ text: sentences[i], start: cursorSec, end: cursorSec + segDur });
        cursorSec += segDur;
      }

      const pcm = concatFloat32(chunks);
      const elapsedSec = (performance.now() - t0) / 1000;
      durationSec = pcm.length / sampleRate;
      peaks = computePeaks(pcm, 72);
      timeline = segMeta;
      lastActiveSentence = -1;

      const wav = encodeWav(pcm, sampleRate);
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = URL.createObjectURL(wav);
      audio.src = currentUrl;
      audio.playbackRate = playbackRate;
      dlLink.href = currentUrl;
      dlLink.download = `pocketgpu-${selectedVoice}.wav`;

      const voiceObj = KOKORO_VOICES.find((x) => x.id === selectedVoice) || KOKORO_VOICES[0];
      metaEl.textContent = `${voiceObj.label} · ${(durationSec / Math.max(elapsedSec, 0.1)).toFixed(1)}x real-time · $0.00`;
      renderFollowSentences();
      playerShell.style.display = "block";
      setProgress(100, `Ready · ${durationSec.toFixed(1)}s studio audio generated in ${elapsedSec.toFixed(1)}s`);
      setTimeout(() => {
        if (!busy) progWrap.style.display = "none";
      }, 2200);

      requestAnimationFrame(() => {
        drawWaveform();
        syncPlaybackFrame();
      });

      onStatus?.(`${durationSec.toFixed(1)}s audio ready on-device`);
      audio.play().catch(() => {});
    } catch (err) {
      errEl.textContent = String(err?.message || err);
      errEl.style.display = "block";
      onStatus?.("Voice error");
    } finally {
      busy = false;
      speakBtn.disabled = false;
      speakLabel.textContent = "Generate & Play";
    }
  }

  speakBtn.addEventListener("click", () => {
    playTick?.(620);
    runSpeak();
  });

  return {
    id: "voice",
    applyInput(args) {
      if (args?.text) {
        textEl.value = String(args.text);
        updateStats();
      }
      if (args?.voice && KOKORO_VOICES.some((v) => v.id === args.voice)) {
        selectedVoice = args.voice;
        renderVoices();
      }
    },
  };
}
