// Identify Speakers. Find who speaks and when in an audio or video recording,
// optionally align a JSON/SRT/VTT transcript, rename or merge speakers, and
// export the timeline or speaker-labeled transcript.
import { button, copyFocus, copyResult, el, fadeMore, followWords, leaveField, resetPicker, save } from "./controls.js";
import { outputName } from "./output-name.js";
import { transcriptAdvice } from "./studio-recovery.js";
import { playFailed, transport, waveform } from "./transport.js";
import { control, reportError } from "../ui/metrics.js";
import { formatTime } from "../ui/components/clock.js";
import { copy, download } from "../ui/components/controls.js";
import { confirmSelect } from "../ui/components/confirm-select.js";
import { markReported, wasReported } from "../telemetry/reported.js";
import { drawerDiagnostic } from "../telemetry/vocab.js";
import {
  SAMPLE_RATE,
  applySpeakerEdits,
  attachToCorrected,
  formatSpeakersJson,
  formatSpeakersSrt,
  formatSpeakersTxt,
  formatSpeakersVtt,
  parseTranscript,
} from "./identify-speakers/core.js";
import {
  CHAT_CONTEXT_MAX_TURNS,
  buildChatContextPayload,
  decodeMediaTo16k,
  formatDurationShort,
  installPcmFallbackPlayer,
  runDiarizationInWorker,
  splitDroppedFiles,
} from "./identify-speakers/player.js";
import { askBeforeLeaving } from "./identify-speakers/leaving.js";
import { wordsKey } from "./identify-speakers/add-words.js";
import { takeTranscriptDrops } from "./identify-speakers/drops.js";
import { SOMEONE_ELSE, afterPress, sameNameRow, stopMark, withSomeoneElse } from "./identify-speakers/turns.js";
import { MOST_SPEAKERS, SAMPLE_MARK, endInside, exportKey, readTranscript, shownLength, speakerColor, timingIssue } from "./identify-speakers/view.js";

export {
  MAX_MEDIA_FILE_BYTES,
  buildChatContextPayload,
  decodeMediaTo16k,
  installPcmFallbackPlayer,
  isTranscriptFile,
} from "./identify-speakers/player.js";

const UNDO_STACK_LIMIT = 30;
const WORKER_ERROR_STAGES = new Set([
  "model_fetch",
  "model_cache",
  "model_verify",
  "model_decode",
  "model_session",
  "model_infer",
  "worker",
]);

function buildSpeakersView(ctx, { mediaFile, pcm16k, rawResult, initialTranscript }) {
  const root = el("div", "is-root");
  const edits = { renames: {}, merges: {}, turnOverrides: {} };
  const undoStack = [];
  // An unrelated transcript must not replace detected turns with unplayable
  // timestamps, or turn silence into a speaker-labeled result.
  const hasSpeech = rawResult.turns.length > 0;
  const initialIssue = hasSpeech && initialTranscript ? timingIssue(initialTranscript, rawResult.durationSec) : "";
  // The turns the words are matched to, and the rows on screen before this person's edits.
  let rows = { detected: rawResult, shown: rawResult };
  const attachWords = (segments) => {
    const { turnOverrides, ...next } = attachToCorrected(rows, edits, endInside(segments, rawResult.durationSec));
    edits.turnOverrides = turnOverrides;
    rows = next;
  };
  if (hasSpeech && initialTranscript && !initialIssue) attachWords(initialTranscript);
  let nextRevision = 0;
  let stateRevision = 0;
  let savedRevision = 0;
  let mutationCount = 0;
  let disposed = false;
  let activeSample = null; // { speakerId, endSec }
  let activeTurnId = null;
  let tappedTurnId = null; // Two turns can cover one moment. The tapped one is the one playing.
  let playToken = 0;
  let transcriptLoadGen = 0;
  let usingPcmFallback = false;

  const unsaved = () => stateRevision !== savedRevision;
  ctx.guard(unsaved);
  askBeforeLeaving(ctx, { root, unsaved, labelOf: (id) => current.speakers.find((s) => s.id === id)?.label });

  const computeCurrent = () => applySpeakerEdits(rows.shown, edits);

  let current = computeCurrent();

  const pushUndo = (actionLabel) => {
    undoStack.push({
      action: actionLabel,
      rev: stateRevision,
      rows,
      renames: { ...edits.renames },
      merges: { ...edits.merges },
      turnOverrides: { ...edits.turnOverrides },
    });
    if (undoStack.length > UNDO_STACK_LIMIT) undoStack.shift();
  };

  // One edit that redraws the rows: an Undo step, the change, then the new result.
  const edited = (action, change, focusSpeakerId) => {
    pushUndo(action);
    change();
    stateRevision = ++nextRevision;
    mutationCount++;
    showInlineNote("");
    rerender(focusSpeakerId);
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
  media.addEventListener("error", (event) => {
    if (usingPcmFallback) {
      event?.stopImmediatePropagation?.();
      return;
    }
    if (!disposed && media.error && media.getAttribute("src") && activatePcmFallback()) {
      event?.stopImmediatePropagation?.();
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
  fadeMore(turnsContainer);

  // ---- Speaker chips bar (created before transport() invokes syncPlayhead) ----
  const speakersBar = el("div", "is-speakers");
  speakersBar.setAttribute("role", "region");
  speakersBar.setAttribute("aria-label", "Detected speakers");

  const syncSampleButtons = () => {
    for (const btn of speakersBar.querySelectorAll(".is-chip-sample")) {
      const playing = Boolean(activeSample && activeSample.speakerId === btn.dataset.speakerId && !media.paused);
      btn.setAttribute("aria-pressed", String(playing));
      btn.setAttribute(
        "aria-label",
        playing ? `Stop ${btn.dataset.label} sample` : `Play 3-second voice sample of ${btn.dataset.label}`,
      );
    }
  };

  const seekAndPlay = async (startSec, sampleLimit = null, turnId = null) => {
    const token = ++playToken;
    tappedTurnId = turnId;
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

  const playTurn = (turn) => {
    if (!media.paused && !activeSample && activeTurnId === turn.id) stopSample();
    else seekAndPlay(turn.start, null, turn.id);
  };

  const { sync: markPlaying, playLabel } = stopMark(turnsContainer);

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
        // A seek can stop a hair before the turn it was sent to.
        if (pos >= t.start - (t.id === tappedTurnId ? 0.05 : 0) && pos <= t.end) {
          if (!foundTurn || t.id === tappedTurnId) foundTurn = t;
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
    markPlaying(!disposed && !media.paused && !activeSample ? activeTurnId : null);
    for (const chip of speakersBar.querySelectorAll(".is-chip")) {
      chip.classList.toggle("is-speaking", !media.paused && activeSpeakers.has(chip.dataset.speakerId));
    }
  };

  media.addEventListener("play", () => syncPlayhead(media.currentTime));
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
  deck.querySelector(".round")?.setAttribute("data-focus-result", "");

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
    rows = snap.rows;
    stateRevision = snap.rev;
    mutationCount++;
    showInlineNote("");
    rerender();
    announce(`Undid the last ${snap.action}.`);
  });
  undoBtn.classList.add("is-undo-btn");
  const syncUndo = () => {
    const lastUndo = undoStack[undoStack.length - 1];
    undoBtn.hidden = !lastUndo;
    if (lastUndo) {
      undoBtn.title = `Undo last ${lastUndo.action}`;
      undoBtn.setAttribute("aria-label", `Undo last ${lastUndo.action}`);
    }
    attachBtn.textContent = rows.shown.transcriptAligned ? "Replace transcript" : "Attach transcript";
    words.key.hidden = !hasSpeech || rows.shown.transcriptAligned;
  };

  const attachBtn = button("Attach transcript", () => {
    transcriptInput.click();
  });
  attachBtn.classList.add("is-attach-btn");
  attachBtn.hidden = !hasSpeech;

  const words = wordsKey(ctx, {
    pcm: pcm16k, toolbar, showInlineNote: text => showInlineNote(text), turns: () => rows.detected.turns, next: () => attachBtn,
    naming: () => speakersBar.contains(document.activeElement) && document.activeElement.classList.contains("is-chip-name"),
    attach(lines) {
      edited("words", () => attachWords(lines));
      announce("Words added. You can undo this.");
    },
  });
  const same = sameNameRow(ctx, ([first, ...others]) => {
    edited("merge", () => { for (const other of others) edits.merges[other.id] = first.id; });
    announce(`Merged into ${first.label}. You can undo this.`);
  });
  const inlineNote = el("p", "is-inline-note");
  inlineNote.hidden = true;
  inlineNote.setAttribute("role", "status");

  // Under the keys that were pressed, so a message never moves them.
  const showInlineNote = (msg, under = words.last()) => {
    if (msg && root.firstChild) under.after(inlineNote);
    inlineNote.textContent = msg;
    inlineNote.hidden = !msg;
  };
  if (initialIssue) showInlineNote(initialIssue);
  // Said, not shown: the page already shows each edit, and a new line would move the turns.
  const spoken = el("span", "sr-only");
  spoken.setAttribute("role", "status");
  const announce = (msg) => { spoken.textContent = msg; };
  const nameOf = (id) => current.speakers.find((s) => s.id === id)?.label || "Unknown";

  const attachTranscriptFile = async (picked) => {
    if (!picked || disposed || !hasSpeech) return;
    // A name still being typed counts. Leaving the field keeps it.
    if (speakersBar.contains(document.activeElement)) document.activeElement.blur();
    const myGen = ++transcriptLoadGen;
    const editsAtStart = mutationCount;
    const stale = () => disposed || myGen !== transcriptLoadGen || editsAtStart !== mutationCount;
    let bytes;
    try {
      bytes = await picked.arrayBuffer();
    } catch (err) {
      if (stale()) return;
      reportError("input_read", drawerDiagnostic(err), { tool: ctx.tool?.id });
      showInlineNote("Could not read that transcript file. Use JSON, SRT, or VTT.");
      return;
    }
    if (stale()) return;
    try {
      const parsed = parseTranscript(bytes, picked.name);
      const issue = timingIssue(parsed, rawResult.durationSec);
      if (issue) return showInlineNote(issue);
      words.stop();
      edited("transcript", () => attachWords(parsed));
    } catch (err) {
      if (stale()) return;
      reportError(
        "input_decode",
        Object.assign(new Error("Could not parse transcript"), { name: err?.name || "Error", code: "bad_format" }),
        { tool: ctx.tool?.id },
      );
      showInlineNote(transcriptAdvice(err?.message));
    }
  };

  transcriptInput.onchange = async () => {
    const picked = transcriptInput.files?.[0];
    transcriptInput = resetPicker(transcriptInput);
    await attachTranscriptFile(picked);
  };
  ctx.onInterrupt?.(() => {
    words.stop();
    resetCopy();
    transcriptLoadGen++;
    transcriptInput = resetPicker(transcriptInput);
  });

  toolbarActions.append(undoBtn, attachBtn, words.key, transcriptInput);
  toolbar.append(summary, toolbarActions, spoken);

  takeTranscriptDrops(root, (dropped) => {
    if (dropped.length === 1) return attachTranscriptFile(dropped[0]);
    transcriptLoadGen++;
    showInlineNote("Choose one transcript at a time.");
  });

  // ---- Export bar ----
  const exportBar = el("div", "is-exports");
  let copyTimer;
  let copyAttempt = 0;

  const resetCopy = () => {
    copyAttempt++;
    clearTimeout(copyTimer);
    copyBtn.classList.remove("done");
    copyLabel.textContent = "Copy";
  };

  const copyBtn = exportKey(copy, "Copy", async () => {
    resetCopy();
    const attempt = copyAttempt;
    const isCurrent = () => !document.hidden && attempt === copyAttempt && !disposed && !ctx.signal?.aborted && copyBtn.isConnected;
    const text = formatSpeakersTxt(current);
    if (!text) return;
    try {
      await copyResult(text, "result", copyFocus(copyBtn), isCurrent);
      if (!isCurrent()) return;
      showInlineNote("");
      copyBtn.classList.add("done");
      copyLabel.textContent = "Copied";
    } catch {
      if (!isCurrent()) return;
      copyLabel.textContent = "Copy failed";
      showInlineNote("Your browser blocked copying. Use Save TXT to keep the turns.", exportBar);
    }
    copyTimer = setTimeout(resetCopy, 1800);
  }, true);
  const copyLabel = copyBtn.querySelector(".is-key-label");

  let nextSaveSeq = 0;
  let completedSaveSeq = 0;

  const isStaleSave = (saveRevision, saveMutation, saveActivation) =>
    disposed ||
    ctx.signal?.aborted ||
    ctx.activation !== saveActivation ||
    mutationCount !== saveMutation ||
    stateRevision !== saveRevision;

  const finishSave = (result, saveSeq, saveRevision, saveMutation, saveActivation) => {
    if (isStaleSave(saveRevision, saveMutation, saveActivation)) return false;
    if (result === true) {
      completedSaveSeq = Math.max(completedSaveSeq, saveSeq);
      savedRevision = saveRevision;
      showInlineNote("");
      return true;
    }
    return false;
  };

  const failSave = (saveSeq, saveRevision, saveMutation, saveActivation) => {
    if (!isStaleSave(saveRevision, saveMutation, saveActivation) && completedSaveSeq < saveSeq) {
      showInlineNote("Saving is blocked here. Use Copy instead.", exportBar);
    }
    return false;
  };

  const doSave = (ext, mime, formatter) => {
    if (disposed || ctx.signal?.aborted || !current.turns.length) return false;
    const saveSeq = ++nextSaveSeq;
    const saveRevision = stateRevision;
    const saveMutation = mutationCount;
    const saveActivation = ctx.activation;
    let blob, filename;
    try {
      const content = formatter(current);
      blob = new Blob([content], { type: mime });
      filename = outputName(mediaFile.name, `speakers.${ext}`);
    } catch (err) {
      reportError(
        "output",
        Object.assign(new Error("Could not format speaker export"), {
          name: err?.name || "Error",
          code: "encode_failed",
        }),
        { tool: ctx.tool?.id },
      );
      return failSave(saveSeq, saveRevision, saveMutation, saveActivation);
    }
    let result;
    try {
      result = save(blob, filename);
    } catch {
      return failSave(saveSeq, saveRevision, saveMutation, saveActivation);
    }
    if (result && typeof result.then === "function") {
      return result.then(
        (ok) => finishSave(ok, saveSeq, saveRevision, saveMutation, saveActivation),
        () => failSave(saveSeq, saveRevision, saveMutation, saveActivation),
      );
    }
    return finishSave(result, saveSeq, saveRevision, saveMutation, saveActivation);
  };

  const saveJsonBtn = exportKey(download, "Save JSON", () => doSave("json", "application/json", formatSpeakersJson));
  const saveSrtBtn = exportKey(download, "Save SRT", () => doSave("srt", "application/x-subrip", formatSpeakersSrt));
  const saveVttBtn = exportKey(download, "Save VTT", () => doSave("vtt", "text/vtt", formatSpeakersVtt));
  const saveTxtBtn = exportKey(download, "Save TXT", () => doSave("txt", "text/plain", formatSpeakersTxt));

  exportBar.append(copyBtn, saveTxtBtn, saveSrtBtn, saveVttBtn, saveJsonBtn);

  let sendTimer;
  function resetSend() {
    if (sendBtn.ariaBusy === "true") return;
    clearTimeout(sendTimer);
    sendBtn.disabled = !current.turns.length;
    sendBtn.textContent = "Send to chat";
  }
  const sendBtn = button("Send to chat", async () => {
    if (sendBtn.disabled || sendBtn.hidden || !sendBtn.isConnected || disposed || ctx.signal?.aborted) return;
    const snapshot = current;
    const activation = ctx.activation;
    sendBtn.disabled = true;
    control("host.send_context", { tool: ctx.tool?.id });
    sendBtn.ariaBusy = "true";
    sendBtn.textContent = "Sending…";
    let ok;
    try {
      ok = await ctx.onSendToHost?.(buildChatContextPayload(snapshot, CHAT_CONTEXT_MAX_TURNS));
    } catch {
      ok = false;
    }
    if (disposed || ctx.signal?.aborted) return;
    sendBtn.ariaBusy = "false";
    if (!sendBtn.isConnected || snapshot !== current || activation !== ctx.activation) return resetSend();
    sendBtn.textContent = ok ? "Sent" : "Use Copy";
    sendTimer = setTimeout(resetSend, 1800);
  });
  if (!ctx.isStandalone?.()) {
    sendBtn.dataset.share = "";
    sendBtn.hidden = !ctx.isConnected?.();
    exportBar.append(sendBtn);
  }

  ctx.cleanup(() => {
    disposed = true;
    playToken++;
    transcriptLoadGen++;
    clearTimeout(copyTimer);
    clearTimeout(sendTimer);
    activeSample = null;
  });

  // Tell the stylesheet how long each name is, so labels take the room they need.
  const fitNames = () => {
    const longest = Math.max(7, ...current.speakers.map((s) => s.label.length));
    for (const box of [playerCard, turnsContainer]) box.style.setProperty("--is-name-length", longest);
  };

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
        blk.title = `${label}, ${range}`;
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
          sampleBtn.title = `Hear ${label} (${formatTime(spk.sampleStartSec)}–${formatTime(spk.sampleEndSec)})`;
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
          playBtn.dataset.speaker = label;
          playLabel(playBtn);
        }
      }
    }

    fitNames();
    resetCopy();
    resetSend();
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
    if (active === undoBtn || active === same.key) return { kind: "undo" };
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
        lane.style.setProperty("--spk-color", speakerColor(spk.color));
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
          block.style.setProperty("--spk-color", speakerColor(spk.color));
          const leftPct = (t.start / dur) * 100;
          const widthPct = Math.max(0.5, ((t.end - t.start) / dur) * 100);
          block.style.left = `${leftPct.toFixed(3)}%`;
          block.style.width = `${widthPct.toFixed(3)}%`;
          if (t.overlap) block.classList.add("is-overlap");
          if (t.id === activeTurnId) block.classList.add("is-active");
          const rangeText = `${formatTime(t.start)} – ${formatTime(t.end)}`;
          block.dataset.rangeText = rangeText;
          block.title = `${spk.label}, ${rangeText}`;
          block.setAttribute("aria-label", `Play ${spk.label} from ${rangeText}`);
          block.onclick = () => playTurn(t);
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
      chip.style.setProperty("--spk-color", speakerColor(spk.color));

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
          pushUndo("rename");
          edits.renames[spk.id] = next;
          stateRevision = ++nextRevision;
          mutationCount++;
          showInlineNote("");
          updateSpeakerLabelInPlace(spk.id, next);
          syncUndo();
          announce(`Renamed ${curLabel} to ${next}.`);
          // Leaving the field for another key must not move that key away from the finger.
          afterPress().then(() => { if (!disposed) same.sync(current.speakers); });
        }
      };
      nameInput.addEventListener("blur", commitRename);
      nameInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          commitRename();
          leaveField(nameInput);
        } else if (ev.key === "Escape") {
          const curSpk = current.speakers.find((s) => s.id === spk.id);
          nameInput.value = curSpk?.label || spk.label;
          leaveField(nameInput);
        }
      });

      const sampleBtn = el("button", "is-chip-sample");
      sampleBtn.innerHTML = SAMPLE_MARK;
      sampleBtn.type = "button";
      sampleBtn.dataset.speakerId = spk.id;
      sampleBtn.dataset.label = spk.label;
      sampleBtn.title = `Hear ${spk.label} (${formatTime(spk.sampleStartSec)}–${formatTime(spk.sampleEndSec)})`;
      sampleBtn.onclick = () => {
        if (activeSample?.speakerId === spk.id && !media.paused) {
          stopSample();
        } else {
          seekAndPlay(spk.sampleStartSec, { speakerId: spk.id, endSec: spk.sampleEndSec });
        }
      };

      const meta = el("div", "is-chip-meta");
      const sharePct = Math.round(spk.share * 100);
      const stats = el("span", "is-chip-stats");
      stats.append(el("span", "", formatDurationShort(spk.speakingSec)), el("span", "", `${sharePct}%`));
      meta.append(stats);

      if (current.speakers.length > 1) {
        const mergeSel = el("select", "is-chip-merge");
        mergeSel.setAttribute("aria-label", `Merge ${spk.label} into another speaker`);
        mergeSel.add(new Option("Merge into…", ""));
        for (const other of current.speakers) {
          if (other.id === spk.id) continue;
          mergeSel.add(new Option(other.label, other.id));
        }
        confirmSelect(mergeSel, (targetId) => {
          const done = `Merged ${nameOf(spk.id)} into ${nameOf(targetId)}. You can undo this.`;
          edited("merge", () => { edits.merges[spk.id] = targetId; }, targetId);
          announce(done);
        }, (targetId) => {
          mergeText.textContent = targetId ? `Merge into ${nameOf(targetId)}?` : "Merge into…";
          announce(targetId ? `Press Enter to merge ${nameOf(spk.id)} into ${nameOf(targetId)}.` : "");
        });
        // The words are drawn beside the menu, so the menu can keep the 16px text that stops
        // a phone zooming in. It lies over them, unseen, and takes the tap.
        const mergeBox = el("span", "is-chip-merge-box");
        const mergeText = el("span", "", "Merge into…");
        mergeText.setAttribute("aria-hidden", "true");
        mergeBox.append(mergeText, mergeSel);
        meta.append(mergeBox);
      }

      chip.append(dot, nameInput, sampleBtn, meta);
      speakersBar.append(chip);
    }
    syncSampleButtons();

    // 3. Summary & Undo button visibility
    const spkWord = current.speakerCount === 1 ? "speaker" : "speakers";
    const turnWord = current.turns.length === 1 ? "turn" : "turns";
    summary.textContent = `${current.speakerCount} ${spkWord}, ${current.turns.length} ${turnWord}`;

    syncUndo();
    same.sync(current.speakers);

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
        row.style.setProperty("--spk-color", speakerColor(colorById.get(turn.speakerId)));
        if (turn.id === activeTurnId) row.classList.add("is-active");

        // Clickable speaker badge select for single-turn reassignment.
        const badge = el("select", "is-turn-badge");
        badge.setAttribute("aria-label", `Speaker for turn at ${formatTime(turn.start)}`);
        if (!turn.speakerId) badge.add(new Option("Unknown", ""));
        for (const spk of current.speakers) {
          badge.add(new Option(spk.label, spk.id));
        }
        if (current.speakers.length < MOST_SPEAKERS) {
          badge.append(el("hr"));
          badge.add(new Option("Someone else", SOMEONE_ELSE));
        }
        badge.value = turn.speakerId || "";
        confirmSelect(badge, (picked) => {
          let nextId = picked;
          edited("reassignment", () => {
            if (picked === SOMEONE_ELSE) ({ rows, id: nextId } = withSomeoneElse(rows, edits, current.speakers));
            edits.turnOverrides[turn.id] = nextId;
          });
          announce(`Turn at ${formatTime(turn.start)} is now ${nameOf(nextId)}. You can undo this.`);
        }, (nextId) => {
          announce(nextId ? `Press Enter to ${nextId === SOMEONE_ELSE ? "give this turn to someone else" : `change this turn to ${nameOf(nextId)}`}.` : "");
        });

        const content = el("div", "is-turn-content");
        const startClock = formatTime(turn.start);
        const playBtn = el("button", "is-turn-play");
        playBtn.type = "button";
        playBtn.dataset.startClock = startClock;
        playBtn.dataset.speaker = turn.speaker;
        playLabel(playBtn);
        playBtn.onclick = () => playTurn(turn);

        const head = el("span", "is-turn-head");
        const length = shownLength(turn);
        const brief = length.replace("Under ", "<");
        if (brief !== length) playBtn.setAttribute("aria-description", length);
        head.append(
          el("span", "is-turn-time", `${startClock} – ${formatTime(turn.end)}`),
          el("span", "is-turn-dur", brief),
        );
        if (turn.overlap) head.append(el("span", "is-overlap-pill", "Overlap"));
        playBtn.append(head);
        content.append(playBtn);

        if (turn.text) {
          content.append(el("p", "is-turn-text", turn.text));
        }

        // The whole row plays the turn. Its speaker menu keeps its own click, and a
        // drag that selects transcript text plays nothing.
        row.onclick = e => {
          if (e.target.closest("select, button") || !getSelection().isCollapsed) return;
          playTurn(turn);
        };

        row.append(badge, content);
        turnsContainer.append(row);
      }
    }

    fitNames();
    syncPlayhead();

    // 5. Export button availability
    for (const btn of [saveJsonBtn, copyBtn, saveSrtBtn, saveVttBtn, saveTxtBtn]) {
      btn.disabled = !hasTurns;
    }
    exportBar.hidden = !hasTurns;
    resetCopy();
    resetSend();

    // Restore scroll position and keyboard focus without jumping.
    turnsContainer.scrollTop = prevScrollTop;
    restoreFocusState(focusState, fallbackFocusSpeakerId);
  };

  rerender();

  // Explain a rejected initial transcript before the player fills the phone
  // screen. Later messages appear beside Attach and the export controls.
  if (initialIssue) root.append(inlineNote);
  root.append(playerCard, speakersBar, same.row, toolbar);
  if (!initialIssue) root.append(inlineNote);
  root.append(turnsContainer, exportBar);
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
  if (files.length > (transcriptFile ? 2 : 1)) {
    throw Object.assign(new Error("Choose one recording on its own or with one transcript."), { code: "unsupported_format" });
  }

  let initialTranscript = null;
  if (transcriptFile) {
    initialTranscript = await readTranscript(ctx, transcriptFile);
  }

  ctx.status("Decoding audio…");
  const pcm16k = await decodeMediaTo16k(mediaFile, signal, ctx.status);
  signal.throwIfAborted();

  ctx.status("Preparing model…", 0);
  let rawResult;
  try {
    rawResult = await runDiarizationInWorker(pcm16k, ctx);
  } catch (err) {
    if (!signal.aborted && !wasReported(err)) {
      const stage = WORKER_ERROR_STAGES.has(err?.stage) ? err.stage : "run";
      const safeErr = drawerDiagnostic(err);
      reportError(stage, safeErr, { tool: ctx.tool?.id, model_id: "nemotron_diarize", backend: "wasm" });
      markReported(err);
    }
    throw err;
  }
  signal.throwIfAborted();

  const view = buildSpeakersView(ctx, { mediaFile, pcm16k, rawResult, initialTranscript });
  ctx.measure?.("identify_speakers_results", rawResult.turns.length || 1, rawResult.turns.length ? 0 : 1);
  ctx.show(view);
}
