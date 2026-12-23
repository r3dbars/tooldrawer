// Identify Speakers. Find who speaks and when in an audio or video recording,
// optionally align a JSON/SRT/VTT transcript, rename or merge speakers, and
// export the timeline or speaker-labeled transcript.
import { assetBase } from "./asset-base.js";
import {
  appendShare,
  button,
  copyResult,
  el,
  followWords,
  nextTask,
  outputName,
  resetPicker,
  save,
} from "./controls.js";
import { mixInSteps, resampleMono } from "./mono.js";
import { audioFallback } from "./mp4-audio.js";
import { playFailed, transport, waveform } from "./transport.js";
import { videoWorker } from "./video-worker.js";
import { control } from "../ui/metrics.js";
import {
  SAMPLE_RATE,
  applySpeakerEdits,
  attachTranscript,
  formatClock,
  formatSpeakersJson,
  formatSpeakersSrt,
  formatSpeakersTxt,
  formatSpeakersVtt,
  parseTranscript,
  resamplePcmLinear,
} from "./identify-speakers/core.js";

export const MAX_MEDIA_FILE_BYTES = 500 * 1024 * 1024;
const CHAT_CONTEXT_MAX_TURNS = 40;
const UNDO_STACK_LIMIT = 30;
const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);

const TRANSCRIPT_EXTS = new Set(["json", "srt", "vtt"]);
const TRANSCRIPT_TYPES = new Set([
  "application/json",
  "text/json",
  "text/vtt",
  "application/x-subrip",
  "text/srt",
]);

export function isTranscriptFile(file) {
  if (!file) return false;
  const ext = String(file.name || "").toLowerCase().split(".").pop();
  if (TRANSCRIPT_EXTS.has(ext)) return true;
  return TRANSCRIPT_TYPES.has(String(file.type || "").toLowerCase());
}

function formatDurationShort(seconds) {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

function splitDroppedFiles(files) {
  let mediaFile = null;
  let transcriptFile = null;
  for (const f of files || []) {
    if (!f) continue;
    if (isTranscriptFile(f)) {
      if (!transcriptFile) transcriptFile = f;
    } else if (!mediaFile) {
      mediaFile = f;
    }
  }
  return { mediaFile, transcriptFile };
}

/**
 * Build a concise chat-context payload capped at `maxTurns` so long meetings
 * do not bloat the host chat window while still giving full speaker stats.
 */
export function buildChatContextPayload(result, maxTurns = CHAT_CONTEXT_MAX_TURNS) {
  const speakers = result?.speakers || [];
  const allTurns = result?.turns || [];
  const cap = Math.max(1, Math.floor(maxTurns || CHAT_CONTEXT_MAX_TURNS));
  const includedTurns = allTurns.slice(0, cap);
  const truncated = allTurns.length > cap;

  const spkWord = speakers.length === 1 ? "speaker" : "speakers";
  const turnWord = allTurns.length === 1 ? "turn" : "turns";
  const lines = [
    `${speakers.length} ${spkWord} · ${allTurns.length} ${turnWord} · ${formatClock(result?.durationSec || 0)}`,
  ];
  for (const s of speakers) {
    const pct = Math.round((s.share || 0) * 100);
    const tWord = s.turnCount === 1 ? "turn" : "turns";
    lines.push(`- ${s.label}: ${formatDurationShort(s.speakingSec)} (${pct}%, ${s.turnCount} ${tWord})`);
  }
  const turnsText = formatSpeakersTxt({ ...result, turns: includedTurns }).trimEnd();
  if (turnsText) {
    lines.push("", turnsText);
  }
  if (truncated) {
    lines.push(`\n… and ${allTurns.length - cap} more turns (${allTurns.length} total).`);
  }

  return {
    summary: lines.join("\n"),
    structured: {
      durationSec: result?.durationSec ?? 0,
      speakerCount: speakers.length,
      totalTurns: allTurns.length,
      truncated,
      speakers,
      turns: includedTurns,
    },
  };
}

/**
 * Decode an audio or video File into 16 kHz mono Float32Array PCM in-browser,
 * using Web Audio decodeAudioData with mp4-audio ADTS fallback for MP4/MOV.
 */
export async function decodeMediaTo16k(file, signal) {
  signal?.throwIfAborted();
  if (Number.isFinite(file?.size) && file.size > MAX_MEDIA_FILE_BYTES) {
    throw Object.assign(
      new Error("Choose a recording under 500 MB to open on this device."),
      { code: "too_large" },
    );
  }
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx !== "function") {
    throw Object.assign(new Error("This browser cannot decode audio locally."), { code: "not_supported" });
  }
  let buffer = await file.arrayBuffer();
  signal?.throwIfAborted();

  const audioCtx = new AudioCtx();
  let decoded;
  try {
    try {
      decoded = await audioCtx.decodeAudioData(buffer);
    } catch (firstErr) {
      signal?.throwIfAborted();
      const retry = await file.arrayBuffer().catch(() => null);
      signal?.throwIfAborted();
      const adts = retry ? audioFallback(retry) : null;
      if (!adts) {
        throw Object.assign(
          new Error("Could not decode audio from this file. Try WAV, MP3, M4A, MP4, or WebM."),
          { name: "EncodingError", cause: firstErr },
        );
      }
      decoded = await audioCtx.decodeAudioData(adts);
    }
  } finally {
    buffer = null;
    await audioCtx.close?.().catch(() => {});
  }

  signal?.throwIfAborted();
  const mono = await mixInSteps(decoded, nextTask);
  signal?.throwIfAborted();
  if (decoded.sampleRate === SAMPLE_RATE) return mono;
  if (typeof globalThis.OfflineAudioContext === "function") {
    try {
      const rendered = await resampleMono(mono, decoded.sampleRate, SAMPLE_RATE);
      return rendered.getChannelData(0);
    } catch {
      // Fall back to pure-JS linear resampler if OfflineAudioContext fails.
    }
  }
  return resamplePcmLinear(mono, decoded.sampleRate, SAMPLE_RATE);
}

/**
 * Web Audio fallback playback backed directly by decoded 16 kHz mono PCM,
 * wired onto an <audio> element so shared transport() and timeline controls
 * keep working inside CSP-restricted chat iframes that block blob: media URLs.
 */
export function installPcmFallbackPlayer(ctx, player, pcm16k, sampleRate = SAMPLE_RATE) {
  const AudioCtx = () => globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx() !== "function" || !pcm16k?.length) return false;

  const duration = pcm16k.length / sampleRate;
  let audioCtx = null;
  let audioBuffer = null;
  let source = null;
  let playing = false;
  let ended = false;
  let offset = 0;
  let startCtxTime = 0;
  let speed = 1;
  let gen = 0;
  let disposed = false;

  const fire = (type) => {
    try {
      if (typeof player.dispatchEvent === "function" && typeof Event === "function") {
        player.dispatchEvent(new Event(type));
      } else {
        player.dispatch?.(type);
      }
    } catch {}
  };

  const currentTime = () => {
    if (!playing || !audioCtx) return Math.min(duration, Math.max(0, offset));
    return Math.min(duration, offset + Math.max(0, (audioCtx.currentTime - startCtxTime) * speed));
  };

  const stopNode = () => {
    if (!source) return;
    source.onended = null;
    try { source.stop(); } catch {}
    try { source.disconnect(); } catch {}
    source = null;
  };

  const ensureGraph = () => {
    if (audioCtx?.state === "closed") {
      audioCtx = null;
      audioBuffer = null;
    }
    if (!audioCtx) {
      const Ctx = AudioCtx();
      audioCtx = new Ctx();
    }
    if (!audioBuffer) {
      audioBuffer = audioCtx.createBuffer(1, pcm16k.length, sampleRate);
      audioBuffer.copyToChannel(pcm16k, 0);
    }
  };

  const startNode = (myGen) => {
    stopNode();
    const startAt = Math.min(Math.max(0, offset), duration);
    const syncTime = audioCtx.currentTime;
    startCtxTime = syncTime;
    const node = audioCtx.createBufferSource();
    node.buffer = audioBuffer;
    if (node.playbackRate) node.playbackRate.value = speed;
    node.connect(audioCtx.destination);
    node.onended = () => {
      if (myGen !== gen || !playing || disposed) return;
      stopNode();
      playing = false;
      offset = duration;
      ended = true;
      fire("pause");
      fire("ended");
      audioCtx?.suspend?.().catch?.(() => {});
    };
    node.start(syncTime, startAt);
    source = node;
  };

  const play = () => {
    if (disposed) return Promise.resolve();
    if (playing) return Promise.resolve();
    if (typeof AudioCtx() !== "function") {
      return Promise.reject(Object.assign(new Error("AudioContext unavailable"), { name: "NotSupportedError" }));
    }
    if (offset >= duration - 0.01) offset = 0;
    ended = false;
    try {
      ensureGraph();
    } catch (err) {
      return Promise.reject(err);
    }
    const myGen = ++gen;
    const resuming =
      audioCtx.state !== "running" && typeof audioCtx.resume === "function"
        ? Promise.resolve(audioCtx.resume())
        : Promise.resolve();
    return resuming.then(() => {
      if (myGen !== gen || disposed) return;
      playing = true;
      startNode(myGen);
      fire("play");
      fire("playing");
    });
  };

  const pause = () => {
    if (!playing) return;
    offset = currentTime();
    gen++;
    stopNode();
    playing = false;
    fire("pause");
    if (audioCtx && audioCtx.state !== "closed") audioCtx.suspend?.().catch?.(() => {});
  };

  const seek = (t) => {
    offset = Math.max(0, Math.min(duration, Number.isFinite(t) ? t : 0));
    ended = false;
    fire("seeking");
    if (playing && audioCtx) {
      const myGen = ++gen;
      stopNode();
      if (offset >= duration) {
        playing = false;
        ended = true;
        fire("seeked");
        fire("pause");
        fire("ended");
        return;
      }
      startNode(myGen);
    }
    fire("seeked");
  };

  try {
    player.removeAttribute?.("src");
    player.load?.();
  } catch {}
  player.controls = false;
  if (player.dataset) {
    player.dataset.stream = "1";
    player.dataset.source = "identify-speakers";
  }

  Object.defineProperties(player, {
    paused: { configurable: true, get: () => !playing },
    ended: { configurable: true, get: () => ended },
    readyState: { configurable: true, get: () => 4 },
    currentTime: { configurable: true, get: () => currentTime(), set: (t) => seek(t) },
    duration: { configurable: true, get: () => duration },
    playbackRate: {
      configurable: true,
      get: () => speed,
      set: (v) => {
        const next = Number.isFinite(v) && v > 0 ? v : 1;
        if (playing && audioCtx) {
          offset = currentTime();
          startCtxTime = audioCtx.currentTime;
        }
        speed = next;
        if (source?.playbackRate) source.playbackRate.value = next;
        fire("ratechange");
      },
    },
    play: { configurable: true, writable: true, value: play },
    pause: { configurable: true, writable: true, value: pause },
  });

  ctx?.cleanup?.(() => {
    disposed = true;
    gen++;
    stopNode();
    playing = false;
    audioCtx?.close?.().catch?.(() => {});
    audioCtx = null;
    audioBuffer = null;
  });

  fire("loadedmetadata");
  return true;
}

function runDiarizationInWorker(pcm16k, ctx) {
  const { signal } = ctx;
  const origin = assetBase || globalThis.location?.origin || "";
  const worker = videoWorker(origin + "/edit-video-runtime/speakers-worker.js" + build);
  const requestId = 1;
  const small = typeof window !== "undefined" && window.innerWidth < 760;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      fn(value);
    };

    const onAbort = () => {
      try {
        worker.postMessage({ type: "cancel", targetId: requestId });
      } catch {}
      finish(reject, signal.reason ?? Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "progress") {
        if (!signal.aborted) {
          ctx.status(data.label || "Finding speakers…", data.fraction, data.transfer);
        }
        return;
      }
      if (data.id !== requestId) return;
      if (data.failure) {
        const err = Object.assign(new Error(data.failure.message || "Could not identify speakers."), {
          code: data.failure.code,
          stage: data.failure.stage,
          status: data.failure.status,
        });
        finish(reject, err);
        return;
      }
      finish(resolve, data.result);
    };

    worker.onerror = (event) => {
      event.preventDefault?.();
      const err = Object.assign(
        new Error(event?.message || "Speaker analysis worker failed. Choose Retry to try again."),
        { code: "worker_failed", stage: "worker" },
      );
      finish(reject, err);
    };

    // Transfer a copy so the main thread retains pcm16k for the waveform display.
    const transferPcm = new Float32Array(pcm16k);
    worker.postMessage(
      { id: requestId, type: "diarize", pcm: transferPcm, small },
      [transferPcm.buffer],
    );
  });
}

function buildSpeakersView(ctx, { mediaFile, pcm16k, rawResult, initialTranscript }) {
  const root = el("div", "is-root");
  const edits = { renames: {}, merges: {}, turnOverrides: {} };
  const undoStack = [];
  let transcriptSegments = initialTranscript || null;
  let dirty = false;
  let disposed = false;
  let activeSample = null; // { speakerId, endSec }
  let activeTurnId = null;
  let playToken = 0;
  let transcriptLoadGen = 0;
  let usingPcmFallback = false;

  ctx.guard(() => dirty);

  const computeCurrent = () => {
    const withTranscript = transcriptSegments
      ? attachTranscript(rawResult, transcriptSegments)
      : rawResult;
    return applySpeakerEdits(withTranscript, edits);
  };

  let current = computeCurrent();

  const pushUndo = (actionLabel) => {
    undoStack.push({
      action: actionLabel,
      dirty,
      renames: { ...edits.renames },
      merges: { ...edits.merges },
      turnOverrides: { ...edits.turnOverrides },
    });
    if (undoStack.length > UNDO_STACK_LIMIT) undoStack.shift();
  };

  // ---- Shared media element & player card ----
  const media = el("audio");
  media.preload = "auto";
  media.src = ctx.url(mediaFile);

  const activatePcmFallback = () => {
    if (usingPcmFallback || disposed) return usingPcmFallback;
    if (installPcmFallbackPlayer(ctx, media, pcm16k, SAMPLE_RATE)) {
      usingPcmFallback = true;
      return true;
    }
    return false;
  };

  // Attach before transport() so a blocked blob: URL switches to Web Audio PCM cleanly.
  media.addEventListener("error", () => {
    if (!usingPcmFallback && !disposed && media.error && media.getAttribute("src")) {
      activatePcmFallback();
    }
  });

  const playerCard = el("div", "is-player-card");
  const lanesWrap = el("div", "is-lanes-wrap");
  lanesWrap.setAttribute("role", "region");
  lanesWrap.setAttribute("aria-label", "Speaker timeline");

  const laneNeedleTrack = el("div", "is-lane-needle-track");
  const laneNeedleWrap = el("div", "is-lane-needle");
  laneNeedleWrap.append(el("i"));
  laneNeedleTrack.append(laneNeedleWrap);

  const plot = el("div", "plot");
  plot.append(waveform(pcm16k, 120));

  const turnsContainer = el("div", "is-turns");
  turnsContainer.setAttribute("role", "list");
  turnsContainer.setAttribute("aria-label", "Speaker turns");
  const followTurn = followWords(turnsContainer);

  // ---- Speaker chips bar (created before transport() invokes syncPlayhead) ----
  const speakersBar = el("div", "is-speakers");
  speakersBar.setAttribute("role", "region");
  speakersBar.setAttribute("aria-label", "Detected speakers");

  const syncSampleButtons = () => {
    for (const btn of speakersBar.querySelectorAll(".is-chip-sample")) {
      const playing = Boolean(activeSample && activeSample.speakerId === btn.dataset.speakerId && !media.paused);
      btn.setAttribute("aria-pressed", String(playing));
      btn.textContent = playing ? "■" : "▶";
      btn.setAttribute(
        "aria-label",
        playing ? `Stop ${btn.dataset.label} sample` : `Play 3-second voice sample of ${btn.dataset.label}`,
      );
    }
  };

  const seekAndPlay = async (startSec, sampleLimit = null) => {
    const token = ++playToken;
    activeSample = sampleLimit;
    syncSampleButtons();

    const seek = () => {
      if (token !== playToken || disposed) return;
      media.currentTime = Math.max(0, startSec);
    };
    if (!usingPcmFallback && media.readyState < 1) {
      media.addEventListener("loadedmetadata", seek, { once: true });
    }
    seek();

    try {
      await media.play();
      if (token !== playToken || disposed) return;
    } catch (err) {
      if (token !== playToken || disposed) return;
      if (err?.name === "AbortError") {
        syncSampleButtons();
        return;
      }
      if (!usingPcmFallback && pcm16k?.length && err?.name !== "NotAllowedError" && activatePcmFallback()) {
        try {
          media.currentTime = Math.max(0, startSec);
          await media.play();
          if (token !== playToken || disposed) return;
          syncSampleButtons();
          return;
        } catch (fallbackErr) {
          err = fallbackErr;
        }
      }
      if (token !== playToken || disposed) return;
      activeSample = null;
      if (!usingPcmFallback) media.controls = true;
      playFailed(err);
    }
    if (token === playToken && !disposed) syncSampleButtons();
  };

  const stopSample = () => {
    playToken++;
    activeSample = null;
    media.pause();
    syncSampleButtons();
  };

  const syncPlayhead = (at) => {
    const dur = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : current.durationSec || 1;
    const pos = Number.isFinite(at) ? at : media.currentTime || 0;
    const frac = Math.max(0, Math.min(1, pos / dur));
    laneNeedleWrap.style.transform = `translateX(${frac * 100}%)`;

    if (activeSample && !media.paused && pos >= activeSample.endSec) {
      activeSample = null;
      media.pause();
      syncSampleButtons();
    }

    // Highlight active turn & speaker chip during playback or scrub.
    let foundTurn = null;
    const activeSpeakers = new Set();
    if (pos > 0 || !media.paused) {
      for (const t of current.turns) {
        if (pos >= t.start && pos <= t.end) {
          if (!foundTurn) foundTurn = t;
          if (t.speakerId) activeSpeakers.add(t.speakerId);
        }
      }
    }

    const nextTurnId = foundTurn?.id ?? null;
    if (nextTurnId !== activeTurnId) {
      activeTurnId = nextTurnId;
      for (const row of turnsContainer.querySelectorAll(".is-turn")) {
        const match = row.dataset.turnId === activeTurnId;
        row.classList.toggle("is-active", match);
        if (match && !media.paused) followTurn(row);
      }
      for (const blk of lanesWrap.querySelectorAll(".is-lane-block")) {
        blk.classList.toggle("is-active", blk.dataset.turnId === activeTurnId);
      }
    }
    for (const chip of speakersBar.querySelectorAll(".is-chip")) {
      chip.classList.toggle("is-speaking", !media.paused && activeSpeakers.has(chip.dataset.speakerId));
    }
  };

  media.addEventListener("pause", () => {
    if (activeSample) {
      activeSample = null;
      syncSampleButtons();
    }
    syncPlayhead(media.currentTime);
  });
  media.addEventListener("ended", () => {
    activeSample = null;
    syncSampleButtons();
    syncPlayhead(media.currentTime);
  });

  const deck = transport(media, plot, {
    speed: true,
    onTime: (at) => syncPlayhead(at ?? media.currentTime),
  });

  playerCard.append(lanesWrap, deck);

  // ---- Secondary toolbar (summary + undo + attach transcript) ----
  const toolbar = el("div", "is-toolbar");
  const summary = el("div", "is-summary");
  const toolbarActions = el("div", "is-toolbar-actions");
  let transcriptInput = el("input");
  transcriptInput.type = "file";
  transcriptInput.accept = ".json,.srt,.vtt,application/json,text/vtt";
  transcriptInput.hidden = true;

  const undoBtn = button("Undo", () => {
    const snap = undoStack.pop();
    if (!snap) return;
    edits.renames = snap.renames;
    edits.merges = snap.merges;
    edits.turnOverrides = snap.turnOverrides;
    dirty = snap.dirty;
    showInlineNote("");
    rerender();
  });
  undoBtn.classList.add("is-undo-btn");
  undoBtn.hidden = true;

  const attachBtn = button(transcriptSegments ? "Replace transcript" : "Attach transcript", () => {
    transcriptInput.click();
  });
  attachBtn.classList.add("is-attach-btn");

  const inlineNote = el("p", "is-inline-note");
  inlineNote.hidden = true;
  inlineNote.setAttribute("role", "status");

  const showInlineNote = (msg) => {
    inlineNote.textContent = msg;
    inlineNote.hidden = !msg;
  };

  const attachTranscriptFile = async (picked) => {
    if (!picked || disposed) return;
    const myGen = ++transcriptLoadGen;
    try {
      const text = await picked.text();
      if (disposed || myGen !== transcriptLoadGen) return;
      const parsed = parseTranscript(text, picked.name);
      if (disposed || myGen !== transcriptLoadGen) return;
      transcriptSegments = parsed;
      edits.turnOverrides = {};
      undoStack.length = 0;
      attachBtn.textContent = "Replace transcript";
      showInlineNote("");
      rerender();
    } catch (err) {
      if (disposed || myGen !== transcriptLoadGen) return;
      showInlineNote(err?.message || "Could not read that transcript file. Use JSON, SRT, or VTT.");
    }
  };

  transcriptInput.onchange = async () => {
    const picked = transcriptInput.files?.[0];
    transcriptInput = resetPicker(transcriptInput);
    await attachTranscriptFile(picked);
  };

  toolbarActions.append(undoBtn, attachBtn, transcriptInput);
  toolbar.append(summary, toolbarActions);

  // Intercept transcript drops (.json/.srt/.vtt) on the completed timeline so studio.js does not wipe results.
  const isTranscriptDrag = (e) => {
    const files = e.dataTransfer?.files;
    if (files?.length) return Array.from(files).every(isTranscriptFile);
    const items = e.dataTransfer?.items;
    if (!items?.length) return false;
    const fileItems = Array.from(items).filter((item) => item.kind === "file");
    if (!fileItems.length) return false;
    return fileItems.every((item) => {
      const t = String(item.type || "").toLowerCase();
      return t === "" || TRANSCRIPT_TYPES.has(t);
    });
  };

  root.addEventListener("dragover", (e) => {
    if (!isTranscriptDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    root.classList.add("is-drop-transcript");
  });
  root.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && root.contains(e.relatedTarget)) return;
    root.classList.remove("is-drop-transcript");
  });
  root.addEventListener("drop", (e) => {
    root.classList.remove("is-drop-transcript");
    const dropped = Array.from(e.dataTransfer?.files || []);
    if (dropped.length && dropped.every(isTranscriptFile)) {
      e.preventDefault();
      e.stopPropagation();
      attachTranscriptFile(dropped[0]);
    }
  });

  // ---- Export bar ----
  const exportBar = el("div", "is-exports");
  let copyTimer;
  let copyAttempt = 0;

  const resetCopy = () => {
    copyAttempt++;
    clearTimeout(copyTimer);
    copyBtn.textContent = "Copy";
  };

  const copyBtn = button("Copy", async () => {
    resetCopy();
    const attempt = copyAttempt;
    const text = formatSpeakersTxt(current);
    if (!text) return;
    try {
      await copyResult(text, "speakers");
      if (attempt !== copyAttempt || disposed) return;
      copyBtn.textContent = "Copied";
    } catch {
      if (attempt !== copyAttempt || disposed) return;
      copyBtn.textContent = "Copy failed";
    }
    copyTimer = setTimeout(resetCopy, 1800);
  });

  const doSave = (ext, mime, formatter) => {
    const content = formatter(current);
    save(new Blob([content], { type: mime }), outputName(mediaFile.name, `speakers.${ext}`));
    dirty = false;
  };

  const saveJsonBtn = button("Save JSON", () => doSave("json", "application/json", formatSpeakersJson), true);
  saveJsonBtn.setAttribute("data-focus-result", "");
  const saveSrtBtn = button("Save SRT", () => doSave("srt", "application/x-subrip", formatSpeakersSrt));
  const saveVttBtn = button("Save VTT", () => doSave("vtt", "text/vtt", formatSpeakersVtt));
  const saveTxtBtn = button("Save TXT", () => doSave("txt", "text/plain", formatSpeakersTxt));

  exportBar.append(saveJsonBtn, copyBtn, saveSrtBtn, saveVttBtn, saveTxtBtn);

  const sendBtn = button("Send to chat", async () => {
    if (sendBtn.ariaBusy === "true") return;
    if (!current.turns.length) return;
    control("host.send_context", { tool: ctx.tool?.id });
    sendBtn.ariaBusy = "true";
    sendBtn.textContent = "Sending…";
    const snapshot = current;
    const ok = await ctx.onSendToHost(buildChatContextPayload(snapshot, CHAT_CONTEXT_MAX_TURNS));
    if (disposed) return;
    sendBtn.ariaBusy = "false";
    if (snapshot !== current) return;
    sendBtn.textContent = ok ? "Sent" : "Use Copy";
  });
  appendShare(ctx, exportBar, sendBtn);

  ctx.cleanup(() => {
    disposed = true;
    playToken++;
    transcriptLoadGen++;
    clearTimeout(copyTimer);
    activeSample = null;
  });

  // Update labels in place on speaker rename so DOM, scroll position, and focus stay completely undisturbed.
  const updateSpeakerLabelInPlace = (speakerId, nextLabel) => {
    current = computeCurrent();
    const spk = current.speakers.find((s) => s.id === speakerId);
    const label = spk?.label || nextLabel;

    // 1. Update lane label & lane block tooltips/aria-labels
    for (const lane of lanesWrap.querySelectorAll(".is-lane")) {
      if (lane.dataset.speakerId !== speakerId) continue;
      lane.setAttribute("aria-label", label);
      const lbl = lane.querySelector(".is-lane-label");
      if (lbl) lbl.title = label;
      const nameEl = lane.querySelector(".is-lane-name");
      if (nameEl) nameEl.textContent = label;
      for (const blk of lane.querySelectorAll(".is-lane-block")) {
        const range = blk.dataset.rangeText || "";
        blk.title = `${label} · ${range}`;
        blk.setAttribute("aria-label", `Play ${label} from ${range}`);
      }
    }

    // 2. Update chip inputs, sample button, and merge dropdown options
    for (const chip of speakersBar.querySelectorAll(".is-chip")) {
      const chipId = chip.dataset.speakerId;
      if (chipId === speakerId) {
        const input = chip.querySelector(".is-chip-name");
        if (input) {
          input.value = label;
          input.setAttribute("aria-label", `Rename ${label}`);
        }
        const sampleBtn = chip.querySelector(".is-chip-sample");
        if (sampleBtn && spk) {
          sampleBtn.dataset.label = label;
          sampleBtn.title = `Hear ${label} (${formatClock(spk.sampleStartSec)}–${formatClock(spk.sampleEndSec)})`;
        }
        const mergeSel = chip.querySelector(".is-chip-merge");
        if (mergeSel) {
          mergeSel.setAttribute("aria-label", `Merge ${label} into another speaker`);
        }
      } else {
        const mergeSel = chip.querySelector(".is-chip-merge");
        if (mergeSel) {
          for (const opt of mergeSel.options) {
            if (opt.value === speakerId) opt.textContent = label;
          }
        }
      }
    }
    syncSampleButtons();

    // 3. Update turn badges & play button aria-labels
    for (const row of turnsContainer.querySelectorAll(".is-turn")) {
      const badge = row.querySelector(".is-turn-badge");
      if (badge) {
        for (const opt of badge.options) {
          if (opt.value === speakerId) opt.textContent = label;
        }
      }
      if (row.dataset.speakerId === speakerId) {
        const playBtn = row.querySelector(".is-turn-play");
        if (playBtn) {
          playBtn.setAttribute("aria-label", `Play ${label} at ${playBtn.dataset.startClock || ""}`);
        }
      }
    }

    resetCopy();
    sendBtn.textContent = "Send to chat";
  };

  const captureFocusState = () => {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (!active || !root.contains(active)) return null;
    if (active.classList.contains("is-turn-badge")) {
      return { kind: "turn-badge", turnId: active.closest(".is-turn")?.dataset.turnId };
    }
    if (active.classList.contains("is-turn-play")) {
      return { kind: "turn-play", turnId: active.closest(".is-turn")?.dataset.turnId };
    }
    if (active.classList.contains("is-chip-name")) {
      return { kind: "chip-name", speakerId: active.closest(".is-chip")?.dataset.speakerId };
    }
    if (active.classList.contains("is-chip-merge")) {
      return { kind: "chip-merge", speakerId: active.closest(".is-chip")?.dataset.speakerId };
    }
    if (active.classList.contains("is-chip-sample")) {
      return { kind: "chip-sample", speakerId: active.dataset.speakerId };
    }
    if (active === undoBtn) return { kind: "undo" };
    return null;
  };

  const restoreFocusState = (focusState, fallbackSpeakerId = null) => {
    if (!focusState) return;
    let target = null;
    if (focusState.kind === "turn-badge" && focusState.turnId) {
      target = turnsContainer.querySelector(`.is-turn[data-turn-id="${focusState.turnId}"] .is-turn-badge`);
    } else if (focusState.kind === "turn-play" && focusState.turnId) {
      target = turnsContainer.querySelector(`.is-turn[data-turn-id="${focusState.turnId}"] .is-turn-play`);
    } else if (focusState.kind === "chip-name" && focusState.speakerId) {
      target = speakersBar.querySelector(`.is-chip[data-speaker-id="${focusState.speakerId}"] .is-chip-name`);
    } else if (focusState.kind === "chip-merge") {
      const id = fallbackSpeakerId || focusState.speakerId;
      target =
        speakersBar.querySelector(`.is-chip[data-speaker-id="${id}"] .is-chip-merge`) ||
        speakersBar.querySelector(`.is-chip[data-speaker-id="${id}"] .is-chip-name`) ||
        (!undoBtn.hidden ? undoBtn : null);
    } else if (focusState.kind === "chip-sample" && focusState.speakerId) {
      target = speakersBar.querySelector(`.is-chip[data-speaker-id="${focusState.speakerId}"] .is-chip-sample`);
    } else if (focusState.kind === "undo") {
      target = !undoBtn.hidden ? undoBtn : attachBtn;
    }
    target?.focus?.({ preventScroll: true });
  };

  // ---- Dynamic render function ----
  const rerender = (fallbackFocusSpeakerId = null) => {
    const prevScrollTop = turnsContainer.scrollTop;
    const focusState = captureFocusState();

    current = computeCurrent();
    const dur = Math.max(0.01, current.durationSec || 1);
    const hasTurns = current.turns.length > 0;
    const colorById = new Map(current.speakers.map((s) => [s.id, s.color]));

    // 1. Timeline lanes with visible compact speaker labels
    lanesWrap.replaceChildren();
    lanesWrap.hidden = !current.speakers.length;
    if (current.speakers.length) {
      for (const spk of current.speakers) {
        const lane = el("div", "is-lane");
        lane.dataset.speakerId = spk.id;
        lane.style.setProperty("--spk-color", spk.color);
        lane.setAttribute("aria-label", spk.label);

        const laneLabel = el("span", "is-lane-label");
        laneLabel.title = spk.label;
        const laneDot = el("span", "is-lane-dot");
        laneDot.setAttribute("aria-hidden", "true");
        const laneName = el("span", "is-lane-name", spk.label);
        laneLabel.append(laneDot, laneName);

        const laneTrack = el("div", "is-lane-track");
        for (const t of current.turns) {
          if (t.speakerId !== spk.id) continue;
          const block = el("button", "is-lane-block");
          block.type = "button";
          block.dataset.turnId = t.id;
          block.style.setProperty("--spk-color", spk.color);
          const leftPct = (t.start / dur) * 100;
          const widthPct = Math.max(0.5, ((t.end - t.start) / dur) * 100);
          block.style.left = `${leftPct.toFixed(3)}%`;
          block.style.width = `${widthPct.toFixed(3)}%`;
          if (t.overlap) block.classList.add("is-overlap");
          if (t.id === activeTurnId) block.classList.add("is-active");
          const rangeText = `${formatClock(t.start)} – ${formatClock(t.end)}`;
          block.dataset.rangeText = rangeText;
          block.title = `${spk.label} · ${rangeText}`;
          block.setAttribute("aria-label", `Play ${spk.label} from ${rangeText}`);
          block.onclick = () => seekAndPlay(t.start);
          laneTrack.append(block);
        }
        lane.append(laneLabel, laneTrack);
        lanesWrap.append(lane);
      }
      lanesWrap.append(laneNeedleTrack);
    }

    // 2. Speaker chips
    speakersBar.replaceChildren();
    speakersBar.hidden = !current.speakers.length;
    for (const spk of current.speakers) {
      const chip = el("div", "is-chip");
      chip.dataset.speakerId = spk.id;
      chip.style.setProperty("--spk-color", spk.color);

      const dot = el("span", "is-chip-dot");
      dot.setAttribute("aria-hidden", "true");

      const nameInput = el("input", "is-chip-name");
      nameInput.type = "text";
      nameInput.value = spk.label;
      nameInput.maxLength = 48;
      nameInput.setAttribute("aria-label", `Rename ${spk.label}`);
      const commitRename = () => {
        const curSpk = current.speakers.find((s) => s.id === spk.id);
        const curLabel = curSpk?.label || spk.label;
        const next = nameInput.value.trim();
        if (!next) {
          nameInput.value = curLabel;
          return;
        }
        if (next !== curLabel) {
          edits.renames[spk.id] = next;
          dirty = true;
          updateSpeakerLabelInPlace(spk.id, next);
        }
      };
      nameInput.addEventListener("blur", commitRename);
      nameInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          commitRename();
          nameInput.blur();
        } else if (ev.key === "Escape") {
          const curSpk = current.speakers.find((s) => s.id === spk.id);
          nameInput.value = curSpk?.label || spk.label;
          nameInput.blur();
        }
      });

      const sampleBtn = el("button", "is-chip-sample", "▶");
      sampleBtn.type = "button";
      sampleBtn.dataset.speakerId = spk.id;
      sampleBtn.dataset.label = spk.label;
      sampleBtn.title = `Hear ${spk.label} (${formatClock(spk.sampleStartSec)}–${formatClock(spk.sampleEndSec)})`;
      sampleBtn.onclick = () => {
        if (activeSample?.speakerId === spk.id && !media.paused) {
          stopSample();
        } else {
          seekAndPlay(spk.sampleStartSec, { speakerId: spk.id, endSec: spk.sampleEndSec });
        }
      };

      const meta = el("div", "is-chip-meta");
      const sharePct = Math.round(spk.share * 100);
      meta.append(el("span", "is-chip-stats", `${formatDurationShort(spk.speakingSec)} · ${sharePct}%`));

      if (current.speakers.length > 1) {
        const mergeSel = el("select", "is-chip-merge");
        mergeSel.setAttribute("aria-label", `Merge ${spk.label} into another speaker`);
        mergeSel.add(new Option("Merge into…", ""));
        for (const other of current.speakers) {
          if (other.id === spk.id) continue;
          mergeSel.add(new Option(other.label, other.id));
        }
        mergeSel.onchange = () => {
          const targetId = mergeSel.value;
          if (!targetId) return;
          pushUndo("merge");
          edits.merges[spk.id] = targetId;
          dirty = true;
          rerender(targetId);
        };
        meta.append(mergeSel);
      }

      chip.append(dot, nameInput, sampleBtn, meta);
      speakersBar.append(chip);
    }
    syncSampleButtons();

    // 3. Summary & Undo button visibility
    const spkWord = current.speakerCount === 1 ? "speaker" : "speakers";
    const turnWord = current.turns.length === 1 ? "turn" : "turns";
    const alignedTag = current.transcriptAligned ? " · Transcript aligned" : "";
    summary.textContent = `${current.speakerCount} ${spkWord} · ${current.turns.length} ${turnWord} · ${formatClock(current.durationSec)}${alignedTag}`;

    const lastUndo = undoStack[undoStack.length - 1];
    undoBtn.hidden = !lastUndo;
    if (lastUndo) {
      undoBtn.title = `Undo last ${lastUndo.action}`;
      undoBtn.setAttribute("aria-label", `Undo last ${lastUndo.action}`);
    }

    // 4. Turn list (separate play button from plain selectable <p class="is-turn-text">)
    turnsContainer.replaceChildren();
    if (!hasTurns) {
      turnsContainer.append(
        el("div", "is-empty", "No speech detected in this recording. Try a clip with clearer voices."),
      );
    } else {
      for (const turn of current.turns) {
        const row = el("div", "is-turn");
        row.setAttribute("role", "listitem");
        row.dataset.turnId = turn.id;
        row.dataset.speakerId = turn.speakerId || "";
        const color = colorById.get(turn.speakerId) || "#64748B";
        row.style.setProperty("--spk-color", color);
        if (turn.id === activeTurnId) row.classList.add("is-active");

        // Clickable speaker badge select for single-turn reassignment.
        const badge = el("select", "is-turn-badge");
        badge.setAttribute("aria-label", `Speaker for turn at ${formatClock(turn.start)}`);
        if (!turn.speakerId) badge.add(new Option("Unknown", ""));
        for (const spk of current.speakers) {
          badge.add(new Option(spk.label, spk.id));
        }
        badge.value = turn.speakerId || "";
        badge.onchange = () => {
          const nextId = badge.value;
          if (!nextId || nextId === turn.speakerId) return;
          pushUndo("reassignment");
          edits.turnOverrides[turn.id] = nextId;
          dirty = true;
          rerender();
        };

        const content = el("div", "is-turn-content");
        const startClock = formatClock(turn.start);
        const playBtn = el("button", "is-turn-play");
        playBtn.type = "button";
        playBtn.dataset.startClock = startClock;
        playBtn.setAttribute("aria-label", `Play ${turn.speaker} at ${startClock}`);
        playBtn.onclick = () => seekAndPlay(turn.start);

        const head = el("span", "is-turn-head");
        head.append(
          el("span", "is-turn-time", `${startClock} – ${formatClock(turn.end)}`),
          el("span", "is-turn-dur", formatDurationShort(turn.durationSec)),
        );
        if (turn.overlap) head.append(el("span", "is-overlap-pill", "Overlap"));
        playBtn.append(head);
        content.append(playBtn);

        if (turn.text) {
          content.append(el("p", "is-turn-text", turn.text));
        }

        row.append(badge, content);
        turnsContainer.append(row);
      }
    }

    // 5. Export button availability
    for (const btn of [saveJsonBtn, copyBtn, saveSrtBtn, saveVttBtn, saveTxtBtn, sendBtn]) {
      btn.disabled = !hasTurns;
    }
    exportBar.hidden = !hasTurns;
    resetCopy();
    sendBtn.textContent = "Send to chat";

    // Restore scroll position and keyboard focus without jumping.
    turnsContainer.scrollTop = prevScrollTop;
    restoreFocusState(focusState, fallbackFocusSpeakerId);
  };

  rerender();

  root.append(playerCard, speakersBar, toolbar, inlineNote, turnsContainer, exportBar);
  return root;
}

/**
 * Main browser drawer entry point for Identify Speakers.
 */
export async function runIdentifySpeakers(ctx, files) {
  const { signal } = ctx;
  signal.throwIfAborted();

  const { mediaFile, transcriptFile } = splitDroppedFiles(files);
  if (!mediaFile) {
    throw Object.assign(
      new Error("Choose an audio or video recording (you can drop a JSON, SRT, or VTT transcript with it)."),
      { code: "unsupported_format" },
    );
  }

  let initialTranscript = null;
  if (transcriptFile) {
    ctx.status("Reading transcript…");
    const text = await transcriptFile.text();
    signal.throwIfAborted();
    initialTranscript = parseTranscript(text, transcriptFile.name);
  }

  ctx.status("Decoding audio…");
  const pcm16k = await decodeMediaTo16k(mediaFile, signal);
  signal.throwIfAborted();

  ctx.status("Loading speaker model…", 0.02);
  const rawResult = await runDiarizationInWorker(pcm16k, ctx);
  signal.throwIfAborted();

  const view = buildSpeakersView(ctx, { mediaFile, pcm16k, rawResult, initialTranscript });
  ctx.measure?.("identify_speakers_results", rawResult.turns.length || 1, rawResult.turns.length ? 0 : 1);
  ctx.show(view);
}
