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
  ["draft", "Draft check", "af_heart",
    "Quick update before Friday. The launch is still on track, but I need two more days for testing. " +
    "Can we move the review to Tuesday? Hearing a draft out loud makes the clumsy parts easy to spot."],
  ["pitch", "Pitch", "am_adam",
    "ToolDrawer gives you free AI tools that run on your own device. " +
    "No uploads. No sign-up. No waiting on a server. Open it, pick a tool, and it just works."],
  ["story", "Story", "bm_george",
    "The lighthouse keeper climbed the stairs one last time. Below him, the sea was calm and silver. " +
    "He lit the lamp, sat down in his old chair, and waited for the boats to come home."],
].map(([id, label, voice, text]) => ({ id, label, voice, text }));

export const KOKORO_VOICES = [
  ["af_heart", "Heart", "US", "Warm", 11, 0.84, 0.16, 0.1, 0.22, 0.3, 1.0, 523.25],
  ["af_bella", "Bella", "US", "Soft", 23, 0.66, 0.12, 0.05, 0.16, 0.2, 0.97, 587.33],
  ["af_nova", "Nova", "US", "Bright", 37, 0.92, 0.26, 0.22, 0.1, 0.46, 1.05, 783.99],
  ["af_sky", "Sky", "US", "Airy", 41, 0.6, 0.22, 0.28, 0.08, 0.38, 1.03, 880.0],
  ["am_michael", "Michael", "US", "Deep", 53, 0.95, 0.1, 0.04, 0.3, 0.16, 0.93, 329.63],
  ["am_adam", "Adam", "US", "Crisp", 67, 0.88, 0.24, 0.16, 0.2, 0.42, 1.02, 392.0],
  ["bf_emma", "Emma", "UK", "Clear", 71, 0.8, 0.18, 0.11, 0.24, 0.34, 0.99, 659.25],
  ["bm_george", "George", "UK", "Classic", 89, 0.9, 0.14, 0.07, 0.32, 0.26, 0.95, 440.0],
].map(([id, name, reg, tone, seed, base, varr, rough, fall, syl, rate, hz]) =>
  ({ id, name, reg, tone, seed, base, varr, rough, fall, syl, rate, hz }));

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
const bind = (el, ev, fn, opt) => el.addEventListener(ev, fn, opt);
const setAttr = (el, k, v) => el.setAttribute(k, v);
const ce = tag => document.createElement(tag);
const wholeSec = s => Math.max(0, Math.floor((Number.isFinite(s) ? s : 0) + 1e-6));

function fmtSec(s) {
  const m = (s / 60) | 0, r = s % 60;
  return m + ":" + (r < 10 ? "0" : "") + r;
}

function fmt(s) {
  return fmtSec(wholeSec(s));
}

const WS_RE = /\s{2,}|[^\S ]/g;
const SENT_END_RE = /[.!?]+["'”’)\]]*(?= |$)/g;
const ASCII_ALNUM_RE = /[A-Za-z0-9]/;
const HAS_SPOKEN_RE = /[\p{L}\p{N}]/u;
const TIMING_KEYS = ["load_ms", "import_ms", "init_ms", "download_ms", "verify_ms", "transfer_kb", "mirror_fallback", "threads"];

const normalizeText = s => s.replace(WS_RE, " ").trim();

function mulberry32(a) {
  a = ((a | 0) + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function wordLen(w) {
  let n = 0;
  for (let i = 0; i < w.length; i++) {
    const c = w.charCodeAt(i);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 39) n++;
  }
  return n || 1;
}

function noise(i, s) {
  const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// Bound long unpunctuated text before Kokoro's tokenizer truncates it.
// Prefer word boundaries and keep Unicode code points intact.
export function splitSentences(text) {
  // Do not turn a decimal, a domain or an email address into separate utterances.
  const clean = normalizeText(text);
  if (!clean) return [];
  const out = [];
  const emit = (a, b) => {
    if (b > a && clean.charCodeAt(b - 1) === 32) b--;
    if (b > a) {
      const part = clean.slice(a, b);
      if (ASCII_ALNUM_RE.test(part) || HAS_SPOKEN_RE.test(part)) out.push(part);
    }
  };
  const push = (from, to) => {
    if (from < to && clean.charCodeAt(from) === 32) from++;
    if (to > from && clean.charCodeAt(to - 1) === 32) to--;
    while (to - from > 220) {
      let cut = from + 220, min = from + 90;
      while (cut >= min && clean.charCodeAt(cut) !== 32) cut--;
      if (cut < min) cut = from + ((clean.charCodeAt(from + 219) & 0xfc00) === 0xd800 ? 219 : 220);
      emit(from, cut);
      from = cut + (clean.charCodeAt(cut) === 32 ? 1 : 0);
    }
    emit(from, to);
  };
  SENT_END_RE.lastIndex = 0;
  let start = 0, m;
  while ((m = SENT_END_RE.exec(clean)) !== null) {
    const idx = m.index;
    if (m[0] === "." && idx && idx + 1 < clean.length) {
      const p = clean.charCodeAt(idx - 1);
      if ((p >= 128 || (p >= 65 && p <= 90) || p === 114 || p === 115 || p === 102 || p === 116 || clean.charCodeAt(idx - 2) === 46) &&
          continuesSentence(clean.slice(Math.max(0, idx - 24), idx + 3), Math.min(idx, 24))) continue;
    }
    const end = idx + m[0].length;
    push(start, end);
    start = end;
  }
  push(start, clean.length);
  return out;
}

function computePcmPeaks(pcm, barCount) {
  const peaks = new Float32Array(barCount);
  const len = pcm ? pcm.length : 0;
  if (!len) return peaks;
  const samplesPerBar = len / barCount;
  let maxVal = 0.001;
  for (let i = 0; i < barCount; i++) {
    const start = (i * samplesPerBar) | 0;
    const end = Math.min(len, Math.max(start + 1, ((i + 1) * samplesPerBar) | 0));
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const v = pcm[j];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / (end - start));
    peaks[i] = rms;
    if (rms > maxVal) maxVal = rms;
  }
  const invMax = 1 / maxVal;
  for (let i = 0; i < barCount; i++) {
    const norm = peaks[i] * invMax;
    peaks[i] = norm < 0.02 ? 0.03 : clamp(norm ** 0.72, 0.04, 1);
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
  copyText,
  grokVoice,
  isChatGPT,
  canDownload,
  voiceLinkOpener,
}) {
  const chat = typeof __SITE_BUILD__ === "undefined" && self !== top;
  const restricted = self !== top && !canCompile();
  // Put the three demo voices first without changing the model's bank or web shortcuts.
  const featured = ["af_heart", "af_nova", "bm_george"];
  const priority = v => featured.includes(v.id) ? featured.indexOf(v.id) : featured.length;
  const bank = chat ? KOKORO_VOICES.slice().sort((a, b) => priority(a) - priority(b)) : KOKORO_VOICES;
  const voices = restricted ? bank : [...bank, ...QUICK_VOICES];
  // The tool can mount before the MCP handshake completes.
  const grok = () => restricted && grokVoice?.matches();
  // A replacement frame can select different weights after an idle reset.
  // Keep complete takes playable, but only splice sentences from this frame.
  let frameGeneration = 0;
  const engine = createEngine("voice", {
    allowIPhoneGPU: !restricted,
    frame: restricted ? signal => {
      frameGeneration++;
      return (typeof __SITE_BUILD__ === "undefined" && grok()) ? grokVoice.localWorker(signal, grokPhone()) : voiceFrame();
    } : null,
  });

  const takeCache = new Map();
  let revision = 0, playRevision = 0;
  let progressTimer;
  let pendingTouch = null;
  const MAX_TAKES = 6;

  let curVoice = voices[0],
    curText = DEFAULT_TEXT,
    curSegs = [],
    curTotal = 0,
    playT = 0,
    isPlaying = false,
    isSynth = false,
    playSpeed = 1,
    isEditing = false,
    hoverX = null,
    isDragging = false,
    activeTakeKey = null,
    activeTake = null,
    audioUnlocked = false;

  let scrubber, auditions;
  let cue = () => {};
  import("../ui/feedback.js").then(fx => {
    scrubber = new fx.Scrubber();
    cue = fx.cue;
    auditions = fx.createAuditions(assetBase, () => { pausePlayback(); device?.stop(); }, showError);
  }).catch(() => {});
  let pcm, pcmReady, pcmTake, resumeDrag;
  function ensurePcm(take) {
    if (!take) return null;
    if (pcmTake === take) return pcmReady;
    pcmTake = take;
    pcm = null;
    return (pcmReady = take.blob.slice(44).arrayBuffer().then(bytes => {
      if (activeTake === take) pcm = new Int16Array(bytes);
    }).catch(() => {}));
  }
  const audio = new Audio();
  // ChatGPT disallows blob: and data: media. Keep its finished takes on
  // the same local Web Audio clock used for streaming. Exports stay WAV.
  let stream;
  // A transport action can reschedule a Web Audio source without starting a new take.
  const played = new WeakSet();
  let mediaStart;
  function reportControl(action) {
    if (stream || activeTake) outcome("playback", "voice")(action, { rate_pct: Math.round(playSpeed * 100) });
  }
  function drained() {
    if (!stream) return;
    if (isSynth) {
      stream.stalled = performance.now();
      stream.stats.stalls++;
      reportControl("stalled");
      setPlayingVisual(false);
      playBtn.disabled = true;
      setAttr(playBtn, "aria-label", "Buffering");
      return;
    }
    reportControl("ended");
    stopStream();
    syncUI();
  }
  let queue = new SpeechQueue(drained);
  function stopStream() {
    if (!stream) return;
    queue.pause();
    stream = null;
    playT = queue.offset;
    if (activeTake) audio.currentTime = playT;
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

    <p class="note" id="v-rate" hidden style="margin:0 var(--pad);text-align:end"></p>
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
  const stageLabel = $("#v-stageLabel");
  const reader = $("#v-reader");
  const follow = followWords(reader);
  const editor = $("#v-editor");
  const editBtn = $("#v-editBtn");
  const deckLeft = $("#v-deckLeft");
  const deckHeader = $(".deck-top");
  const cancelBtn = $("#v-cancel");
  const timeEl = $(".time");
  function scriptId(text = curText.trim()) {
    return text === DEFAULT_TEXT ? "radio" : SAMPLES.find(s => s.text === text)?.id;
  }
  const modelSelect = $("#v-model");
  const autoOpt = modelSelect.querySelector('[value="auto"]');
  const options = $("#v-options");
  options.onclick = () => {
    modelSelect.hidden = !modelSelect.hidden;
    setAttr(options, "aria-expanded", String(!modelSelect.hidden));
  };
  let choice, clearing, preferenceRevision = 0, trialEligible = false, trialSpent = false;
  async function prepareChoice(override) {
    trialEligible = false;
    const token = ++preferenceRevision;
    if (clearing) await clearing;
    if (token !== preferenceRevision) return;
    if (curVoice.quick) {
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
    autoOpt.disabled = !saved;
    if (!engine.ready && !isSynth) showVoiceStatus();
  }
  function showVoiceStatus() {
    container.dataset.backend = engine.ready ? (restricted && grok() ? "JavaScript" : engine.backend) : "";
    onStatusHtml?.(engine.ready ? "Ready on this device" : deferVoiceDownload() ? "Play to download" : "On this device");
  }
  bind(modelSelect, "change", () => {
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
  const wavBtn = $("#v-wavBtn"), rateNote = $("#v-rate");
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
  const head = chat && ce("i");
  const errEl = $("#v-err");
  const examples = $("#v-examples");
  const chips = $("#v-chips");
  if (chat) {
    // Keep the script itself editable, with secondary actions out of its way.
    const actions = editBtn.parentElement;
    head.id = "v-head";
    head.hidden = true;
    waveBox.append(head);
    editor.rows = 1;
    actions.id = "v-actions";
    actions.hidden = true;
    editBtn.remove();
    // Keep actions in place through blur so the tap that leaves the editor
    // still reaches its target, including on touch screens.
    const stage = actions.closest(".stage");
    const closeActions = () => {
      if (!chips.hidden) examples.click();
      actions.hidden = true;
    };
    bind(editor, "focus", () => { actions.hidden = false; });
    bind(document, "click", event => {
      // Let listeners switch examples while audio loads or plays.
      if (!chips.hidden && playBtn.contains(event.target)) return;
      if (!actions.hidden && !stage.contains(event.target)) closeActions();
    });
    bind(stage, "keydown", event => {
      if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) closeActions();
    });
    sendBtn.firstElementChild.textContent = "Send text to chat";
    reader.tabIndex = 0;
    setAttr(reader, "role", "button");
    reader.title = "Edit script";
    setAttr(reader, "aria-description", "Activate to edit the entire script.");
    setAttr(sendBtn, "aria-label", sendBtn.firstElementChild.textContent);
    // Closing the editor on focus transfer moves Play out from under a tap.
    // Let the click handler finish editing after the button receives the click.
    bind(playBtn, "mousedown", event => {
      if (event.button === 0 && isEditing) event.preventDefault();
    });
    bind(editor, "blur", exitEdit);
  }
  examples.onclick = () => {
    chips.hidden = !chips.hidden;
    setAttr(examples, "aria-expanded", String(!chips.hidden));
  };
  const chipPairs = Array.from(container.querySelectorAll(".chip[data-sample]"), c => [c, SAMPLES.find(x => x.id === c.dataset.sample), "false"]);

  const alternate = $("#v-alternate");
  const altReason = $("#v-alternate .reason");
  const altRetry = alternate.querySelector(".retry");
  const deck = $(".deck"), transport = $(".transport");
  let device, chatDraft;
  function grokPhone() {
    return grok() && (/iPhone/.test(navigator.userAgent) || navigator.platform === "iPhone");
  }
  function alternatePlayback(show, error) {
    alternate.hidden = !show;
    deck.hidden = transport.hidden = show;
    syncSpeedHint();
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
      const phone = grokPhone();
      recordBlock("voice", code);
      altReason.textContent = message;
      if (phone) {
        $(".stage").before(alternate);
        const listen = alternate.querySelector(".preview");
        listen.classList.remove("primary");
        alternate.prepend(alternate.querySelector(".browser"), listen);
        altRetry.textContent = "Try selected voice";
      }
      device ??= deviceSpeech(alternate, {
        article: phone,
        track() {
          const start = performance.now();
          const finish = begin("voice", "script", {fallback:true, model:"device"});
          const report = outcome("playback", "voice");
          return {finish, play:action => report(action, {player:"device", ms:Math.round(performance.now()-start)})};
        },
        draft: () => curText,
        splitSentences, copyText,
        chatDraft: () => chatDraft,
        narrator: () => curVoice,
        voiceLinkOpener,
        browserLink,
        retry() {
          alternatePlayback(false);
          playBtn.focus();
          togglePlay();
        },
      });
      device.reset();

      onStatusHtml?.(phone ? "On this iPhone" : "Text to Speech unavailable");
      if (!phone) altRetry.focus({ preventScroll: true });
    } else {
      showVoiceStatus();
      syncDeckHeader();
    }
    buildReader();
  }

  function syncChips(cur = normalizeText(curText)) {
    for (let i = 0; i < chipPairs.length; i++) {
      const pair = chipPairs[i];
      const next = pair[1] && pair[1].text === cur ? "true" : "false";
      if (pair[2] !== next) {
        pair[2] = next;
        setAttr(pair[0], "aria-pressed", next);
      }
    }
  }

  function takeKeyFor(voiceId, text, normalized) {
    return `${modelSelect.value}::${voiceId}::${normalized ?? normalizeText(text)}`;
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
    const v = curVoice;
    const sents = splitSentences(curText);
    const segs = new Array(sents.length);
    const invRate = 1 / (CPS * v.rate);
    const seedBase = v.seed * 7919;
    let t = 0.14;
    for (let i = 0; i < sents.length; i++) {
      const s = sents[i];
      const words = s.split(" ");
      const start = t;
      const ws = new Array(words.length);
      const sentSeed = seedBase + i * 131;
      for (let j = 0; j < words.length; j++) {
        const w = words[j];
        const len = wordLen(w);
        const d = (len + 2.4) * invRate;
        const r = mulberry32(sentSeed + j * 17 + len);
        const amp = clamp(v.base * (1 - v.varr + 2 * v.varr * r) * (0.86 + Math.min(len, 9) * 0.02), 0.16, 1);
        ws[j] = { start: t, end: t + d, amp, syl: Math.max(1, Math.round(len / 3)), text: w };
        const last = w.charCodeAt(w.length - 1);
        t += d + (last === 44 || last === 59 || last === 58 ? 0.16 : 0);
      }
      segs[i] = { start, end: t, words: ws, text: s };
      t += i < sents.length - 1 ? 0.42 : 0.2;
    }
    curSegs = segs;
    curTotal = segs.length ? t : 0;
  }

  function buildRealSegment(seg) {
    const words = seg.text.split(" ");
    const n = words.length;
    const weights = new Float64Array(n);
    let totalWeight = 0;
    for (let i = 0; i < n; i++) {
      const wt = wordLen(words[i]) + 1.8;
      weights[i] = wt;
      totalWeight += wt;
    }
    const scale = Math.max(0.05, seg.end - seg.start) / (totalWeight || 1);
    let cursor = seg.start;
    const ws = new Array(n);
    for (let i = 0; i < n; i++) {
      const wd = weights[i] * scale;
      ws[i] = { start: cursor, end: cursor + wd, text: words[i] };
      cursor += wd;
    }
    return { ...seg, words: ws };
  }

  function buildRealSegments(segMeta) {
    return segMeta.map(buildRealSegment);
  }

  // ---------- Reader ----------
  let lastIdx = -1;
  let lastOn = -1;
  let lastStageLabel = "";

  function buildReader(sync = true) {
    reader.textContent = "";
    reader.scrollTop = 0;
    const hasAudio = Boolean(activeTake);
    reader.classList.toggle("preview-only", !hasAudio);
    const heading = hasAudio ? "Follow along" : "Your script";
    if (lastStageLabel !== heading) stageLabel.textContent = lastStageLabel = heading;
    lastIdx = -1;
    lastOn = -1;
    if (!curSegs.length) {
      const e = ce("span");
      e.className = "empty";
      e.textContent = "Paste any text you want to hear.";
      reader.appendChild(e);
      return;
    }
    const frag = document.createDocumentFragment();
    const labelPrefix = hasAudio ? "Jump to sentence " : "Edit sentence ";
    for (let i = 0; i < curSegs.length; i++) {
      const seg = curSegs[i];
      const s = ce("span");
      s.className = "sent";
      s.dataset.i = String(i);
      if (!chat) {
        s.tabIndex = 0;
        setAttr(s, "role", "button");
        setAttr(s, "aria-label", labelPrefix + (i + 1));
      }
      const words = seg.words;
      const wEls = new Array(words.length);
      for (let j = 0; j < words.length; j++) {
        if (j) s.appendChild(document.createTextNode(" "));
        const e = ce("span");
        e.className = "w";
        e.textContent = words[j].text;
        s.appendChild(e);
        wEls[j] = e;
      }
      seg.el = s;
      seg.wEls = wEls;
      frag.appendChild(s);
      if (i < curSegs.length - 1) frag.appendChild(document.createTextNode(" "));
    }
    reader.appendChild(frag);
    if (sync) updateReader();
  }

  function updateReader() {
    if (isEditing || !curSegs.length || !curSegs[0].el) return;
    if (!activeTake && !stream) {
      if (lastIdx >= 0) {
        const lim = Math.min(lastIdx, curSegs.length - 1);
        for (let i = 0; i <= lim; i++) curSegs[i].el.classList.remove("past", "active");
        if (lastIdx < curSegs.length && lastOn > 0) {
          const prevWEls = curSegs[lastIdx].wEls;
          for (let j = 0, wLim = Math.min(lastOn, prevWEls.length); j < wLim; j++) prevWEls[j].classList.remove("on");
        }
        lastIdx = -1;
        lastOn = -1;
      }
      return;
    }
    const t = playT + 1e-4;
    const endLimit = stream && !activeTake ? stream.parts.length : curSegs.length;
    let idx = lastIdx;
    if (!(idx >= 0 && idx < endLimit && curSegs[idx].start <= t && (idx + 1 >= endLimit || curSegs[idx + 1].start > t))) {
      let lo = 0, hi = endLimit;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (curSegs[mid].start <= t) lo = mid;
        else hi = mid;
      }
      idx = lo;
    }
    const seg = curSegs[idx];
    let on = 0;
    if (seg) {
      const words = seg.words, wLen = words.length;
      if (idx === lastIdx && lastOn >= 0 && lastOn <= wLen &&
          (!lastOn || words[lastOn - 1].start <= t) &&
          (lastOn === wLen || words[lastOn].start > t)) {
        on = lastOn;
      } else {
        let lo = 0, hi = wLen;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (words[mid].start <= t) lo = mid + 1;
          else hi = mid;
        }
        on = lo;
      }
    }
    if (idx === lastIdx && on === lastOn) return;
    follow(seg.wEls[on > 0 ? on - 1 : 0]);
    let prevOn = lastOn;
    if (idx !== lastIdx) {
      if (lastIdx >= 0 && lastOn > 0) {
        const prevWEls = curSegs[lastIdx].wEls;
        for (let j = 0, lim = Math.min(lastOn, prevWEls.length); j < lim; j++) prevWEls[j].classList.remove("on");
      }
      const lo = lastIdx < 0 ? 0 : Math.min(lastIdx, idx);
      const hi = Math.max(lastIdx, idx);
      for (let i = lo; i <= hi; i++) {
        const cl = curSegs[i].el.classList;
        cl.toggle("past", i < idx);
        cl.toggle("active", i === idx);
      }
      lastIdx = idx;
      prevOn = 0;
    }
    if (on !== prevOn) {
      const wEls = seg.wEls;
      if (on > prevOn) {
        for (let j = prevOn; j < on; j++) wEls[j].classList.add("on");
      } else {
        for (let j = on; j < prevOn; j++) wEls[j].classList.remove("on");
      }
    }
    lastOn = on;
  }

  let lastCurSec = -1, lastTotSec = -1, lastApprox = null, lastAriaNow = NaN, lastCurStr = "", lastTotStr = "";
  function updatePosition() {
    const curSec = wholeSec(playT);
    const totSec = wholeSec(curTotal);
    const approx = !activeTake && curTotal > 0;
    let timeChanged = false;
    if (curSec !== lastCurSec) {
      lastCurSec = curSec;
      curEl.textContent = lastCurStr = fmtSec(curSec);
      timeChanged = true;
    }
    if (totSec !== lastTotSec || approx !== lastApprox) {
      lastTotSec = totSec;
      lastApprox = approx;
      totEl.textContent = lastTotStr = (approx ? "≈ " : "") + fmtSec(totSec);
      timeChanged = true;
    }
    const now = Math.min(curTotal, Math.floor(playT * 10) / 10);
    if (now !== lastAriaNow) {
      lastAriaNow = now;
      setAttr(canvas, "aria-valuenow", String(now));
    }
    if (timeChanged) setAttr(canvas, "aria-valuetext", `${lastCurStr} of ${lastTotStr}`);
  }

  let lastAriaMax = NaN, lastCanvasActive = null, lastHearDisabled = null;
  function updateTime() {
    updatePosition();
    if (lastAriaMax !== curTotal) {
      lastAriaMax = curTotal;
      setAttr(canvas, "aria-valuemax", curTotal);
    }
    const active = Boolean(activeTake);
    if (lastCanvasActive !== active) {
      lastCanvasActive = active;
      canvas.tabIndex = active ? 0 : -1;
      setAttr(canvas, "aria-disabled", String(!active));
    }
    const empty = !curSegs.length && !curText.trim();
    copyBtn.disabled = empty;
    sendBtn.disabled = sending || empty;
    if (lastHearDisabled !== isSynth) {
      lastHearDisabled = isSynth;
      for (let i = 0; i < hearEls.length; i++) hearEls[i].disabled = isSynth;
    }
    playBtn.disabled = (isSynth && !stream) || !curSegs.length;
    wavBtn.hidden = (typeof __SITE_BUILD__ === "undefined" && grok()) && !canDownload?.();
    wavBtn.disabled = isSynth || !curSegs.length;
  }

  function syncDeckHeader() {
    syncSpeedHint();
    // A synthetic waveform can look like completed audio in a restricted chat.
    if (restricted) {
      waveBox.hidden = timeEl.hidden = !activeTake;
      deck.hidden = !alternate.hidden || (!isSynth && !activeTake);
    }
    const trimmed = curText.trim();
    const isScript = !isSynth && !activeTake && scriptId(trimmed);
    if (preparation?.background && !isSynth && !activeTake && !isScript) {
      reportLoading(preparation.latest);
      return;
    }
    deckHeader.hidden = !isSynth;
    deckLeft.textContent = isSynth ? "Preparing audio…" : "";
    if (!restricted && !isSynth && !activeTake && !engine.ready &&
        deferVoiceDownload() && trimmed && !isScript) {
      deckHeader.hidden = false;
      deckLeft.textContent = "First play downloads the voice";
    }
  }

  async function playTake(start, action = "started") {
    stopAudition();
    const take = activeTake;
    if (!take) return;
    const report = outcome("playback", "voice");
    const player = isChatGPT?.() ? "web_audio" : "media";
    const attempt = ++playRevision;
    if (action && !played.has(take)) action = "started";
    syncDeckHeader();
    try {
      if (typeof __SITE_BUILD__ === "undefined" && player === "web_audio") {
        await Promise.all([queue.unlock(), ensurePcm(take)]);
        if (attempt !== playRevision || take !== activeTake) return;
        if (queue.ctx?.state !== "running" || !pcm?.length || take.sampleRate !== 24000) throw Error();

        queue.offset = playT;
        if (queue.offset >= take.total) return;
        stream = { parts: [{ bytes: pcm, start: 0, end: take.total }], report:action && report, start, action, player };
        queue.start(stream.parts, playSpeed);
        setPlayingVisual(true);
        return;
      }
      const offset = audio.currentTime;
      await audio.play();
      if (attempt === playRevision && take === activeTake) {
        mediaStart = {attempt, offset, take, action, report, start};
        requestFrame();
      }
    } catch (error) {
      if (attempt !== playRevision || take !== activeTake || error.name === "AbortError") return;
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
  const STEP = chat ? 4 : 3.5;
  const BW = 2;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const MORPH = 360;
  let cw = 0;
  let ch = 0;
  let waveScale = 1;
  let hasLastPaint = false, lastPx = 0, lastHx = null, lastDragging = false;
  let dragLeft = null;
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
    if (activeTake) {
      next = computePcmPeaks(activeTake.peaks, n);
    } else {
      next = new Float32Array(n);
      const T = curTotal;
      if (!T) {
        for (let i = 0; i < n; i++) next[i] = 0.02 + noise(i, 3) * 0.015;
      } else {
        const v = curVoice, segs = curSegs, segCount = segs.length;
        const dt = T / n;
        let si = 0, wi = 0;
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) * dt;
          const nv = noise(i, v.seed);
          while (si < segCount && t >= segs[si].end) { si++; wi = 0; }
          const seg = si < segCount && t >= segs[si].start ? segs[si] : null;
          if (!seg) { next[i] = 0.02 + nv * 0.02; continue; }
          const words = seg.words, wLen = words.length;
          while (wi < wLen && t >= words[wi].end) wi++;
          const w = wi < wLen && t >= words[wi].start ? words[wi] : null;
          if (!w) { next[i] = 0.035 + nv * 0.03; continue; }
          const q = (t - w.start) / (Math.max(0.01, w.end - w.start) * 0.86);
          if (q >= 1) { next[i] = 0.04 + nv * 0.03; continue; }
          const body = Math.sin(Math.PI * q) ** 0.6;
          const syl = 1 - v.syl + v.syl * Math.abs(Math.sin(Math.PI * q * w.syl));
          const prog = (t - seg.start) / Math.max(0.01, seg.end - seg.start);
          const contour = 1 - v.fall * prog + 0.08 * Math.sin(prog * Math.PI);
          const jitter = 1 - v.rough + v.rough * 2 * nv;
          next[i] = clamp(w.amp * body * syl * contour * jitter, 0.035, 1);
        }
      }
    }
    if (morph && !reducedMotion.matches && disp.length === n) {
      from = disp.slice();
      morphStart = performance.now();
    } else {
      from = null;
      disp = next;
    }
    target = next;
    hasLastPaint = false;
    requestFrame();
  }

  function resize() {
    const r = waveBox.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    dragLeft = null;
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
    const T = curTotal || 1;
    const mid = H / 2;
    const maxH = H - 10;
    const px = curTotal ? (playT / T) * W : 0;
    const hx = hoverX;
    const sweep = isSynth && !reducedMotion.matches ? ((now / 900) % 1) * W : null;
    // Morph and sweep change bar heights. Otherwise only repaint where a
    // cursor moved, including the bars that changed color along the way.
    const hadPrev = hasLastPaint;
    const prevPx = lastPx, prevHx = lastHx, prevDrag = lastDragging;
    const canPartial = !from && sweep == null;
    hasLastPaint = canPartial;
    if (canPartial) {
      lastPx = px;
      lastHx = hx;
      lastDragging = isDragging;
    }
    let left = 0, right = W;
    const clipped = hadPrev && canPartial;
    if (clipped) {
      const moved = prevPx !== px;
      const hovered = prevHx !== hx || prevDrag !== isDragging;
      if (!moved && !hovered) return;
      left = moved ? Math.min(prevPx, px) : W;
      right = moved ? Math.max(prevPx, px) : 0;
      if (hovered) {
        left = Math.min(left, prevHx ?? 0, hx ?? 0);
        right = Math.max(right, prevHx ?? 0, hx ?? 0);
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
    let unplayed = null, preview = null, playedPath = null;
    const hasTake = Boolean(activeTake);
    const barStep = W / n, halfBW = BW / 2;
    const first = Math.max(0, Math.floor((left - BW) * n / W));
    const end = Math.min(n, Math.ceil((right + BW) * n / W));
    for (let i = first; i < end; i++) {
      const cx = (i + 0.5) * barStep;
      const x = cx - halfBW;
      let a = disp[i];
      if (sweep != null) {
        const d = Math.abs(cx - sweep);
        if (d < 70) {
          const f = 1 - d / 70;
          a = Math.min(1, a * (1 + 0.35 * f * f));
        }
      }
      const h = Math.max(BW, a * maxH);
      let p;
      if (hasTake && cx <= px) p = (playedPath ??= new Path2D());
      else if (hx != null && cx <= hx) p = (preview ??= new Path2D());
      else p = (unplayed ??= new Path2D());
      if (chat) {
        const rows = Math.round(h / 6);
        for (let j = -rows; j <= rows; j++) {
          const y = mid + 3 * j;
          p.moveTo(cx + 1.2, y);
          p.arc(cx, y, 1.2, 0, Math.PI * 2);
        }
      } else rr(p, x, mid - h / 2, BW, h, halfBW);
    }
    if (unplayed) {
      ctx.fillStyle = chat ? "#999" : hasTake ? "#ad89b4" : "#dbb1f5";
      ctx.fill(unplayed);
    }
    if (preview) {
      ctx.fillStyle = "#f3f1ecac";
      ctx.fill(preview);
    }
    if (playedPath) {
      ctx.fillStyle = chat ? "#fff" : "#e9bdff";
      ctx.fill(playedPath);
    }

    // Sentence boundary ticks (binary search first visible tick)
    if (curSegs.length > 1) {
      const scale = W / T;
      let lo = 1, hi = curSegs.length;
      if (left > 0) while (lo < hi) {
        const midI = (lo + hi) >>> 1;
        if (curSegs[midI].start * scale < left - 1.5) lo = midI + 1;
        else hi = midI;
      }
      ctx.fillStyle = "rgba(243,241,236,0.16)";
      for (; lo < curSegs.length; lo++) {
        const x = Math.round(curSegs[lo].start * scale) - 0.5;
        if (x > right) break;
        if (x + 1 >= left) {
          ctx.fillRect(x, 0, 1, 3);
          ctx.fillRect(x, H - 3, 1, 3);
        }
      }
    }

    // Hover cursor
    if (hx != null && !isDragging) {
      ctx.fillStyle = "rgba(243,241,236,0.45)";
      ctx.fillRect(Math.round(hx) - 0.5, 3, 1, H - 6);
    }

    // Keep the chat playhead outside the canvas grayscale filter.
    if (chat) {
      const show = !!curTotal && (hasTake || playT > 0);
      if (show && head.hidden) head.hidden = false;
      if (!show && !head.hidden) head.hidden = true;
      if (show) head.style.transform = "translateX(" + clamp(px - 1.5, 0, W - 3) + "px)";
    } else if (curTotal && (hasTake || playT > 0)) {
      const x = clamp(px, 1, W - 1);
      const width = isDragging ? 5 : 3;
      ctx.fillStyle = "#ff632b";
      ctx.fillRect(clamp(x - width/2, 0, W-width), 0, width, H);
    }
    if (clipped) ctx.restore();
  }

  // ---------- Frame loop ----------
  let raf = 0;
  function requestFrame() {
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function frame(now) {
    raf = 0;
    let again = false;
    if (isPlaying && (activeTake || stream)) {
      playT = stream ? queue.time : clamp(audio.currentTime || 0, 0, curTotal);
      // A scheduled source is not playing yet. Observe the audio clock first.
      if (!stream && mediaStart?.attempt === playRevision && playT > mediaStart.offset) {
        const {take, action, report, start} = mediaStart;
        mediaStart = null;
        played.add(take);
        report(action, {player:"media", ms: start == null ? undefined : Math.round(performance.now() - start)});
      }
      if (stream?.report && playT > queue.offset) {
        if (activeTake) played?.add(activeTake);
        stream.report(stream.action, { player: stream.player, ms: stream.start == null ? undefined : Math.round(performance.now() - stream.start) });
        stream.report = null;
      }
      // Leave control states and keyboard order alone while the playhead moves.
      updateReader();
      updatePosition();
      again = true;
    } else if (isSynth && !reducedMotion.matches) {
      again = true;
    }
    if (from) {
      const k = clamp((now - morphStart) / MORPH, 0, 1);
      const e = 1 - (1 - k) ** 3;
      for (let i = 0; i < disp.length; i++) disp[i] = from[i] + (target[i] - from[i]) * e;
      if (k >= 1) from = null;
      else again = true;
    }
    draw(now);
    if (again) requestFrame();
  }

  function setPlayingVisual(on) {
    if (on && !queue.playing && (isSynth || audio.src !== activeTake?.url || audio.paused)) return;
    isPlaying = on;
    playBtn.classList.toggle("is-playing", on);
    setAttr(playBtn, "aria-label", on ? "Pause" : "Play");
    appEl.classList.toggle("playing", on);
    requestFrame();
  }

  function setSynthesizingVisual(on) {
    isSynth = on;
    syncDeckHeader();
    cancelBtn.hidden = !on;
    playBtn.classList.toggle("is-loading", on);
    setAttr(playBtn, "aria-label", on ? "Generating audio" : "Play");
    playBtn.title = on ? "Generating audio" : "Play or pause (Space)";
    appEl.classList.toggle("synthesizing", on);
    onBusyChange?.(on);
    updateTime();
    requestFrame();
  }

  function unlockAudioGesture() {
    if (audioUnlocked) return;
    try {
      audio.src = SILENT_WAV_URI;
      // Let this one-frame clip finish. A delayed pause could stop the real take.
      audio.play().then(() => { audioUnlocked = true; }).catch(() => {});
    } catch {
      // ignore
    }
  }

  bind(cancelBtn, "click", cancelSynthesis);

  // Keep one script-free model load across quick sample changes. Actual
  // synthesis and explicit cancellation never wait for the next interaction.
  let preparation, releaseTimer, clipRequest, warmTimer;
  // Speech for the start of a chat's script, rendered before Play. Kept in
  // memory only, for the same text, voice and model, and used at most once.
  let ahead = null;
  // Keep only the currently selected example decoded. A tap during the
  // fetch joins it. Never request an asset derived from a user's draft.
  let preload;
  function discardRecording() {
    preload?.controller.abort();
    preload = null;
  }
  function preloadExample() {
    const text = curText.trim();
    const script = scriptId(text);
    if (!script || container.hidden || document.hidden || deferVoiceDownload() ||
        activeTake || isSynth || (!isStandalone() && !isConnected?.())) return;
    const voice = curVoice.id;
    if (preload?.voice === voice && preload.script === script) return;
    discardRecording();
    const controller = new AbortController();
    const entry = preload = { voice, script, controller };
    entry.pending = recordedSpeech(voice, script, curSegs.length || splitSentences(text).length, controller).then(clips => {
      if (preload === entry && !clips) preload = null;
      entry.clips = clips;
      return clips;
    });
  }

  function reportLoading(event = {}) {
    if (preparation?.background && (activeTake || isSynth || scriptId())) return;
    const pct = Math.min(99, Math.round((event.mb || 0) * 100 / (event.gpu ? 326 : 92)));
    const label = event.phase === "fallback" ? "Trying another way…" :
      event.phase === "buffered-download" ? "Loading voice · 92 MB…" :
      pct ? "Loading voice · " + pct + "%" : "Preparing voice…";
    deckHeader.hidden = false;
    cancelBtn.hidden = false;
    setProgress(isSynth ? pct * 0.45 : pct, label);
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
    const input = { prepare: true };
    if (curVoice.quick) input.quick = curVoice.quick;
    else if (restricted && curText.trim().length <= 220) input.short = true;
    load.done = engine.run(input, event => {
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
        lookAhead();
      }
    });
    return load.done;
  }
  function fallbackToCPU() {
    modelSelect.value = "small";
    recordVoiceSpeed("fallback");
  }
  // Chat text arrives before Play. Once the model is ready and idle, render
  // its first sentence exactly as Play would, with no visible change. Play
  // waits for a render in progress, then uses it if the sentence still matches.
  function lookAhead() {
    if (ahead || restricted || curVoice.quick || !engine.ready || preparation || isSynth || activeTake ||
        container.hidden || document.hidden || chatDraft === undefined || curText !== chatDraft || scriptId()) return;
    const sentences = splitSentences(curText);
    const texts = sentences.slice(0, 1);
    const voice = curVoice.id, model = modelSelect.value;
    if (!texts.length) return;
    for (const take of takeCache.values()) {
      if (take.model === model && take.voice === voice && take.segs.some(seg => seg.text === texts[0])) return;
    }
    const entry = ahead = { texts, voice, model, outs: [] };
    entry.done = (async () => {
      for (const text of texts) {
        const started = performance.now();
        const out = await engine.run({ text, voice }, event => {
          if (event.phase === "fallback") fallbackToCPU();
        });
        const compute = performance.now() - started;
        // A GPU failure moved to the CPU model. Play renders with that one.
        if (modelSelect.value !== model) return;
        entry.outs.push({ out, compute });
        recordVoiceSpeed(model, compute, out.audio.byteLength / (2 * out.sampling_rate));
        if (ahead !== entry) return;
      }
    })().catch(() => {}).finally(() => {
      if (ahead !== entry) return;
      // Drop a failure. A newer chat request may have arrived meanwhile.
      if (!entry.outs.length) ahead = null;
      else if (curText !== chatDraft || texts[0] !== splitSentences(curText)[0] || voice !== curVoice.id) {
        ahead = null;
        lookAhead();
      }
    });
  }
  function finishPreparation() {
    cancelBtn.hidden = true;
    setProgress(null);
    syncDeckHeader();
    showVoiceStatus();
  }
  function prepareOnOpen() {
    preloadExample();
    if (restricted || container.hidden || deferVoiceDownload()) return;
    if (document.hidden) {
      bind(document, "visibilitychange", prepareOnOpen, { once: true });
      return;
    }
    const selection = choice ??= prepareChoice();
    selection.then(() => {
      if (choice !== selection || container.hidden || document.hidden || (isSynth && !scriptId()) ||
          engine.ready || preparation || !alternate.hidden) return;
      prepare(reportLoading, true).catch(error => {
        if (error.name !== "AbortError" && !container.hidden && !isSynth && !preparation)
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
    } else if (isSynth || preparation) {
      const background = preparation?.background;
      preparation = null;
      engine.cancel();
      if (background && !isSynth) finishPreparation();
    }
    if (!isSynth) return;
    playT = 0;
    buildPreviewTimeline();
    if (!isEditing) buildReader();
    revision++;
    setSynthesizingVisual(false);
    setProgress(null);
    syncDeckHeader();
    showVoiceStatus();
  }

  function applyTake(key, take, morphWave = true) {
    playRevision++;
    activeTakeKey = key;
    pcm = null;
    pcmTake = null;
    activeTake = take;
    if (isChatGPT?.()) ensurePcm(take);
    curSegs = take.segs;
    curTotal = take.total;
    playT = 0;
    if (!isChatGPT?.()) audio.src = take.url;
    audio.playbackRate = playSpeed;
    audio.currentTime = 0;
    if (!isEditing) buildReader(false);
    syncDeckHeader();
    syncUI();
    computeTargets(morphWave);
  }

  function storeTake(key, take) {
    const prev = takeCache.get(key);
    if (prev) {
      URL.revokeObjectURL(prev.url);
      takeCache.delete(key);
    }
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
    const raw = curText.trim();
    if (!raw || isSynth) return null;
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
    const loadReport = outcome("voice_load", "voice");
    let loading = false, milestone = 0;
    function loadEvent(action, pct) {
      loadReport(action, {ms:Math.round(performance.now()-start), mb:stats.mb, load_pct:pct, backend:stats.backend});
    }
    let compute = 0;
    const key = takeKeyFor(curVoice.id, raw);
    const cached = takeCache.get(key);
    if (cached) {
      finish("ready",{cache:true,model:"cached",audio_s:Math.round(cached.total)});
      if (activeTakeKey !== key) applyTake(key, cached, true);
      restoreArtifact(cached);
      if (jumpToSentence !== null && curSegs[jumpToSentence]) {
        seek(curSegs[jumpToSentence].start);
      }
      if (autoPlay) {
        await playTake(start);
      }
      return cached;
    }

    showError("");
    audio.pause();
    setPlayingVisual(false);
    const selected = script && preload?.script === script && preload.voice === curVoice.id ? preload : null;
    preload = null;
    // With decoded samples the actual play() runs inside the tap, including on iOS.
    if (autoPlay && isChatGPT?.()) queue.unlock();
    else if (autoPlay && !selected?.clips) unlockAudioGesture();
    setSynthesizingVisual(true);
    clearTimeout(releaseTimer);
    const job = ++revision;
    const sentences = splitSentences(raw);
    // Start playback after the first sentence once the forecast shows the rest
    // will keep up. A script of two sentences gains as much as a longer one.
    let plan = autoPlay && !script && jumpToSentence === null && sentences.length >= 2
      ? new Forecast(sentences.map(s => s.length)) : null;
    const native = typeof __SITE_BUILD__ === "undefined" && grokPhone();
    if (native && queue instanceof SpeechQueue) {
      queue = grokVoice.nativeQueue(audio, encodeWav, drained, () => {
        if (!stream) return;
        reportControl("interrupted");
        stream.paused = true;
        playBtn.disabled = false;
        setPlayingVisual(false);
      });
    }
    const unlocking = plan && !native && queue.unlock();

    try {
      const request = script && (clipRequest = selected?.controller ?? new AbortController());
      const recording = selected?.pending ?? (script && recordedSpeech(curVoice.id, script, sentences.length, request));
      const selection = choice ??= prepareChoice();
      const clips = selected?.clips ?? await recording;
      if (job !== revision) return null;
      clipRequest = null;
      if (!clips) await selection;
      if (job !== revision) return null;
      // The engine runs one request at a time. Let a look-ahead finish first.
      const head = !clips && ahead;
      if (head) {
        ahead = null;
        await head.done;
        if (job !== revision) return null;
      }
      const voice = curVoice;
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
        if (restricted && !clips && (!engine.ready || take.frameGeneration !== frameGeneration)) continue;
        if (take.model !== model || take.voice !== voice.id || take.sampleRate !== sampleRate) continue;
        for (const seg of take.segs) reuse.set(seg.text, { take, seg });
      }
      for (let i = 0; i < sentences.length; i++) {
        const generating = () => {
          setProgress(45 + 55 * i / sentences.length, `Preparing audio · ${i + 1} of ${sentences.length}`);
          showVoiceStatus();
        };
        let resumed;
        const report = event => {
          if (job !== revision) return;
          if (grok()) stats.backend = "javascript";
          else if (typeof event.gpu === "boolean" && (!restricted || event.phase === "ready" || event.mb))
            stats.backend = event.gpu ? "webgpu" : "wasm";
          if (!loading && (event.phase === "loading" || event.phase === "buffered-download" || event.mb)) {
            loading = true;
            loadEvent("loading");
          }
          if (event.phase === "buffered-download") loadEvent("buffered");
          if (event.phase === "fallback") {
            stats.fallback = true;
            before = compute = 0;
            for (const key of TIMING_KEYS) delete stats[key];
          }
          if (event.mb) {
            stats.mb = Math.max(stats.mb,Math.round(event.mb));
            const pct = Math.min(75, Math.floor(event.mb * 4 / (event.gpu ? 326 : 92)) * 25);
            if (pct > milestone) loadEvent("progress", milestone = pct);
          }
          if (event.phase === "ready") {
            if (loading) loadEvent("ready", 100);
            loading = false;
            resumed = performance.now();
            for (const k of TIMING_KEYS) if (event[k] != null) stats[k] = event[k];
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
        const early = !clips && !match && head && head.texts[i] === sentences[i] && head.outs[i] &&
          head.voice === voice.id && head.model === model && !voice.quick ? head.outs[i] : null;
        let before = compute;
        if (!native && !clips && !match && !early && (preparation || !engine.ready)) {
          const t = performance.now();
          await prepare(report);
          stats.load_ms ??= Math.round(performance.now() - t);
          if (job !== revision) return null;
        }
        generating();
        stats.stage = "infer";
        let out;
        if (clips) out = clips[i];
        else if (early) {
          out = early.out;
          compute += early.compute;
          // A stream can start with this sentence once the audio clock runs.
          await unlocking;
        }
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
        if (plan && sampleRate === 24000 && (native || queue.ctx)) {
          plan.record(segDur, (compute - before) / 1000, !!match);
          const part = {bytes:new Uint8Array(out.audio.buffer ?? out.audio, out.audio.byteOffset || 0, out.audio.byteLength),
            start:segMeta[i].start, end:cursorSec};
          parts.push(part);
          if (stream) {
            queue.append(part);
            if (stream.stalled && !stream.paused && (native || queue.ctx.state === "running") &&
                plan.canResume(cursorSec - queue.offset, playSpeed, stats.stalls)) {
              stats.stall_ms += Math.round(performance.now() - stream.stalled);
              reportControl("recovered");
              stream.stalled = false;
              queue.start(parts, playSpeed);
              playBtn.disabled = false;
              setPlayingVisual(true);
            }
          } else if (i < sentences.length - 1 && (native || (queue.ctx.state === "running" && plan.canStart(cursorSec,playSpeed,0)))) {
            for (let n = 0; n < i; n++) Object.assign(curSegs[n], buildRealSegment(segMeta[n]));
            queue.offset = 0;
            queue.start(parts,playSpeed);
            stream = {parts, stats, start, report:outcome("playback","voice"), player:"stream", action:"started"};
            playBtn.classList.remove("is-loading");
            playBtn.disabled = false;
            setPlayingVisual(true);
          }
          if (stream) {
            // Keep the rendered words aligned without rebuilding the reader.
            Object.assign(curSegs[i], buildRealSegment(segMeta[i]));
            curTotal = Math.max(curTotal, cursorSec);
            if (curSegs[i+1]) curSegs[i+1].start = cursorSec;
          }
        }
      }

      // Keep a compact waveform, not a full copy of the audio per cached take.
      const peaks = new Float32Array(peakOffset);
      let pos = 0;
      for (const bins of waveforms) {
        peaks.set(bins, pos);
        pos += bins.length;
      }
      let silent = true;
      if (reporting()) {
        for (let k = 0; k < peaks.length; k++) if (peaks[k] >= 0.01) { silent = false; break; }
      }
      stats.silent = silent;
      const total = cursorSec;
      stats.stage = "output";
      const wavBlob = encodeWav(chunks, sampleRate);
      const url = (typeof __SITE_BUILD__ === "undefined" && grok()) ? await grokVoice.dataAudio(wavBlob) : URL.createObjectURL(wavBlob);
      if (job !== revision) return null;
      const segs = buildRealSegments(segMeta);

      const take = {
        url,
        blob: wavBlob,
        model, voice: voice.id, frameGeneration,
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

      // Release the sentence player before assigning the same element its
      // full WAV. A paused stream must remain paused at the same position.
      if (native && stream && queue.playing) {
        queue.pause();
        stream.stalled = performance.now();
      }
      applyTake(finalKey, take, true);
      showVoiceStatus();
      if (stream?.stalled) stats.stall_ms += Math.round(performance.now() - stream.stalled);
      finish("ready",{...stats,model:clips ? "recording" : voice.quick ? "quick" : model,
        backend:!compute ? "other" : restricted ? (grok() ? "javascript" : stats.backend || "other") : engine.backend.toLowerCase(),
        execution:compute ? engine.execution : "unknown",
        compute_ms:Math.round(compute),audio_s:Math.round(total),chunks:sentences.length});
      onResult?.({ tool: "voice" });

      if (jumpToSentence !== null && curSegs[jumpToSentence]) {
        seek(curSegs[jumpToSentence].start);
      }
      if (stream) {
        if (queue.playing) {
          playT = queue.time;
          setPlayingVisual(true);
          if (!stream.report) played?.add(take);
        } else {
          const resume = stream.stalled && !stream.paused;
          stopStream();
          if (resume && playT < curTotal) await playTake(undefined,"resumed");
        }
      } else if (autoPlay) {
        await playTake(start);
      }
      return take;
    } catch (err) {
      if (job !== revision) return null;
      stopStream();
      if (loading) loadEvent("load_failed");
      loading = false;
      finish("failed",stats,err);
      setSynthesizingVisual(false);
      setProgress(null);
      syncDeckHeader();
      showVoiceStatus();
      if (restricted && curSegs.length) {
        const download = /download|fetch|load failed|loading stalled|network/i.test(err.message);
        alternatePlayback(true, grok() && download ? { name: "VoiceLoadError" } : err);
      } else showError(modelError(err));
      return null;
    } finally {
      if (loading) loadEvent("cancelled");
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
    isDragging = false;
    hoverX = null;
    hideTip();
    showError("");
    const normalized = normalizeText(curText);
    syncChips(normalized);
    if (!audio.paused) audio.pause();
    setPlayingVisual(false);
    container.querySelector(".td-feedback")?.remove();
    const key = takeKeyFor(curVoice.id, curText, normalized);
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
    activeTakeKey = null;
    pcm = null;
    pcmTake = null;
    scrubber?.end(false);
    activeTake = null;
    playT = 0;
    buildPreviewTimeline();
    if (!isEditing) buildReader(false);
    syncDeckHeader();
    syncUI();
    computeTargets(morphWave);
    if (preloadAllowed) preloadExample();
  }

  function seek(t, play = false) {
    playRevision++;
    const wasStreaming = Boolean(stream);
    const resume = queue.playing;
    stopStream();
    playT = clamp(t, 0, curTotal);
    if (activeTake) audio.currentTime = playT;
    if (resume || (play && audio.paused)) playTake(undefined,"seek");
    else if (activeTake && !isDragging && t > 0) reportControl("seek");
    if (isDragging && !wasStreaming) { updatePosition(); updateReader(); }
    else syncUI();
    requestFrame();
  }

  async function togglePlay() {
    stopAudition();
    if (stream) {
      reportControl(queue.playing ? "paused" : "resumed");
      if (!isSynth) return stopStream();
      if (queue.playing) {
        queue.pause();
        stream.paused = true;
      } else if (!stream.stalled) {
        queue.start(stream.parts, playSpeed);
        stream.paused = false;
      }
      setPlayingVisual(queue.playing);
      return;
    }
    if (isSynth) return;
    if (isEditing) exitEdit();

    if (!activeTake) {
      await synthesizeCurrent({ autoPlay: true });
      return;
    }
    if (audio.paused || audio.ended) {
      if (playT >= curTotal - 0.06) seek(0);
      audio.playbackRate = playSpeed;
      await playTake(undefined, played?.has(activeTake) ? (playT ? "resumed" : "replayed") : "started");
    } else {
      reportControl("paused");
      playRevision++;
      audio.pause();
    }
  }

  // Once the full WAV is seekable, let iOS play it without keeping the
  // synthesis queue alive. Never resume a paused or superseded stream.
  if (/iPhone/.test(navigator.userAgent) && !restricted && !isChatGPT?.()) {
    bind(audio, "canplay", () => {
      if (!stream || stream.paused || !queue.playing || isSynth || audio.src !== activeTake?.url ||
          !audio.seekable.length || audio.seekable.end(0) <= queue.time) return;
      stopStream();
      if (playT < curTotal) playTake(undefined, "resumed");
    });
  }
  bind(audio, "play", () => setPlayingVisual(true));
  bind(audio, "pause", () => {
    if (audio.src !== activeTake?.url || !audio.paused) return;
    setPlayingVisual(false);
    playT = clamp(audio.currentTime || 0, 0, curTotal);
    syncUI();
  });
  bind(audio, "ended", () => {
    if (audio.src !== activeTake?.url || !audio.ended) return;
    reportControl("ended");
    setPlayingVisual(false);
    playT = curTotal;
    syncUI();
  });

  const picker = keysEl.closest("details");
  const pickerSummary = picker.querySelector("summary");
  const voiceTone = voiceMeta.nextElementSibling;
  function stopAudition() { auditions?.stop(); }
  bind(picker, "toggle", () => { if (!picker.open) stopAudition(); });
  pickerSummary.onclick = () => cue(picker.open ? "close" : "open");
  bind(editBtn, "click", () => { if (isEditing) cue("done"); }, true);

  // ---------- Voices ----------
  const hearEls = [];
  const kregEls = [];
  const keysFrag = document.createDocumentFragment();
  // Nine rows of dots per voice. The preview button and the closed picker share the mark.
  function emblem(v) {
    const rows = {
      Heart:[0,102,255,255,255,126,60,24,0], Nova:[16,16,56,124,511,124,56,16,16],
      George:[0,56,198,257,313,257,198,56,0], Bella:[0,108,108,16,198,16,108,108,0],
      Sky:[0,0,24,36,194,257,254,0,0], Michael:[0,16,56,124,254,124,56,16,0],
      Adam:[16,40,68,130,257,130,68,40,16], Emma:[16,84,56,84,387,84,56,84,16],
      Luna:[0,120,28,14,14,30,190,124,0], Jasper:[0,0,68,170,273,68,170,17,0],
      Rosie:[0,56,56,198,214,198,56,56,0], Bruno:[0,0,14,28,56,112,224,0,0],
    }[v.name];
    let dots = "";
    rows?.forEach((bits,y) => {
      for (let x=0; x<9; x++) if (bits & (1<<x))
        dots += '<circle cx="'+(x*3+(v.name==="Heart"?3.5:2))+'" cy="'+(y*3+2)+'" r="1.22"/>';
    });
    return dots;
  }
  const keyEls = voices.map((v) => {
    const b = ce("button");
    b.type = "button";
    b.className = "key";
    setAttr(b, "role", "radio");
    setAttr(b, "aria-label", `${v.name}, ${v.reg}, ${v.tone}`);
    b.innerHTML =
      `<span class="krow"><i class="kled"></i><span class="kreg">${v.reg}</span></span>` +
      `<span class="kname">${v.name}</span><span class="ktone">${v.tone}</span>`;
    kregEls.push(b.querySelector(".kreg"));
    bind(b, "click", () => {
      cue("pick");
      selectVoice(v);
      picker.open = false;
      pickerSummary.focus({preventScroll:true});
    });
    if (v === QUICK_VOICES[0]) {
      const label = ce("span");
      label.className = "quick-label";
      label.textContent = "Quick voices";
      keysFrag.appendChild(label);
    }
    const row = ce("div");
    row.className = "voice-row";
    row.innerHTML = `<button type="button" class="hear" aria-pressed="false" aria-label="Hear ${v.name}">▶</button>`;
    const listen = row.firstChild;
    if (chat) {
      b.insertAdjacentHTML("afterbegin", '<svg viewBox="0 0 28 28" aria-hidden="true">'+emblem(v)+'</svg>');
      listen.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5 14 8 5 13.5Z"/><rect x="3.5" y="3.5" width="9" height="9" rx="1"/></svg>';
    }
    hearEls.push(listen);
    listen.onclick = () => auditions ? auditions.hear(v, listen) : showError("Voice previews are unavailable. Reload the page.");
    row.prepend(b);
    keysFrag.appendChild(row);
    return b;
  });
  keysEl.appendChild(keysFrag);

  let activeVoiceIdx = -1;
  function applyVoiceKey(i, on) {
    const k = keyEls[i];
    setAttr(k, "aria-checked", on ? "true" : "false");
    k.tabIndex = on ? 0 : -1;
    kregEls[i].textContent = (on ? "✓ " : "") + voices[i].reg;
  }

  function setVoiceUI(v) {
    const switchModel = curVoice.quick !== v.quick;
    curVoice = v;
    if (switchModel) {
      cancelSynthesis();
      engine.clear();
      choice = prepareChoice();
      // Skip intermediate model loads while arrowing through the picker.
      clearTimeout(warmTimer);
      warmTimer = setTimeout(prepareOnOpen, 350);
    }
    stopAudition();
    const nextIdx = voices.indexOf(v);
    if (activeVoiceIdx < 0) {
      for (let i = 0; i < keyEls.length; i++) applyVoiceKey(i, i === nextIdx);
    } else if (activeVoiceIdx !== nextIdx) {
      applyVoiceKey(activeVoiceIdx, false);
      if (nextIdx >= 0) applyVoiceKey(nextIdx, true);
    }
    activeVoiceIdx = nextIdx;
    if (chat && activeVoiceIdx >= 0) {
      const mark = keyEls[activeVoiceIdx].firstElementChild.cloneNode(true);
      setAttr(mark, "class", "v-avatar");
      pickerSummary.firstElementChild.replaceWith(mark);
    }
    voiceMeta.textContent = v.name;
    voiceTone.textContent = v.tone;
  }

  setVoiceUI(curVoice);

  function selectVoice(v) {
    narratorChosen = true;
    if (v === curVoice) return;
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

  bind(undoSample, "click", () => {
    if (!sampleDraft) return;
    unlink();
    if (isEditing) exitEdit();
    setVoiceUI(sampleDraft.voice);
    curText = editor.value = sampleDraft.text;
    hasTypedText = true;
    clearSampleDraft();
    invalidateTake();
    (chat ? reader : editBtn).focus({ preventScroll: true });
  });

  // Choosing a script is separate from Play. A new choice supersedes any pending run.
  function trySample(sample) {
    locallyEdited = true;
    unlink();
    if (isEditing) exitEdit();
    const text = curText, voice = curVoice;
    if (hasTypedText && text.trim() && text !== DEFAULT_TEXT && !SAMPLES.some((s) => s.text === text)) {
      sampleDraft = { text, voice };
      setAttr(undoSample, "aria-label", "Undo sample");
      undoSample.hidden = false;
    }
    const v = voices.find((x) => x.id === sample.voice);
    if (v && v !== curVoice) setVoiceUI(v);
    hasTypedText = false;
    curText = sample.text;
    editor.value = sample.text;
    invalidateTake(true, true);
  }

  for (const [c, s] of chipPairs) {
    if (s) bind(c, "click", () => trySample(s));
  }

  bind(keysEl, "keydown", (e) => {
    if (e.target.matches(".hear")) return;
    const i = activeVoiceIdx;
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
  let lastSpeedHint = "";
  function syncSpeedHint() {
    if (chat) return;
    const hint = curTotal
      ? `${activeTake ? "" : "≈ "}${fmt(curTotal / playSpeed)} at ${playSpeed}× · WAV stays at 1×`
      : "Playback speed";
    rateNote.hidden = playSpeed === 1 || transport.hidden || wavBtn.hidden;
    if (hint !== lastSpeedHint) {
      lastSpeedHint = hint;
      speed.title = hint;
      setAttr(speed, "aria-description", hint);
    }
  }

  setupSpeedKey(speed);
  speed.onchange = () => {
    playSpeed = Number(speed.value);
    if (!chat) rateNote.textContent = `Listening at ${playSpeed}× · WAV saves at 1×`;
    audio.playbackRate = playSpeed;
    reportControl("speed");
    if (queue.playing) {
      if (activeTake) { stopStream(); playTake(undefined,null); }
      else { queue.pause(); queue.start(stream.parts, playSpeed); }
    }
    speed.toggleAttribute("data-adjusted", playSpeed !== 1);
    syncSpeedHint();
  };

  bind(canvas, "keydown", e => {
    if (!activeTake || e.altKey || e.metaKey || e.ctrlKey) return;
    const target = { Home: 0, End: curTotal, ArrowLeft: playT - (e.shiftKey ? 5 : 1), ArrowRight: playT + (e.shiftKey ? 5 : 1),
      ArrowDown: playT - 1, ArrowUp: playT + 1 }[e.key];
    if (typeof target !== "number") return;
    e.preventDefault();
    e.stopPropagation();
    seek(target);
  });

  // ---------- Transport & Actions ----------
  bind(playBtn, "click", togglePlay);
  function flashDone(btn) {
    clearTimeout(btn._t);
    btn.classList.remove("done");
    void btn.offsetWidth;
    btn.classList.add("done");
    btn._t = setTimeout(() => btn.classList.remove("done"), 1800);
  }

  bind(wavBtn, "click", async () => {
    let take = activeTake;
    if (!take) {
      take = await synthesizeCurrent({ autoPlay: false });
    }
    if (!take) return;
    if (await save(take.blob, `tooldrawer-${curVoice.id}.wav`) && take === activeTake) flashDone(wavBtn);
  });

  if (typeof __SITE_BUILD__ === "undefined") bind(sendBtn, "click", async () => {
    const raw = curText.trim();
    if (!raw) return;
    const revision = sendRevision;
    if (isConnected?.()) {
      showError("");
      clearTimeout(sendBtn._t);
      sendBtn.classList.remove("done");
      sending = sendBtn.disabled = true;
      const ok = await onSendToHost?.({
        tool: "read_aloud",
        summary: `ToolDrawer Text to Speech script, voice ${curVoice.name} (${curVoice.id}), ${fmt(curTotal)}:\n\n${raw}`,
        structured: {
          source: "tooldrawer",
          tool: "read_aloud",
          voice: curVoice.id,
          durationSec: Math.round(curTotal * 10) / 10,
          text: raw,
        },
      });
      sending = false;
      updateTime();
      if (revision !== sendRevision) return;
      if (ok) {
        showError("");
        flashDone(sendBtn);
      } else showError("Couldn’t send to chat. Try again or copy the script.");
    }
  });

  bind(copyBtn, "click", async () => {
    const raw = curText.trim();
    if (!raw) return;
    const revision = sendRevision;
    try {
      await copyResult(raw, "script");
      if (revision === sendRevision) flashDone(copyBtn);
    } catch {
      if (revision !== sendRevision) return;
      if (typeof __SITE_BUILD__ === "undefined" && isChatGPT?.()) {
        if (!isEditing) enterEdit();
        editor.focus();
        editor.select();
        showError("Copy blocked. Use your device’s Copy command on the selected text.");
      } else showError("Clipboard copy blocked by browser.");
    }
  });

  // ---------- Sentence jump ----------
  async function jumpSentence(idx) {

    if (!activeTake) {
      await synthesizeCurrent({ autoPlay: true, jumpToSentence: idx });
      return;
    }
    if (curSegs[idx]) {
      seek(curSegs[idx].start, true);
    }
  }

  function editPreview() {
    if (!chat && (activeTake || isSynth)) return false;
    enterEdit();
    return true;
  }
  bind(reader, "click", (e) => {
    if (editPreview()) return;
    const s = e.target.closest(".sent");
    if (!s) return;
    jumpSentence(Number(s.dataset.i));
  });
  bind(reader, "keydown", (e) => {
    const s = e.target.closest && e.target.closest(".sent");
    if ((!chat && !s) || (e.key !== "Enter" && e.key !== " ")) return;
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
    if (typeof __SITE_BUILD__ === "undefined" && grokPhone()) grokVoice.hintVoice();
    cancelSynthesis(!!preparation?.background);
    pausePlayback();
    const h = reader.offsetHeight;
    isEditing = true;
    editor.value = curText;
    editor.style.minHeight = Math.max(54, h) + "px";
    reader.hidden = true;
    editor.hidden = false;
    autosize();
    editor.focus();
    if (chat || editor.value === DEFAULT_TEXT) editor.select();
    else editor.setSelectionRange(editor.value.length, editor.value.length);
    editBtn.textContent = "Done";
    appEl.classList.add("editing");
  }

  function exitEdit() {
    if (!isEditing) return;
    isEditing = false;
    editor.hidden = true;
    reader.hidden = false;
    editBtn.textContent = "Edit text";
    appEl.classList.remove("editing");
    buildReader(false);
    syncUI();
  }

  bind(editBtn, "click", () => {
    if (isEditing) exitEdit();
    else enterEdit();
  });

  bind(editor, "input", () => {
    locallyEdited = edited = true;
    unlink();
    clearSampleDraft();
    hasTypedText = true;
    curText = editor.value;
    invalidateTake(true);
    autosize();
  });

  // ---------- Scrubbing ----------
  const xOf = (e) => clamp(e.clientX - (dragLeft !== null ? dragLeft : canvas.getBoundingClientRect().left), 0, cw);
  const tOf = (x) => (cw ? (x / cw) * curTotal : 0);
  const sampleAt = i => (pcm[activeTake.sampleRate === 24000 ? i : Math.round(i * activeTake.sampleRate / 24000)] || 0) / 32768;

  let tipShown = false, lastTipSec = -1, lastTipLeft = "";
  function showTip(x) {
    const sec = wholeSec(tOf(x));
    if (sec !== lastTipSec) {
      lastTipSec = sec;
      tip.textContent = fmtSec(sec);
    }
    const inset = tip.textContent.length * 3.5 + 5;
    const leftPx = clamp(x, inset, Math.max(inset, cw - inset)) + "px";
    if (leftPx !== lastTipLeft) {
      lastTipLeft = leftPx;
      tip.style.left = leftPx;
    }
    if (!tipShown) {
      tipShown = true;
      tip.classList.add("show");
    }
  }
  function hideTip() {
    if (tipShown) {
      tipShown = false;
      tip.classList.remove("show");
    }
  }


  function beginDrag(e) {
    resumeDrag = queue.playing || !audio.paused;
    pausePlayback();
    isDragging = true;
    dragLeft = canvas.getBoundingClientRect().left;
    ensurePcm(activeTake);
    scrubber?.begin(tOf(xOf(e)), e.timeStamp, resumeDrag);
  }
  function scrub(e) {
    const x = xOf(e);
    hoverX = x;
    if (isDragging) {
      seek(tOf(x));
      if (pcm) scrubber?.move(playT, e.timeStamp, sampleAt);
    }
    showTip(x);
    requestFrame();
  }
  bind(deck, "pointerenter", () => { if (activeTake) ensurePcm(activeTake); });
  bind(deck, "pointerdown", (e) => {
    pendingTouch = null;
    if (!activeTake || !e.isPrimary || e.target.closest("button")) return;
    ensurePcm(activeTake);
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
  bind(deck, "pointermove", (e) => {
    if (!activeTake || !e.isPrimary) return;
    if (pendingTouch) {
      const dx = Math.abs(e.clientX - pendingTouch.x);
      const dy = Math.abs(e.clientY - pendingTouch.y);
      if (Math.max(dx, dy) < 6) return;
      pendingTouch = null;
      if (dy >= dx) return;
      beginDrag(e);
    }
    if (e.pointerType === "mouse" || isDragging) scrub(e);
  });
  function endDrag(e) {
    if (!e.isPrimary) return;
    if (pendingTouch) {
      pendingTouch = null;
      if (e.type === "pointerup" && activeTake) seek(tOf(xOf(e)));
    }
    if (!isDragging) return;
    isDragging = false;
    dragLeft = null;
    scrubber?.end();
    if (resumeDrag && activeTake) void playTake(undefined,"seek");
    else if (activeTake) reportControl("seek");
    if (e.pointerType !== "mouse") {
      hoverX = null;
      hideTip();
    }
    requestFrame();
  }
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) bind(deck, ev, endDrag);
  bind(deck, "pointerleave", () => {
    if (isDragging) return;
    hoverX = null;
    hideTip();
    requestFrame();
  });

  // ---------- Keyboard ----------
  // Space: play or pause anywhere outside the editor. Cmd/Ctrl + Enter: play from the editor.
  function playNow() {
    if (isSynth || isPlaying) return;
    togglePlay();
  }

  function keyboardFocused(el) {
    try {
      return el.matches(":focus-visible");
    } catch {
      return true;
    }
  }

  function onKeydown(e) {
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
        if (chat) reader.focus({preventScroll:true});
      }
      return;
    }
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT" || tg.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === " " || e.code === "Space") {
      // Keyboard users keep native Space on a focused control; mouse-focused controls hand Space to play.
      if ((tag === "BUTTON" || tag === "A" || tag === "SUMMARY") && keyboardFocused(tg)) return;
      if (tg === reader || tg.closest?.(".sent")) return;
      e.preventDefault();
      if (e.repeat) return;
      togglePlay();
    } else if (e.key === "ArrowLeft" && activeTake) {
      e.preventDefault();
      seek(playT - 5);
    } else if (e.key === "ArrowRight" && activeTake) {
      e.preventDefault();
      seek(playT + 5);
    }
  }
  bind(document, "keydown", onKeydown);

  const clearTakes = () => {
    for (const take of takeCache.values()) URL.revokeObjectURL(take.url);
    takeCache.clear();
  };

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
        onStatusHtml?.(grokPhone() ? "On this iPhone" : "Text to Speech unavailable");
        device.reset();
        return;
      }
      const selection = choice ??= prepareChoice();
      showVoiceStatus();
      if (isStandalone() || isConnected?.()) prepareOnOpen();
      // A chat names its tool after the handshake. Until then, start only a
      // model this browser has already stored. Another tool cancels it.
      else if (chat && !restricted && !deferVoiceDownload()) selection.then(() => !curVoice.quick && choice === selection && engine.warm())
        .then(() => { if (engine.ready && !isSynth && !preparation) showVoiceStatus(); });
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
      if (isEditing) exitEdit();
    },
    dispose() {
      pausePlayback();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      queue.ctx?.close();
      clearTimeout(warmTimer);
      clearTimeout(progressTimer);
      clearTimeout(releaseTimer);
      discardRecording();
      document.removeEventListener("visibilitychange", prepareOnOpen);
      document.removeEventListener("keydown", onKeydown);
      stopAudition();
      device?.dispose();
      clearSampleDraft();
      clearTakes();
      ahead = null;
      engine.clear();
    },
    hasAudioWork: () => isSynth || takeCache.size > 0,
    clearCache(deletion) {
      clearTimeout(warmTimer);
      ahead = null;
      clearing = deletion;
      preferenceRevision++;
      choice = null;
      cancelSynthesis();
      engine.clear();
      clearTakes();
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
        if (locallyEdited || isEditing) return false;
        if (narratorChosen) args = { text: args.text };
      }
      const draft = host && hasTypedText && curText.trim() && args?.text?.trim() && curText !== args.text.trim()
        ? { text: curText, voice: curVoice } : null;
      let changed = false;
      if (typeof args?.text === "string" && args.text.trim()) {
        hasTypedText = false;
        curText = args.text.trim();
        chatDraft = host ? curText : undefined;
        editor.value = curText;
        changed = true;
      }
      if (args?.voice) {
        const wanted = String(args.voice).trim().toLowerCase();
        const found = voices.find((v) => v.id === wanted || v.name.toLowerCase() === wanted);
        if (found && found !== curVoice) {
          setVoiceUI(found);
          changed = true;
        }
      }
      if (changed) {
        if (!host) unlink();
        if (draft) {
          sampleDraft = draft;
          setAttr(undoSample, "aria-label", "Restore my draft");
          undoSample.hidden = false;
        } else if (!host) clearSampleDraft();
        if (isEditing) exitEdit();
        invalidateTake(true);

        lookAhead();
      }
    },
  };
}
