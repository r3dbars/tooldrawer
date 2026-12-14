import { continuesSentence } from "./voice-boundary.js";
import { Forecast, SpeechQueue } from "./voice-stream.mjs";
import { setupSpeedKey } from "../ui/tape-keys.js";
import { assignExperiment } from "../ui/assignment.js";
import { reporting, begin, outcome, rememberArtifact, restoreArtifact, bindCall } from "../ui/metrics.js";
import { voiceFrame } from "./voice-frame.js";
import { encodeWav } from "./encode-wav.js";
export { encodeWav };
import { canCompile, recordBlock } from "./capabilities.js";
import { recordedSpeech } from "./voice-samples.js";
import { deviceSpeech } from "./device-speech.js";
import { followWords, save, copyResult } from "./controls.js";
import { assetBase } from "./examples.js";


import { createEngine, modelError, onlySmallVoiceCached, preferSmallVoice, deferVoiceDownload, recordVoiceSpeed } from "./engine.js";

const SILENT_WAV_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

const DEFAULT_TEXT = "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.";

// One-tap samples for first visits. Each pairs a script with a voice that suits it.
const SAMPLES = [
  {
    id: "draft",
    label: "Draft check",
    voice: "af_heart",
    text:
      "Quick update before Friday. The launch is still on track, but I need two more days for testing. " +
      "Can we move the review to Tuesday? Hearing a draft out loud makes the clumsy parts easy to spot.",
  },
  {
    id: "pitch",
    label: "Pitch",
    voice: "am_adam",
    text:
      "ToolDrawer gives you free AI tools that run on your own device. " +
      "No uploads. No sign-up. No waiting on a server. Open it, pick a tool, and it just works.",
  },
  {
    id: "story",
    label: "Story",
    voice: "bm_george",
    text:
      "The lighthouse keeper climbed the stairs one last time. Below him, the sea was calm and silver. " +
      "He lit the lamp, sat down in his old chair, and waited for the boats to come home.",
  },
];

export const KOKORO_VOICES = [
  { id: "af_heart", name: "Heart", reg: "US", tone: "Warm", seed: 11, base: 0.84, varr: 0.16, rough: 0.1, fall: 0.22, syl: 0.3, rate: 1.0, hz: 523.25 },
  { id: "af_bella", name: "Bella", reg: "US", tone: "Soft", seed: 23, base: 0.66, varr: 0.12, rough: 0.05, fall: 0.16, syl: 0.2, rate: 0.97, hz: 587.33 },
  { id: "af_nova", name: "Nova", reg: "US", tone: "Bright", seed: 37, base: 0.92, varr: 0.26, rough: 0.22, fall: 0.1, syl: 0.46, rate: 1.05, hz: 783.99 },
  { id: "af_sky", name: "Sky", reg: "US", tone: "Airy", seed: 41, base: 0.6, varr: 0.22, rough: 0.28, fall: 0.08, syl: 0.38, rate: 1.03, hz: 880.0 },
  { id: "am_michael", name: "Michael", reg: "US", tone: "Deep", seed: 53, base: 0.95, varr: 0.1, rough: 0.04, fall: 0.3, syl: 0.16, rate: 0.93, hz: 329.63 },
  { id: "am_adam", name: "Adam", reg: "US", tone: "Crisp", seed: 67, base: 0.88, varr: 0.24, rough: 0.16, fall: 0.2, syl: 0.42, rate: 1.02, hz: 392.0 },
  { id: "bf_emma", name: "Emma", reg: "UK", tone: "Clear", seed: 71, base: 0.8, varr: 0.18, rough: 0.11, fall: 0.24, syl: 0.34, rate: 0.99, hz: 659.25 },
  { id: "bm_george", name: "George", reg: "UK", tone: "Classic", seed: 89, base: 0.9, varr: 0.14, rough: 0.07, fall: 0.32, syl: 0.26, rate: 0.95, hz: 440.0 },
];

// The document reader and restricted speech frame support the original bank.
const QUICK_VOICES = [
  ["Luna", "Bright", "kitten08", "3-f", 2],
  ["Jasper", "Relaxed", "kitten08", "2-m", 4],
  ["Rosie", "Warm", "kitten", "4-f", 0],
  ["Bruno", "Direct", "kitten", "3-m", 5],
].map(([name, tone, quick, speaker, shape]) => ({
  ...KOKORO_VOICES[shape], name, tone, quick, speaker, id: "quick_" + name.toLowerCase(),
}));

const CPS = 17.8;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function fmt(s) {
  s = Math.max(0, Math.floor((Number.isFinite(s) ? s : 0) + 1e-6));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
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

function noise(i, s) {
  const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// Bound long unpunctuated text before Kokoro's tokenizer truncates it.
// Prefer word boundaries and keep Unicode code points intact.
export function splitSentences(text) {
  // Do not turn a decimal, a domain or an email address into separate utterances.
  const clean = text.replace(/\s+/g, " ").trim(), groups = [];
  let start = 0;
  for (const m of clean.matchAll(/[.!?]+["'”’)\]]*(?= |$)/gu)) {
    if (m[0] === "." && continuesSentence(clean, m.index)) continue;
    const end = m.index + m[0].length;
    groups.push(clean.slice(start, end));
    start = end;
  }
  groups.push(clean.slice(start));
  return groups.flatMap(group => {
    const parts = [];
    let rest = group.trim();
    while (rest.length > 220) {
      let cut = rest.lastIndexOf(" ", 220);
      if (cut < 90) cut = /[\uD800-\uDBFF]/.test(rest[219]) ? 219 : 220;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trimStart();
    }
    return [...parts, rest].filter(s => /[\p{L}\p{N}]/u.test(s));
  });
}

function computePcmPeaks(pcm, barCount) {
  const peaks = new Float32Array(barCount);
  if (!pcm || !pcm.length) return peaks;
  const samplesPerBar = pcm.length / barCount;
  let maxVal = 0.001;
  for (let i = 0; i < barCount; i++) {
    const start = Math.floor(i * samplesPerBar);
    const end = Math.min(pcm.length, Math.max(start + 1, Math.floor((i + 1) * samplesPerBar)));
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
    const norm = peaks[i] / maxVal;
    peaks[i] = norm < 0.02 ? 0.03 : clamp(Math.pow(norm, 0.72), 0.04, 1);
  }
  return peaks;
}

export function createVoiceTool({
  container,
  appEl,
  onStatusHtml,
  onBusyChange,
  onCacheChanged,
  onSendToHost,
  onResult,
  isConnected,
  isStandalone,
  browserLink,
  grokVoice,
  isChatGPT,
  canDownload,
  voiceLinkOpener,
}) {
  const restricted = self !== top && !canCompile();
  const voices = restricted ? KOKORO_VOICES : [...KOKORO_VOICES, ...QUICK_VOICES];
  // The tool can mount before the MCP handshake completes.
  const grok = () => restricted && grokVoice?.matches();
  const engine = createEngine("voice", { frame: restricted ? signal => (typeof __SITE_BUILD__ === "undefined" && grok()) ? grokVoice.localWorker(signal) : voiceFrame() : null });

  const takeCache = new Map();
  let revision = 0, playRevision = 0;
  let progressTimer;
  let pendingTouch = null;
  const MAX_TAKES = 6;

  const state = {
    voice: voices[0],
    text: DEFAULT_TEXT,
    segs: [],
    total: 0,
    t: 0,
    playing: false,
    synthesizing: false,
    speed: 1,
    editing: false,
    hoverX: null,
    dragging: false,
    activeTakeKey: null,
    activeTake: null,
    audioUnlocked: false,
  };

  let scrubber, auditions;
  let cue = () => {};
  import("../ui/feedback.js").then(fx => {
    scrubber = new fx.Scrubber();
    cue = fx.cue;
    auditions = fx.createAuditions(assetBase, () => { pausePlayback(); device?.stop(); }, showError);
  }).catch(() => {});
  let pcm, pcmReady, resumeDrag;
  const audio = new Audio();
  // ChatGPT disallows blob: and data: media. Keep its finished takes on
  // the same local Web Audio clock used for streaming. Exports stay WAV.
  let stream;
  // A transport action can reschedule a Web Audio source without starting a new take.
  const played = new WeakSet();
  let mediaStart;
  function reportControl(action) {
    if (stream || state.activeTake) outcome("playback", "voice")(action, { rate_pct: Math.round(state.speed * 100) });
  }
  const queue = new SpeechQueue(() => {
    if (!stream) return;
    if (state.synthesizing) {
      stream.stalled = performance.now();
      stream.stats.stalls++;
      setPlayingVisual(false);
      playBtn.disabled = true;
      playBtn.setAttribute("aria-label", "Buffering");
      return;
    }
    reportControl("ended");
    stopStream();
    syncUI();
  });
  function stopStream() {
    if (!stream) return;
    queue.pause();
    stream = null;
    state.t = queue.offset;
    if (state.activeTake) audio.currentTime = state.t;
    setPlayingVisual(false);
  }
  function pausePlayback() {
    mediaStart = null;
    playRevision++;
    stopStream();
    audio.pause();
  }
  audio.preload = "auto";
  audio.preservesPitch = true;

  container.innerHTML = `
    <section class="stage">
      <h2 id="v-stageLabel" class="sr-only">Your text</h2>
      <div class="script-sheet">
        <p class="reader preview-only" id="v-reader" aria-live="off"></p>
        <textarea class="editor" id="v-editor" aria-label="Text to read aloud" rows="3" spellcheck="false" placeholder="Paste any text you want to hear." hidden></textarea>
        <div class="script-actions">
          <button type="button" class="ghost edit" id="v-editBtn">Edit text</button>
          <button type="button" class="act" id="v-copyBtn" aria-label="Copy text" title="Copy text">
            <svg class="i-idle" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" fill="none" stroke-width="1.8"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H3v13h2"/></svg>
            <svg class="i-done" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m4 12 5 5L20 6"/></svg>
          </button>
          <button type="button" class="act" id="v-sendBtn" aria-label="Send to chat" hidden>
            <span class="l-idle">Send</span><span class="l-done">Sent</span>
          </button>
          <button type="button" class="ghost" id="v-undoSample" aria-label="Undo sample" hidden>Undo</button>
          <button type="button" class="ghost" id="v-examples" aria-controls="v-chips" aria-expanded="false">Examples</button>
        </div>
      </div>
      <div class="chips" id="v-chips" role="group" aria-label="Try a sample" hidden>
        ${SAMPLES.map(
          (s) =>
            `<button type="button" class="chip" data-sample="${s.id}" aria-pressed="false">${s.label}</button>`
        ).join("")}
      </div>
    </section>

    <details class="voices">
      <summary><svg class="v-avatar" viewBox="0 0 40 40" aria-hidden="true"><path d="M9 18v4m5-10v16m6-21v26m6-20v14m5-10v6"/></svg><span class="v-label"><span id="v-voiceMeta">Heart</span><small></small></span><span>Change voice</span></summary>
      <div class="keys" id="v-keys" role="radiogroup" aria-label="Voice"></div>
      <button type="button" class="ghost" id="v-options" aria-controls="v-model" aria-expanded="false" hidden>Advanced settings</button>
      <select id="v-model" aria-label="Voice model and download size" hidden>
        <option value="auto">Choose automatically</option>
        <option value="fast">WebGPU · 326 MB</option>
        <option value="small">CPU · 92 MB</option>
      </select>
    </details>

    <section class="deck" aria-label="Waveform">
      <div class="deck-top">
        <span class="l"><i class="lamp"></i><span id="v-deckLeft" role="status"></span></span>
        <button id="v-cancel" type="button" class="ghost" hidden>Cancel</button>
      </div>
      <div class="wave" id="v-waveBox">
        <canvas id="v-wave" aria-label="Scrub through audio" role="slider" aria-valuemin="0"></canvas>
        <div class="tip" id="v-tip">0:00</div>
      </div>
      <div class="time"><span id="v-cur">0:00</span><span class="tot" id="v-tot"></span></div>
      <div class="deck-prog" id="v-prog"><i id="v-progFill"></i></div>
    </section>

    <section class="transport">
      <button type="button" class="play" id="v-playBtn" aria-label="Play" title="Play or pause (Space)"><span class="cap">
        <svg class="i-play" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.5 5.6a1.6 1.6 0 0 1 2.4-1.4l11 6.4a1.6 1.6 0 0 1 0 2.8l-11 6.4a1.6 1.6 0 0 1-2.4-1.4z"/></svg>
        <svg class="i-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6.5v11m8-11v11" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/></svg>
        <svg class="i-spin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="34 20"/></svg>
      </span></button>
      <button type="button" class="speed" id="v-speed" aria-label="Playback speed: 1×" value="1"><span class="cap">1×</span></button>
      <button type="button" class="act wav" id="v-wavBtn" aria-label="Export WAV"><span class="cap">
        <svg class="i-idle" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5v10m0 0-3.8-3.8M12 14.5l3.8-3.8M5 16v2.2c0 .9.7 1.6 1.6 1.6h10.8c.9 0 1.6-.7 1.6-1.6V16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <svg class="i-done" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.6l4.1 4L18.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="l-idle">Save</span><span class="l-done">Saved</span>
      </span></button>
    </section>

    <section class="studio" id="v-alternate" hidden>
      <p class="note reason" role="status"></p>
      <p class="note instructions"></p>
      <div class="rail">
        <button type="button" class="studio-btn primary preview" hidden></button>
        <button type="button" class="studio-btn retry">Try again</button>
        <span class="browser"></span>
      </div>
    </section>
    <div class="err" role="alert" id="v-err" hidden></div>
  `;

  const $ = (s) => container.querySelector(s);
  const reader = $("#v-reader");
  const follow = followWords(reader);
  const editor = $("#v-editor");
  const editBtn = $("#v-editBtn");
  const deckLeft = $("#v-deckLeft");
  const deckHeader = $(".deck-top");
  function scriptId(text) {
    return text === DEFAULT_TEXT ? "radio" : SAMPLES.find(s => s.text === text)?.id;
  }
  const modelSelect = $("#v-model");
  const options = $("#v-options");
  options.onclick = () => {
    modelSelect.hidden = !modelSelect.hidden;
    options.setAttribute("aria-expanded", String(!modelSelect.hidden));
  };
  let choice, clearing, preferenceRevision = 0, trialEligible = false, trialSpent = false;
  async function prepareChoice(override) {
    trialEligible = false;
    const token = ++preferenceRevision;
    if (clearing) await clearing;
    if (token !== preferenceRevision) return;
    if (state.voice.quick) {
      engine.setSmallModel(true);
      modelSelect.value = "small";
      options.hidden = modelSelect.hidden = true;
      return;
    }
    let saved;
    try { saved = localStorage.getItem("tooldrawer:voice-model"); } catch {}
    if (override) saved = override === "auto" ? null : override;
    const [available, reuseSmall] = await Promise.all([
      !restricted && engine.canAccelerate(),
      !restricted && !saved && !deferVoiceDownload() && onlySmallVoiceCached(),
    ]);
    if (token !== preferenceRevision) return;
    modelSelect.value = !available || reuseSmall || preferSmallVoice(saved) ? "small" : "fast";
    trialEligible = !trialSpent && !saved && !override && modelSelect.value === "fast";
    engine.setSmallModel(modelSelect.value === "small");
    options.hidden = !available;
    modelSelect.hidden = !available || options.getAttribute("aria-expanded") !== "true";
    modelSelect.querySelector('[value="auto"]').disabled = !saved;
    if (!engine.ready && !state.synthesizing) showVoiceStatus();
  }
  function showVoiceStatus() {
    container.dataset.backend = engine.ready ? engine.backend : "";
    onStatusHtml?.(engine.ready ? "Ready on this device" : deferVoiceDownload() ? "Play to download" : "On this device");
  }
  modelSelect.addEventListener("change", () => {
    const mode = modelSelect.value;
    try {
      if (mode === "auto") localStorage.removeItem("tooldrawer:voice-model");
      else localStorage.setItem("tooldrawer:voice-model", mode);
    } catch {}
    cancelSynthesis();
    choice = prepareChoice(mode);
    invalidateTake();
    prepareOnOpen();
  });
  const progEl = $("#v-prog");
  const progFill = $("#v-progFill");
  const curEl = $("#v-cur");
  const totEl = $("#v-tot");
  const playBtn = $("#v-playBtn");
  const speed = $("#v-speed");
  const wavBtn = $("#v-wavBtn");
  const sendBtn = $("#v-sendBtn");
  let sending = false, sendRevision = 0;
  let edited = false, takes = 0;
  let locallyEdited = false, narratorChosen = false, receivedHostInput = false;
  // Your own draft or narrator change, or any run, spends a chat request's
  // link. The host reads the count so a late copy cannot restore it.
  let changes = 0;
  const unlink = () => { changes++; bindCall(); };
  const copyBtn = $("#v-copyBtn");
  const voiceMeta = $("#v-voiceMeta");
  const keysEl = $("#v-keys");
  const canvas = $("#v-wave");
  const ctx = canvas.getContext("2d");
  const waveBox = $("#v-waveBox");
  const tip = $("#v-tip");
  const errEl = $("#v-err");
  const examples = $("#v-examples");
  const chips = $("#v-chips");
  examples.onclick = () => {
    chips.hidden = !chips.hidden;
    examples.setAttribute("aria-expanded", String(!chips.hidden));
  };
  const chipEls = Array.from(container.querySelectorAll(".chip[data-sample]"));

  const alternate = $("#v-alternate");
  const deck = $(".deck"), transport = $(".transport");
  let device, chatDraft;
  function alternatePlayback(show, error) {
    alternate.hidden = !show;
    deck.hidden = transport.hidden = show;
    if (show) {
      const reasons = {
        FrameDenied: ["frame-blocked", "This chat won’t let Text to Speech open its player."],
        VoiceFrameTimeout: ["frame-timeout", "Audio took too long to start."],
        VoiceHandshakeError: ["frame-unverified", "Text to Speech couldn’t verify its connection to the player."],
        CompileError: ["wasm-blocked", "This chat can’t play this voice."],
        VoiceLoadError: ["model-load", "This voice couldn’t load."],
        VoiceSynthesisError: ["synthesis", "This voice couldn’t read the text."],
      };
      const [code, message] = reasons[error.name] || ["voice-start", "This voice couldn’t start in this chat."];
      recordBlock("voice", code);
      $("#v-alternate .reason").textContent = message;
      device ??= deviceSpeech(alternate, {
        draft: () => state.text,
        chatDraft: () => chatDraft,
        narrator: () => state.voice,
        voiceLinkOpener,
        browserLink,
        retry() {
          alternatePlayback(false);
          playBtn.focus();
          togglePlay();
        },
      });
      device.reset();
      onStatusHtml?.("Text to Speech unavailable");
      alternate.querySelector(".retry").focus({ preventScroll: true });
    } else {
      showVoiceStatus();
      syncDeckHeader();
    }
    buildReader();
  }

  function syncChips() {
    const cur = state.text.replace(/\s+/g, " ").trim();
    chipEls.forEach((c) => {
      const s = SAMPLES.find((x) => x.id === c.dataset.sample);
      c.setAttribute("aria-pressed", s && s.text === cur ? "true" : "false");
    });
  }

  function takeKeyFor(voiceId, text) {
    return `${modelSelect.value}::${voiceId}::${text.replace(/\s+/g, " ").trim()}`;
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
      progEl.classList.remove("show");
      return;
    }
    progEl.classList.add("show");
    progFill.style.width = `${clamp(pct, 0, 100).toFixed(1)}%`;
    if (label) deckLeft.textContent = label;
  }

  function resetSend() {
    sendRevision++;
    for (const btn of [copyBtn, sendBtn]) {
      clearTimeout(btn._t);
      btn.classList.remove("done");
    }
  }

  // A late handshake must never turn a pending Copy gesture into a send.
  function syncSendLabel() {
    sendBtn.hidden = !isConnected?.();
  }

  // ---------- Preview timeline (before synthesis) ----------
  function buildPreviewTimeline() {
    const v = state.voice;
    const sents = splitSentences(state.text);
    const segs = [];
    let t = 0.14;
    sents.forEach((s, i) => {
      const words = s.split(" ");
      const start = t;
      const ws = [];
      words.forEach((w, j) => {
        const len = Math.max(1, w.replace(/[^A-Za-z0-9']/g, "").length);
        const d = (len + 2.4) / (CPS * v.rate);
        const r = mulberry32(v.seed * 7919 + i * 131 + j * 17 + len)();
        const amp = clamp(v.base * (1 - v.varr + 2 * v.varr * r) * (0.86 + Math.min(len, 9) * 0.02), 0.16, 1);
        ws.push({ start: t, end: t + d, amp, syl: Math.max(1, Math.round(len / 3)), text: w });
        t += d + (/[,;:]$/.test(w) ? 0.16 : 0);
      });
      segs.push({ start, end: t, words: ws, text: s });
      t += i < sents.length - 1 ? 0.42 : 0.2;
    });
    state.segs = segs;
    state.total = segs.length ? t : 0;
  }

  function previewAmpAt(t, i) {
    const v = state.voice;
    const n = noise(i, v.seed);
    let seg = null;
    for (const s of state.segs) {
      if (t < s.start) break;
      if (t < s.end) {
        seg = s;
        break;
      }
    }
    if (!seg) return 0.02 + n * 0.02;
    let w = null;
    for (const x of seg.words) {
      if (t >= x.start && t < x.end) {
        w = x;
        break;
      }
    }
    if (!w) return 0.035 + n * 0.03;
    const p = (t - w.start) / Math.max(0.01, w.end - w.start);
    const q = p / 0.86;
    if (q >= 1) return 0.04 + n * 0.03;
    const body = Math.pow(Math.sin(Math.PI * q), 0.6);
    const syl = 1 - v.syl + v.syl * Math.abs(Math.sin(Math.PI * q * w.syl));
    const prog = (t - seg.start) / Math.max(0.01, seg.end - seg.start);
    const contour = 1 - v.fall * prog + 0.08 * Math.sin(prog * Math.PI);
    const jitter = 1 - v.rough + v.rough * 2 * n;
    return clamp(w.amp * body * syl * contour * jitter, 0.035, 1);
  }

  function buildRealSegments(segMeta) {
    return segMeta.map((seg) => {
      const words = seg.text.split(/\s+/).filter(Boolean);
      const weights = words.map((w) => Math.max(1, w.replace(/[^A-Za-z0-9']/g, "").length) + 1.8);
      const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
      const dur = Math.max(0.05, seg.end - seg.start);
      let cursor = seg.start;
      const ws = words.map((w, idx) => {
        const wd = (weights[idx] / totalWeight) * dur;
        const item = { start: cursor, end: cursor + wd, text: w };
        cursor += wd;
        return item;
      });
      return { ...seg, words: ws };
    });
  }

  // ---------- Reader ----------
  let lastIdx = -1;
  let lastOn = -1;

  function buildReader() {
    reader.textContent = "";
    reader.scrollTop = 0;
    const hasAudio = Boolean(state.activeTake);
    reader.classList.toggle("preview-only", !hasAudio);
    $("#v-stageLabel").textContent = hasAudio ? "Follow along" : "Your script";
    if (!state.segs.length) {
      const e = document.createElement("span");
      e.className = "empty";
      e.textContent = "Paste any text you want to hear.";
      reader.appendChild(e);
      return;
    }
    state.segs.forEach((seg, i) => {
      const s = document.createElement("span");
      s.className = "sent";
      s.dataset.i = String(i);
      s.tabIndex = 0;
      s.setAttribute("role", "button");
      s.setAttribute("aria-label", !hasAudio
        ? "Edit sentence " + (i + 1) : "Jump to sentence " + (i + 1));
      seg.words.forEach((w, j) => {
        if (j) s.appendChild(document.createTextNode(" "));
        const e = document.createElement("span");
        e.className = "w";
        e.textContent = w.text;
        s.appendChild(e);
      });
      seg.el = s;
      seg.wEls = Array.from(s.children);
      reader.appendChild(s);
      if (i < state.segs.length - 1) reader.appendChild(document.createTextNode(" "));
    });
    lastIdx = -1;
    lastOn = -1;
    updateReader();
  }

  function currentPos() {
    const segs = state.segs;
    const t = state.t + 1e-4;
    let idx = 0, end = stream && !state.activeTake ? stream.parts.length : segs.length;
    while (idx + 1 < end) {
      const mid = (idx + end) >>> 1;
      if (segs[mid].start <= t) idx = mid;
      else end = mid;
    }
    let on = 0;
    const seg = segs[idx];
    if (seg) for (const w of seg.words) if (w.start <= t) on++;
    return { idx, on };
  }

  function updateReader() {
    if (state.editing || !state.segs.length || !state.segs[0].el) return;
    if (!state.activeTake && !stream) {
      state.segs.forEach((s) => {
        s.el.classList.remove("past", "active");
        s.wEls.forEach((w) => w.classList.remove("on"));
      });
      lastIdx = -1;
      lastOn = -1;
      return;
    }
    const pos = currentPos();
    if (pos.idx !== lastIdx || pos.on !== lastOn)
      follow(state.segs[pos.idx].wEls[Math.max(0, pos.on - 1)]);
    if (pos.idx !== lastIdx) {
      if (lastIdx >= 0) state.segs[lastIdx].wEls.forEach(w => w.classList.remove("on"));
      for (let i = Math.max(0, Math.min(lastIdx, pos.idx)); i <= Math.max(lastIdx, pos.idx); i++) {
        const el = state.segs[i].el;
        el.classList.toggle("past", i < pos.idx);
        el.classList.toggle("active", i === pos.idx);
      }
      lastIdx = pos.idx;
      lastOn = -1;
    }
    if (pos.on !== lastOn) {
      state.segs[pos.idx].wEls.forEach((w, j) => w.classList.toggle("on", j < pos.on));
      lastOn = pos.on;
    }
  }

  function updatePosition() {
    const current = fmt(state.t);
    const total = (!state.activeTake && state.total ? "≈ " : "") + fmt(state.total);
    if (curEl.textContent !== current) curEl.textContent = current;
    if (totEl.textContent !== total) totEl.textContent = total;
    const position = `${current} of ${total}`;
    const now = String(Math.min(state.total, Math.floor(state.t * 10) / 10));
    if (canvas.getAttribute("aria-valuenow") !== now) canvas.setAttribute("aria-valuenow", now);
    if (canvas.getAttribute("aria-valuetext") !== position)
      canvas.setAttribute("aria-valuetext", position);
  }

  function updateTime() {
    updatePosition();
    canvas.setAttribute("aria-valuemax", state.total);
    canvas.tabIndex = state.activeTake ? 0 : -1;
    canvas.setAttribute("aria-disabled", String(!state.activeTake));
    copyBtn.disabled = !state.text.trim();
    sendBtn.disabled = sending || copyBtn.disabled;
    for (const btn of keysEl.querySelectorAll(".hear")) btn.disabled = state.synthesizing;
    playBtn.disabled = (state.synthesizing && !stream) || !state.segs.length;
    wavBtn.hidden = (typeof __SITE_BUILD__ === "undefined" && grok()) && !canDownload?.();
    wavBtn.disabled = state.synthesizing || !state.segs.length;

  }

  function syncDeckHeader() {
    syncSpeedHint();
    // A synthetic waveform can look like completed audio in a restricted chat.
    if (restricted) {
      waveBox.hidden = $(".time").hidden = !state.activeTake;
      deck.hidden = !alternate.hidden || (!state.synthesizing && !state.activeTake);
    }
    if (preparation?.background && !state.synthesizing && !state.activeTake && !scriptId(state.text.trim())) {
      reportLoading(preparation.latest);
      return;
    }
    deckHeader.hidden = !state.synthesizing;
    deckLeft.textContent = state.synthesizing ? "Preparing audio…" : "";
    if (!restricted && !state.synthesizing && !state.activeTake && !engine.ready &&
        deferVoiceDownload() && state.text.trim() && !scriptId(state.text.trim())) {
      deckHeader.hidden = false;
      deckLeft.textContent = "First play downloads the voice";
    }
  }

  async function playTake(start, action = "started") {
    stopAudition();
    const take = state.activeTake;
    if (!take) return;
    const report = outcome("playback", "voice");
    const player = isChatGPT?.() ? "web_audio" : "media";
    const attempt = ++playRevision;
    if (action && !played.has(take)) action = "started";
    syncDeckHeader();
    try {
      if (typeof __SITE_BUILD__ === "undefined" && player === "web_audio") {
        await Promise.all([queue.unlock(), pcmReady]);
        if (attempt !== playRevision || take !== state.activeTake) return;
        if (queue.ctx?.state !== "running" || !pcm?.length || take.sampleRate !== 24000) throw Error();

        queue.offset = state.t;
        if (queue.offset >= take.total) return;
        stream = { parts: [{ bytes: pcm, start: 0, end: take.total }], report:action && report, start, action, player };
        queue.start(stream.parts, state.speed);
        setPlayingVisual(true);
        return;
      }
      const offset = audio.currentTime;
      await audio.play();
      if (attempt === playRevision && take === state.activeTake) {
        mediaStart = {attempt, offset, take, action, report, start};
        requestFrame();
      }
    } catch (error) {
      if (attempt !== playRevision || take !== state.activeTake || error.name === "AbortError") return;
      stopStream();
      setPlayingVisual(false);
      report("blocked", {player});
      deckLeft.textContent = "Audio ready. Tap Play to listen.";
      deckHeader.hidden = false;
    }
  }

  function syncUI() {
    updateTime();
    updateReader();
  }

  // ---------- Waveform canvas ----------
  const STEP = 3.5;
  const BW = 2;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const MORPH = 360;
  let cw = 0;
  let ch = 0;
  let waveScale = 1;
  let lastPaint = null;
  let target = new Float32Array(0);
  let disp = new Float32Array(0);
  let from = null;
  let morphStart = 0;
  const hasRR = typeof Path2D !== "undefined" && "roundRect" in Path2D.prototype;
  const rr = (p, x, y, w, h, r) => {
    if (hasRR) p.roundRect(x, y, w, h, Math.min(r, h / 2));
    else p.rect(x, y, w, h);
  };

  function computeTargets(morph) {
    const n = Math.max(1, Math.floor(cw / STEP));
    let next;
    if (state.activeTake) {
      next = computePcmPeaks(state.activeTake.peaks, n);
    } else {
      next = new Float32Array(n);
      const T = state.total;
      for (let i = 0; i < n; i++) {
        next[i] = T ? previewAmpAt(((i + 0.5) / n) * T, i) : 0.02 + noise(i, 3) * 0.015;
      }
    }
    if (morph && !reducedMotion.matches && disp.length === n) {
      from = disp.slice();
      morphStart = performance.now();
    } else {
      from = null;
      disp = next.slice();
    }
    target = next;
    lastPaint = null;
    requestFrame();
  }

  function resize() {
    const r = waveBox.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (cw === r.width && ch === r.height && waveScale === dpr) return;
    waveScale = dpr;
    cw = Math.max(1, r.width);
    ch = Math.max(1, r.height);
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    computeTargets(false);
    draw(performance.now());
  }

  function draw(now) {
    const W = cw;
    const H = ch;
    const n = disp.length;
    if (!n || !W || !H) return;
    const T = state.total || 1;
    const mid = H / 2;
    const maxH = H - 10;
    const px = state.total ? (state.t / T) * W : 0;
    const hx = state.hoverX;
    const sweep = state.synthesizing && !reducedMotion.matches ? ((now / 900) % 1) * W : null;
    // Morph and sweep change bar heights. Otherwise only repaint where a
    // cursor moved, including the bars that changed color along the way.
    const previous = lastPaint;
    lastPaint = from || sweep != null ? null : { px, hx, dragging: state.dragging };
    let left = 0, right = W;
    if (previous && lastPaint) {
      const moved = previous.px !== px;
      const hovered = previous.hx !== hx || previous.dragging !== state.dragging;
      if (!moved && !hovered) return;
      left = moved ? Math.min(previous.px, px) : W;
      right = moved ? Math.max(previous.px, px) : 0;
      if (hovered) {
        left = Math.min(left, previous.hx ?? 0, hx ?? 0);
        right = Math.max(right, previous.hx ?? 0, hx ?? 0);
      }
      // Cover the clamped playhead dot and clip on physical pixel edges
      // so repeated translucent fills cannot leave seams.
      left = Math.floor((left - 6) * waveScale) / waveScale;
      right = Math.ceil((right + 6) * waveScale) / waveScale;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, 0, right - left, H + 1);
      ctx.clip();
    }
    ctx.clearRect(left, 0, right - left + 1, H + 1);
    const unplayed = new Path2D();
    const preview = new Path2D();
    const played = new Path2D();

    const first = Math.max(0, Math.floor((left - BW) * n / W));
    const end = Math.min(n, Math.ceil((right + BW) * n / W));
    for (let i = first; i < end; i++) {
      const cx = (i + 0.5) * W / n;
      const x = cx - BW / 2;
      let a = disp[i];
      if (sweep != null) {
        const d = Math.abs(cx - sweep);
        if (d < 70) {
          const f = 1 - d / 70;
          a = Math.min(1, a * (1 + 0.35 * f * f));
        }
      }
      const h = Math.max(BW, a * maxH);
      const p = state.activeTake && cx <= px ? played : hx != null && cx <= hx ? preview : unplayed;
      rr(p, x, mid - h / 2, BW, h, BW / 2);
    }
    ctx.fillStyle = state.activeTake ? "#ad89b4" : "#dbb1f5";
    ctx.fill(unplayed);
    ctx.fillStyle = "#f3f1ecac";
    ctx.fill(preview);
    ctx.fillStyle = "#e9bdff";
    ctx.fill(played);

    // Sentence boundary ticks
    ctx.fillStyle = "rgba(243,241,236,0.16)";
    state.segs.forEach((s, i) => {
      if (!i) return;
      const x = Math.round((s.start / T) * W) - 0.5;
      if (x + 1 < left || x > right) return;
      ctx.fillRect(x, 0, 1, 3);
      ctx.fillRect(x, H - 3, 1, 3);
    });

    // Hover cursor
    if (hx != null && !state.dragging) {
      ctx.fillStyle = "rgba(243,241,236,0.45)";
      ctx.fillRect(Math.round(hx) - 0.5, 3, 1, H - 6);
    }

    // Playhead
    if (state.total && (state.activeTake || state.t > 0)) {
      const x = clamp(px, 1, W - 1);
      const width = state.dragging ? 5 : 3;
      ctx.fillStyle = "#ff632b";
      ctx.fillRect(clamp(x - width/2, 0, W-width), 0, width, H);
    }
    if (previous && lastPaint) ctx.restore();
  }

  // ---------- Frame loop ----------
  let raf = 0;
  function requestFrame() {
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function frame(now) {
    raf = 0;
    let again = false;
    if (state.playing && (state.activeTake || stream)) {
      state.t = stream ? queue.time : clamp(audio.currentTime || 0, 0, state.total);
      // A scheduled source is not playing yet. Observe the audio clock first.
      if (!stream && mediaStart?.attempt === playRevision && state.t > mediaStart.offset) {
        const {take, action, report, start} = mediaStart;
        mediaStart = null;
        played.add(take);
        report(action, {player:"media", ms: start == null ? undefined : Math.round(performance.now() - start)});
      }
      if (stream?.report && state.t > queue.offset) {
        if (state.activeTake) played?.add(state.activeTake);
        stream.report(stream.action, { player: stream.player, ms: stream.start == null ? undefined : Math.round(performance.now() - stream.start) });
        stream.report = null;
      }
      // Leave control states and keyboard order alone while the playhead moves.
      updateReader();
      updatePosition();
      again = true;
    } else if (state.synthesizing && !reducedMotion.matches) {
      again = true;
    }
    if (from) {
      const k = clamp((now - morphStart) / MORPH, 0, 1);
      const e = 1 - Math.pow(1 - k, 3);
      for (let i = 0; i < disp.length; i++) disp[i] = from[i] + (target[i] - from[i]) * e;
      if (k >= 1) from = null;
      else again = true;
    }
    draw(now);
    if (again) requestFrame();
  }

  function setPlayingVisual(on) {
    if (on && !queue.playing && (state.synthesizing || audio.src !== state.activeTake?.url || audio.paused)) return;
    state.playing = on;
    playBtn.classList.toggle("is-playing", on);
    playBtn.setAttribute("aria-label", on ? "Pause" : "Play");
    appEl.classList.toggle("playing", on);
    requestFrame();
  }

  function setSynthesizingVisual(on) {
    state.synthesizing = on;
    syncDeckHeader();
    $("#v-cancel").hidden = !on;
    playBtn.classList.toggle("is-loading", on);
    playBtn.setAttribute("aria-label", on ? "Generating audio" : "Play");
    playBtn.title = on ? "Generating audio" : "Play or pause (Space)";
    appEl.classList.toggle("synthesizing", on);
    onBusyChange?.(on);
    updateTime();
    requestFrame();
  }

  function unlockAudioGesture() {
    if (state.audioUnlocked) return;
    try {
      audio.src = SILENT_WAV_URI;
      // Let this one-frame clip finish. A delayed pause could stop the real take.
      audio.play().then(() => { state.audioUnlocked = true; }).catch(() => {});
    } catch {
      // ignore
    }
  }

  $("#v-cancel").addEventListener("click", cancelSynthesis);

  // Keep one script-free model load across quick sample changes. Actual
  // synthesis and explicit cancellation never wait for the next interaction.
  let preparation, releaseTimer, clipRequest, warmTimer;
  // Keep only the currently selected example decoded. A tap during the
  // fetch joins it. Never request an asset derived from a user's draft.
  let preload;
  function discardRecording() {
    preload?.controller.abort();
    preload = null;
  }
  function preloadExample() {
    const text = state.text.trim();
    const script = scriptId(text);
    if (!script || container.hidden || document.hidden || deferVoiceDownload() ||
        state.activeTake || state.synthesizing || (!isStandalone() && !isConnected?.())) return;
    const voice = state.voice.id;
    if (preload?.voice === voice && preload.script === script) return;
    discardRecording();
    const controller = new AbortController();
    const entry = preload = { voice, script, controller };
    entry.pending = recordedSpeech(voice, script, splitSentences(text).length, controller).then(clips => {
      if (preload === entry && !clips) preload = null;
      entry.clips = clips;
      return clips;
    });
  }

  function reportLoading(event = {}) {
    if (preparation?.background && (state.activeTake || state.synthesizing || scriptId(state.text.trim()))) return;
    const pct = Math.min(99, Math.round((event.mb || 0) * 100 / (event.gpu ? 326 : 92)));
    const label = event.phase === "fallback" ? "Trying another way…" :
      pct ? "Preparing voice · " + pct + "%" : "Preparing voice…";
    deckHeader.hidden = false;
    $("#v-cancel").hidden = false;
    setProgress(state.synthesizing ? pct * 0.45 : pct, label);
  }

  // A single script-free request serves both opening the panel and Play.
  function prepare(report, background = false) {
    if (preparation) {
      preparation.report = report;
      preparation.background = background;
      if (preparation.latest) report(preparation.latest);
      return preparation.done;
    }
    const load = preparation = { report, background };
    if (background) syncDeckHeader();
    load.done = engine.run(state.voice.quick ? { prepare: true, quick: state.voice.quick } : { prepare: true }, event => {
      if (preparation !== load) return;
      if (event.phase === "fallback") fallbackToCPU();
      load.latest = event;
      load.report(event);
    }).finally(() => {
      if (preparation !== load) return;
      preparation = null;
      if (load.background) {
        finishPreparation();
        if (engine.ready) onCacheChanged?.();
      }
    });
    return load.done;
  }
  function fallbackToCPU() {
    modelSelect.value = "small";
    recordVoiceSpeed("fallback");
  }
  function finishPreparation() {
    $("#v-cancel").hidden = true;
    setProgress(null);
    syncDeckHeader();
    showVoiceStatus();
  }
  function prepareOnOpen() {
    preloadExample();
    if (restricted || container.hidden || deferVoiceDownload()) return;
    if (document.hidden) {
      document.addEventListener("visibilitychange", prepareOnOpen, { once: true });
      return;
    }
    const selection = choice ??= prepareChoice();
    selection.then(() => {
      if (choice !== selection || container.hidden || document.hidden || (state.synthesizing && !scriptId(state.text.trim())) ||
          engine.ready || preparation || !alternate.hidden) return;
      prepare(reportLoading, true).catch(error => {
        if (error.name !== "AbortError" && !container.hidden && !state.synthesizing && !preparation)
          onStatusHtml?.("Press Play to retry");
      });
    });
  }
  function cancelSynthesis(keepLoad = false) {
    stopStream();
    clipRequest?.abort();
    clipRequest = null;
    clearTimeout(releaseTimer);
    if (keepLoad === true && preparation) {
      if (!preparation.background) releaseTimer = setTimeout(() => { if (preparation) cancelSynthesis(); }, 1500);
    } else if (state.synthesizing || preparation) {
      const background = preparation?.background;
      preparation = null;
      engine.cancel();
      if (background && !state.synthesizing) finishPreparation();
    }
    if (!state.synthesizing) return;
    state.t = 0;
    buildPreviewTimeline();
    if (!state.editing) buildReader();
    revision++;
    setSynthesizingVisual(false);
    setProgress(null);
    syncDeckHeader();
    showVoiceStatus();
  }

  function applyTake(key, take, morphWave = true) {
    playRevision++;
    state.activeTakeKey = key;
    pcm = null;
    state.activeTake = take;
    pcmReady = take.blob.slice(44).arrayBuffer().then(bytes => {
      if (state.activeTake === take) pcm = new Int16Array(bytes);
    });
    state.segs = take.segs;
    state.total = take.total;
    state.t = 0;
    if (!isChatGPT?.()) audio.src = take.url;
    audio.playbackRate = state.speed;
    audio.currentTime = 0;
    if (!state.editing) buildReader();
    syncDeckHeader();
    syncUI();
    computeTargets(morphWave);
  }

  function storeTake(key, take) {
    let bytes = take.bytes;
    for (const item of takeCache.values()) bytes += item.bytes;
    while (takeCache.size && (takeCache.size >= MAX_TAKES || bytes > 32 * 1024 * 1024)) {
      const oldestKey = takeCache.keys().next().value;
      const old = takeCache.get(oldestKey);
      bytes -= old.bytes;
      URL.revokeObjectURL(old.url);
      takeCache.delete(oldestKey);
    }
    takeCache.set(key, take);
  }

  async function synthesizeCurrent({ autoPlay = true, jumpToSentence = null } = {}) {
    stopAudition();
    const raw = state.text.trim();
    if (!raw || state.synthesizing) return null;
    if (!alternate.hidden) return null;

    const script = scriptId(raw);
    // A/A calibration only. Assignment never changes model choice or starts a download.
    const assignment = reporting() && !script && trialEligible && !engine.ready && !takeCache.size
      ? assignExperiment({ experiment: "voice_startup", eligible: true, inCooldown: false, sampleFraction: 1 })
      : undefined;
    trialEligible = false;
    trialSpent = true;
    changes++;
    const finish = begin("voice",script ? "sample" : "script",{warm:engine.ready,save_only:!autoPlay,...assignment});
    const start = performance.now();
    const stats = {stage:"load",stalls:0,stall_ms:0,reused:0,mb:0,fallback:false,cache:false};
    let compute = 0;
    const key = takeKeyFor(state.voice.id, raw);
    const cached = takeCache.get(key);
    if (cached) {
      finish("ready",{cache:true,model:"cached",audio_s:Math.round(cached.total)});
      if (state.activeTakeKey !== key) applyTake(key, cached, true);
      restoreArtifact(cached);
      if (jumpToSentence !== null && state.segs[jumpToSentence]) {
        seek(state.segs[jumpToSentence].start);
      }
      if (autoPlay) {
        await playTake(start);
      }
      return cached;
    }

    showError("");
    audio.pause();
    setPlayingVisual(false);
    const selected = script && preload?.script === script && preload.voice === state.voice.id ? preload : null;
    preload = null;
    // With decoded samples the actual play() runs inside the tap, including on iOS.
    if (autoPlay && isChatGPT?.()) queue.unlock();
    else if (autoPlay && !selected?.clips) unlockAudioGesture();
    setSynthesizingVisual(true);
    clearTimeout(releaseTimer);
    const job = ++revision;
    const sentences = splitSentences(raw);
    let plan = autoPlay && !script && jumpToSentence === null && sentences.length >= 3
      ? new Forecast(sentences.map(s => s.length)) : null;
    if (plan) queue.unlock();

    try {
      const request = script && (clipRequest = selected?.controller ?? new AbortController());
      const recording = selected?.pending ?? (script && recordedSpeech(state.voice.id, script, sentences.length, request));
      const selection = choice ??= prepareChoice();
      const clips = selected?.clips ?? await recording;
      if (job !== revision) return null;
      clipRequest = null;
      if (!clips) await selection;
      if (job !== revision) return null;
      const voice = state.voice;
      clearTimeout(progressTimer);
      if (!sentences.length) throw new Error("Add some words first.");

      const chunks = [], waveforms = [], parts = [];
      const segMeta = [];
      let sampleRate = 24000;
      let cursorSec = 0, byteOffset = 44, peakOffset = 0;
      // Index only the existing bounded take cache. Never persist user audio.
      let model = clips ? "recording" : modelSelect.value;
      stats.requested = clips ? "recording" : voice.quick ? "quick" : model;
      const reuse = new Map();
      for (const take of takeCache.values()) {
        if (take.model !== model || take.voice !== voice.id || take.sampleRate !== sampleRate) continue;
        for (const seg of take.segs) reuse.set(seg.text, { take, seg });
      }
      for (let i = 0; i < sentences.length; i++) {
        const generating = () => {
          setProgress(45 + 55 * i / sentences.length, `Preparing audio · ${i + 1} of ${sentences.length}`);
          showVoiceStatus();
        };
        const timingKeys = ["load_ms","import_ms","init_ms","download_ms","verify_ms","transfer_kb","mirror_fallback","threads"];
        let resumed;
        const report = event => {
          if (typeof event.gpu === "boolean") stats.backend = event.gpu ? "webgpu" : "wasm";
          if (event.phase === "fallback") {
            stats.fallback = true;
            before = compute = 0;
            for (const key of timingKeys) delete stats[key];
          }
          if (event.mb) stats.mb = Math.max(stats.mb,Math.round(event.mb));
          if (event.phase === "ready") {
            resumed = performance.now();
            for (const k of timingKeys) if (event[k] != null) stats[k] = event[k];
          }
          if (job !== revision) return;
          if (typeof __SITE_BUILD__ === "undefined" && event.phase === "synthesis") {
            setProgress(45 + 55 * (i + event.fraction) / sentences.length, `Preparing audio · ${i + 1} of ${sentences.length}`);
          } else if (event.phase === "ready") {
            onCacheChanged?.();
            generating();
          } else {
            if (event.phase === "fallback" && modelSelect.value === "fast") fallbackToCPU();
            reportLoading(event);
          }
        };
        const match = reuse.get(sentences[i]);
        let before = compute;
        if (!clips && !match && (preparation || !engine.ready)) {
          const t = performance.now();
          await prepare(report);
          stats.load_ms ??= Math.round(performance.now() - t);
          if (job !== revision) return null;
        }
        generating();
        stats.stage = "infer";
        let out;
        if (clips) out = clips[i];
        else if (match?.out) { stats.reused++; out = match.out; }
        else if (match) {
          stats.reused++;
          const { take, seg } = match;
          // Copy only the sentence so the new WAV cannot pin an evicted take.
          const audio = await take.blob.slice(seg.byteOffset, seg.byteEnd).arrayBuffer();
          out = { audio, peaks: take.peaks.subarray(seg.peakOffset, seg.peakEnd), sampling_rate: take.sampleRate };
        } else {
          const started = performance.now();
          const input = voice.quick
            ? { text: sentences[i], voice: voice.speaker, quick: voice.quick }
            : { text: sentences[i], voice: voice.id };
          out = await engine.run(input, report);
          compute += performance.now() - Math.max(started, resumed || 0);
          if (job === revision && model === modelSelect.value && !restricted && !voice.quick)
            recordVoiceSpeed(model, performance.now() - started, out.audio.byteLength / (2 * out.sampling_rate));
        }
        if (job !== revision) return null;
        stats.first_ms ??= Math.round(performance.now()-start);
        if (!clips && model !== modelSelect.value) {
          // A WebGPU failure switched to CPU. Rebuild the prefix with one model.
          model = modelSelect.value;
          reuse.clear();
          stats.reused = 0;
          if (i) {
            if (stream) autoPlay = false;
            stopStream();
            plan = null; // Do not replay a spoken prefix if the GPU failed.
            chunks.length = waveforms.length = segMeta.length = parts.length = 0;
            cursorSec = peakOffset = 0;
            byteOffset = 44;
            i = -1;
            continue;
          }
        }
        if (!clips && !match) reuse.set(sentences[i], {out});
        sampleRate = out.sampling_rate || 24000;
        const segDur = out.audio.byteLength / 2 / sampleRate;
        chunks.push(out.audio);
        waveforms.push(out.peaks);
        const byteEnd = byteOffset + out.audio.byteLength, peakEnd = peakOffset + out.peaks.length;
        segMeta.push({ text: sentences[i], start: cursorSec, end: cursorSec + segDur,
          byteOffset, byteEnd, peakOffset, peakEnd });
        byteOffset = byteEnd;
        peakOffset = peakEnd;
        cursorSec += segDur;
        if (plan && sampleRate === 24000 && queue.ctx) {
          plan.record(segDur, (compute - before) / 1000, !!match);
          const part = {bytes:new Uint8Array(out.audio.buffer ?? out.audio, out.audio.byteOffset || 0, out.audio.byteLength),
            start:segMeta[i].start, end:cursorSec};
          parts.push(part);
          if (stream) {
            queue.append(part);
            if (stream.stalled && !stream.paused && queue.ctx.state === "running" &&
                (cursorSec - queue.offset >= state.speed || plan.canStart(cursorSec - queue.offset, state.speed, 0))) {
              stats.stall_ms += Math.round(performance.now() - stream.stalled);
              stream.stalled = false;
              queue.start(parts, state.speed);
              playBtn.disabled = false;
              setPlayingVisual(true);
            }
          } else if (queue.ctx.state === "running" && i < sentences.length - 1 && plan.canStart(cursorSec,state.speed,0)) {
            for (const [n,seg] of buildRealSegments(segMeta.slice(0,i)).entries()) Object.assign(state.segs[n],seg);
            queue.offset = 0;
            queue.start(parts,state.speed);
            stream = {parts, stats, start, report:outcome("playback","voice"), player:"stream", action:"started"};
            playBtn.classList.remove("is-loading");
            playBtn.disabled = false;
            setPlayingVisual(true);
          }
          if (stream) {
            // Keep the rendered words aligned without rebuilding the reader.
            const seg = state.segs[i];
            Object.assign(seg, buildRealSegments([segMeta[i]])[0]);
            state.total = Math.max(state.total, cursorSec);
            if (state.segs[i+1]) state.segs[i+1].start = cursorSec;
          }
        }
      }

      // Keep a compact waveform, not a full copy of the audio per cached take.
      const peaks = new Float32Array(waveforms.reduce((n, bins) => n + bins.length, 0));
      let pos = 0, loud = 0;
      for (const bins of waveforms) {
        peaks.set(bins, pos);
        pos += bins.length;
      }
      if (reporting()) for (const v of peaks) loud = Math.max(loud, v);
      stats.silent = loud < 0.01;
      const total = cursorSec;
      stats.stage = "output";
      const wavBlob = encodeWav(chunks, sampleRate);
      const url = (typeof __SITE_BUILD__ === "undefined" && grok()) ? await grokVoice.dataAudio(wavBlob) : URL.createObjectURL(wavBlob);
      if (job !== revision) return null;
      const segs = buildRealSegments(segMeta);

      const take = {
        url,
        blob: wavBlob,
        model, voice: voice.id,
        bytes: wavBlob.size + peaks.byteLength + ((typeof __SITE_BUILD__ === "undefined" && grok()) ? url.length : 0),
        peaks,
        sampleRate,
        total,
        segs,
      };
      const finalKey = takeKeyFor(voice.id, raw);
      storeTake(finalKey, take);
      rememberArtifact(take);
      stats.edited = edited;
      stats.regenerated = takes++ > 0;
      edited = false;
      setSynthesizingVisual(false);
      if (clips) setProgress(null);
      else {
        setProgress(100);
        progressTimer = setTimeout(() => setProgress(null), 420);
      }

      applyTake(finalKey, take, true);
      showVoiceStatus();
      if (stream?.stalled) stats.stall_ms += Math.round(performance.now() - stream.stalled);
      finish("ready",{...stats,model:clips ? "recording" : voice.quick ? "quick" : model,
        backend:!compute || restricted ? "other" : engine.backend.toLowerCase(),
        execution:compute ? engine.execution : "unknown",
        compute_ms:Math.round(compute),audio_s:Math.round(total),chunks:sentences.length});
      onResult?.({ tool: "voice" });

      if (jumpToSentence !== null && state.segs[jumpToSentence]) {
        seek(state.segs[jumpToSentence].start);
      }
      if (stream) {
        if (queue.playing) {
          state.t = queue.time;
          setPlayingVisual(true);
          if (!stream.report) played?.add(take);
        } else {
          const resume = stream.stalled && !stream.paused;
          stopStream();
          if (resume && state.t < state.total) await playTake(undefined,"resumed");
        }
      } else if (autoPlay) {
        await playTake(start);
      }
      return take;
    } catch (err) {
      if (job !== revision) return null;
      stopStream();
      finish("failed",stats,err);
      setSynthesizingVisual(false);
      setProgress(null);
      syncDeckHeader();
      showVoiceStatus();
      if ((typeof __SITE_BUILD__ === "undefined" && grok())) {
        recordBlock("voice", "local-speech");
        showError(/download|fetch/i.test(err.message)
          ? "Check your connection and press Play again."
          : "Try a shorter English sentence and press Play again.");
      } else if (restricted && state.segs.length) alternatePlayback(true, err);
      else showError(modelError(err));
      return null;
    } finally {
      finish("cancelled",stats);
    }
  }

  function invalidateTake(morphWave = true, keepLoad = false, preloadAllowed = true) {
    discardRecording();
    device?.reset();
    resetSend();
    clearTimeout(wavBtn._t);
    wavBtn.classList.remove("done");
    cancelSynthesis(preparation?.background || keepLoad);
    clearTimeout(progressTimer);
    setProgress(null);
    pendingTouch = null;
    state.dragging = false;
    state.hoverX = null;
    hideTip();
    showError("");
    syncChips();
    if (!audio.paused) audio.pause();
    setPlayingVisual(false);
    container.querySelector(".td-feedback")?.remove();
    const key = takeKeyFor(state.voice.id, state.text);
    const cached = takeCache.get(key);
    if (cached) {
      if (!alternate.hidden) alternatePlayback(false);
      applyTake(key, cached, morphWave);
      restoreArtifact(cached);
      return;
    }
    restoreArtifact(null);
    playRevision++;
    if (audio.hasAttribute("src")) {
      audio.removeAttribute("src");
      audio.load();
    }
    state.activeTakeKey = null;
    pcm = null;
    scrubber?.end(false);
    state.activeTake = null;
    state.t = 0;
    buildPreviewTimeline();
    if (!state.editing) buildReader();
    syncDeckHeader();
    syncUI();
    computeTargets(morphWave);
    if (preloadAllowed) preloadExample();
  }

  function seek(t, play = false) {
    playRevision++;
    const resume = queue.playing;
    stopStream();
    state.t = clamp(t, 0, state.total);
    if (state.activeTake) audio.currentTime = state.t;
    if (resume || (play && audio.paused)) playTake(undefined,"seek");
    else if (state.activeTake && !state.dragging && t > 0) reportControl("seek");
    syncUI();
    requestFrame();
  }

  async function togglePlay() {
    stopAudition();
    if (stream) {
      reportControl(queue.playing ? "paused" : "resumed");
      if (!state.synthesizing) return stopStream();
      if (queue.playing) {
        queue.pause();
        stream.paused = true;
      } else if (!stream.stalled) {
        queue.start(stream.parts, state.speed);
        stream.paused = false;
      }
      setPlayingVisual(queue.playing);
      return;
    }
    if (state.synthesizing) return;
    if (state.editing) exitEdit();

    if (!state.activeTake) {
      await synthesizeCurrent({ autoPlay: true });
      return;
    }
    if (audio.paused || audio.ended) {
      if (state.t >= state.total - 0.06) seek(0);
      audio.playbackRate = state.speed;
      await playTake(undefined, played?.has(state.activeTake) ? (state.t ? "resumed" : "replayed") : "started");
    } else {
      reportControl("paused");
      playRevision++;
      audio.pause();
    }
  }

  audio.addEventListener("play", () => setPlayingVisual(true));
  audio.addEventListener("pause", () => {
    if (audio.src !== state.activeTake?.url || !audio.paused) return;
    setPlayingVisual(false);
    state.t = clamp(audio.currentTime || 0, 0, state.total);
    syncUI();
  });
  audio.addEventListener("ended", () => {
    if (audio.src !== state.activeTake?.url || !audio.ended) return;
    reportControl("ended");
    setPlayingVisual(false);
    state.t = state.total;
    syncUI();
  });

  const picker = keysEl.closest("details");
  function stopAudition() { auditions?.stop(); }
  picker.addEventListener("toggle", () => { if (!picker.open) stopAudition(); });
  picker.querySelector("summary").onclick = () => cue(picker.open ? "close" : "open");
  $("#v-editBtn").addEventListener("click", () => { if (state.editing) cue("done"); }, true);

  // ---------- Voices ----------
  const keyEls = voices.map((v) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "key";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", `${v.name}, ${v.reg}, ${v.tone}`);
    b.innerHTML =
      `<span class="krow"><i class="kled"></i><span class="kreg">${v.reg}</span></span>` +
      `<span class="kname">${v.name}</span><span class="ktone">${v.tone}</span>`;
    b.addEventListener("click", () => {
      cue("pick");
      selectVoice(v);
      picker.open = false;
      picker.querySelector("summary").focus({preventScroll:true});
    });
    if (v === QUICK_VOICES[0]) {
      const label = document.createElement("span");
      label.className = "quick-label";
      label.textContent = "Quick voices";
      keysEl.appendChild(label);
    }
    const row = document.createElement("div");
    row.className = "voice-row";
    row.innerHTML = `<button type="button" class="hear" aria-pressed="false" aria-label="Hear ${v.name}">▶</button>`;
    const listen = row.firstChild;
    listen.onclick = () => auditions ? auditions.hear(v, listen) : showError("Voice previews are unavailable. Reload the page.");
    row.prepend(b);
    keysEl.append(row);
    return b;
  });

  function setVoiceUI(v) {
    const switchModel = state.voice.quick !== v.quick;
    state.voice = v;
    if (switchModel) {
      cancelSynthesis();
      engine.clear();
      choice = prepareChoice();
      // Skip intermediate model loads while arrowing through the picker.
      clearTimeout(warmTimer);
      warmTimer = setTimeout(prepareOnOpen, 350);
    }
    stopAudition();
    keyEls.forEach((k, i) => {
      const on = voices[i] === v;
      k.setAttribute("aria-checked", on ? "true" : "false");
      k.tabIndex = on ? 0 : -1;
      k.querySelector(".kreg").textContent = (on ? "✓ " : "") + voices[i].reg;
    });
    voiceMeta.textContent = v.name;
    voiceMeta.nextElementSibling.textContent = v.tone;
  }

  setVoiceUI(state.voice);

  function selectVoice(v) {
    narratorChosen = true;
    if (v === state.voice) return;
    unlink();
    setVoiceUI(v);
    invalidateTake(true);
  }

  // ---------- Quick-try samples ----------
  const undoSample = $("#v-undoSample");
  let sampleDraft = null, hasTypedText = false;

  function clearSampleDraft() {
    sampleDraft = null;
    undoSample.hidden = true;
  }

  undoSample.addEventListener("click", () => {
    if (!sampleDraft) return;
    unlink();
    if (state.editing) exitEdit();
    setVoiceUI(sampleDraft.voice);
    state.text = editor.value = sampleDraft.text;
    hasTypedText = true;
    clearSampleDraft();
    invalidateTake();
    editBtn.focus({ preventScroll: true });
  });

  // Choosing a script is separate from Play. A new choice supersedes any pending run.
  function trySample(sample) {
    locallyEdited = true;
    unlink();
    if (state.editing) exitEdit();
    const { text, voice } = state;
    if (hasTypedText && text.trim() && text !== DEFAULT_TEXT && !SAMPLES.some((s) => s.text === text)) {
      sampleDraft = { text, voice };
      undoSample.setAttribute("aria-label", "Undo sample");
      undoSample.hidden = false;
    }
    const v = voices.find((x) => x.id === sample.voice);
    if (v && v !== state.voice) setVoiceUI(v);
    hasTypedText = false;
    state.text = sample.text;
    editor.value = sample.text;
    invalidateTake(true, true);
  }

  chipEls.forEach((c) =>
    c.addEventListener("click", () => {
      const s = SAMPLES.find((x) => x.id === c.dataset.sample);
      if (s) trySample(s);
    })
  );

  keysEl.addEventListener("keydown", (e) => {
    if (e.target.matches(".hear")) return;
    const i = voices.indexOf(state.voice);
    let j = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % voices.length;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + voices.length) % voices.length;
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = keyEls.length - 1;
    if (j < 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectVoice(voices[j]);
    cue("pick");
    keyEls[j].focus();
  });

  // ---------- Speed ----------
  function syncSpeedHint() {
    speed.title = state.total
      ? `${state.activeTake ? "" : "≈ "}${fmt(state.total / state.speed)} at ${state.speed}× · WAV stays at 1×`
      : "Playback speed";
    speed.setAttribute("aria-description", speed.title);
  }

  setupSpeedKey(speed);
  speed.onchange = () => {
    state.speed = Number(speed.value);
    audio.playbackRate = state.speed;
    reportControl("speed");
    if (queue.playing) {
      if (state.activeTake) { stopStream(); playTake(undefined,null); }
      else { queue.pause(); queue.start(stream.parts, state.speed); }
    }
    speed.toggleAttribute("data-adjusted", state.speed !== 1);
    syncSpeedHint();
  };

  canvas.addEventListener("keydown", e => {
    if (!state.activeTake || e.altKey || e.metaKey || e.ctrlKey) return;
    const target = { Home: 0, End: state.total, ArrowLeft: state.t - (e.shiftKey ? 5 : 1), ArrowRight: state.t + (e.shiftKey ? 5 : 1),
      ArrowDown: state.t - 1, ArrowUp: state.t + 1 }[e.key];
    if (typeof target !== "number") return;
    e.preventDefault();
    e.stopPropagation();
    seek(target);
  });

  // ---------- Transport & Actions ----------
  playBtn.addEventListener("click", togglePlay);
  function flashDone(btn) {
    clearTimeout(btn._t);
    btn.classList.remove("done");
    void btn.offsetWidth;
    btn.classList.add("done");
    btn._t = setTimeout(() => btn.classList.remove("done"), 1800);
  }

  wavBtn.addEventListener("click", async () => {
    let take = state.activeTake;
    if (!take) {
      take = await synthesizeCurrent({ autoPlay: false });
    }
    if (!take) return;
    if (await save(take.blob, `tooldrawer-${state.voice.id}.wav`) && take === state.activeTake) flashDone(wavBtn);
  });

  if (typeof __SITE_BUILD__ === "undefined") sendBtn.addEventListener("click", async () => {
    const raw = state.text.trim();
    if (!raw) return;
    const revision = sendRevision;
    if (isConnected?.()) {
      showError("");
      clearTimeout(sendBtn._t);
      sendBtn.classList.remove("done");
      sending = sendBtn.disabled = true;
      const ok = await onSendToHost?.({
        tool: "read_aloud",
        summary: `ToolDrawer Text to Speech script, voice ${state.voice.name} (${state.voice.id}), ${fmt(state.total)}:\n\n${raw}`,
        structured: {
          source: "tooldrawer",
          tool: "read_aloud",
          voice: state.voice.id,
          durationSec: Math.round(state.total * 10) / 10,
          text: raw,
        },
      });
      sending = false;
      updateTime();
      if (revision !== sendRevision) return;
      if (ok) {
        showError("");
        flashDone(sendBtn);
      } else showError("Couldn’t send to chat. Try again or copy the script from Edit.");
    }
  });

  copyBtn.addEventListener("click", async () => {
    const raw = state.text.trim();
    if (!raw) return;
    const revision = sendRevision;
    try {
      await copyResult(raw);
      if (revision === sendRevision) flashDone(copyBtn);
    } catch {
      if (revision !== sendRevision) return;
      if (typeof __SITE_BUILD__ === "undefined" && isChatGPT?.()) {
        if (!state.editing) enterEdit();
        editor.focus();
        editor.select();
        showError("Copy blocked. Use your device’s Copy command on the selected text.");
      } else showError("Clipboard copy blocked by browser.");
    }
  });

  // ---------- Sentence jump ----------
  async function jumpSentence(idx) {

    if (!state.activeTake) {
      await synthesizeCurrent({ autoPlay: true, jumpToSentence: idx });
      return;
    }
    if (state.segs[idx]) {
      seek(state.segs[idx].start, true);
    }
  }

  function editPreview() {
    if (state.activeTake || state.synthesizing) return false;
    enterEdit();
    return true;
  }
  reader.addEventListener("click", (e) => {
    if (editPreview()) return;
    const s = e.target.closest(".sent");
    if (!s) return;
    jumpSentence(Number(s.dataset.i));
  });
  reader.addEventListener("keydown", (e) => {
    const s = e.target.closest && e.target.closest(".sent");
    if (!s || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    e.stopPropagation();
    if (!editPreview()) jumpSentence(Number(s.dataset.i));
  });

  // ---------- Edit mode ----------
  function autosize() {
    editor.style.height = "auto";
    editor.style.height = editor.scrollHeight + "px";
  }

  function enterEdit() {
    device?.stop();
    cancelSynthesis(!!preparation?.background);
    playRevision++;
    audio.pause();
    const h = reader.offsetHeight;
    state.editing = true;
    editor.value = state.text;
    editor.style.minHeight = Math.max(54, h) + "px";
    reader.hidden = true;
    editor.hidden = false;
    autosize();
    editor.focus();
    if (editor.value === DEFAULT_TEXT) editor.select();
    else editor.setSelectionRange(editor.value.length, editor.value.length);
    editBtn.textContent = "Done";
    appEl.classList.add("editing");
  }

  function exitEdit() {
    if (!state.editing) return;
    state.editing = false;
    editor.hidden = true;
    reader.hidden = false;
    editBtn.textContent = "Edit text";
    appEl.classList.remove("editing");
    buildReader();
    syncUI();
  }

  editBtn.addEventListener("click", () => {
    if (state.editing) exitEdit();
    else enterEdit();
  });

  editor.addEventListener("input", () => {
    locallyEdited = edited = true;
    unlink();
    clearSampleDraft();
    hasTypedText = true;
    state.text = editor.value;
    invalidateTake(true);
    autosize();
  });

  // ---------- Scrubbing ----------
  const xOf = (e) => clamp(e.clientX - canvas.getBoundingClientRect().left, 0, cw);
  const tOf = (x) => (cw ? (x / cw) * state.total : 0);

  function showTip(x) {
    tip.textContent = fmt(tOf(x));
    tip.style.left = clamp(x, 16, Math.max(16, cw - 16)) + "px";
    tip.classList.add("show");
  }
  function hideTip() {
    tip.classList.remove("show");
  }


  function beginDrag(e) {
    resumeDrag = queue.playing || !audio.paused;
    pausePlayback();
    state.dragging = true;
    scrubber?.begin(tOf(xOf(e)), e.timeStamp, resumeDrag);
  }
  function scrub(e) {
    const x = xOf(e);
    state.hoverX = x;
    if (state.dragging) {
      seek(tOf(x));
      if (pcm) scrubber?.move(state.t, e.timeStamp, i => (pcm[Math.round(i * state.activeTake.sampleRate / 24000)] || 0) / 32768);
    }
    showTip(x);
    requestFrame();
  }
  deck.addEventListener("pointerdown", (e) => {
    pendingTouch = null;
    if (!state.activeTake || !e.isPrimary || e.target.closest("button")) return;
    try {
      deck.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    // Wait for a tap or a sideways drag. Starting a scroll here must not seek.
    if (e.pointerType === "touch") {
      pendingTouch = { x: e.clientX, y: e.clientY };
      return;
    }
    beginDrag(e);
    scrub(e);
  });
  deck.addEventListener("pointermove", (e) => {
    if (!state.activeTake || !e.isPrimary) return;
    if (pendingTouch) {
      const dx = Math.abs(e.clientX - pendingTouch.x);
      const dy = Math.abs(e.clientY - pendingTouch.y);
      if (Math.max(dx, dy) < 6) return;
      pendingTouch = null;
      if (dy >= dx) return;
      beginDrag(e);
    }
    if (e.pointerType === "mouse" || state.dragging) scrub(e);
  });
  function endDrag(e) {
    if (!e.isPrimary) return;
    if (pendingTouch) {
      pendingTouch = null;
      if (e.type === "pointerup" && state.activeTake) seek(tOf(xOf(e)));
    }
    if (!state.dragging) return;
    state.dragging = false;
    scrubber?.end();
    if (resumeDrag && state.activeTake) void playTake(undefined,"seek");
    else if (state.activeTake) reportControl("seek");
    if (e.pointerType !== "mouse") {
      state.hoverX = null;
      hideTip();
    }
    requestFrame();
  }
  deck.addEventListener("pointerup", endDrag);
  deck.addEventListener("pointercancel", endDrag);
  deck.addEventListener("lostpointercapture", endDrag);
  deck.addEventListener("pointerleave", () => {
    if (state.dragging) return;
    state.hoverX = null;
    hideTip();
    requestFrame();
  });

  // ---------- Keyboard ----------
  // Space: play or pause anywhere outside the editor. Cmd/Ctrl + Enter: play from the editor.
  function playNow() {
    if (state.synthesizing || state.playing) return;
    togglePlay();
  }

  function keyboardFocused(el) {
    try {
      return el.matches(":focus-visible");
    } catch {
      return true;
    }
  }

  document.addEventListener("keydown", (e) => {
    if (container.hidden || e.isComposing || e.keyCode === 229) return;
    if (document.body.classList.contains("modal-open") || document.querySelector("dialog[open]")) return;
    const tg = e.target || {};
    const tag = tg.tagName;
    if (!alternate.hidden && tg !== editor) return;
    if (tg === editor) {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        exitEdit();
        playNow();
      } else if (e.key === "Escape") {
        e.preventDefault();
        exitEdit();
      }
      return;
    }
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT" || tg.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === " " || e.code === "Space") {
      // Keyboard users keep native Space on a focused control; mouse-focused controls hand Space to play.
      if ((tag === "BUTTON" || tag === "A" || tag === "SUMMARY") && keyboardFocused(tg)) return;
      if (tg.closest?.(".sent")) return;
      e.preventDefault();
      if (e.repeat) return;
      togglePlay();
    } else if (e.key === "ArrowLeft" && state.activeTake) {
      e.preventDefault();
      seek(state.t - 5);
    } else if (e.key === "ArrowRight" && state.activeTake) {
      e.preventDefault();
      seek(state.t + 5);
    }
  });

  // Boot voice view
  syncSendLabel();
  invalidateTake(false);
  requestAnimationFrame(() => {
    resize();
  });

  return {
    id: "voice",
    get modelReady() { return engine.ready; },
    get changes() { return changes; },
    onActivate() {
      if (!alternate.hidden) {
        onStatusHtml?.("Text to Speech unavailable");
        device.reset();
        return;
      }
      choice ??= prepareChoice();
      showVoiceStatus();
      if (isStandalone() || isConnected?.()) prepareOnOpen();
      requestAnimationFrame(() => {
        resize();
      });
    },
    onDeactivate() {
      clearTimeout(warmTimer);
      discardRecording();
      document.removeEventListener("visibilitychange", prepareOnOpen);
      stopAudition();
      device?.stop();
      cancelSynthesis();
      playRevision++;
      engine.deactivate();
      audio.pause();
      if (state.editing) exitEdit();
    },
    dispose() {
      pausePlayback();
      queue.ctx?.close();
      clearTimeout(warmTimer);
      discardRecording();
      document.removeEventListener("visibilitychange", prepareOnOpen);
      stopAudition();
      device?.dispose();
      clearSampleDraft();
      engine.clear();
    },
    hasAudioWork: () => state.synthesizing || takeCache.size > 0,
    clearCache(deletion) {
      clearTimeout(warmTimer);
      clearing = deletion;
      preferenceRevision++;
      choice = null;
      cancelSynthesis();
      engine.clear();
      for (const take of takeCache.values()) URL.revokeObjectURL(take.url);
      takeCache.clear();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      invalidateTake(false, false, false);
      showVoiceStatus();
    },
    onResize() {
      resize();
    },
    prepareOnOpen,
    onStandaloneReady() {
      buildReader();
      prepareOnOpen();
    },
    onHostConnected() {
      syncSendLabel();
      updateTime();
    },
    applyInput(args, { host = false } = {}) {
      if (host && !receivedHostInput) {
        receivedHostInput = true;
        if (locallyEdited || state.editing) return false;
        if (narratorChosen) args = { text: args.text };
      }
      const draft = host && hasTypedText && state.text.trim() && args?.text?.trim() && state.text !== args.text.trim()
        ? { text: state.text, voice: state.voice } : null;
      let changed = false;
      if (typeof args?.text === "string" && args.text.trim()) {
        hasTypedText = false;
        state.text = args.text.trim();
        chatDraft = host ? state.text : undefined;
        editor.value = state.text;
        changed = true;
      }
      if (args?.voice) {
        const wanted = String(args.voice).trim().toLowerCase();
        const found = voices.find((v) => v.id === wanted || v.name.toLowerCase() === wanted);
        if (found && found !== state.voice) {
          setVoiceUI(found);
          changed = true;
        }
      }
      if (changed) {
        if (!host) unlink();
        if (draft) {
          sampleDraft = draft;
          undoSample.setAttribute("aria-label", "Restore my draft");
          undoSample.hidden = false;
        } else if (!host) clearSampleDraft();
        if (state.editing) exitEdit();
        invalidateTake(true);
      }
    },
  };
}
