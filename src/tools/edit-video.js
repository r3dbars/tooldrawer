// Remove Fillers & Pauses (edit-video). Read the words in a video, cut some of
// them, save the video without them. This file is the panel. The video itself is
// handled by edit-video/media.js and the speech models by edit-video/analyze.js,
// which load once someone has chosen a video.
import { el, button, line, followWords, save, scrollSafe } from "./controls.js";
import { outputName } from "./output-name.js";
import { nextSteps, resultFile } from "./next-steps.js";
import { mediaError, playFailed, trackScrub } from "./transport.js";
import { actionKey, glyph } from "../ui/components/controls.js";
import { formatTime } from "../ui/components/clock.js";
import { formatTenths } from "../ui/components/clip-clock.js";
import { setupSpeedKey } from "../ui/tape-keys.js";
import { control, reportError } from "../ui/metrics.js";
import { markReported, wasReported } from "../telemetry/reported.js";
import { precisePieces, keptLength, remapWords } from "./edit-video/cuts.js";
import { finishCaption } from "./edit-video/caption-text.js";
import { sampleTimings } from "./edit-video/sample.js";
import { createPlayer } from "./edit-video/player.js";
import { createEdits } from "./edit-video/edits.js";
import { createTranscript } from "./edit-video/transcript.js";
import { videoLine } from "./edit-video/timeline.js";
import { MAX_VIDEO_MINUTES } from "./limits.js";

const RATE = 16000, LIMIT = MAX_VIDEO_MINUTES * 60;
const fail = (message, code) => Object.assign(new Error(message), { code, plain: true });
export const tooLong = () => fail(`This video is over ${MAX_VIDEO_MINUTES} minutes. Trim it, or choose a shorter one.`, "too_large");
// Reports a failure to read or save the video at its own stage and passes it on.
// The mark stops the drawer, which shows the message, from reporting it again.
export const failedAt = (stage, site, signal) => error => {
  if (!signal.aborted && error && typeof error === "object" && !wasReported(error)) {
    const unread = /^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(error.name);
    reportError(unread ? "input_read" : stage, error, { tool: "edit-video", ...site });
    markReported(error);
  }
  throw error;
};
const count = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

// The sound as 16 kHz mono, which is what the speech models read.
export async function readSound({ openVideo, speech }, file, ctx) {
  const { input, video, audio, length } = await openVideo(file);
  try {
    if (length > LIMIT) throw tooLong();
    let pcm = new Float32Array(Math.ceil((length + 1) * RATE)), total = 0;
    for await (const block of speech(audio, ctx.signal)) {
      ctx.signal.throwIfAborted();
      const end = total + block.length;
      if (end > (LIMIT + 1) * RATE) throw tooLong();
      if (end > pcm.length) {
        const more = new Float32Array(Math.ceil(end * 1.2));
        more.set(pcm.subarray(0, total));
        pcm = more;
      }
      pcm.set(block, total);
      total = end;
      ctx.status("Reading the sound…", 0.04 * Math.min(1, total / (length * RATE)));
    }
    // The player takes this shape before the picture has loaded.
    const ratio = video ? await video.getDisplayWidth() / await video.getDisplayHeight() : 0;
    return { pcm: pcm.subarray(0, total), length, ratio };
  } finally {
    input.dispose();
  }
}

export async function run(ctx, files) {
  const file = files[0], { signal } = ctx;
  ctx.status("Opening your video…", 0);
  const media = await import("./edit-video/media.js");
  signal.throwIfAborted();
  const { pcm, length, ratio } = await readSound(media, file, ctx).catch(failedAt("input_decode", { err_site: "video_read" }, signal));
  let found = sampleTimings(file), held = 0;
  if (found) ctx.usedModel = false;
  if (!found) {
    const { analyze } = await import("./edit-video/analyze.js");
    const result = await analyze(pcm, data => {
      // A late message from cancelled work must not touch the page.
      if (signal.aborted) return;
      // The sound took the first 4% of the bar.
      const fraction = 0.04 + 0.95 * data.fraction;
      if (data.type === "words") ctx.status("Reading the words…", fraction);
      if (data.type === "progress") ctx.status(data.label, fraction, data.transfer);
    }, signal);
    ctx.usedModel = true;
    signal.throwIfAborted();
    found = result.pieces;
    held = result.held ?? 0;
    if (!found.some(piece => !piece.pause)) throw fail("No speech found. Try a video with a clear voice.", "empty_input");
    ctx.status("Checking the picture during pauses…", 0.95);
    // Marks pauses where the picture changes, so the bulk action leaves them.
    await media.protectScenes(file, found, signal);
  }
  signal.throwIfAborted();
  const pieces = precisePieces(found, length, pcm);
  ctx.measure?.("edit_video_results", pieces.filter(piece => !piece.pause).length, held);
  ctx.show(videoEditor(ctx, { file, media, pieces, length, held, ratio, timings: finishCaption(found, pcm) }));
}

// Deletes finished videos that a closed or crashed page left in private
// storage. One that another open tab still holds is left alone.
export async function clearLeftovers() {
  await (await import("./edit-video/media.js")).clearSaved();
}

// A finished video is a file in private storage until it is replaced or the
// editor closes. A download reads it after save() returns, so it stays for the
// minute save() keeps its address alive, plus time to copy a large one.
const readTime = blob => 60000 + blob.size / 5000;
// A File wrapping a private export still needs the underlying file, even if
// the preview has already loaded. An editor may read it again hours later.
const readers = new WeakMap();
export function holdVideo(ctx, file) {
  const wait = readers.get(file);
  if (wait) wait(new Promise(done => ctx.cleanup(done)));
}

export function finishedFiles(clear) {
  const reading = new Map();
  function waitFor(scratch, wait) {
    const prev = reading.get(scratch);
    reading.set(scratch, prev ? Promise.all([prev, wait]) : wait);
  }
  return {
    // `saving` is the promise for one save. It can end in no download at all.
    reading({ scratch, blob }, saving) {
      if (!scratch) return;
      const wait = saving.catch(() => {}).then(() => new Promise(done => setTimeout(done, readTime(blob))));
      waitFor(scratch, wait);
    },
    handoff(out) {
      const { blob, name, type, scratch } = out;
      const file = resultFile(blob, name, type);
      if (file && scratch) {
        // Allow time for the next tool to open. Only keep it longer if that
        // tool actually takes the file (a person can decline a replacement).
        this.reading(out, Promise.resolve());
        readers.set(file, until => waitFor(scratch, until));
      }
      return file;
    },
    async drop(file) {
      if (!file?.scratch) return;
      // The other tool may accept its copy while we're waiting.
      let wait;
      do {
        wait = reading.get(file.scratch);
        await wait;
      } while (reading.get(file.scratch) !== wait);
      reading.delete(file.scratch);
      await clear(file.scratch);
    },
  };
}

// The sentence above the transcript, before anything is cut.
export function foundLine(fillers, pauses) {
  const parts = [fillers && count(fillers, "filler"), pauses && count(pauses, "long pause")].filter(Boolean);
  return parts.length ? "Found " + parts.join(" and ") + "." : "No fillers or long pauses found.";
}
// One um is often under a second, so whole seconds can read as no change.
export function lengthLine(before, after) {
  const was = formatTenths(before), now = formatTenths(after);
  return was === now ? `Now ${now}.` : `Now ${now} (was ${was}).`;
}
export function changeLine(verb, { words, pauses }, before, after, noun = "word") {
  const what = [words && count(words, noun), pauses && count(pauses, "pause")].filter(Boolean).join(" and ");
  return `${verb} ${what}. ${lengthLine(before, after)}`;
}
function hintLine(review, held) {
  const touch = matchMedia("(pointer: coarse)").matches;
  return (touch ? "Tap a word, or hold and drag to pick more, then tap Delete. Tap a crossed-out word to put it back."
    : "Select words and press Delete. Click a crossed-out word to put it back.") +
    (review ? " Pauses marked “review” stay in until you delete them, because the picture changes." : "") +
    (held ? ` Left ${count(held, "possible cut")} alone to protect speech.` : "");
}

const PLAY = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M6 5a2 2 0 0 1 3-1.73l12 7a2 2 0 0 1 0 3.46l-12 7A2 2 0 0 1 6 19Z"/><path d="M5 4h5v16H5zM14 4h5v16h-5z"/></svg>';
// iPhones and iPads play one video at a time, so the preview seeks there.
const oneVideo = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;

// Word times belong to this handoff only. A later upload gets its own
// analysis even when the name and every byte of the video are the same.
const handoffs = new WeakMap();
export const editedTimings = file => handoffs.get(file);

export function videoEditor(ctx, { file, media, pieces, length, held, ratio, timings }) {
  const edits = createEdits(pieces, length), life = new AbortController();
  const root = el("div", "ev"), stage = el("div", "ev-stage"), note = el("p", "ev-note"),
    words = el("div", "ev-text"), hint = el("p", "note ev-hint");
  // Two copies take turns, so a cut plays without a stall.
  const videos = [0, 1].map(i => {
    const video = el("video");
    video.playsInline = true;
    video.preload = "auto";
    video.tabIndex = -1;
    if (i) video.setAttribute("aria-hidden", "true");
    else video.setAttribute("aria-label", "Your edited video");
    return video;
  });
  if (ratio) stage.style.setProperty("--ratio", ratio);
  stage.append(...videos);
  note.setAttribute("role", "status");
  hint.id = "ev-hint";
  words.setAttribute("aria-label", "Transcript");
  words.setAttribute("aria-describedby", hint.id);
  const say = text => { note.textContent = text; };

  // ---- Playing ----
  const play = button("", () => toggle(), true), seek = scrollSafe(el("input")), clock = el("span", "timecode"), speed = button("", null);
  play.classList.add("round");
  play.innerHTML = PLAY;
  play.setAttribute("aria-label", "Play");
  play.dataset.focusResult = "";
  speed.append(el("span"));
  speed.classList.add("ev-speed");
  Object.assign(seek, { type: "range", min: 0, max: 1000, step: "any", value: 0 });
  seek.setAttribute("aria-label", "Seek playback");
  const follow = followWords(words), fill = videoLine(seek);
  let broken = false, position = 0;
  const player = createPlayer(videos, {
    single: oneVideo(),
    onTime({ source, edited, total }) {
      position = edited;
      seek.value = total ? 1000 * edited / total : 0;
      fill(edited / total);
      const time = formatTime(edited), end = formatTime(total);
      seek.setAttribute("aria-valuetext", time + " of " + end);
      if (clock.textContent !== time + " / " + end) clock.textContent = time + " / " + end;
      const word = text.mark(source);
      if (player?.playing && !text.range()) follow(word);
    },
    onState(playing) { play.setAttribute("aria-label", playing ? "Pause" : "Play"); },
    onError() {
      const { error } = videos.find(video => video.error) ?? {};
      if (broken || life.signal.aborted || !error) return;
      broken = true;
      reportError("playback", mediaError(error));
      say("This browser can’t play this video. Try an MP4 copy.");
    },
  });
  const toggle = () => {
    control(player.playing ? "player.pause" : "player.play");
    if (player.playing) player.pause();
    else Promise.resolve(player.play()).catch(playFailed);
  };
  stage.onclick = toggle;
  seek.oninput = () => player.seekEdited(edits.now * seek.valueAsNumber / 1000);
  trackScrub(seek, { get duration() { return edits.now; }, get currentTime() { return position; } });
  setupSpeedKey(speed);
  speed.addEventListener("change", () => {
    player.speed(Number(speed.value));
    control("player.speed", { rate_pct: Number(speed.value) * 100 });
  });

  // ---- Cutting ----
  const text = createTranscript(words, pieces, {
    onCut: (first, last) => changed("Cut", "cut", edits.cut(first, last)),
    onRestore: i => changed("Put back", "put_back", edits.putBackRun(i)),
    onSeek(i) {
      player.seek((pieces[i].spokenAt ?? pieces[i].start) + 0.005);
      edited("seek_word");
    },
    onPlay: toggle,
    onUndo: undo,
    onRedo: redo,
    onSelect: choice,
  });
  let lastLength = edits.now, next = null;
  // Fixed names and counts only, never the words.
  function edited(name, count) {
    control("edit_video." + name, { tool: "edit-video", ...(count && { count }) });
  }
  function changed(verb, name, result, noun) {
    if (!result) return;
    edited(name, result.words + result.pauses);
    show(verb, result, noun);
  }
  function cleanUp() {
    const result = edits.cleanUp(), focused = document.activeElement === clean;
    if (!result) return;
    edited("clean_up", result.words + result.pauses);
    show("Cleaned up", result, "filler");
    // The button is now disabled and would drop the keyboard. Checking the cut comes next.
    if (focused) play.focus({ preventScroll: true });
  }
  function show(verb, result, noun) {
    const before = apply();
    say(edits.empty ? "Nothing left to save. Put some words back." : changeLine(verb, result, before, edits.now, noun));
  }
  function undo() {
    if (edits.undo()) moved("Undone.", "undo");
  }
  function redo() {
    if (edits.redo()) moved("Redone.", "redo");
  }
  function moved(label, name) {
    edited(name);
    const before = apply();
    say(`${label} ${lengthLine(before, edits.now)}`);
  }
  function apply() {
    const before = lastLength;
    lastLength = edits.now;
    text.paint();
    player.cut(edits.kept);
    refresh();
    return before;
  }

  const clean = button("Clean up video", cleanUp, true),
    fillers = button("Remove fillers", () => changed("Removed", "remove_fillers", edits.removeFillers(), "filler")),
    pauses = button("Shorten pauses", () => changed("Shortened", "shorten_pauses", edits.shortenPauses()));
  const label = el("span", "", "Delete"), remove = button("", () => {
    const range = text.range();
    if (!range) return;
    if (edits.isCut(...range)) changed("Put back", "put_back", edits.putBack(...range));
    else changed("Cut", "cut", edits.cut(...range));
    text.caret(range[0]);
  });
  remove.classList.add("ev-delete");
  remove.append(label);
  const icon = (name, path, fn) => {
    const node = button("", fn);
    node.innerHTML = glyph(path);
    node.setAttribute("aria-label", name);
    node.title = name;
    return node;
  };
  const back = icon("Undo", "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", undo),
    again = icon("Redo", "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3", redo);
  // Pressing a tool must not drop the selection it is about to act on.
  for (const node of [remove, back, again]) for (const type of ["pointerdown", "mousedown"])
    node.addEventListener(type, event => event.preventDefault());

  function choice(range) {
    remove.disabled = !range;
    label.textContent = range && edits.isCut(...range) ? "Put back" : "Delete";
  }
  function refresh() {
    choice(text.range());
    back.disabled = !edits.canUndo;
    again.disabled = !edits.canRedo;
    const ums = edits.fillers(), gaps = edits.pauses();
    // With only one kind to clean up, Clean up video already does it all.
    const both = ums.length && gaps.length;
    for (const [node, list] of [[clean, [...ums, ...gaps]], [fillers, ums], [pauses, gaps]]) {
      node.hidden = !(node === clean ? list.length : both);
      node.disabled = list.every(piece => piece.cut);
    }
    keep.disabled = edits.empty;
    // One filled key at a time. Clean up leads until something is cut, then Save does.
    const cleaned = edits.changed || clean.hidden;
    clean.classList.toggle("primary", !cleaned);
    keep.dataset.key = cleaned ? "primary" : "secondary";
    if (next) for (const node of next.children) node.disabled = edits.empty;
  }
  root.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && /^[zy]$/i.test(event.key)) {
      event.preventDefault();
      if (event.shiftKey || event.key.toLowerCase() === "y") redo();
      else undo();
    }
  });

  // ---- Saving ----
  const keep = actionKey("Save video", { primary: true }), keys = el("div", "transport td-keys");
  keys.append(keep);
  // The last finished file, so saving or handing off the same cut again is instant.
  let made = null, saved = "", exportJob = null, exportSignal = null;
  const files = finishedFiles(media.clearSaved);
  const version = () => JSON.stringify(edits.kept);
  async function finishExport() {
    const wanted = version();
    if (made?.version === wanted) return made;
    // A cancelled save can take a while to stop. A new press starts a new one instead of waiting for it.
    if (exportJob && !exportSignal?.aborted) return exportJob;
    exportSignal = null;
    const pending = exportJob = (async () => {
      files.drop(made);
      made = null;
      let result, work;
      await ctx.run(async job => {
        work = exportSignal = job.signal;
        job.status("Making your video…", 0);
        result = await media.exportVideo(file, edits.kept, {
          signal: job.signal,
          onProgress(fraction) { if (!job.signal.aborted) job.status("Making your video…", fraction); },
        }).catch(failedAt("export", { err_site: "video_save" }, job.signal));
        job.signal.throwIfAborted();
      });
      // Cancel can land after the file is finished. Nobody will download it.
      if (work?.aborted || life.signal.aborted) {
        files.drop(result);
        result = null;
      }
      if (life.signal.aborted || !result) return null;
      made = {
        version: wanted,
        blob: result.blob,
        scratch: result.scratch,
        name: outputName(file.name, "edited." + (result.mp4 ? "mp4" : "webm")),
        type: result.mp4 ? "video/mp4" : "video/webm",
      };
      return made;
    })();
    try {
      return await pending;
    } finally {
      if (exportJob === pending) exportJob = null;
    }
  }
  let uncut;
  next = nextSteps(ctx, [
    { id: "add-captions", label: "Add captions" },
    { id: "reframe-video", label: "Reframe" },
  ], async ({ id }) => {
    player.pause();
    if (edits.empty) return null;
    let result;
    if (!edits.changed) {
      result = uncut ??= new File([file], file.name || "video.mp4", { type: file.type });
    } else {
      const out = await finishExport();
      if (!out || life.signal.aborted || out.version !== version()) return null;
      result = files.handoff(out);
    }
    if (result && id === "add-captions" && timings?.length === pieces.length) {
      // Use speech boundaries, not the continuous intervals used to select
      // text. A deleted word can overlap a cut edge by a few milliseconds.
      const words = timings.filter((word, i) => !word.pause && !pieces[i].cut);
      const timed = remapWords(words, edits.kept, length);
      if (timed.length && timed.length === words.length) handoffs.set(result, timed);
    }
    return result;
  });
  keep.addEventListener("click", async () => {
    const activation = ctx.activation;
    const stale = () => life.signal.aborted || activation !== ctx.activation;
    player.pause();
    const out = await finishExport();
    if (stale()) return;
    if (document.activeElement === document.body || document.activeElement === play) keep.focus({ preventScroll: true });
    // Cancelled or failed. The drawer says which, and the cuts are still here.
    if (!out) return;
    const { blob, name } = out;
    try {
      const saving = (async () => save(blob, name))();
      files.reading(out, saving);
      const ok = await saving;
      if (stale()) return;
      if (ok) saved = out.version;
      say(ok ? `Saved. Your video is ${formatTenths(keptLength(JSON.parse(out.version)))} long.` : "Save unconfirmed. Check Downloads before trying again.");
    } catch {
      // save() has already reported why.
      if (!stale()) say("The download was blocked. Press Save video to try again.");
    }
  });
  const unsaved = () => edits.changed && version() !== saved;
  // Start over and a new video ask first. So does leaving the page.
  ctx.guard?.(unsaved);
  if (ctx.isStandalone?.()) addEventListener("beforeunload", event => {
    if (!unsaved()) return;
    event.preventDefault();
    // Older browsers only look at this.
    event.returnValue = true;
  }, { signal: life.signal });

  // ---- Putting it together ----
  const deck = el("div", "playback ev-player"), helpers = line(clean, fillers, pauses), tools = el("div", "ev-tools");
  deck.append(line(play, seek, clock, speed));
  helpers.classList.add("ev-helpers");
  tools.setAttribute("role", "toolbar");
  tools.setAttribute("aria-label", "Edit");
  tools.append(remove, back, again, keys);
  root.append(stage, deck, helpers, note, words, hint, tools, ...(next ? [next] : []));
  // Say so only when there is a second or more somebody might expect to go.
  const ends = pieces[0]?.cutStart >= 1 || length - pieces.at(-1)?.cutEnd >= 1;
  hint.textContent = hintLine(pieces.filter(piece => piece.manual).length, held) +
    (ends ? " Only pauses between words are shortened." : "");
  say(foundLine(edits.fillers().length, edits.pauses().length));
  player.load(ctx.url(file));
  apply();
  // Phones show a black frame until the video has been asked for a moment.
  player.seek(0.001);
  ctx.cleanup(() => {
    life.abort();
    text.destroy();
    player.load("");
    files.drop(made);
    made = null;
  });
  return root;
}
