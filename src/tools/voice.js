import { allowDownload } from "./model-storage.js";
import { processingMeter, showTransfer } from "../ui/components/model-progress.js";
import { playbackKeys, progressTrack, setProgressFill, flashDone, revealSendError } from "../ui/components/controls.js";
import { CUT, LINE, ENGLISH_ONLY, canRead, normalizeText, speechText, splitSentences, splitOpeningClause, unreadableNote, voiceParts } from "./voice-sentences.js";
import { KOKORO_VOICES } from "./kokoro-voices.js";
import { QUICK_VOICES } from "./quick-voices.js";
export { KOKORO_VOICES, splitSentences };

// The website's panel. The trial voices are a long list, so only a page that
// asks for them loads it.
export async function siteVoiceTool() {
  if (new URLSearchParams(location.search).get("phonon") !== "1") return createVoiceTool;
  const { PHONON_VOICES: trialVoices } = await import("./phonon-voices.js");
  return options => createVoiceTool({ ...options, trialVoices });
}
import { Forecast, SpeechQueue, atSpeed } from "./voice-stream.mjs";
import { setupSpeedKey } from "../ui/tape-keys.js";
import { Scrubber, createAuditions, cue } from "../ui/feedback.js";
import { assignExperiment } from "../ui/assignment.js";
import { reporting, begin, metric, outcome, rememberArtifact, restoreArtifact, unlinkCall, control, reportError, setBackend, inputGiven, firstValue } from "../ui/metrics.js";
import { ERROR_STAGES, COMPACT_OUTCOMES, classifyError, editShape } from "../telemetry/vocab.js";
import { cpuPolicyReason } from "../telemetry/capabilities.js";
import { markReported, wasReported } from "../telemetry/reported.js";
import { voiceFrame } from "./voice-frame.js";
import { previewBars, previewTimeline, takeBars, timedSegment } from "./voice-timeline.js";
import { voiceMark } from "./voice-mark.js";
import { TakeCache } from "./voice-takes.js";
import { encodeWav } from "./encode-wav.js";
export { encodeWav };
import { canCompile, recordBlock } from "./capabilities.js";
import { slowConnection } from "./device.js";
import { recordedSpeech } from "./voice-samples.js";
import { followWords, save, copyFocus, copyResult, focusIfLost } from "./controls.js";
import { assetBase } from "./asset-base.js";


import { createEngine, modelError, onlySmallVoiceCached, preferSmallVoice, recordVoiceSpeed, loadTitle } from "./engine.js";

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

const TIMING_KEYS = ["load_ms", "import_ms", "init_ms", "download_ms", "verify_ms", "decode_ms", "transfer_kb", "mirror_fallback", "compact", "threads", "fallback_reason"];

// Telemetry stage for a failed load or run. The engine has already set one on
// its own errors (STAGE_BY_CODE in engine.js). This names the rest.
const FRAME_ERRORS = ["FrameDenied", "VoiceFrameTimeout", "VoiceHandshakeError"];
export function voiceFailStage(err, phase) {
  try {
    if (ERROR_STAGES.includes(err?.stage)) return err.stage;
    if (FRAME_ERRORS.includes(err?.name)) return "panel";
    if (phase === "output") return "output";
    if (phase === "infer") return "model_infer";
    if (phase === "run") return "run";
  } catch {}
  return "model_session";
}

// first-script-about-boats-heart.wav: the first words, then the voice as shown.
// The name goes to the person's own folder and never into a report.
export function wavName(segs, voice) {
  const words = segs.slice(0, 5).map(seg => seg.text).join(" ").normalize("NFKD").replace(/[\p{M}'’]/gu, "").match(/[a-z0-9]+/gi) || [];
  const name = words.slice(0, 5).join("-").slice(0, 60).replace(/-$/, "") || "text-to-speech";
  return `${name}-${voice.replaceAll(" ", "-")}.wav`.toLowerCase();
}

// One closure, so every function below shares its state. List the sections with
// grep -n "^  // ---" src/tools/voice.js
export function createVoiceTool({
  container,
  appEl,
  onStatus,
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
  deviceSpeech,
  trialVoices = [], // Only from the website, at /voice?phonon=1 (siteVoiceTool).
}) {
  // ---------- Host, voices and engine ----------
  const chat = typeof __SITE_BUILD__ === "undefined" && self !== top;
  // Embedded cards without a tab hint mount Voice as a placeholder before the
  // host names the requested tool. Defer WebGPU adapter probing until the route
  // settles so non-voice visits never queue a voice/kokoro adapter event.
  let routeSettled = !chat || Boolean(typeof location === "object" && new URLSearchParams(location.search).get("tab"));
  const restricted = self !== top && !canCompile();
  // Put the three demo voices first without changing the model's bank or web shortcuts.
  const featured = ["af_heart", "af_nova", "bm_george"];
  const priority = v => featured.includes(v.id) ? featured.indexOf(v.id) : featured.length;
  const bank = chat ? KOKORO_VOICES.slice().sort((a, b) => priority(a) - priority(b)) : KOKORO_VOICES;
  const voices = restricted ? bank : [...bank, ...trialVoices, ...QUICK_VOICES];
  // The tool can mount before the MCP handshake completes.
  const grok = () => restricted && grokVoice?.matches();
  // A replacement frame can select different weights after an idle reset.
  // Keep complete takes playable, but only splice sentences from this frame.
  let frameGeneration = 0;
  // iPhones stay on the CPU. The 326 MB WebGPU session crashed the page on a
  // physical iPhone before it could report a failure; see docs/local-runtime-plan.md.
  const engine = createEngine("voice", {
    frame: restricted ? (signal, assets) => {
      frameGeneration++;
      return (typeof __SITE_BUILD__ === "undefined" && grok()) ? grokVoice.localWorker(signal, grokPhone(), assets) : voiceFrame();
    } : null,
  });

  // ---------- Shared state ----------
  const takeCache = new TakeCache();
  // `revision` moves with every run and cancel, `playRevision` with every play,
  // pause, seek and new take. After an await, compare the number you started
  // with before you touch the page. If it moved, something newer owns the page.
  let revision = 0, playRevision = 0;
  // The words of the last run, when it failed. Making them again is a retry, however it starts.
  let failedText;
  let progressTimer;
  let pendingTouch = null;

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

  const scrubber = new Scrubber();
  const auditions = createAuditions(assetBase, () => { pausePlayback(); device?.stop(); }, msg => showError(msg, "preview"));
  let pcm, pcmReady, pcmTake, resumeDrag;
  function ensurePcm(take) {
    if (!take) return null;
    if (pcmTake === take) return pcmReady;
    pcmTake = take;
    pcm = null;
    return (pcmReady = take.blob.slice(44).arrayBuffer().then(bytes => {
      if (activeTake === take) pcm = new Int16Array(bytes);
    }).catch(err => {
      if (pcmTake === take) pcmTake = null;
      failed("playback", err);
    }));
  }
  const audio = new Audio();
  // ChatGPT disallows blob: and data: media. Keep its finished takes on
  // the same local Web Audio clock used for streaming. Exports stay WAV.
  let stream;
  // A transport action can reschedule a Web Audio source without starting a new take.
  const played = new WeakSet();
  let mediaStart;
  let dragFrom, dragStarted;

  // ---------- Usage and error reports ----------
  const seconds = value => Math.min(86400, Math.round(Math.abs(value)));
  function playbackStats() {
    return { rate_pct: Math.round(playSpeed * 100), position_s:seconds(playT) };
  }
  function reportControl(action, extra) {
    if (stream || activeTake) outcome("playback", "voice")(action, { ...playbackStats(), ...extra });
  }
  function reportSeek(from) {
    if (playT !== from) reportControl("seek", {direction:playT > from ? "forward" : "backward", jump_s:seconds(playT-from)});
  }
  // A choice made before any speech stands alone. Once speech exists, it reacts to that run.
  function reportChoice(action) {
    if (stream || activeTake || isSynth) outcome("audio_control", "voice")(action);
    else metric("audio_control", action, { tool: "voice" });
  }
  // One `control` event per press, with fixed labels and counts only.
  // Never text, file names or system voice names.
  const press = (name, data) => control("voice." + name, { tool: "voice", ...data });
  const isPhonon = v => v?.engine === "phonon";
  const isAlt = v => Boolean(v?.quick || v?.engine === "phonon");
  const modelId = () => isPhonon(curVoice) ? "phonon" : curVoice.quick ? "kitten" : "kokoro";
  let knownBackend;
  function noteBackend(backend) {
    if (!backend || backend === knownBackend) return;
    knownBackend = backend;
    setBackend(backend, undefined, "voice");
  }
  // A seek by tap or key. A held key counts once, on its first press.
  function seekPress(name, from, repeat) {
    if (repeat || !activeTake) return;
    press(name, { position_s: seconds(playT), jump_s: seconds(playT - from),
      ...(playT !== from ? { direction: playT > from ? "forward" : "backward" } : {}) });
  }
  // Time to first value: speech is audible (the audio clock moved past the
  // start). Warm means the engine was ready when the person asked.
  let askedWarm;
  function heard() {
    firstValue("voice", "first_audio", { warm: askedWarm, model_id: modelId(), backend: knownBackend });
  }
  // The cancel a newer request sends to the job it replaces.
  const supersededBy = err => err?.name === "AbortError" || ["aborted", "cancelled"].includes(classifyError(err));
  function failed(stage, err, extra) {
    if (wasReported(err)) return;
    reportError(stage, err, { tool: "voice", model_id: modelId(), backend: knownBackend, ...extra });
    markReported(err);
  }

  // ---------- Streamed playback ----------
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
    if (activeTake && !isChatGPT?.()) audio.currentTime = playT;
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

  // ---------- One voice at a time ----------
  // Two cards in one chat, or two tabs, would talk over each other. The one that
  // starts says so and the others pause. The message holds nothing else. A chat
  // that keeps its cards apart does not deliver it, and both go on as before.
  let others, silenced;
  function listenForOthers() {
    if (others !== undefined) return;
    try {
      others = new BroadcastChannel("tooldrawer:speaking");
      others.unref?.();
      others.onmessage = yieldToOther;
    } catch { others = null; }
  }
  function yieldToOther() {
    if (stream && isSynth) {
      queue.pause();
      stream.paused = true;
      stream.stalled = false;
      playBtn.disabled = false;
      setPlayingVisual(false);
    } else if (isSynth) silenced = revision; // Still making the first words: finish without playing.
    else if (isPlaying) {
      pausePlayback();
      setPlayingVisual(false);
      syncUI();
    }
  }

  // ---------- Markup ----------
  // Restricted chat voices may discover a pronunciation problem mid-sentence.
  // Leave room for the note to grow below Play without moving the controls.
  const voiceNote = '<p class="note" id="v-skips" role="status" hidden></p>';
  container.innerHTML = `
    <section class="stage">
      <h2 id="v-stageLabel" class="sr-only">Your text</h2>
      <div class="script-sheet">
        <p class="reader preview-only" id="v-reader" aria-live="off"></p>
        <textarea class="editor" id="v-editor" aria-label="Text to read aloud" rows="3" spellcheck="false" placeholder="Paste any text you want to hear." hidden></textarea>
        <div class="script-actions">
          <button type="button" class="ghost edit" id="v-editBtn">Edit text</button>
          <button type="button" class="act" id="v-copyBtn" aria-label="Copy text" title="Copy text">
            <svg class="i-idle" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" fill="none" stroke-width="1.8"><rect x="8" y="8" width="13" height="13" rx="2.5"/><path d="M16 5v-.5A1.5 1.5 0 0 0 14.5 3h-10A1.5 1.5 0 0 0 3 4.5v10A1.5 1.5 0 0 0 4.5 16H5"/></svg>
            <svg class="i-done" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m4 12 5 5L20 6"/></svg>
          </button>
          <button type="button" class="act" id="v-sendBtn" aria-label="Send to chat" hidden>
            <span class="l-idle">Send</span><span class="l-done">Sent</span>
          </button>
          <button type="button" class="ghost" id="v-undoSample" aria-label="Undo sample" hidden>Undo</button>
          <button type="button" class="ghost" id="v-examples" aria-controls="v-chips" aria-expanded="false">Examples</button>
        </div>
      </div>
      ${restricted ? "" : voiceNote}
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
        <option value="fast">Graphics chip, 32 MB</option>
        <option value="small">Processor, 35 MB</option>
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
      <div class="time"><span id="v-cur">0:00</span><span id="v-rate" role="status" hidden></span><span class="tot" id="v-tot"></span></div>
      ${progressTrack("v")}
    </section>

    ${playbackKeys("v")}
    ${restricted ? '<p class="note" id="v-keep" style="font-size:14px;line-height:1.45;color:var(--soft)" hidden></p>' + voiceNote : ""}

    <section class="studio" id="v-alternate" hidden>
      <p class="note reason" role="status"></p>
      <div class="rail">
        <button type="button" class="studio-btn retry">Read aloud again</button>
        <span class="browser"></span>
        <button type="button" class="studio-btn primary preview" style="flex-basis:100%" hidden></button>
      </div>
      <p class="note instructions"></p>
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
  const meter = typeof __SITE_BUILD__ !== "undefined" ? processingMeter(deckLeft, "voice") : null;
  let finishing;
  const deckHeader = $(".deck-top");
  const cancelBtn = $("#v-cancel");
  const timeEl = $(".time");
  function scriptId(text = curText.trim()) {
    return text === DEFAULT_TEXT ? "radio" : SAMPLES.find(s => s.text === text)?.id;
  }

  // ---------- Model choice ----------
  // `modelSelect.value` is also the state: the model in use, "fast" on the GPU
  // or "small" on the CPU, whether the menu shows or not.
  const modelSelect = $("#v-model");
  const autoOpt = modelSelect.querySelector('[value="auto"]');
  const options = $("#v-options");
  options.onclick = () => {
    modelSelect.hidden = !modelSelect.hidden;
    setAttr(options, "aria-expanded", String(!modelSelect.hidden));
    if (!modelSelect.hidden) reportChoice("options_opened");
    press("options", { on: !modelSelect.hidden });
  };
  let choice, clearing, preferenceRevision = 0, trialEligible = false, trialSpent = false;
  async function prepareChoice(override) {
    trialEligible = false;
    const token = ++preferenceRevision;
    if (clearing) await clearing;
    if (token !== preferenceRevision) return;
    if (isAlt(curVoice)) {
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
      !restricted && !saved && !slowConnection() && onlySmallVoiceCached(),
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
    if (engine.ready) noteBackend(container.dataset.backend);
    onStatus?.(engine.ready ? "Ready on this device" : slowConnection() ? "Play to download" : "On this device");
  }
  bind(modelSelect, "change", () => {
    const mode = modelSelect.value;
    reportChoice({ auto: "model_auto", small: "model_small", fast: "model_fast" }[mode] || "model_changed");
    try {
      if (mode === "auto") localStorage.removeItem("tooldrawer:voice-model");
      else localStorage.setItem("tooldrawer:voice-model", mode);
    } catch {}
    cancelSynthesis();
    const selection = choice = prepareChoice(mode);
    // Record what the person asked for and what this device resolved it to.
    selection.then(() => press("model", { requested: mode, model: modelSelect.value }), () => {});
    invalidateTake();
    prepareOnOpen();
  });

  // ---------- Elements and the chat layout ----------
  const progEl = $("#v-prog");
  const progFill = $("#v-progFill");
  const curEl = $("#v-cur");
  const totEl = $("#v-tot");
  const playBtn = $("#v-playBtn");
  const speed = $("#v-speed");
  const wavBtn = $("#v-wavBtn"), rateNote = $("#v-rate");
  const sendBtn = $("#v-sendBtn");
  // These shared keys report their own `voice.*` control below. An empty label
  // keeps a tag added to the shared template from counting the same press twice.
  for (const el of [playBtn, speed, wavBtn]) setAttr(el, "data-td-control", "");
  let sending = false, copying = false, saving = false, actionRevision = 0;
  let edited = false, takes = 0, typed = false;
  let locallyEdited = false, narratorChosen = false, receivedHostInput = false;
  // Your own draft or narrator change, or any run, spends a chat request's
  // link. The host reads the count so a late copy cannot restore it.
  let changes = 0;
  const unlink = () => { changes++; unlinkCall("edited"); };
  const copyBtn = $("#v-copyBtn");
  const voiceMeta = $("#v-voiceMeta");
  const keysEl = $("#v-keys");
  const canvas = $("#v-wave");
  const ctx = canvas.getContext("2d");
  const waveBox = $("#v-waveBox");
  const tip = $("#v-tip");
  const head = chat && ce("i");
  const errEl = $("#v-err"), skipsNote = $("#v-skips");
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
    // Closing the editor on focus transfer moves transport keys out from under a tap.
    // Let the click handler finish editing after the button receives the click.
    for (const btn of [playBtn, speed, wavBtn]) {
      bind(btn, "mousedown", event => {
        if (event.button === 0 && isEditing) event.preventDefault();
      });
    }
    bind(editor, "blur", exitEdit);
  }
  examples.onclick = () => {
    chips.hidden = !chips.hidden;
    setAttr(examples, "aria-expanded", String(!chips.hidden));
    if (!chips.hidden) reportChoice("samples_opened");
    press("samples", { on: !chips.hidden });
  };
  // Escape folds the open samples and returns focus to Examples. The chat
  // panel already closes its actions row, samples included, on Escape.
  if (!chat) bind(examples.closest(".stage"), "keydown", e => {
    if (e.key !== "Escape" || chips.hidden || e.target === editor) return;
    e.preventDefault();
    examples.click();
    examples.focus({ preventScroll: true });
  });
  const chipPairs = Array.from(container.querySelectorAll(".chip[data-sample]"), c => [c, SAMPLES.find(x => x.id === c.dataset.sample), "false"]);

  // ---------- When a chat cannot play the voice ----------
  const alternate = $("#v-alternate");
  const altReason = $("#v-alternate .reason");
  const altRetry = alternate.querySelector(".retry");
  const deck = $(".deck"), transport = $(".transport");
  // Grok Bot plays the voiceover but has no way to save a file. Say where to
  // get one. The link carries no text, so the person pastes the script there.
  const keepNote = $("#v-keep");
  const cannotSave = () => typeof __SITE_BUILD__ === "undefined" && grok() && !canDownload?.();
  if (typeof __SITE_BUILD__ === "undefined") keepNote?.append("This chat can’t save audio. For a WAV, open ", browserLink(), " in your browser and paste your script.");
  function syncKeepNote() {
    // The backup player gives its own directions.
    if (keepNote) keepNote.hidden = !cannotSave() || !alternate.hidden;
  }
  let device, chatDraft;
  function grokPhone() {
    return grok() && (/iPhone/.test(navigator.userAgent) || navigator.platform === "iPhone");
  }
  function trackDevice() {
    const start = performance.now();
    const finish = begin("voice", "script", {fallback:true, model:"device"});
    failedText = undefined;
    const report = outcome("playback", "voice");
    return {finish, play:action => report(action, {player:"device", ms:Math.round(performance.now()-start)})};
  }
  function retryVoice() {
    device?.stop();
    press("retry");
    alternatePlayback(false);
    playBtn.focus();
    togglePlay();
  }

  // Chat has its own inline player and draft handoff. Only a framed site
  // without WebAssembly needs the separate preview. Never gate Retry on it.
  let previewRevision = 0;
  function detachDevice() {
    // Some hosts retain the panel after teardown, even during an import.
    previewRevision++;
    altRetry.onclick = null;
    device?.dispose();
  }
  function resetDevice() {
    // Reattach on return without losing an interrupted article's place.
    device?.attach();
    altRetry.onclick = retryVoice;
    if (device) return device.reset();
    if (typeof __SITE_BUILD__ === "undefined") {
      device = deviceSpeech(alternate, {
        article: grokPhone(), track: trackDevice, draft: () => curText,
        splitSentences, chatDraft: () => chatDraft, narrator: () => curVoice,
        voiceLinkOpener, browserLink,
      });
      return device.reset();
    }
    alternate.querySelector(".browser").replaceChildren(browserLink());
    const token = ++previewRevision;
    import("./device-speech.js").then(({ localPreview }) => {
      if (token !== previewRevision || alternate.hidden) return;
      device = localPreview(alternate, () => curText, null, null, splitSentences, trackDevice);
      device.reset();
    }, error => {
      if (token === previewRevision && !alternate.hidden) failed("network", error, { fallback: true });
    });
  }
  function alternatePlayback(show, error) {
    alternate.hidden = !show;
    deck.hidden = transport.hidden = show;
    syncKeepNote();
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
      const firstPhoneOffer = phone && !device;
      recordBlock("voice", code);
      altReason.textContent = message;
      if (firstPhoneOffer) {
        $(".stage").before(alternate);
        // Keep the changing preview label and instructions below Retry during a tap.
        alternate.querySelector(".preview").classList.remove("primary");
        alternate.prepend(alternate.querySelector(".browser"));
        altRetry.textContent = "Try selected voice";
      }
      resetDevice();

      onStatus?.(phone ? "On this iPhone" : "Text to Speech unavailable");
      if (!firstPhoneOffer) altRetry.focus({ preventScroll: true });
    } else {
      showVoiceStatus();
      syncDeckHeader();
    }
    buildReader();
  }

  // ---------- Messages and progress ----------
  function syncChips() {
    const cur = normalizeText(curText);
    for (let i = 0; i < chipPairs.length; i++) {
      const pair = chipPairs[i];
      const next = pair[1] && pair[1].text === cur ? "true" : "false";
      if (pair[2] !== next) {
        pair[2] = next;
        setAttr(pair[0], "aria-pressed", next);
      }
    }
  }

  // Say which words will be missing before anyone presses Play or saves. Grok's
  // engine also returns the words it read letter by letter with each sentence,
  // so a saved take can name them again. No other engine returns any.
  let wordHelp, wordLoad;
  function showSkips(segs = []) {
    const text = normalizeText(curText);
    if (text && text !== DEFAULT_TEXT) wordLoad ??= import("./voice-words.js").then(module => {
      wordHelp = module;
      showSkips(activeTake?.segs);
    }).catch(() => {}); // Only the note and the place in the script are missed.
    const spelled = typeof __SITE_BUILD__ === "undefined" && grokVoice?.spelledNote?.(segs.flatMap(seg => seg.spelled || []));
    const note = [text && (unreadableNote(text) || (wordHelp?.otherLanguage(text) && ENGLISH_ONLY)), spelled].filter(Boolean).join(" ");
    if (skipsNote.textContent !== note) skipsNote.textContent = note;
    skipsNote.hidden = !note;
  }

  // By its parts: the same words on other lines have other pauses.
  function takeKeyFor(voiceId, text) {
    return `${modelSelect.value}::${voiceId}::${voiceParts(text).join("\n")}`;
  }

  let errorAction;
  function showError(msg, action) {
    // A successful retry must not dismiss a different action's warning.
    if (!msg && action && errorAction !== action) return;
    errorAction = msg && action;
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
      finishing = undefined;
      meter?.reset();
      progEl.classList.remove("show");
      return;
    }
    progEl.classList.add("show");
    setProgressFill(progFill, pct);
    if (label) deckLeft.textContent = label;
  }

  function resetActions() {
    actionRevision++;
    copying = saving = false;
    for (const btn of [copyBtn, sendBtn, wavBtn]) {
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
    const starts = [];
    let sents = voiceParts(curText, starts);
    if (typeof __SITE_BUILD__ === "undefined" && grokPhone() && !scriptId()) {
      const count = sents.length;
      sents = splitOpeningClause(sents);
      if (sents.length > count) starts.splice(1, 0, CUT);
    }
    ({ segs: curSegs, total: curTotal } = previewTimeline(sents, curVoice));
    // Nothing at all, or no word this voice can read. The note under the script says which.
    nothingToSay = !sents.some(canRead);
    // Where each part begins in the script: mid-sentence, a sentence, a line or a paragraph.
    curSegs.forEach((seg, i) => { seg.begins = starts[i]; });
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
      if (i) frag.appendChild(document.createTextNode(" "));
      // Lines stay lines, as they are in the script.
      if (i && seg.begins >= LINE) for (let n = LINE; n <= seg.begins; n++) frag.appendChild(ce("br"));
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

  // ---------- Clock, keys and header line ----------
  let lastCurSec = -1, lastTotSec = -1, lastApprox = null, lastAriaNow = NaN, lastCurStr = "", lastTotStr = "";
  function updatePosition() {
    const curSec = wholeSec(playT);
    // A word or two still lasts a moment, so the estimate never reads 0:00.
    const totSec = Math.max(!activeTake && curTotal > 0 ? 1 : 0, wholeSec(curTotal));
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
      totEl.textContent = lastTotStr = (approx ? "About " : "") + fmtSec(totSec);
      timeChanged = true;
    }
    const now = Math.min(curTotal, Math.floor(playT * 10) / 10);
    if (now !== lastAriaNow) {
      lastAriaNow = now;
      setAttr(canvas, "aria-valuenow", String(now));
    }
    if (timeChanged) setAttr(canvas, "aria-valuetext", `${lastCurStr} of ${lastTotStr}`);
  }

  let nothingToSay = false, lastAriaMax = NaN, lastCanvasActive = null, lastHearDisabled = null;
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
    copyBtn.disabled = copying || empty;
    sendBtn.disabled = sending || empty;
    if (lastHearDisabled !== isSynth) {
      lastHearDisabled = isSynth;
      for (let i = 0; i < hearEls.length; i++) hearEls[i].disabled = isSynth;
    }
    playBtn.disabled = (isSynth && !stream) || nothingToSay;
    wavBtn.hidden = cannotSave();
    syncKeepNote();
    wavBtn.disabled = saving || isSynth || nothingToSay;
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
    if (finishing) return;
    deckHeader.hidden = !isSynth;
    if (meter && isSynth) return;
    deckLeft.textContent = isSynth ? "Preparing audio…" : "";
    if (!restricted && !isSynth && !activeTake && !engine.ready &&
        slowConnection() && trimmed && !isScript) {
      deckHeader.hidden = false;
      deckLeft.textContent = "First play downloads the voice";
    }
  }

  // ---------- Play a finished take ----------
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
        if (!queue.ctx) {
          const err = Object.assign(new Error("AudioContext could not be created"), { code: "audio_context_failed" });
          if (queue.unlockReported) markReported(err);
          throw err;
        }
        if (queue.ctx.state !== "running") {
          const err = Object.assign(new Error("AudioContext resume blocked"), { name: "NotAllowedError", code: "autoplay_blocked" });
          if (queue.unlockReported) markReported(err);
          throw err;
        }
        if (!pcm?.length || take.sampleRate !== 24000) {
          const err = Object.assign(new Error("audio buffer unavailable"), { code: "decode_failed" });
          if (!pcmTake) markReported(err);
          throw err;
        }

        queue.offset = playT;
        if (queue.offset >= take.total) return;
        // One part per sentence, so the queue decodes a long take as it plays,
        // not all of it on every play and seek.
        const parts = take.segs.map(seg => ({
          bytes: pcm.subarray((seg.byteOffset - 44) / 2, (seg.byteEnd - 44) / 2), start: seg.start, end: seg.end,
        }));
        stream = { parts, report:action && report, start, action, player };
        queue.start(stream.parts, playSpeed);
        setPlayingVisual(true);
        return;
      }
      const offset = audio.currentTime;
      await audio.play();
      if (attempt === playRevision && take === activeTake) {
        mediaStart = action ? {attempt, offset, take, action, report, start} : null;
        requestFrame();
      }
    } catch (error) {
      if (attempt !== playRevision || take !== activeTake || error.name === "AbortError") return;
      if (error.name === "NotAllowedError") {
        audioUnlocked = false;
        if (!error.code) error = Object.assign(new Error(error.message || "Playback blocked"), { name: "NotAllowedError", code: "autoplay_blocked" });
      }
      failed("playback", error);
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
  const WAVE = "#8b8d9a"; // The part still to play. Reads on light and dark cards.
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
    const next = activeTake ? takeBars(activeTake.peaks, n) : previewBars(curSegs, curTotal, curVoice, n);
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
      ctx.fillStyle = WAVE;
      ctx.fill(unplayed);
    }
    if (preview) {
      ctx.fillStyle = "#8a99ff";
      ctx.fill(preview);
    }
    if (playedPath) {
      ctx.fillStyle = "#3f55ff";
      ctx.fill(playedPath);
    }

    // Sentence boundary ticks (binary search first visible tick)
    // In a long script they would run together into two solid bars.
    if (curSegs.length > 1 && W / curSegs.length >= 6) {
      const scale = W / T;
      let lo = 1, hi = curSegs.length;
      if (left > 0) while (lo < hi) {
        const midI = (lo + hi) >>> 1;
        if (curSegs[midI].start * scale < left - 1.5) lo = midI + 1;
        else hi = midI;
      }
      ctx.fillStyle = "#8b8d9a59";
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
      ctx.fillStyle = WAVE;
      ctx.fillRect(Math.round(hx) - 0.5, 3, 1, H - 6);
    }

    // The chat playhead follows the light or dark theme, so CSS draws it.
    if (chat) {
      const show = !!curTotal && (hasTake || playT > 0);
      if (show && head.hidden) head.hidden = false;
      if (!show && !head.hidden) head.hidden = true;
      if (show) head.style.transform = "translateX(" + clamp(px - 1.5, 0, W - 3) + "px)";
    } else if (curTotal && (hasTake || playT > 0)) {
      const x = clamp(px, 1, W - 1);
      const width = isDragging ? 5 : 3;
      ctx.fillStyle = "#f7f7f8";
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
        report(action, {...playbackStats(), player:"media", ms: start == null ? undefined : Math.round(performance.now() - start)});
        heard();
      }
      if (stream?.report && playT > queue.offset) {
        if (activeTake) played?.add(activeTake);
        stream.report(stream.action, { ...playbackStats(), player: stream.player, ms: stream.start == null ? undefined : Math.round(performance.now() - stream.start) });
        stream.report = null;
        heard();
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

  // ---------- Playing and generating states ----------
  function setPlayingVisual(on) {
    if (on && !queue.playing && (isSynth || audio.src !== activeTake?.url || audio.paused)) return;
    if (on && !isPlaying) {
      listenForOthers();
      try { others?.postMessage("playing"); } catch {}
    }
    isPlaying = on;
    playBtn.classList.toggle("is-playing", on);
    setAttr(playBtn, "aria-label", on ? "Pause" : "Play");
    appEl.classList.toggle("playing", on);
    requestFrame();
  }

  // While a script is being made, only the sentences that are ready can be pressed.
  function pressable({ el }, on) {
    if (!el) return;
    el.style.pointerEvents = on ? "" : "none";
    el.style.cursor = on && isSynth ? "pointer" : "";
  }
  function setSynthesizingVisual(on) {
    if (on && meter) {
      finishing = undefined;
      meter.update("Preparing audio", 0);
    }
    isSynth = on;
    syncDeckHeader();
    cancelBtn.hidden = !on;
    playBtn.classList.toggle("is-loading", on);
    setAttr(playBtn, "aria-label", on ? "Generating audio" : "Play");
    playBtn.title = on ? "Generating audio" : "Play or pause (Space)";
    appEl.classList.toggle("synthesizing", on);
    reader.style.cursor = on ? "default" : "";
    for (const seg of curSegs) pressable(seg, !on);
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

  bind(cancelBtn, "click", () => {
    press("cancel");
    cancelSynthesis();
  });

  // ---------- Loading the model ----------
  // Keep one script-free model load across quick sample changes. Actual
  // synthesis and explicit cancellation never wait for the next interaction.
  let preparation, releaseTimer, clipRequest, warmTimer, aheadTimer;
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
    if (!script || isPhonon(curVoice) || container.hidden || document.hidden || slowConnection() ||
        activeTake || isSynth || (!isStandalone() && !isConnected?.())) return;
    const voice = curVoice.id;
    if (preload?.voice === voice && preload.script === script) return;
    discardRecording();
    const controller = new AbortController();
    const entry = preload = { voice, script, controller };
    entry.pending = recordedSpeech(voice, script, curSegs.length || voiceParts(text).length, controller, curVoice.gain).then(clips => {
      if (preload === entry && !clips) preload = null;
      entry.clips = clips;
      return clips;
    });
  }

  function reportLoading(event = {}) {
    const transfer = event.transfer || (event.totalMb && event.phase === "download"
      ? { received: event.mb * 1e6, total: event.totalMb * 1e6 } : null);
    if (preparation?.background && (typeof __SITE_BUILD__ !== "undefined" || activeTake || isSynth || scriptId())) return;
    if (meter) {
      deckHeader.hidden = cancelBtn.hidden = false;
      if (transfer) {
        meter.reset();
        showTransfer(deckLeft, transfer);
      } else meter.update(event.phase === "fallback" ? "Trying another way" : "Preparing model");
      return;
    }
    // Progress counts decoded model bytes, even for a compact download.
    const pct = Math.min(99, Math.round(100 * (transfer ? transfer.received / transfer.total : (event.mb || 0) / (event.gpu ? 326 : 92))));
    const label = event.phase === "fallback" ? "Trying another way…" : loadTitle({ ...event, transfer }) +
      (event.phase === "buffered-download" ? event.compressed ? " · 62 MB…" : " · 92 MB…" : pct ? " · " + pct + "%" : "…");
    deckHeader.hidden = false;
    cancelBtn.hidden = false;
    setProgress(isSynth ? pct * 0.45 : pct, label);
  }

  // Preview, website only: with ?td_device_check=1, ask what this device can do before
  // the first download of each voice model (docs/device-check-spec.md). Play stays in
  // reach, because the samples are recordings and need no model.
  let gate;
  const lookAtDevice = typeof __SITE_BUILD__ === "undefined" ? undefined : () => {
    const key = voiceMeta.dataset.engine;
    if (gate?.key === key || !/td_device_check=1/.test(location.search)) return gate?.done;
    gate?.done.then(old => old.close?.());
    gate = { key, done: import("../ui/components/device-offer.js").then(m => m.deviceGate({
      key, at: $(".deck"), next: playBtn, control: id => control(id, { tool: "voice" }),
      smaller: needs => selectVoice(QUICK_VOICES.find(v => v.quick === needs.key)),
    })).catch(() => ({})) };
    return gate.done;
  };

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
    if (isPhonon(curVoice)) input.phonon = true;
    else if (curVoice.quick) input.quick = curVoice.quick;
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

  // ---------- Early render (before Play) ----------
  // The script to render before Play. In a chat it is the text the chat sent.
  // On the website it is whatever the person has written, on a computer whose
  // GPU reads a sentence in a fraction of a second. Phones and CPUs wait for
  // Play, so an unfinished draft costs them nothing.
  const expected = () => chatDraft !== undefined || typeof __SITE_BUILD__ === "undefined" ? chatDraft
    : engine.backend === "WebGPU" && !cpuPolicyReason() ? curText : undefined;
  // Wait for a pause in typing or in stepping through voices. While this timer
  // runs, neither a finished load nor a finished render starts another.
  function lookAheadSoon() {
    clearTimeout(aheadTimer);
    if (typeof __SITE_BUILD__ !== "undefined") aheadTimer = setTimeout(() => {
      aheadTimer = null;
      lookAhead();
    }, 400);
  }
  // Once the model is ready and idle, render the start of the expected
  // script exactly as Play would, with no visible change.
  // Stop once the forecast shows Play can start at once and continue without
  // a gap, or after LOOKAHEAD_S of speech. On a fast device that is the first
  // sentence. Play stops the look-ahead after the sentence in progress and
  // uses each rendered sentence that still matches its script.
  const LOOKAHEAD_S = 30;
  function lookAhead() {
    if (aheadTimer) return;
    // A sample plays its recording. Keep the draft's speech for Undo.
    if (ahead?.settled && !scriptId() && (ahead.voice !== curVoice.id || ahead.model !== modelSelect.value ||
        ahead.texts[0] !== voiceParts(curText)[0])) ahead = null;
    if (ahead || restricted || isAlt(curVoice) || !engine.ready || preparation || isSynth || activeTake ||
        container.hidden || document.hidden || curText !== expected() || scriptId()) return;
    const texts = voiceParts(curText);
    const { id: voice, gain } = curVoice, model = modelSelect.value;
    if (!texts.length || !canRead(texts[0])) return;
    for (const take of takeCache.values()) {
      if (take.model === model && take.voice === voice && take.segs.some(seg => seg.text === texts[0])) return;
    }
    const entry = ahead = { texts, voice, model, text: curText, chat: chatDraft, runs: [], count: 0 };
    const plan = new Forecast(texts.map(s => s.length));
    const current = () => ahead === entry && !entry.stop && curText === entry.text && curText === expected() &&
      voice === curVoice.id && model === modelSelect.value && !container.hidden && !document.hidden;
    const report = err => {
      if (err?.name !== "AbortError") failed(voiceFailStage(err, engine.ready ? "infer" : "load"), err);
    };
    entry.done = (async () => {
      let rendered = 0;
      for (let i = 0; i < texts.length; i++) {
        if (i && (!current() || rendered >= LOOKAHEAD_S || plan.canStart(rendered, playSpeed, 0))) return;
        let started = performance.now();
        // A GPU failure moves to the CPU model. Play renders with that one. On the
        // website, a first sentence the CPU then reads is Play's to use.
        const result = await (entry.runs[i] = engine.run({ text: speechText(texts[i]), voice, gain }, event => {
          if (event.phase === "ready") started = Math.max(started, performance.now() - (event.overlap_ms || 0));
          if (event.phase !== "fallback") return;
          fallbackToCPU();
          if (typeof __SITE_BUILD__ !== "undefined" && !i) entry.model = modelSelect.value;
        }).then(out => modelSelect.value === entry.model ? { out, compute: performance.now() - started } : null,
          err => { report(err); return null; }));
        if (!result) return;
        entry.count++;
        const seconds = result.out.audio.byteLength / (2 * result.out.sampling_rate);
        recordVoiceSpeed(entry.model, result.compute, seconds);
        plan.record(seconds, result.compute / 1000, false);
        rendered += seconds;
      }
    })().catch(report).finally(() => {
      entry.settled = true;
      if (ahead !== entry) return;
      // Drop a failure. A newer chat request may have arrived meanwhile.
      if (!entry.count) ahead = null;
      if (chatDraft !== entry.chat || (chatDraft !== undefined && curText !== chatDraft) ||
          texts[0] !== voiceParts(curText)[0] || voice !== curVoice.id) {
        ahead = null;
        lookAhead();
      }
    });
  }

  // ---------- Load on open, and cancel ----------
  function finishPreparation() {
    cancelBtn.hidden = true;
    setProgress(null);
    syncDeckHeader();
    showVoiceStatus();
  }
  function prepareOnOpen() {
    routeSettled = true;
    preloadExample();
    if (typeof __SITE_BUILD__ !== "undefined" || restricted || container.hidden || slowConnection()) return;
    if (document.hidden) {
      bind(document, "visibilitychange", prepareOnOpen, { once: true });
      return;
    }
    const selection = choice ??= prepareChoice();
    selection.then(() => {
      if (choice !== selection || container.hidden || document.hidden || (isSynth && !scriptId()) ||
          engine.ready || preparation || !alternate.hidden) return;
      // The host applies its script just after opening the panel. Check it
      // here so a recorded example can play and save without loading a model.
      if (chat && scriptId() && !isPhonon(curVoice)) return;
      prepare(reportLoading, true).catch(error => {
        if (error?.name !== "AbortError") failed(voiceFailStage(error, "load"), error);
        if (error?.name !== "AbortError" && !container.hidden && !isSynth && !preparation) {
          onStatus?.("Press Play to retry");
          if (!activeTake && !scriptId()) {
            deckHeader.hidden = false;
            deckLeft.textContent = "Couldn’t load voice. Press Play to retry.";
          }
        }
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
    cancelRun?.();
    cancelRun = null;
    keepMade?.();
    keepMade = null;
    playT = 0;
    buildPreviewTimeline();
    if (!isEditing) buildReader();
    revision++;
    setSynthesizingVisual(false);
    setProgress(null);
    syncDeckHeader();
    showVoiceStatus();
  }

  // ---------- Takes ----------
  let made; // The voice and sentences of the last take, without its audio.
  function applyTake(key, take, morphWave = true) {
    playRevision++;
    activeTakeKey = key;
    pcm = null;
    pcmTake = null;
    activeTake = take;
    if (isChatGPT?.()) ensurePcm(take);
    curSegs = take.segs;
    made = [take.voice, take.segs];
    curTotal = take.total;
    nothingToSay = false;
    showSkips(take.segs);
    // The listener may have paused while the last sentence was still being made.
    playT = stream ? queue.time : 0;
    if (!isChatGPT?.()) {
      audio.src = take.url;
      audio.currentTime = 0;
    }
    audio.defaultPlaybackRate = audio.playbackRate = playSpeed;
    if (!isEditing) buildReader(false);
    syncDeckHeader();
    syncUI();
    computeTargets(morphWave);
  }

  // ---------- Synthesis ----------
  // Cancel keeps the sentences already made, as one more entry in the bounded
  // take cache. The next run finds them there like those of a finished take.
  const UNFINISHED = "unfinished";
  let keepMade, cancelRun;
  // The sentence with silence after it, in the waveform's own steps of 96 samples.
  function withRest(out, steps) {
    const speech = new Uint8Array(out.audio.buffer ?? out.audio, out.audio.byteOffset || 0, out.audio.byteLength);
    const audio = new Uint8Array(speech.length + steps * 192), peaks = new Float32Array(out.peaks.length + steps);
    audio.set(speech);
    peaks.set(out.peaks);
    return { ...out, audio, peaks };
  }
  // A compact waveform, not a full copy of the audio.
  function joinPeaks(waveforms, length) {
    const peaks = new Float32Array(length);
    let pos = 0;
    for (const bins of waveforms) {
      peaks.set(bins, pos);
      pos += bins.length;
    }
    return peaks;
  }

  async function synthesizeCurrent({ autoPlay = true, jumpToSentence = null } = {}) {
    stopAudition();
    const raw = curText.trim();
    if (!raw || isSynth) return null;
    if (!alternate.hidden) return null;

    if (!canRead(raw)) {
      skipsNote.hidden = true;
      showError(ENGLISH_ONLY);
      return null;
    }

    const script = scriptId(raw);
    if (typeof __SITE_BUILD__ !== "undefined" && !engine.ready && !allowDownload(voiceMeta.dataset.engine)) return null;
    // A/A calibration only. Assignment never changes model choice or starts a download.
    const assignment = reporting() && !script && trialEligible && !engine.ready && !takeCache.size
      ? assignExperiment({ experiment: "voice_startup", eligible: true, inCooldown: false, sampleFraction: 1 })
      : undefined;
    trialEligible = false;
    trialSpent = true;
    changes++;
    // Retry keeps the original wait and warm state. A sentence may have played before the failure.
    const retrying = raw === failedText;
    if (!retrying) askedWarm = !!engine.ready;
    const kind = script ? "sample" : chatDraft !== undefined && raw === chatDraft ? "prefill" : "text";
    inputGiven("voice", kind, { keep: retrying });
    const finish = begin("voice", script ? "sample" : "script", {
      warm: engine.ready, save_only: !autoPlay, retry: retrying || undefined, ...assignment,
    }, { keepResult: takeCache.size > 0 });
    failedText = undefined;
    const start = performance.now();
    const stats = {stage:"load",stalls:0,stall_ms:0,reused:0,mb:0,fallback:false,cache:false};
    // Playback continuity while this run streams: buffering stalls plus late
    // phrase joins the stream player measured. Telemetry only.
    let streamed = false;
    const stallGaps = {gaps:0,gap_ms:0,gap_max_ms:0};
    const stallGap = ms => {
      stallGaps.gaps++;
      stallGaps.gap_ms += ms;
      stallGaps.gap_max_ms = Math.max(stallGaps.gap_max_ms, ms);
    };
    const continuity = () => {
      if (!streamed) return {};
      const q = queue.gaps || {gaps:0,gap_ms:0,gap_max_ms:0};
      return {gaps:Math.min(100000,stallGaps.gaps+q.gaps), gap_ms:Math.min(86400000,stallGaps.gap_ms+q.gap_ms),
        gap_max_ms:Math.min(86400000,Math.max(stallGaps.gap_max_ms,q.gap_max_ms))};
    };
    const loadReport = outcome("voice_load", "voice");
    let loading = false, milestone = 0;
    function loadEvent(action, pct, compact) {
      loadReport(action, {ms:Math.round(performance.now()-start), mb:stats.mb || undefined, load_pct:pct, backend:stats.backend,
        compact:COMPACT_OUTCOMES.includes(compact) ? compact : undefined});
    }
    let compute = 0;
    const key = takeKeyFor(curVoice.id, raw);
    const cached = takeCache.get(key);
    if (cached) {
      finish("ready",{cache:true,model:"cached",audio_s:Math.round(cached.total)});
      if (activeTakeKey !== key) applyTake(key, cached, true);
      restoreArtifact(cached);
      if (jumpToSentence !== null && curSegs[jumpToSentence]) {
        seek(curSegs[jumpToSentence].start, false, false);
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
    let unlocking = null;
    if (autoPlay && isChatGPT?.()) unlocking = queue.unlock();
    else if (autoPlay && !selected?.clips) unlockAudioGesture();
    const retryKey = autoPlay ? playBtn : wavBtn;
    const retryFocused = document.activeElement === retryKey && keyboardFocused(retryKey);
    setSynthesizingVisual(true);
    listenForOthers();
    // Let a look-ahead finish only the sentence it is rendering.
    if (ahead) ahead.stop = true;
    clearTimeout(releaseTimer);
    const job = ++revision;
    // A save of the restored take must not complete this cancelled run.
    cancelRun = () => finish("cancelled", { ...stats, ...continuity() });
    // Reuse the exact boundaries displayed in the reader even after a late host handshake.
    const native = typeof __SITE_BUILD__ === "undefined" && grokPhone();
    const sentences = native ? curSegs.map(seg => seg.text) : voiceParts(raw);
    // After a fix, play from the sentence that changed.
    const first = autoPlay && jumpToSentence === null && wordHelp?.firstFix(sentences, curVoice.id, made) || 0;
    // Start playback after the first sentence once the forecast shows the rest
    // will keep up. A script of two sentences gains as much as a longer one.
    let plan = autoPlay && !script && jumpToSentence === null && sentences.length >= 2
      ? new Forecast(sentences.map(s => s.length)) : null;
    if (native && queue instanceof SpeechQueue) {
      // The native player replaces the Web Audio clock for good.
      queue.ctx?.close().catch(() => {});
      queue = grokVoice.nativeQueue(audio, encodeWav, drained, () => {
        if (!stream) return;
        reportControl("interrupted");
        stream.paused = true;
        playBtn.disabled = false;
        setPlayingVisual(false);
      });
    }
    if (plan && !native && !unlocking) unlocking = queue.unlock();
    let head;

    try {
      const hasRecording = script && !isPhonon(curVoice);
      const request = hasRecording && (clipRequest = selected?.controller ?? new AbortController());
      const recording = selected?.pending ?? (hasRecording && recordedSpeech(curVoice.id, script, sentences.length, request, curVoice.gain));
      routeSettled = true;
      const selection = choice ??= prepareChoice();
      const clips = selected?.clips ?? await recording;
      if (job !== revision) return null;
      clipRequest = null;
      if (!clips) await selection;
      if (job !== revision) return null;
      // The engine runs one request at a time. Take each look-ahead sentence
      // as it arrives, and wait for the look-ahead before rendering anew.
      head = !clips && ahead;
      if (head) ahead = null;
      const voice = curVoice;
      clearTimeout(progressTimer);
      if (!sentences.length) throw Object.assign(new Error("Add some words first."), { code: "empty_input" });

      const chunks = [], waveforms = [], parts = [];
      const segMeta = [];
      let sampleRate = 24000;
      let cursorSec = 0, byteOffset = 44, peakOffset = 0;
      keepMade = () => {
        const before = takeCache.get(UNFINISHED);
        // A second cancel can come before the first one's sentences are all read back.
        if (clips || !chunks.length || (before?.script === raw && before.model === model && before.segs.length > chunks.length)) return;
        const blob = encodeWav(chunks, sampleRate), peaks = joinPeaks(waveforms, peakOffset);
        takeCache.store(UNFINISHED, { script: raw, blob, model, voice: voice.id, frameGeneration,
          bytes: blob.size + peaks.byteLength, peaks, sampleRate, segs: [...segMeta] });
      };
      // Index only the existing bounded take cache. Never persist user audio.
      let model = clips ? "recording" : modelSelect.value;
      stats.requested = clips ? "recording" : isPhonon(voice) ? "phonon" : voice.quick ? "quick" : model;
      const reuse = new Map();
      for (const take of takeCache.values()) {
        if (restricted && !clips && (!engine.ready || take.frameGeneration !== frameGeneration)) continue;
        if (take.model !== model || take.voice !== voice.id || take.sampleRate !== sampleRate) continue;
        for (const seg of take.segs) reuse.set(seg.text, { take, seg });
      }
      for (let i = 0; i < sentences.length; i++) {
        const generating = fraction => {
          if (meter) {
            if (sentences.length === 1 && fraction == null) meter.update("Preparing audio", undefined, sentences[i].length);
            else meter.update("Preparing audio", (i + (fraction ?? 0)) / sentences.length);
          } else setProgress(45 + 55 * (i + (fraction ?? 0)) / sentences.length, `Preparing audio · ${i + 1} of ${sentences.length}`);
          if (fraction == null) showVoiceStatus();
        };
        let resumed;
        const report = event => {
          if (job !== revision) return;
          if (grok()) stats.backend = "javascript";
          else if (typeof event.gpu === "boolean" && (!restricted || event.phase === "ready" || event.mb))
            stats.backend = event.gpu ? "webgpu" : "wasm";
          noteBackend(stats.backend);
          if (!loading && (event.phase === "loading" || event.phase === "buffered-download" || event.mb)) {
            loading = true;
            loadEvent("loading");
          }
          if (event.phase === "buffered-download") loadEvent(event.compressed ? "compressed" : "buffered");
          if (event.phase === "fallback") {
            stats.fallback = true;
            before = compute = 0;
            for (const key of TIMING_KEYS) delete stats[key];
          }
          if (event.mb) {
            stats.mb = Math.max(stats.mb,Math.round(event.mb));
            const pct = Math.min(75, Math.floor(event.mb * 4 / (event.totalMb || (event.gpu ? 326 : 92))) * 25);
            if (event.phase !== "ready" && pct > milestone) loadEvent("progress", milestone = pct);
          }
          if (event.phase === "ready") {
            if (loading) loadEvent("ready", 100, event.compact);
            loading = false;
            resumed = performance.now() - (event.overlap_ms || 0);
            for (const k of TIMING_KEYS) if (event[k] != null) stats[k] = event[k];
          }
          if (job !== revision) return;
          if (event.phase === "synthesis") {
            generating(event.fraction);
          } else if (event.phase === "ready") {
            onCacheChanged?.();
            generating();
          } else {
            if (event.phase === "fallback" && modelSelect.value === "fast") fallbackToCPU();
            reportLoading(event);
          }
        };
        const match = reuse.get(sentences[i]);
        const pending = !clips && !match && head && head.texts[i] === sentences[i] && head.runs[i] &&
          head.voice === voice.id && head.model === model && !isAlt(voice) ? head.runs[i] : null;
        const early = pending && await pending;
        if (job !== revision) return null;
        if (head && !clips && !match && !early) {
          await head.done;
          if (job !== revision) return null;
          // The look-ahead's GPU render failed over to the CPU model.
          if (pending && modelSelect.value !== head.model) {
            stats.fallback = true;
            compute = 0;
          }
        }
        let before = compute;
        if (!native && !clips && !match && !early && (preparation || !engine.ready)) {
          const device = await lookAtDevice?.();
          if (job !== revision) return null;
          if (device?.holds) {
            cancelSynthesis();
            device.focus();
            return null;
          }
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
          // The GPU failed after Play, and the CPU read this sentence.
          if (model !== modelSelect.value) stats.fallback = true;
          // A stream can start with this sentence once the audio clock runs.
          await unlocking;
        }
        else if (match?.out) { stats.reused++; out = match.out; }
        else if (match) {
          stats.reused++;
          const { take, seg } = match;
          // Copy only the sentence so the new WAV cannot pin an evicted take.
          // Its added silence depends on what follows, so leave that behind.
          const rest = Math.round((seg.rest || 0) * take.sampleRate / 96);
          const audio = await take.blob.slice(seg.byteOffset, seg.byteEnd - rest * 192).arrayBuffer();
          out = { audio, peaks: take.peaks.subarray(seg.peakOffset, seg.peakEnd - rest), sampling_rate: take.sampleRate, spelled: seg.spelled };
        } else {
          const started = performance.now(), text = speechText(sentences[i]);
          const input = isPhonon(voice)
            ? { text, voice: { id: voice.id, file: voice.file, sha256: voice.sha256 }, phonon: true }
            : voice.quick
              ? { text, voice: voice.speaker, quick: voice.quick, gain: voice.gain }
              : { text, voice: voice.id, gain: voice.gain };
          out = await engine.run(input, report);
          compute += performance.now() - Math.max(started, resumed || 0);
          if (job === revision && model === modelSelect.value && !restricted && !isAlt(voice))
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
        // Not after the last sentence, nor inside one that was cut for its length.
        const rest = voice.rest && i < sentences.length - 1 && curSegs[i + 1]?.begins !== CUT ? voice.rest : 0;
        if (rest) out = withRest(out, Math.round(rest * sampleRate / 96));
        const segDur = out.audio.byteLength / 2 / sampleRate;
        chunks.push(out.audio);
        waveforms.push(out.peaks);
        const byteEnd = byteOffset + out.audio.byteLength, peakEnd = peakOffset + out.peaks.length;
        segMeta.push({ text: sentences[i], begins: curSegs[i]?.begins, start: cursorSec, end: cursorSec + segDur,
          byteOffset, byteEnd, peakOffset, peakEnd, spelled: out.spelled, ...(rest && { rest }) });
        if (out.spelled) showSkips(segMeta);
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
              const stall_ms = Math.round(performance.now() - stream.stalled);
              stats.stall_ms += stall_ms;
              stallGap(stall_ms);
              reportControl("recovered", {stall_ms});
              stream.stalled = false;
              queue.start(parts, playSpeed);
              playBtn.disabled = false;
              setPlayingVisual(true);
            }
          } else if (i >= first && i < sentences.length - 1 && silenced !== job && (native || queue.ctx.state === "running") && plan.canStart(cursorSec - segMeta[first].start,playSpeed,0)) {
            for (let n = 0; n < i; n++) {
              Object.assign(curSegs[n], timedSegment(segMeta[n]));
              pressable(curSegs[n], true);
            }
            queue.offset = segMeta[first].start;
            queue.resetGaps?.();
            streamed = true;
            queue.start(parts,playSpeed);
            stream = {parts, stats, start, report:outcome("playback","voice"), player:"stream", action:"started"};
            playBtn.classList.remove("is-loading");
            playBtn.disabled = false;
            setPlayingVisual(true);
          }
          if (stream) {
            // Keep the rendered words aligned without rebuilding the reader.
            Object.assign(curSegs[i], timedSegment(segMeta[i]));
            pressable(curSegs[i], true);
            curTotal = Math.max(curTotal, cursorSec);
            if (curSegs[i+1]) curSegs[i+1].start = cursorSec;
          }
        }
      }

      // Never leave a look-ahead render running into the next request.
      if (head) await head.done;
      if (job !== revision) return null;

      const peaks = joinPeaks(waveforms, peakOffset);
      let silent = true;
      if (reporting()) {
        for (let k = 0; k < peaks.length; k++) if (peaks[k] >= 0.01) { silent = false; break; }
      }
      stats.silent = silent;
      const total = cursorSec;
      stats.stage = "output";
      const wavBlob = encodeWav(chunks, sampleRate);
      const segs = segMeta.map(timedSegment);
      const url = (typeof __SITE_BUILD__ === "undefined" && grok()) ? await grokVoice.dataAudio(wavBlob) : URL.createObjectURL(wavBlob);
      // A newer request owns the player now. Release this take's object URL.
      if (job !== revision) {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
        return null;
      }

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
      keepMade = null;
      if (takeCache.get(UNFINISHED)?.script === raw) takeCache.delete(UNFINISHED);
      takeCache.store(finalKey, take);
      rememberArtifact(take);
      stats.edited = edited;
      stats.regenerated = takes++ > 0;
      edited = false;
      // Let the fill reach 100% without delaying playback or the WAV handoff.
      if (meter && !clips) {
        const paint = meter.finish();
        finishing = paint;
        paint?.then(() => {
          if (finishing !== paint) return;
          finishing = undefined;
          syncDeckHeader();
        });
      }
      setSynthesizingVisual(false);
      if (clips) setProgress(null);
      else if (!meter) {
        setProgress(100);
        progressTimer = setTimeout(() => setProgress(null), 420);
      }

      // Release the sentence player before assigning the same element its
      // full WAV. A paused stream must remain paused at the same position.
      const switching = native && stream && queue.playing;
      if (switching) queue.pause();
      // An advancing stream and its complete WAV are the same playback.
      // A routine handoff is neither a stall nor a second user start.
      if (stream && !stream.report) played.add(take);
      applyTake(finalKey, take, true);
      showVoiceStatus();
      if (stream?.stalled) {
        const stall_ms = Math.round(performance.now() - stream.stalled);
        stats.stall_ms += stall_ms;
        stallGap(stall_ms);
      }
      // A warm run never sees a ready event, so take the file that served
      // the loaded Kokoro model from the engine.
      const compact = clips || voice.quick ? undefined : stats.compact ?? engine.compact;
      finish("ready",{...stats,...continuity(),model:clips ? "recording" : isPhonon(voice) ? "phonon" : voice.quick ? "quick" : model,
        compact:COMPACT_OUTCOMES.includes(compact) ? compact : undefined,
        // `none`: a cached take or a recording, so nothing ran on any backend.
        backend:!compute ? "none" : restricted ? (grok() ? "javascript" : stats.backend || "other") : engine.backend.toLowerCase(),
        execution:compute ? engine.execution : "unknown",
        // Percent of real time. Only fresh, uninterrupted synthesis has a comparable denominator.
        generation_pct:compute > 0 && !stats.reused && !stats.fallback && !clips
          ? Math.min(1000000, Math.round(total * 100000 / compute)) : undefined,
        compute_ms:Math.round(compute),audio_s:Math.round(total),chunks:sentences.length});
      onResult?.(true);

      if (!stream && first) jumpToSentence = first;
      if (jumpToSentence !== null && curSegs[jumpToSentence]) {
        seek(curSegs[jumpToSentence].start, false, false);
      }
      if (stream) {
        if (queue.playing) {
          playT = queue.time;
          setPlayingVisual(true);
        } else {
          const resume = (switching || stream.stalled) && !stream.paused;
          const streamStart = stream.report ? stream.start : undefined;
          stopStream();
          if (resume && playT < curTotal) await playTake(streamStart, switching && played.has(take) ? null : "resumed");
        }
      } else if (autoPlay && silenced !== job) {
        await playTake(start);
      }
      return take;
    } catch (err) {
      // Leave the engine idle for a retry.
      if (head) await head.done;
      const stage = voiceFailStage(err, stats.stage === "output" ? "output" : !sentences.length ? "run" :
        loading || !engine.ready ? "load" : "infer");
      if (job !== revision) {
        // A newer request owns the page, so the person sees nothing. A job that
        // really failed (not the cancel that superseded it) still ends failed.
        if (!supersededBy(err)) {
          failed(stage, err, { fallback: stats.fallback });
          finish("failed", stats, err);
        }
        return null;
      }
      // Report the original error before it becomes a sentence for the person.
      failed(stage, err, { fallback: stats.fallback });
      stopStream();
      showSkips();
      if (loading) loadEvent("load_failed");
      loading = false;
      finish("failed",stats,err);
      failedText = raw;
      setSynthesizingVisual(false);
      setProgress(null);
      syncDeckHeader();
      showVoiceStatus();
      if (restricted && curSegs.length) {
        const download = /download|fetch|load failed|loading stalled|network/i.test(err.message);
        alternatePlayback(true, grok() && download ? { name: "VoiceLoadError" } : err);
      } else {
        const standalone = Boolean(isStandalone());
        showError(modelError(err, standalone || "linked", "voice"));
        if (retryFocused && (standalone || !autoPlay)) focusIfLost(retryKey);
        if (!standalone) {
          if (browserLink) errEl.append(" Open ", browserLink(), " to try in a browser.");
          if (curSegs.length) {
            const retry = ce("button");
            retry.type = "button";
            retry.className = "hw-btn";
            retry.textContent = "Read aloud again";
            retry.onclick = () => {
              press("retry");
              showError("");
              togglePlay();
            };
            const row = ce("div");
            row.className = "td-recovery";
            row.append(retry);
            errEl.append(row);
          }
        }
      }
      return null;
    } finally {
      if (job === revision) keepMade = cancelRun = null;
      if (loading) loadEvent("cancelled");
      finish("cancelled",{...stats,...continuity()});
    }
  }

  // ---------- New text, voice or model ----------
  function invalidateTake(morphWave = true, keepLoad = false, preloadAllowed = true) {
    discardRecording();
    device?.reset();
    resetActions();
    cancelSynthesis(preparation?.background || keepLoad);
    clearTimeout(progressTimer);
    setProgress(null);
    pendingTouch = null;
    isDragging = false;
    hoverX = null;
    hideTip();
    showError("");
    showSkips();
    syncChips();
    if (!audio.paused) audio.pause();
    setPlayingVisual(false);
    container.querySelector(".td-feedback")?.remove();
    const key = takeKeyFor(curVoice.id, curText);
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
      audioUnlocked = false;
    }
    activeTakeKey = null;
    pcm = null;
    pcmTake = null;
    scrubber.end(false);
    activeTake = null;
    playT = 0;
    buildPreviewTimeline();
    if (!isEditing) buildReader(false);
    syncDeckHeader();
    syncUI();
    computeTargets(morphWave);
    if (preloadAllowed) preloadExample();
    lookAheadSoon();
  }

  // ---------- Play, pause and seek ----------
  function seek(t, play = false, user = true) {
    const from = playT;
    playRevision++;
    const wasStreaming = Boolean(stream);
    const resume = queue.playing;
    stopStream();
    playT = clamp(t, 0, curTotal);
    if (activeTake && !isChatGPT?.()) audio.currentTime = playT;
    if (user && activeTake && !isDragging) reportSeek(from);
    if (resume || (play && audio.paused)) playTake(undefined, null);
    if (isDragging && !wasStreaming) { updatePosition(); updateReader(); }
    else syncUI();
    requestFrame();
  }

  // The same while a long script is still being made: move within the part that is ready.
  async function seekStream(t, play = false) {
    const from = queue.time;
    const resume = play || queue.playing;
    const attempt = ++playRevision;
    queue.pause();
    queue.offset = playT = t;
    reportSeek(from);
    updateReader();
    updatePosition();
    if (!resume) return;
    if (queue.ctx && queue.ctx.state !== "running") {
      setPlayingVisual(false);
      stream.paused = true;
      await queue.unlock();
      if (attempt !== playRevision || !stream || queue.ctx.state !== "running") return;
    }
    if (stream.stalled) {
      const stall_ms = Math.round(performance.now() - stream.stalled);
      stream.stats.stall_ms += stall_ms;
      reportControl("recovered", {stall_ms});
      stream.stalled = false;
    }
    stream.paused = false;
    queue.start(stream.parts, playSpeed);
    playBtn.disabled = false;
    setPlayingVisual(true);
  }

  async function togglePlay() {
    stopAudition();
    const where = () => ({ ...playbackStats(), voice_id: curVoice.id });
    if (stream) {
      press(queue.playing ? "pause" : "play", where());
      reportControl(queue.playing ? "paused" : "resumed");
      if (!isSynth) return stopStream();
      if (queue.playing) {
        queue.pause();
        stream.paused = true;
      } else if (!stream.stalled) {
        if (queue.ctx && queue.ctx.state !== "running") {
          const attempt = ++playRevision;
          await queue.unlock();
          if (attempt !== playRevision || !stream || !stream.paused || stream.stalled) return;
          if (queue.ctx.state !== "running") {
            deckLeft.textContent = "Audio ready. Tap Play to listen.";
            deckHeader.hidden = false;
            return;
          }
        }
        queue.start(stream.parts, playSpeed);
        stream.paused = false;
      }
      setPlayingVisual(queue.playing);
      return;
    }
    if (isSynth) return;
    if (isEditing) exitEdit();

    if (!activeTake) {
      press(takes ? "regenerate" : "generate", { voice_id: curVoice.id, chars: curText.trim().length });
      await synthesizeCurrent({ autoPlay: true });
      return;
    }
    if (audio.paused || audio.ended) {
      press(playT >= curTotal - 0.06 ? "replay" : "play", where());
      if (playT >= curTotal - 0.06) seek(0, false, false);
      audio.defaultPlaybackRate = audio.playbackRate = playSpeed;
      await playTake(undefined, played?.has(activeTake) ? (playT ? "resumed" : "replayed") : "started");
    } else {
      press("pause", where());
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

  // ---------- Voice picker ----------
  const picker = keysEl.closest("details");
  const pickerSummary = picker.querySelector("summary");
  const voiceTone = voiceMeta.nextElementSibling;
  function stopAudition() { auditions.stop(); }
  let voiceChanged = false, voicePress;
  bind(picker, "toggle", () => {
    press("voices", { on: picker.open });
    if (!picker.open) return stopAudition();
    voiceChanged = false;
    reportChoice("voices_opened");
    if (!choice) { routeSettled = true; choice = prepareChoice(); }
  });
  pickerSummary.onclick = () => cue(picker.open ? "close" : "open");
  // Escape closes the open picker from any voice or preview key and returns
  // focus to Change voice, so Play is back in reach.
  bind(picker, "keydown", e => {
    if (e.key !== "Escape" || !picker.open) return;
    e.preventDefault();
    cue("close");
    picker.open = false;
    pickerSummary.focus({ preventScroll: true });
  });
  bind(editBtn, "click", () => { if (isEditing) cue("done"); }, true);

  // ---------- Voices ----------
  const hearEls = [];
  const keysFrag = document.createDocumentFragment();
  const sectionLabels = new Map([
    [trialVoices.find(x => x.group === "us"), "Natural US voices"],
    [trialVoices.find(x => x.group === "uk"), "Natural UK voices"],
    [trialVoices.find(x => x.group === "char"), "Character voices"],
    [QUICK_VOICES[0], "Quick voices"],
  ]);
  const keyEls = voices.map((v) => {
    const b = ce("button");
    b.type = "button";
    b.className = "key";
    setAttr(b, "role", "radio");
    setAttr(b, "aria-label", `${v.name}, ${v.reg}, ${v.tone}`);
    b.innerHTML =
      `<span class="kname">${v.name}</span>` +
      `<span class="ktone">${v.tone}<span class="kreg">, ${v.reg}</span></span>`;
    bind(b, "click", () => {
      cue("pick");
      selectVoice(v);
      picker.open = false;
      pickerSummary.focus({preventScroll:true});
    });
    const heading = sectionLabels.get(v);
    if (heading) {
      const label = ce("span");
      label.className = "quick-label";
      label.textContent = heading;
      keysFrag.appendChild(label);
    }
    const row = ce("div");
    row.className = "voice-row";
    row.innerHTML = `<button type="button" class="hear" aria-pressed="false" aria-label="Hear ${v.name}">▶</button>`;
    const listen = row.firstChild;
    if (chat) {
      b.insertAdjacentHTML("afterbegin", '<svg viewBox="0 0 28 28" aria-hidden="true">'+voiceMark(v)+'</svg>');
      listen.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5 14 8 5 13.5Z"/><rect x="3.5" y="3.5" width="9" height="9" rx="1"/></svg>';
    }
    hearEls.push(listen);
    listen.onclick = () => {
      const on = !auditions.isCurrent(listen);
      if (on) reportChoice("audition");
      press("audition", { voice_id: v.id, on });
      auditions.hear(v, listen);
    };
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
  }

  function setVoiceUI(v) {
    const engineKey = x => x.engine || x.quick || "kokoro";
    const switchModel = engineKey(curVoice) !== engineKey(v);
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
    if (typeof __SITE_BUILD__ !== "undefined") voiceMeta.dataset.engine = engineKey(v);
    if (switchModel) lookAtDevice?.();
    voiceMeta.textContent = v.name;
    voiceTone.textContent = `${v.tone}, ${v.reg}`;
  }

  setVoiceUI(curVoice);

  function selectVoice(v) {
    narratorChosen = true;
    if (v === curVoice) return;
    // Arrowing through the picker counts as one change per opening.
    if (!voiceChanged) { voiceChanged = true; reportChoice("voice_changed"); }
    clearTimeout(voicePress);
    voicePress = setTimeout(() => press("voice", { voice_id: curVoice.id }), 600);
    unlink();
    setVoiceUI(v);
    invalidateTake(true);
  }

  // ---------- Quick-try samples ----------
  const undoSample = $("#v-undoSample");
  let sampleDraft = null, hasTypedText = false;
  let restoredSelection = null;

  function saveDraft() {
    return {
      text: curText, voice: curVoice,
      selection: restoredSelection ?? [editor.selectionStart, editor.selectionEnd, editor.selectionDirection],
    };
  }

  function clearSampleDraft() {
    sampleDraft = null;
    undoSample.hidden = true;
  }

  bind(undoSample, "click", () => {
    if (!sampleDraft) return;
    reportChoice("sample_undone");
    press("sample_undo");
    unlink();
    if (isEditing) exitEdit();
    setVoiceUI(sampleDraft.voice);
    curText = editor.value = sampleDraft.text;
    restoredSelection = sampleDraft.selection;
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
    const text = curText;
    if (hasTypedText && text.trim() && text !== DEFAULT_TEXT && !SAMPLES.some((s) => s.text === text)) {
      sampleDraft = saveDraft();
      setAttr(undoSample, "aria-label", "Undo sample");
      undoSample.hidden = false;
    }
    const v = voices.find((x) => x.id === sample.voice);
    if (v && v !== curVoice) setVoiceUI(v);
    hasTypedText = false;
    restoredSelection = null;
    curText = sample.text;
    editor.value = sample.text;
    invalidateTake(true, true);
  }

  chipPairs.forEach(([c, s], index) => {
    if (s) bind(c, "click", () => {
      reportChoice("sample_chosen");
      press("sample", { index, voice_id: s.voice });
      trySample(s);
    });
  });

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
    keyEls[j].scrollIntoView?.({ block: "nearest" });
  });

  // ---------- Speed ----------
  let lastSpeedHint = "";
  // The website only. A chat card has the speed on its key and no room for more.
  function syncSpeedHint() {
    if (typeof __SITE_BUILD__ !== "undefined") {
      const hint = curTotal
        ? `${activeTake ? "" : "About "}${fmt(curTotal / playSpeed)} at ${playSpeed}×`
        : "Playback speed";
      rateNote.hidden = playSpeed === 1 || transport.hidden || wavBtn.hidden;
      if (hint !== lastSpeedHint) {
        lastSpeedHint = hint;
        speed.title = hint;
        setAttr(speed, "aria-description", hint);
      }
    }
  }

  setupSpeedKey(speed);
  speed.onchange = () => {
    playSpeed = Number(speed.value);
    if (typeof __SITE_BUILD__ !== "undefined") rateNote.textContent = `Saves at ${playSpeed}×`;
    audio.defaultPlaybackRate = audio.playbackRate = playSpeed;
    reportControl("speed");
    if (!stream && !activeTake) reportChoice("speed");
    press("speed", { rate_pct: Math.round(playSpeed * 100) });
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
    const from = playT;
    seek(target);
    seekPress("seek_key", from, e.repeat);
  });

  // ---------- Transport & Actions ----------
  bind(playBtn, "click", togglePlay);

  // What the player sounds like at this speed: the same stretch, one sentence at a time, at the same pitch.
  async function takeAtSpeed(take, rate) {
    if (rate === 1) return take.blob;
    const parts = [];
    for (const seg of take.segs) {
      const bytes = await take.blob.slice(seg.byteOffset, seg.byteEnd).arrayBuffer();
      parts.push(Int16Array.from(atSpeed(new Uint8Array(bytes), rate), v => v * 32768));
    }
    return encodeWav(parts, take.sampleRate);
  }

  bind(wavBtn, "click", async () => {
    if (isSynth || saving) return;
    const restoreFocus = document.activeElement === wavBtn && (chat || keyboardFocused(wavBtn));
    if (isEditing) exitEdit();
    const revision = actionRevision;
    let take = activeTake;
    press("save", { voice_id: curVoice.id });
    if (!take) {
      take = await synthesizeCurrent({ autoPlay: false });
    }
    if (!take || revision !== actionRevision) return;
    saving = wavBtn.disabled = true;
    wavBtn.classList.remove("done");
    try {
      const name = wavName(curSegs, curVoice.name);
      const audio = await takeAtSpeed(take, playSpeed);
      if (revision !== actionRevision || take !== activeTake) return;
      const saved = await save(audio, name);
      if (saved && revision === actionRevision && take === activeTake) {
        showError("", "save");
        flashDone(wavBtn);
      }
    } catch (err) {
      if (revision !== actionRevision || take !== activeTake) return;
      failed("export", err);
      showError("Couldn’t save the WAV file. Press Save again.", "save");
    } finally {
      if (revision === actionRevision) {
        saving = false;
        updateTime();
        if (restoreFocus) focusIfLost(wavBtn);
      }
    }
  });

  if (typeof __SITE_BUILD__ === "undefined") bind(sendBtn, "click", async () => {
    const raw = curText.trim();
    if (!raw) return;
    const revision = actionRevision;
    press("send", { voice_id: curVoice.id, chars: raw.length });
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
      if (revision !== actionRevision) return;
      if (ok) {
        showError("");
        flashDone(sendBtn);
      } else {
        // sendSilentContext() in app.js reports the reason itself.
        showError("Couldn’t send to chat. Press Send again, or copy the script.");
        revealSendError(errEl);
      }
    }
  });

  bind(copyBtn, "click", async () => {
    const raw = curText.trim();
    if (!raw || copying) return;
    const revision = actionRevision;
    const canSelect = copyFocus(copyBtn);
    copying = copyBtn.disabled = true;
    copyBtn.classList.remove("done");
    press("copy", { chars: raw.length });
    try {
      await copyResult(raw, "script", canSelect, () => revision === actionRevision);
      if (revision === actionRevision) {
        showError("", "copy");
        flashDone(copyBtn);
      }
    } catch {
      // copyResult() reports the clipboard error itself.
      if (revision !== actionRevision) return;
      if (typeof __SITE_BUILD__ === "undefined" && isChatGPT?.() && canSelect()) {
        if (!isEditing) enterEdit();
        editor.focus();
        editor.select();
        showError("Copy blocked. Use your device’s Copy command on the selected text.", "copy");
      } else showError("Your browser blocked the copy. Select the text and copy it yourself.", "copy");
    } finally {
      if (revision === actionRevision) {
        copying = false;
        updateTime();
      }
    }
  });

  // ---------- Sentence jump ----------
  async function jumpSentence(idx) {
    // Not made yet: there is nothing to play from here.
    if (isSynth && !stream?.parts[idx]) return;
    press("sentence_jump", { index: idx, count: curSegs.length, ...(activeTake ? playbackStats() : {}) });
    if (isSynth) return seekStream(stream.parts[idx].start, true);
    if (!activeTake) {
      // A finished take reports this as a seek. Before then, record the jump here.
      reportChoice("sentence_jump");
      await synthesizeCurrent({ autoPlay: true, jumpToSentence: idx });
      return;
    }
    if (curSegs[idx]) {
      seek(curSegs[idx].start, true);
    }
  }

  function editPreview(s) {
    if (!chat && (activeTake || isSynth)) return false;
    reportChoice("edit_opened");
    press("edit");
    enterEdit(s?.dataset.i);
    return true;
  }
  bind(reader, "click", (e) => {
    const s = e.target.closest(".sent");
    if (editPreview(s)) return;
    if (!s) return;
    jumpSentence(Number(s.dataset.i));
  });
  bind(reader, "keydown", (e) => {
    const s = e.target.closest && e.target.closest(".sent");
    if ((!chat && !s) || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    e.stopPropagation();
    if (!editPreview(s)) jumpSentence(Number(s.dataset.i));
  });

  // ---------- Edit mode ----------
  let editFrom = "", editTo = null;
  function autosize() {
    editor.style.height = "auto";
    editor.style.height = editor.scrollHeight + "px";
  }

  // `index`: the sentence to land on, when there is one.
  function enterEdit(index) {
    device?.stop();
    if (typeof __SITE_BUILD__ === "undefined" && grokPhone() && !slowConnection()) grokVoice.hintVoice();
    cancelSynthesis(!!preparation?.background);
    pausePlayback();
    const h = reader.offsetHeight;
    isEditing = true;
    typed = false;
    editFrom = curText;
    editTo = null;
    editor.value = curText;
    editor.style.minHeight = Math.max(54, h) + "px";
    reader.hidden = true;
    editor.hidden = false;
    autosize();
    editor.focus();
    // An explicit sentence jump takes precedence over the restored draft position.
    if (restoredSelection && (index == null || index < 0)) editor.setSelectionRange(...restoredSelection);
    else if (editor.value === DEFAULT_TEXT) editor.select();
    else {
      editor.setSelectionRange(editor.value.length, editor.value.length);
      wordHelp?.land(editor, curSegs, index, chat);
    }
    restoredSelection = null;
    editBtn.textContent = "Done";
    appEl.classList.add("editing");
  }

  function exitEdit() {
    if (!isEditing) return;
    isEditing = false;
    // One event per editing session: sizes only, never the words.
    if (editTo !== null) press("text_edit", editShape(editFrom, editTo));
    editTo = null;
    editor.hidden = true;
    reader.hidden = false;
    editBtn.textContent = "Edit text";
    appEl.classList.remove("editing");
    buildReader(false);
    syncUI();
  }

  bind(editBtn, "click", () => {
    if (isEditing) { press("edit_done"); exitEdit(); }
    else { reportChoice("edit_opened"); press("edit"); enterEdit(playT && playT < curTotal ? lastIdx : -1); }
  });

  bind(editor, "input", () => {
    // Once per editing session, never per keystroke.
    if (!typed) { typed = true; reportChoice("text_edited"); }
    locallyEdited = edited = true;
    unlink();
    clearSampleDraft();
    hasTypedText = true;
    curText = editTo = editor.value;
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
    dragFrom = playT;
    dragStarted = performance.now();
    resumeDrag = queue.playing || !audio.paused;
    pausePlayback();
    isDragging = true;
    dragLeft = canvas.getBoundingClientRect().left;
    ensurePcm(activeTake);
    scrubber.begin(tOf(xOf(e)), e.timeStamp, resumeDrag);
  }
  function scrub(e) {
    const x = xOf(e);
    hoverX = x;
    if (isDragging) {
      seek(tOf(x));
      if (pcm) scrubber.move(playT, e.timeStamp, sampleAt);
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
      if (e.type === "pointerup" && activeTake) {
        const from = playT;
        seek(tOf(xOf(e)));
        seekPress("seek", from);
      }
    }
    if (!isDragging) return;
    isDragging = false;
    dragLeft = null;
    scrubber.end();
    if (activeTake) {
      // One event per drag gesture, however many frames it moved.
      press("scrub_drag", { drag: true, drag_ms: Math.round(performance.now() - dragStarted), position_s: seconds(playT),
        jump_s: seconds(playT - dragFrom), ...(playT !== dragFrom ? { direction: playT > dragFrom ? "forward" : "backward" } : {}) });
      reportSeek(dragFrom);
    }
    if (resumeDrag && activeTake) void playTake(undefined,null);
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
        // Keep keyboard focus in the panel: the hidden editor would drop it to the page top.
        (chat ? reader : editBtn).focus({preventScroll:true});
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
    } else if (isSynth && stream && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const to = queue.time + (e.key === "ArrowLeft" ? -5 : 5);
      if (to < stream.parts.at(-1).end) seekStream(Math.max(0, to));
    } else if (e.key === "ArrowLeft" && activeTake) {
      e.preventDefault();
      const from = playT;
      seek(playT - 5);
      seekPress("seek_key", from, e.repeat);
    } else if (e.key === "ArrowRight" && activeTake) {
      e.preventDefault();
      const from = playT;
      seek(playT + 5);
      seekPress("seek_key", from, e.repeat);
    }
  }
  bind(document, "keydown", onKeydown);

  // Boot voice view
  syncSendLabel();
  invalidateTake(false);
  requestAnimationFrame(() => {
    resize();
  });

  // ---------- What app.js calls ----------
  return {
    get modelReady() { return engine.ready; },
    get modelBusy() { return isSynth && !scriptId(); },
    // For the website's model line. savedOnly: read the copy on this device and
    // download nothing. Resolves true, false when the model did not start, or
    // undefined when there was nothing to do.
    preloadModel: typeof __SITE_BUILD__ === "undefined" ? undefined : async (report, signal, savedOnly) => {
      const selection = choice ??= prepareChoice();
      await selection;
      if ((await lookAtDevice?.())?.holds) return;
      if (signal.aborted || choice !== selection || container.hidden || !alternate.hidden ||
          engine.ready || preparation || (isSynth && !scriptId())) return;
      if (savedOnly) {
        const started = isAlt(curVoice) ? undefined : await engine.warm();
        if (started && !isSynth && !preparation && choice === selection) {
          showVoiceStatus();
          lookAhead();
        }
        return started;
      }
      const cancel = () => { if (preparation?.background) cancelSynthesis(); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await prepare(event => {
          if (event.transfer) report(event.transfer);
          else if (event.phase === "download" && event.totalMb)
            report({ received: event.mb * 1e6, total: event.totalMb * 1e6 });
        }, true);
        return engine.ready;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    get changes() { return changes; },
    onActivate() {
      if (!alternate.hidden) {
        onStatus?.(grokPhone() ? "On this iPhone" : "Text to Speech unavailable");
        resetDevice();
        return;
      }
      if (!routeSettled && !isStandalone()) {
        showVoiceStatus();
        requestAnimationFrame(() => {
          resize();
        });
        return;
      }
      const selection = choice ??= prepareChoice();
      showVoiceStatus();
      lookAtDevice?.();
      if (isStandalone() || isConnected?.()) prepareOnOpen();
      // A chat names its tool after the handshake. Until then, start only a
      // model this browser has already stored. Another tool cancels it.
      else if (chat && !restricted && !slowConnection()) selection.then(() => !isAlt(curVoice) && choice === selection && engine.warm())
        .then(() => { if (engine.ready && !isSynth && !preparation) showVoiceStatus(); });
      requestAnimationFrame(() => {
        resize();
      });
    },
    onDeactivate() {
      detachDevice();
      routeSettled = true;
      clearTimeout(warmTimer);
      aheadTimer = clearTimeout(aheadTimer);
      discardRecording();
      document.removeEventListener("visibilitychange", prepareOnOpen);
      stopAudition();
      cancelSynthesis();
      resetActions();
      updateTime();
      playRevision++;
      engine.deactivate();
      audio.pause();
      if (isEditing) exitEdit();
    },
    dispose() {
      detachDevice();
      device = null;
      clearTimeout(voicePress);
      pausePlayback();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      queue.ctx?.close().catch(() => {});
      others?.close();
      others = null;
      clearTimeout(warmTimer);
      clearTimeout(aheadTimer);
      clearTimeout(progressTimer);
      finishing = undefined;
      meter?.reset();
      clearTimeout(releaseTimer);
      discardRecording();
      document.removeEventListener("visibilitychange", prepareOnOpen);
      document.removeEventListener("keydown", onKeydown);
      stopAudition();
      clearSampleDraft();
      takeCache.clear();
      ahead = null;
      engine.clear();
    },
    hasAudioWork: () => isSynth || [...takeCache.values()].some(take => take.url),
    releaseModel() {
      clearTimeout(warmTimer);
      preferenceRevision++;
      choice = ahead = null;
      if (preparation) cancelSynthesis();
      engine.clear();
      showVoiceStatus();
    },
    clearCache(deletion) {
      clearTimeout(warmTimer);
      clearTimeout(aheadTimer);
      ahead = null;
      clearing = deletion;
      preferenceRevision++;
      choice = null;
      cancelSynthesis();
      engine.clear();
      takeCache.clear();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audioUnlocked = false;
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
      routeSettled = true;
      if (host && !receivedHostInput) {
        receivedHostInput = true;
        if (locallyEdited || isEditing) return false;
        if (narratorChosen) args = { text: args.text };
      }
      const draft = host && hasTypedText && curText.trim() && args?.text?.trim() && curText !== args.text.trim()
        ? saveDraft() : null;
      let changed = false;
      if (typeof args?.text === "string" && args.text.trim()) {
        hasTypedText = false;
        restoredSelection = null;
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
        if (typeof __SITE_BUILD__ === "undefined" && host && chatDraft && !scriptId() &&
            grokPhone() && !document.hidden && !container.hidden && !slowConnection()) grokVoice.hintVoice();
        lookAhead();
      }
    },
  };
}
