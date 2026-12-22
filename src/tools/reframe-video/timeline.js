// The scrub bar, with a mark wherever the framing changes. Those are the moments
// worth checking, so two keys jump between them. A phone's thumb cannot hit a mark.
import { el, button, scrollSafe } from "../controls.js";
import { trackScrub } from "../transport.js";
import { glyph } from "../../ui/components/controls.js";
import { formatTime } from "../../ui/components/clock.js";

// Marks closer than NEAR pixels become one. HERE is how far from a cut still
// counts as standing on it. A press just after a cut during playback means the
// cut before it, so AGAIN gives that press some room.
const NEAR = 3, HERE = 0.02, AGAIN = 0.8;
const NAMES = { shot: "camera cut", speaker: "speaker change" };

/** Marks as [{ left, kind, edited }], `left` from 0 to 1. A camera cut wins over a speaker change. */
export function placeMarks(cuts, length, width) {
  const placed = [];
  if (!(length > 0)) return placed;
  for (const { time, kind, edited } of cuts) {
    const left = Math.min(1, Math.max(0, time / length)), last = placed.at(-1);
    if (last && (left - last.left) * width < NEAR) {
      if (kind === "shot" || last.kind === "start") last.kind = kind;
      last.edited ||= !!edited;
    } else placed.push({ left, kind, edited: !!edited });
  }
  return placed;
}

/** The index in `cuts` to jump to: -1 is the start, cuts.length means there is nothing further. */
export function nextCut(cuts, time, step, playing = false) {
  if (step > 0) {
    const at = cuts.findIndex(cut => cut.time > time + HERE);
    return at < 0 ? cuts.length : at;
  }
  return cuts.findLastIndex(cut => cut.time < time - (playing ? AGAIN : HERE));
}

export const cutLine = (cuts, i) => i < 0 ? "Start of the video." : i >= cuts.length ? "That was the last cut."
  : `Cut ${i + 1} of ${cuts.length}, ${NAMES[cuts[i].kind] ?? "new framing"}, ${formatTime(cuts[i].time)}.`;

/**
 * onSeek(seconds) moves the video. onJump(line) says where a cut key landed.
 * `playing()` tells a press during playback from one on a still picture.
 */
export function createTimeline({ onSeek, onJump, playing = () => false }) {
  const node = el("div", "rf-line"), marks = el("div", "rf-marks"), seek = scrollSafe(el("input", "scrub")), clock = el("span", "timecode");
  let cuts = [], length = 0, now = 0, opening = false;
  marks.setAttribute("aria-hidden", "true");
  Object.assign(seek, { type: "range", min: 0, max: 1000, step: "any", value: 0 });
  seek.setAttribute("aria-label", "Seek playback");
  node.append(marks, seek);

  const key = (name, path, step) => {
    const press = button("", () => jump(step));
    press.classList.add("rf-icon");
    press.innerHTML = glyph(path);
    press.setAttribute("aria-label", name);
    press.title = name;
    return press;
  };
  const back = key("Previous cut", "M18 6 10 12l8 6zM6 5v14", -1), next = key("Next cut", "m6 6 8 6-8 6zM18 5v14", 1);

  function jump(step) {
    if (!cuts.length) return;
    const i = nextCut(cuts, now, step, playing());
    // A hair past the cut, so the new framing is the one on screen.
    if (i < cuts.length) onSeek(i < 0 ? 0 : cuts[i].time + 0.001);
    onJump(cutLine(cuts, i));
  }
  function draw() {
    // The first scene has no cut of its own, so a change to it is marked at the start.
    const all = opening ? [{ time: 0, kind: "start", edited: true }, ...cuts] : cuts;
    marks.replaceChildren(...placeMarks(all, length, marks.clientWidth || 300).map(({ left, kind, edited }) => {
      const mark = el("i", kind + (edited ? " edited" : ""));
      mark.style.left = left * 100 + "%";
      return mark;
    }));
  }
  seek.addEventListener("input", () => onSeek(length * seek.valueAsNumber / 1000));
  trackScrub(seek, { get duration() { return length; }, get currentTime() { return now; } });
  const watch = typeof ResizeObserver === "function" ? new ResizeObserver(draw) : null;
  watch?.observe(marks);

  return {
    node, clock, back, next, jump,
    /** `startEdited` says the scene before the first cut was changed by hand. */
    set(list, seconds, startEdited = false) {
      opening = startEdited;
      cuts = list;
      length = seconds;
      back.disabled = next.disabled = !cuts.length;
      draw();
    },
    time(seconds) {
      now = seconds;
      const value = length ? 1000 * Math.min(1, now / length) : 0;
      if (seek.valueAsNumber !== value) seek.value = value;
      const at = formatTime(now), end = formatTime(length), text = at + " / " + end;
      if (clock.textContent === text) return;
      clock.textContent = text;
      seek.setAttribute("aria-valuetext", at + " of " + end);
    },
    dispose() { watch?.disconnect(); },
  };
}
