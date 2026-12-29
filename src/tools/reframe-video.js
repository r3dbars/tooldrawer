// Reframe Video. Turn a wide video into a vertical one that keeps the right
// person in the frame. This file is the panel. reframe-video/analyze.js finds the
// scenes and faces, planner.js decides the framing, edits.js holds what the person
// changed, and compositor.js paints both the preview and the saved file.
import { el, button, outputName, save } from "./controls.js";
import { nextSteps } from "./next-steps.js";
import { mediaError, playFailed } from "./transport.js";
import { finishedFiles, holdVideo } from "./edit-video.js";
import { actionKey, glyph } from "../ui/components/controls.js";
import { formatTime } from "../ui/components/clock.js";
import { formatClipTime } from "../ui/components/clip-clock.js";
import { setupSpeedKey } from "../ui/tape-keys.js";
import { control, reportError } from "../ui/metrics.js";
import { cameraAt, cutMarks, facesAt, planMoves, planVideo, summarizePlan } from "./reframe-video/planner.js";
import { createEdits } from "./reframe-video/edits.js";
import { createReframePlayer, placeName } from "./reframe-video/player.js";
import { createTimeline } from "./reframe-video/timeline.js";
import { watchLoads } from "./reframe-video/loads.js";
import { settle } from "./reframe-video/settle.js";

// How far one press moves the frame, as a share of its width.
const STEP = 0.1;
// Short enough for two lines at 320 px, so the controls below do not move after it.
const SAMPLE_NOTE = "This sample is already checked. Your own video is checked on this device.";
const REPORTED = Symbol.for("td.reported");
// Reports a failure at its own stage and passes it on. The mark stops the
// drawer, which shows the message, from reporting it again.
const failedAt = (stage, site, signal) => error => {
  if (!signal.aborted && error && typeof error === "object" && !error[REPORTED]) {
    const unread = /^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(error.name);
    reportError(unread ? "input_read" : stage, error, { tool: "reframe-video", ...site });
    try { Object.defineProperty(error, REPORTED, { value: true }); } catch {}
  }
  throw error;
};
const count = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

/** "Saving your video…" and "about 2 min left" as one line. */
export const withTime = (label, left) => left ? label.replace(/(?:…|\.\.\.)?$/, ", " + left) : label;

/**
 * Keeps the screen on during a long job. A screen that locks puts the page to sleep and
 * the job with it. The browser lets go whenever the page is hidden, so this asks again
 * when it comes back. A refusal changes nothing: chat panels and low batteries refuse.
 * Call the result when the job ends. Any of `signals` ends it too.
 */
export function keepAwake(signals = [], { nav = globalThis.navigator, doc = globalThis.document } = {}) {
  const life = new AbortController();
  let lock = null;
  const drop = one => { one?.release().catch(() => {}); };
  const rest = () => {
    life.abort();
    drop(lock);
    lock = null;
  };
  const ask = async () => {
    if (life.signal.aborted || lock || doc?.visibilityState !== "visible") return;
    try {
      const got = await nav.wakeLock?.request("screen");
      // The job ended, or a second request was quicker.
      if (!got || life.signal.aborted || lock) return drop(got);
      lock = got;
      got.addEventListener("release", () => { if (lock === got) lock = null; });
    } catch { /* Not allowed here. */ }
  };
  if (signals.some(signal => signal.aborted)) return rest;
  for (const signal of signals) signal.addEventListener("abort", rest, { once: true, signal: life.signal });
  doc?.addEventListener("visibilitychange", ask, { signal: life.signal });
  ask();
  return rest;
}

export async function runReframe(ctx, files) {
  const file = files[0], { signal } = ctx, known = file._reframeAnalysis;
  holdVideo(ctx, file);
  ctx.status("Opening your video…");
  const media = await import("./reframe-video/media.js");
  signal.throwIfAborted();
  // Checks the picture, the length and that this browser can save the result,
  // so nobody waits for a video that could never be saved.
  const opened = await media.openVideo(file).catch(failedAt("input_decode", { err_site: "video_read" }, signal));
  let keep = false;
  const rest = known ? () => {} : keepAwake([signal]);
  try {
    signal.throwIfAborted();
    const upright = previewUpright(media, opened, file, signal);
    // Rounded as the command rounds it, so both plan the same crop from the same numbers.
    const analysis = known ?? settle(await (await import("./reframe-video/analyze.js")).analyzeVideo(file, (stage, fraction, transfer, left) => {
      // A late message from cancelled work must not touch the page.
      if (!signal.aborted) ctx.status(withTime(stage, left), fraction, transfer);
    }, signal, { loads: watchLoads() }));
    signal.throwIfAborted();
    const right = await upright;
    signal.throwIfAborted();
    const sink = right ? null : media.stillsOf(opened.video);
    if (sink) {
      keep = true;
      ctx.cleanup(() => opened.input.dispose());
    }
    const { start, length, format } = opened;
    ctx.show(reframeEditor(ctx, { file, media, analysis, start, length, format, sample: !!known, stills: sink && (t => sink.getSample(t + start)) }));
  } finally {
    rest();
    if (!keep) opened.input.dispose();
  }
}

// Some browsers play a mirrored file the wrong way round, though they decode it
// right. Compares the two on a spare <video> while the scenes are being found.
async function previewUpright(media, opened, file, signal) {
  const spare = el("video"), url = URL.createObjectURL(file);
  spare.muted = spare.playsInline = true;
  spare.preload = "auto";
  try {
    const ready = await new Promise(done => {
      const timer = setTimeout(done, 5000, false), end = ok => { clearTimeout(timer); done(ok); };
      spare.onloadeddata = () => end(true);
      spare.onerror = () => end(false);
      signal.addEventListener("abort", () => end(false), { once: true });
      spare.src = url;
      spare.load();
    });
    // Phones may hold back a video nobody pressed. The preview reports its own errors.
    return !ready || await media.checkPreviewOrientation(opened.video, spare, opened);
  } catch {
    return true;
  } finally {
    spare.onloadeddata = spare.onerror = null;
    spare.removeAttribute("src");
    spare.load();
    URL.revokeObjectURL(url);
  }
}

// Deletes finished videos that a closed or crashed page left in private
// storage. One that another open tab still holds is left alone.
export async function clearReframeLeftovers() {
  await (await import("./reframe-video/media.js")).clearSaved();
}

const LAYOUTS = { single: "follow", split: "split", fit: "fit", whole: "fit", slides: "follow" };

/** Short visible label for a speaker chip at position `i` of `n` (left to right). */
export function chipLabel(i, n) {
  if (n < 2) return "Person";
  if (i === 0) return "Left";
  if (i === n - 1) return "Right";
  return n === 3 ? "Middle" : String(i + 1);
}

/** Accessible label for a speaker chip, distinct from wide-canvas `.rf-face` buttons. */
export function chipAriaLabel(i, n) {
  if (n < 2) return "Person";
  if (i === 0) return "Person on left";
  if (i === n - 1) return "Person on right";
  return n === 3 ? "Person in middle" : `Person ${i + 1} from left`;
}

/** People in this section (left to right), with a speaking flag when sound was checked. */
export function sectionFaces(analysis, segment, t, heard = true, playing = false) {
  const mid = (segment.start + segment.end) / 2;
  let list = facesAt(analysis, t);
  if (list.length < 2 || segment.targets.some(id => !list.some(f => f.trackId === id))) {
    const atMid = facesAt(analysis, mid);
    if (atMid.length > list.length || (atMid.length >= 2 && segment.targets.every(id => atMid.some(f => f.trackId === id)))) {
      list = atMid;
    }
  }
  if (!heard || !list.length) return list.map(f => ({ ...f, speaking: false }));
  if (playing) return list.map(f => ({ ...f, speaking: !!f.active }));
  const d = segment.end - segment.start;
  const samples = d > 0.1 ? [segment.start + 0.25 * d, mid, segment.start + 0.75 * d] : [mid];
  let heardInSection = null;
  return list.map(f => {
    if (f.active) return { ...f, speaking: true };
    if (!heardInSection) {
      heardInSection = new Set();
      for (const s of samples) {
        for (const sf of facesAt(analysis, s)) if (sf.active) heardInSection.add(sf.trackId);
      }
    }
    return { ...f, speaking: heardInSection.has(f.trackId) };
  });
}

// Someone in the background, under SMALL of the largest face or in view for less than
// PRESENT of the section, gets no button. A tap on their face in the picture still works.
const PEOPLE = 5, SMALL = 1 / 3, PRESENT = 0.25, rosters = new WeakMap();
/** Who gets a button in this section, left to right. The same people from its first frame to its last. */
export function sectionPeople(analysis, segment) {
  if (rosters.has(segment)) return rosters.get(segment);
  const { start, targets, end: last, own = last } = segment, n = Math.min(24, Math.max(4, Math.ceil((own - start) * 2))), seen = new Map();
  for (let i = 0; i < n; i++) for (const { trackId, box } of facesAt(analysis, start + (i + 0.5) * (own - start) / n)) {
    const p = seen.get(trackId) ?? { trackId, n: 0, w: 0, x: 0 };
    p.n++; p.w += box.w; p.x += box.x + box.w / 2;
    seen.set(trackId, p);
  }
  const all = [...seen.values()].map(p => ({ trackId: p.trackId, share: p.n / n, w: p.w / p.n, x: p.x / p.n, followed: targets.includes(p.trackId) }));
  const largest = Math.max(0, ...all.map(p => p.w));
  const list = all.filter(p => p.followed || p.share >= PRESENT && p.w >= SMALL * largest)
    .sort((a, b) => b.followed - a.followed || b.w - a.w).slice(0, PEOPLE).sort((a, b) => a.x - b.x).map(p => p.trackId);
  rosters.set(segment, list);
  return list;
}

/** Said after a save, when part of the original was too damaged to read. */
export const frozenText = seconds => seconds > 0 ? ` About ${Math.max(0.1, Number(seconds.toFixed(1)))} s of damaged video was held still.` : "";

/** What a section does, to finish "Section N now …". `faces` is facesAt() for a moment in it. */
export function sceneText({ layout, targets, why }, faces = []) {
  if (layout === "split") return "shows two people, one above the other";
  if (layout === "slides") return "shows the slides above the speaker";
  if (layout !== "single") return "shows the whole picture" + (why === "no-subject" ? ", because no face was found" : why === "too-fast" ? ", because the person moves too fast to follow" : "");
  if (targets.length > 1) return "keeps " + (targets.length === 2 ? "both" : "all " + targets.length) + " people in the frame";
  if (why === "object") return "follows the main object";
  const i = faces.findIndex(face => face.trackId === targets[0]), place = i < 0 ? "" : placeName(i, faces.length);
  return place ? "follows the person " + place : "follows one person";
}

/** The status line after applying one layout across all sections. */
export function layoutText(layout, segments, who = "speaker") {
  const n = segments.length, of = test => segments.filter(test).length;
  // Only said when a section the person changed really does differ from this layout.
  const differs = { fit: s => s.layout !== "fit", split: s => s.layout !== "split" && s.why !== "split-needs-two" }[layout] ?? (() => true);
  const kept = segments.some(s => s.edited && differs(s)) ? " Sections you changed stay as they were." : "";
  if (layout === "fit") {
    const hit = of(s => s.layout === "fit");
    return (n === 1 ? "The section now shows" : hit === n ? `All ${n} sections now show` : count(hit, "section now shows", "sections now show")) + " the whole picture." + kept;
  }
  if (layout === "split") {
    const alone = of(s => s.why === "split-needs-two" && s.layout === "single"), empty = of(s => s.why === "split-needs-two" && s.layout !== "single");
    return count(of(s => s.layout === "split"), "section now uses", "sections now use") + " Split screen."
      + (alone ? ` ${count(alone, "section shows one person, so it stays", "sections show one person, so they stay")} on Follow ${who}.` : "")
      + (empty ? ` ${count(empty, "section does", "sections do")} not show two people, so nothing changes there.` : "") + kept;
  }
  const none = of(s => s.layout === "fit" && s.why === "no-subject");
  return (n === 1 ? "The section now follows" : none ? "Sections now follow" : `All ${n} sections now follow`) + (who === "speaker" ? " the speaker." : " the largest face.")
    + (none ? ` ${count(none, "section shows", "sections show")} no face, so the whole picture is shown there.` : "") + kept;
}

/** The first thing said about a finished analysis, when something limits it. */
export function openingText({ hasSound, hasAudio, speakerChecked, speakerCheckedTo }, { faces, leads, pairs, sample }) {
  if (sample) return SAMPLE_NOTE;
  if (!faces) return leads ? "No faces found, so sections follow their main object where there is one." : "No faces found, so the whole picture is shown.";
  if (hasSound === false) return "This video has no sound, so each section follows the largest face.";
  if (hasAudio === false) return "This browser can't hear this video, so each section follows the largest face. The sound is kept.";
  if (pairs && speakerChecked === false && speakerCheckedTo > 0) return `Couldn't tell who is speaking after ${formatTime(speakerCheckedTo)}. Sections after that follow the largest face. Pick a person below or tap their face to change it.`;
  if (pairs && speakerChecked === false) return "Couldn't tell who is speaking. Each section follows the largest face. Pick a person below or tap their face to change it.";
  return "";
}

const PLAY = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M6 5a2 2 0 0 1 3-1.73l12 7a2 2 0 0 1 0 3.46l-12 7A2 2 0 0 1 6 19Z"/><path d="M5 4h5v16H5zM14 4h5v16h-5z"/></svg>';

/**
 * `start`, `length` and `format` are openVideo's: { mp4, width, height } for the last.
 * `stills(seconds)` gives decoded pictures when the browser cannot play this file the
 * right way round.
 */
export function reframeEditor(ctx, { file, media, analysis, start = 0, length, format, sample = false, stills = null }) {
  const edits = createEdits(analysis), life = new AbortController();
  // What each shot allows, read from the planner so the buttons and the plan agree.
  const shotsWith = (mode, test) => new Set(planVideo(analysis, { mode, overrides: [] }).segments.filter(test).map(s => s.shot));
  const pairs = shotsWith("split", s => s.layout === "split"), leads = shotsWith("auto", s => s.layout !== "fit" && s.layout !== "whole" || s.why === "too-fast");
  const faces = analysis.tracks.some(track => track.kind !== "object" && track.frames.some(frame => frame.faceBox));
  const audioHeard = analysis.hasSound !== false && analysis.hasAudio !== false && analysis.speakerChecked !== false;
  const heard = !pairs.size || audioHeard, who = heard ? "speaker" : "person";

  const root = el("div", "rf"), stage = el("div", "rf-stage"), output = el("canvas"), video = el("video", "rf-source"),
    wide = el("div", "rf-wide"), guide = el("canvas"), people = el("div", "rf-people"), note = el("p", "rf-note");
  root.tabIndex = -1;
  video.playsInline = true;
  video.preload = "auto";
  video.tabIndex = -1;
  video.setAttribute("aria-hidden", "true");
  output.setAttribute("role", "img");
  output.setAttribute("aria-label", "Vertical preview");
  guide.setAttribute("aria-hidden", "true");
  people.setAttribute("role", "group");
  people.setAttribute("aria-label", "People in the wide picture");
  wide.style.aspectRatio = analysis.width + " / " + analysis.height;
  stage.append(output, video);
  wide.append(guide, people);
  note.setAttribute("role", "status");
  const say = text => { note.textContent = text; };
  // Fixed names only. Never who, where or when.
  const mark = name => control("reframe_video." + name, { tool: "reframe-video" });

  // ---- Playing ----
  let framing = false, panel = 0, shown = 0, broken = false;
  const here = () => edits.at(player.time);
  const sectionNumber = (segment = here()) => {
    const i = edits.segments.indexOf(segment);
    return i >= 0 ? i + 1 : 1;
  };
  const textAt = (segment, t) => {
    const now = facesAt(analysis, t);
    // Someone who has turned away for a moment still has a place in the section.
    return sceneText(segment, now.some(face => face.trackId === segment.targets[0]) ? now : facesAt(analysis, (segment.start + segment.end) / 2));
  };
  const player = createReframePlayer({
    video, output, guide, faceButtonsHost: people, start, total: length,
    planAt: t => cameraAt(edits.plan, t),
    facesAt: t => facesAt(analysis, t),
    activePanel: () => panel,
    onSelectPanel: i => { setPanel(i); say(i ? "Bottom picture selected." : "Top picture selected."); },
    onTime({ time, playing }) {
      timeline.time(time);
      const segment = edits.at(time);
      if (segment.start !== shown) {
        shown = segment.start;
        refresh();
        // Read out only on a still picture. During playback it would never stop.
        if (!playing) say(`Section ${sectionNumber(segment)} ${textAt(segment, time)}.`);
      } else if (segment.layout === "single" && !personRow.hidden) {
        updateChips(segment, time, playing);
      }
    },
    onState(playing) {
      play.setAttribute("aria-label", playing ? "Pause" : "Play");
      if (playing && /^(Cut \d+|Section \d+|Start of the video\.|That was the last cut\.)/.test(note.textContent)) say("");
      if (!playing) {
        const segment = here();
        if (segment.layout === "single" && !personRow.hidden) updateChips(segment, player.time, false);
      }
    },
    onError(error) {
      if (broken || life.signal.aborted || !error) return;
      broken = true;
      reportError("playback", error instanceof Error ? error : mediaError(error), { tool: "reframe-video" });
      say("This browser can't play this video. Try an MP4 copy.");
    },
    onPickFace: pick,
    onDragStart(t, view) {
      if (tooShort(t) || !edits.startDrag(t, view)) return false;
      if (panel !== view) {
        panel = view;
        refresh();
      }
      before = edits.version;
    },
    onDrag(shift) {
      // edits.js counts how far the picture is pulled, which is the other way.
      if (edits.drag(-shift)) player.redraw();
    },
    onDragEnd(cancelled) {
      if (cancelled) edits.cancelDrag();
      else edits.endDrag();
      apply();
      if (edits.version !== before) edited("nudge", "Frame moved." + cropped());
    },
  });
  let before = "";
  const toggle = () => {
    if (stills) return;
    mark(player.playing ? "pause" : "play");
    if (player.playing) player.pause();
    else Promise.resolve(player.play()).catch(playFailed);
  };
  const timeline = createTimeline({
    onSeek: player.seek,
    playing: () => player.playing,
    onSelectSection(index, segment) {
      mark("jump_cut");
      const t = index === 0 ? 0 : segment.start + 0.001;
      shown = segment.start;
      refresh();
      say(`Section ${index + 1} of ${edits.segments.length}: ${textAt(segment, t)}.`);
    },
    onJump(text) {
      mark("jump_cut");
      say(text);
    },
  });
  const play = actionKey(""), speed = actionKey("1×"), keep = actionKey("Save video", { primary: true });
  play.firstChild.innerHTML = PLAY;
  play.setAttribute("aria-label", "Play");
  play.dataset.focusResult = "";
  play.addEventListener("click", toggle);
  play.disabled = speed.disabled = !!stills;
  speed.dataset.key = "speed";
  setupSpeedKey(speed);
  speed.addEventListener("change", () => {
    player.speed(Number(speed.value));
    mark("speed");
  });
  stage.onclick = toggle;

  // ---- Changing the framing ----
  function apply() {
    timeline.set(edits.segments, cutMarks(edits.plan), length, t => facesAt(analysis, t));
    shown = here().start;
    player.redraw();
    refresh();
  }
  function edited(name, text) {
    mark(name);
    say(text);
  }
  // A flash that joined this section is on screen, and it keeps its own framing.
  function tooShort(t) {
    const { segment, shown } = cameraAt(edits.plan, t);
    if (shown === segment) return false;
    say("This cut is too short to frame on its own.");
    return true;
  }
  function pick(trackId, t) {
    if (tooShort(t)) return;
    const changed = edits.pickFace(t, trackId);
    if (changed) apply();
    const segment = edits.at(t), text = textAt(segment, t), n = sectionNumber(segment);
    if (changed) edited("pick_face", `Section ${n} now ${text}.`);
    else say(`Section ${n} already ${text}.`);
  }
  // Why a layout cannot be used in this section right now, or "".
  function blocked(layout) {
    const shots = layout === "split" ? pairs : layout === "follow" ? leads : null;
    if (!shots || shots.has(here().shot)) return "";
    if (layout === "split") return shots.size ? "Split screen needs two people, and this section doesn't show two." : "Split screen needs two people in the picture.";
    return shots.size ? "No face found in this section, so there is no one to follow." : "No faces found, so there is no one to follow.";
  }
  function setLayout(layout) {
    const reason = blocked(layout);
    if (reason) return say(reason);
    const t = player.time, changed = edits.setLayout(t, layout);
    if (changed) {
      apply();
      mark("layout");
    }
    const segment = edits.at(t);
    say(`Section ${sectionNumber(segment)} ${changed ? "now" : "already"} ${textAt(segment, t)}.`);
  }
  function applyToAll() {
    const segment = here();
    if (edits.segments.length <= 1 || segment.layout === "whole") return;
    const layoutKey = LAYOUTS[segment.layout] ?? "follow";
    const targetMode = layoutKey === "follow" ? "auto" : layoutKey;
    const changed = edits.applyAll(targetMode);
    if (changed) {
      apply();
      mark("scope");
      say(layoutText(layoutKey, edits.segments, who));
    } else if (layoutKey === "fit") {
      say("The whole video already shows the whole picture.");
    } else if (layoutKey === "split") {
      say("Every section with two people already uses Split screen.");
    } else {
      say(heard ? "All sections already follow the speaker." : "All sections already follow the largest face.");
    }
  }
  // Warns, but never refuses: a hand may matter more than an ear.
  function cropped() {
    const t = player.time, { segment, views } = cameraAt(edits.plan, t), view = views[panel]?.src, targets = segment.layout === "split" ? [segment.targets[panel]] : segment.targets;
    if (!view) return "";
    const tracked = facesAt(analysis, t).filter(({ trackId }) => targets.includes(trackId));
    if (tracked.some(({ box }) => box.x + box.w <= view.x + 2 || box.x >= view.x + view.w - 2)) return " The face is now outside the frame.";
    if (tracked.some(({ box }) => box.x < view.x - 2 || box.x + box.w > view.x + view.w + 2)) return " The face is now partly outside the frame.";
    return "";
  }
  const movable = () => !!here().views[panel]?.offsetRange;
  function nudge(step) {
    if (tooShort(player.time)) return;
    if (!movable()) return say("The whole picture is already in view, so there is nothing to move.");
    const side = step < 0 ? "left" : "right";
    if (edits.nudge(player.time, step, panel)) {
      apply();
      edited("nudge", step ? `Frame moved ${side} in this section.${cropped()}` : "Frame centered.");
    } else say(step ? `The frame can't move further ${side}.` : "The frame is already centered.");
  }
  const stamp = seg => JSON.stringify([seg.layout, seg.targets, seg.views]);
  function travel(name, text) {
    const prev = edits.segments, prevHere = stamp(here());
    if (!edits[name]()) return;
    // If the undone edit belongs to another section, jump to it so the person sees what changed.
    if (stamp(here()) === prevHere) {
      const target = edits.segments.find(s => {
        const mid = (s.start + s.end) / 2;
        const old = prev.find(p => mid >= p.start && mid < p.end) ?? prev.at(-1);
        return !old || stamp(old) !== stamp(s);
      });
      if (target) player.seek(target.start + 0.001);
    }
    apply();
    const segment = here();
    edited(name, `${text} Section ${sectionNumber(segment)} ${textAt(segment, player.time)}.`);
  }

  const icon = (name, path, fn) => {
    const node = button("", fn);
    node.classList.add("rf-icon");
    node.innerHTML = glyph(path);
    node.setAttribute("aria-label", name);
    node.title = name;
    return node;
  };
  const back = icon("Undo", "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", () => travel("undo", "Undone.")),
    again = icon("Redo", "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3", () => travel("redo", "Redone.")),
    reset = icon("Reset", "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5", () => travel("reset", "Back to the automatic framing."));

  const group = (name, ...nodes) => {
    const node = el("div", "rf-group");
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", name);
    node.append(...nodes);
    return node;
  };

  // Mobile/compact view switcher (< 760px). Hidden on desktop where both pictures show side by side.
  function setFraming(open) {
    if (framing === open) return;
    framing = open;
    previewBtn.setAttribute("aria-pressed", String(!framing));
    framingBtn.setAttribute("aria-pressed", String(framing));
    root.classList.toggle("framing", framing);
    player.framing(framing);
    (framing ? wide : stage).scrollIntoView({ block: "nearest" });
    mark("show_framing");
    if (!framing) return;
    const hasFaces = facesAt(analysis, player.time).length > 0;
    if (!movable()) say(hasFaces ? "The whole picture is in view. Tap a face to follow." : "No face found here. The whole picture is in view.");
    else say(hasFaces ? "Drag the blue box to move the frame, or tap a face to follow." : "No face found here. Drag the blue box to adjust.");
  }
  const previewBtn = button("Preview", () => setFraming(false)), framingBtn = button("Framing", () => setFraming(true));
  previewBtn.setAttribute("aria-pressed", "true");
  framingBtn.setAttribute("aria-pressed", "false");
  const viewSwitch = group("View", previewBtn, framingBtn);
  viewSwitch.classList.add("rf-view-switch");

  // Pressed buttons, not radios, which would take the arrow keys. Small screens drop the second word.
  const layout = (short, rest, value) => {
    const node = button(short, () => setLayout(value));
    node.append(el("span", "rf-rest", " " + rest));
    node.setAttribute("aria-label", short + " " + rest);
    return [value, node];
  };
  const layouts = [layout("Follow", who, "follow"), layout("Split", "screen", "split"), layout("Whole", "picture", "fit")];
  const applyAllBtn = button("Apply to all", applyToAll);
  applyAllBtn.classList.add("rf-apply-all");
  applyAllBtn.setAttribute("aria-label", "Apply this layout to all sections");

  // Row 3: direct speaker chips (reused by index so keyboard focus never drops during playback).
  const chips = el("div", "rf-chips"), chipNodes = [], chipTracks = [];
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "Person to follow");
  function chipButton(i) {
    const node = button("", () => {
      const trackId = chipTracks[i];
      if (trackId != null) pick(trackId, player.time);
    });
    node.classList.add("rf-chip");
    const dot = el("span", "rf-dot");
    dot.setAttribute("aria-hidden", "true");
    dot.hidden = !audioHeard;
    const label = el("span", "rf-chip-label");
    node.append(dot, label);
    chips.append(node);
    return { node, dot, label };
  }
  function updateChips(segment, t, playing) {
    if (segment.layout !== "single") return false;
    const speaking = new Set(sectionFaces(analysis, segment, t, audioHeard, playing).filter(face => face.speaking).map(face => face.trackId));
    const list = sectionPeople(analysis, segment).map(trackId => ({ trackId, speaking: speaking.has(trackId) }));
    if (list.length < 2) {
      for (const item of chipNodes) item.node.hidden = true;
      return false;
    }
    list.forEach((face, i) => {
      const item = chipNodes[i] ??= chipButton(i);
      chipTracks[i] = face.trackId;
      const text = chipLabel(i, list.length), aria = chipAriaLabel(i, list.length);
      const active = String(segment.targets.includes(face.trackId));
      if (item.label.textContent !== text) item.label.textContent = text;
      if (item.node.getAttribute("aria-label") !== aria) item.node.setAttribute("aria-label", aria);
      if (item.node.getAttribute("aria-pressed") !== active) item.node.setAttribute("aria-pressed", active);
      item.dot.toggleAttribute("data-speaking", !!face.speaking);
      item.node.classList.toggle("is-speaking", !!face.speaking);
      if (face.speaking) {
        item.node.title = "Heard speaking";
        item.node.setAttribute("aria-description", "Heard speaking");
      } else {
        item.node.removeAttribute("title");
        item.node.removeAttribute("aria-description");
      }
      item.node.hidden = false;
    });
    for (let i = list.length; i < chipNodes.length; i++) chipNodes[i].node.hidden = true;
    return true;
  }

  // Split screen has two frames. Let the person choose which picture to adjust.
  const setPanel = next => {
    if (panel === next) return;
    panel = next;
    refresh();
    player.redraw();
  };
  const topPic = button("Top", () => setPanel(0)), bottomPic = button("Bottom", () => setPanel(1));
  topPic.setAttribute("aria-label", "Move the top picture");
  bottomPic.setAttribute("aria-label", "Move the bottom picture");

  // Compact chevron nudge controls.
  const moveLeft = button("", () => nudge(-STEP)), moveCenter = button("Center", () => nudge(0)), moveRight = button("", () => nudge(STEP));
  moveLeft.classList.add("rf-nudge-step");
  moveLeft.innerHTML = glyph("M15 18l-6-6 6-6");
  moveLeft.setAttribute("aria-label", "Move the frame left");
  moveLeft.title = "Move the frame left";
  moveCenter.classList.add("rf-nudge-center");
  moveCenter.setAttribute("aria-label", "Center the frame");
  moveRight.classList.add("rf-nudge-step");
  moveRight.innerHTML = glyph("M9 6l6 6-6 6");
  moveRight.setAttribute("aria-label", "Move the frame right");
  moveRight.title = "Move the frame right";
  const moves = [moveLeft, moveCenter, moveRight];
  const nudgeGroup = group("Move the frame", ...moves);
  nudgeGroup.classList.add("rf-nudge");

  // Section Inspector Card (.rf-inspector)
  const inspector = el("section", "rf-inspector");
  inspector.setAttribute("aria-label", "Selected section");
  const secHead = el("div", "rf-sec-head"), secMeta = el("div", "rf-sec-meta"),
    secName = el("strong", "rf-sec-name"), secTime = el("span", "rf-sec-time"),
    editedBadge = el("span", "rf-edited-badge", "Edited"), history = el("div", "rf-history");
  editedBadge.hidden = true;
  secMeta.append(secName, secTime, editedBadge);
  history.append(back, again, reset);
  secHead.append(secMeta, history);

  const secLayout = el("div", "rf-sec-layout");
  secLayout.append(group("Section layout", ...layouts.map(([, node]) => node)), applyAllBtn);

  const detailRow = el("div", "rf-sec-detail");
  const personRow = el("div", "rf-detail-item rf-person-row");
  personRow.append(el("span", "rf-sub-label", "Person"), chips);
  const pictureRow = el("div", "rf-detail-item rf-picture-row");
  pictureRow.append(el("span", "rf-sub-label", "Picture"), group("Which split picture to move", topPic, bottomPic));
  const frameRow = el("div", "rf-detail-item rf-frame-row");
  frameRow.append(el("span", "rf-sub-label", "Frame"), nudgeGroup);
  detailRow.append(personRow, pictureRow, frameRow);
  inspector.append(secHead, secLayout, detailRow);

  function refresh() {
    const segment = here(), split = segment.layout === "split", now = LAYOUTS[segment.layout] ?? "follow";
    if (!split) panel = 0;
    secName.textContent = `Section ${sectionNumber(segment)} of ${edits.segments.length}`;
    const span = segment.end - segment.start;
    secTime.textContent = `${formatClipTime(segment.start, span)}–${formatClipTime(segment.end, span)}`;
    editedBadge.hidden = !segment.edited;
    // These stay pressable, so a tap can say why nothing happens. A phone has no hover.
    for (const [value, node] of layouts) {
      node.setAttribute("aria-pressed", String(value === now));
      node.setAttribute("aria-disabled", String(!!blocked(value)));
    }
    const targetMode = now === "follow" ? "auto" : now;
    const alreadyAll = edits.state.mode === targetMode && edits.state.overrides.length === 0;
    applyAllBtn.hidden = edits.segments.length <= 1 || segment.layout === "whole";
    applyAllBtn.setAttribute("aria-disabled", String(alreadyAll));

    const canMove = movable();
    wide.classList.toggle("movable", canMove);
    const showChips = updateChips(segment, player.time, player.playing);
    personRow.hidden = !showChips;
    pictureRow.hidden = !split;
    topPic.setAttribute("aria-pressed", String(panel === 0));
    bottomPic.setAttribute("aria-pressed", String(panel === 1));
    frameRow.hidden = !canMove;
    for (const node of moves) node.setAttribute("aria-disabled", String(!canMove));
    detailRow.hidden = !canMove && !showChips && !split;

    const held = document.activeElement;
    back.disabled = !edits.canUndo;
    again.disabled = !edits.canRedo;
    reset.disabled = !edits.changed;
    // A key that switches itself off would drop the keyboard. Checking comes next.
    if (held?.disabled && [back, again, reset].includes(held)) (back.disabled ? play : back).focus({ preventScroll: true });
  }

  root.addEventListener("keydown", event => {
    const { key, target } = event, command = event.metaKey || event.ctrlKey;
    if (event.altKey || target.closest?.("textarea, select, input:not([type=range])")) return;
    if (command) {
      if (!/^[zy]$/i.test(key)) return;
      event.preventDefault();
      if (event.shiftKey || key.toLowerCase() === "y") travel("redo", "Redone.");
      else travel("undo", "Undone.");
    } else if (key === " ") {
      if (target.closest?.("button, a, input, summary")) return;
      event.preventDefault();
      if (!event.repeat) toggle();
    } else if ((key === "ArrowLeft" || key === "ArrowRight") && !event.shiftKey && !target.closest?.("input, .rf-group, .rf-track")) {
      event.preventDefault();
      timeline.jump(key === "ArrowLeft" ? -1 : 1);
    }
  });

  // ---- Saving ----
  // The last finished file, so saving or handing off the same framing again is instant.
  let made = null, saved = "", savingNow = null, work = null, exportJob = null;
  const files = finishedFiles(media.clearSaved);
  async function finishExport() {
    const wanted = edits.version;
    if (made?.version === wanted) return made;
    // A cancelled encoder can still be flushing. A retry gets its own job
    // immediately, so leaving the tool can stop that job too.
    if (exportJob && !work?.aborted) return exportJob;
    const activation = ctx.activation;
    const pending = exportJob = (async () => {
      files.drop(made);
      made = null;
      const { plan } = edits;
      let result, broke = false, failMsg = "", runSignal;
      await ctx.run(async job => {
        work = runSignal = job.signal;
        // The note says it stopped, so the drawer does not say it again.
        job.ownStop?.();
        job.signal.addEventListener("abort", () => {
          if (broke || life.signal.aborted || activation !== ctx.activation) return;
          mark("cancel");
          say("Stopped. Your framing is still here.");
        }, { once: true });
        job.status("Saving your video…", 0);
        const { createWork } = await import("./reframe-video/analyze.js");
        job.signal.throwIfAborted();
        const rest = keepAwake([job.signal, life.signal]), pace = createWork();
        result = await media.exportReframed(file, t => cameraAt(plan, t), {
          size: format.width,
          movesFn: (from, to) => planMoves(plan, from, to),
          signal: job.signal,
          onProgress(fraction) { if (!job.signal.aborted) job.status(withTime("Saving your video…", pace.update(fraction).left), fraction); },
        }).catch(error => {
          broke = !job.signal.aborted;
          if (broke && error?.plain && error.message) failMsg = error.message;
          return failedAt("export", { err_site: "video_save" }, job.signal)(error);
        }).finally(rest);
        job.signal.throwIfAborted();
      });
      // Cancel can land after the file is finished. Nobody will download it.
      if (life.signal.aborted || activation !== ctx.activation || work !== runSignal) {
        files.drop(result);
        return null;
      }
      if (runSignal?.aborted) {
        files.drop(result);
        result = null;
      }
      // Cancelled or failed. Say so in view, and keep the framing intact.
      if (!result) {
        if (broke) say(failMsg ? `${failMsg} Your framing is still here.` : "The video wasn't saved. Your framing is still here. Press Save video to try again.");
        return null;
      }
      made = {
        version: wanted,
        blob: result.blob,
        scratch: result.scratch,
        length: result.length,
        frozen: result.frozenSeconds,
        name: outputName(file.name, "vertical." + (result.mp4 ? "mp4" : "webm")),
        type: result.mp4 ? "video/mp4" : "video/webm",
      };
      return made;
    })();
    try {
      return await pending;
    } finally {
      if (exportJob === pending) exportJob = work = null;
    }
  }
  const next = nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], async () => {
    player.pause();
    const out = await finishExport();
    if (!out || life.signal.aborted) return null;
    return files.handoff(out);
  });
  keep.addEventListener("click", async () => {
    if (savingNow && savingNow.activation === ctx.activation) return;
    const attempt = savingNow = { activation: ctx.activation };
    const stale = () => life.signal.aborted || attempt.activation !== ctx.activation;
    try {
      player.pause();
      mark("save");
      const out = await finishExport();
      if (stale()) return;
      if (document.activeElement === document.body || document.activeElement === play) keep.focus({ preventScroll: true });
      if (!out) return;
      const { blob, name } = out;
      try {
        const saving = (async () => save(blob, name))();
        files.reading(out, saving);
        const ok = await saving;
        if (stale()) return;
        if (ok) saved = out.version;
        say(ok ? `${name} is ${formatClipTime(out.length ?? length)} long.${frozenText(out.frozen)}` : "Not saved yet. Press Save video to try again.");
      } catch {
        // save() has already reported why.
        if (!stale()) say("The download was blocked. Press Save video to try again.");
      }
    } finally {
      if (savingNow === attempt) savingNow = null;
    }
  });
  // Finding the scenes can take minutes, so the result counts as work before the
  // first edit. The sample costs nothing to open again.
  const unsaved = () => edits.version !== saved && (!sample || edits.changed);
  ctx.guard?.(unsaved);
  if (ctx.isStandalone?.()) addEventListener("beforeunload", event => {
    if (!unsaved()) return;
    event.preventDefault();
    // Older browsers only look at this.
    event.returnValue = true;
  }, { signal: life.signal });

  // ---- Putting it together ----
  const deck = el("div", "rf-deck"), keys = el("div", "transport td-keys"),
    cuts = el("div", "rf-cuts"), nav = el("div", "rf-nav"),
    size = el("span", "rf-size", `${format.width} × ${format.height}`);
  size.title = "Size of the saved video";
  keys.append(play, speed, keep);
  nav.append(...[timeline.back, timeline.next].filter(Boolean));
  cuts.append(timeline.clock, size, nav);
  deck.append(timeline.node, cuts, keys, ...(next ? [next] : []));
  // A format some apps refuse is worth knowing before the wait, not after it.
  if (!format.mp4) deck.append(el("p", "note", "This browser saves WebM. Some apps only take MP4."));
  if (stills) deck.append(el("p", "note", "This browser would play this video the wrong way round, so the preview shows still pictures. The saved video plays normally."));
  root.append(viewSwitch, stage, wide, deck, note, inspector);

  const { segments } = edits, first = `${count(segments.length, "section")}. ${segments.length > 1 ? "Section 1" : "It"} ${textAt(segments[0], 0)}.`;
  const limits = openingText(analysis, { faces, leads: leads.size, pairs: pairs.size, sample });
  say(sample || !faces ? limits : limits ? (segments.length > 1 ? limits + " " + count(segments.length, "section") + "." : limits) : first);
  if (sample) mark("sample");
  // Counts only: how many sections, and how many had no one to follow.
  ctx.measure?.("reframe_video_results", segments.length, summarizePlan(edits.plan).wholePictureScenes);
  player.load(ctx.url(file));
  if (stills) player.stills(stills);
  apply();
  // Phones show a black frame until the video has been asked for a moment.
  player.seek(0.001);
  ctx.cleanup(() => {
    life.abort();
    player.dispose();
    timeline.dispose();
    files.drop(made);
    made = null;
  });
  return root;
}
