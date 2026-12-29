// Segmented scene timeline + docked scrub bar for Reframe Video.
// Proportional section blocks show where each scene begins, which framing it uses,
// and which ones were edited by hand. Tapping a block jumps straight to it; dragging
// across the track or scrub rail scrubs continuously with one playhead.
import { el, button, scrollSafe } from "../controls.js";
import { trackScrub } from "../transport.js";
import { glyph } from "../../ui/components/controls.js";
import { formatTime } from "../../ui/components/clock.js";
import { formatClipTime } from "../../ui/components/clip-clock.js";
import { control } from "../../ui/metrics.js";
import { K, median } from "./planner.js";

// Marks closer than NEAR pixels become one (legacy placeMarks). HERE is how far
// from a cut still counts as standing on it. AGAIN gives a Back press during
// playback room to return to the previous cut instead of restarting the current one.
const NEAR = 3, HERE = 0.02, AGAIN = 0.8, SLOP = 6, NARROW_PX = 28, TINY_PCT = 3;
const NAMES = { shot: "camera cut", speaker: "speaker change" };
// With more than MANY sections, and a typical one under CRAMPED pixels wide, the strip
// scrolls sideways. There a typical section is BLOCK pixels wide and none is narrower.
// ROOMY keeps it from flipping back on a small resize. The bar under it always covers
// the whole video. EDGE is the most the strip shows past a chosen section. REST is how
// long, in ms, a swipe is left alone, and MOVING how long after its last step a touch
// still means "stop". LEAP, in seconds, is more than a pause can drift.
const MANY = 15, CRAMPED = 24, ROOMY = 30, BLOCK = 44, EDGE = 44, THUMB = 16, REST = 2500, MOVING = 120, LEAP = 0.5;

const ICONS = {
  "single-left": '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5" opacity=".4"/><rect x="2" y="2.5" width="5" height="11" rx="1.2" fill="currentColor" fill-opacity=".22"/>',
  "single-right": '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5" opacity=".4"/><rect x="9" y="2.5" width="5" height="11" rx="1.2" fill="currentColor" fill-opacity=".22"/>',
  "single-center": '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5" opacity=".4"/><rect x="5.5" y="2.5" width="5" height="11" rx="1.2" fill="currentColor" fill-opacity=".22"/>',
  single: '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5" opacity=".4"/><rect x="5.5" y="2.5" width="5" height="11" rx="1.2" fill="currentColor" fill-opacity=".22"/>',
  "single-group": '<rect x="3" y="2.5" width="10" height="11" rx="1.5"/><circle cx="6.2" cy="7.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="9.8" cy="7.5" r="1.2" fill="currentColor" stroke="none"/>',
  split: '<rect x="4" y="2" width="8" height="5" rx="1.1"/><rect x="4" y="9" width="8" height="5" rx="1.1"/>',
  slides: '<rect x="2" y="2.5" width="12" height="6" rx="1.1"/><rect x="5" y="10" width="6" height="3.8" rx="1"/>',
  fit: '<rect x="4" y="2" width="8" height="12" rx="1.3" opacity=".45"/><rect x="2" y="5.2" width="12" height="5.6" rx="1" fill="currentColor" fill-opacity=".18"/>',
};

const segGlyph = kind =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[kind] ?? ICONS.fit}</svg>`;

const pct = value => `${Number(value.toFixed(4))}%`;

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
 * Map a planner segment to display metadata for the timeline block.
 * Pure & deterministic. Never returns jargon ("shot", "track", "keyframe").
 */
export function describeSegment(segment, index, total, facesAtFn) {
  const layout = segment?.layout ?? "fit";
  const targets = Array.isArray(segment?.targets) ? segment.targets : [];
  const why = segment?.why;
  const edited = !!segment?.edited;
  const start = segment?.start ?? 0;
  const end = segment?.end ?? start;

  let kind = "fit", label = "Whole", phrase = "Whole picture";
  if (layout === "split") {
    kind = "split";
    label = "Split";
    phrase = "Split screen";
  } else if (layout === "slides") {
    kind = "slides";
    label = "Slides";
    phrase = "Slides above speaker";
  } else if (layout === "single") {
    if (targets.length === 2) {
      kind = "single-group";
      label = "Both";
      phrase = "Keep both people in frame";
    } else if (targets.length > 2) {
      kind = "single-group";
      label = "Group";
      phrase = `Keep all ${targets.length} people in frame`;
    } else if (why === "object") {
      kind = "single";
      label = "Follow";
      phrase = "Follow main subject";
    } else {
      kind = "single";
      label = "Follow";
      phrase = "Follow speaker";
      if (targets.length === 1 && typeof facesAtFn === "function") {
        let faces = facesAtFn((start + end) / 2) || [];
        if (faces.length < 2 || !faces.some(f => f.trackId === targets[0])) {
          const retryAt = Math.max(start, Math.min(end - 0.02, start + 0.05));
          faces = facesAtFn(retryAt) || [];
        }
        if (faces.length >= 2) {
          const match = faces.find(f => f.trackId === targets[0]);
          if (match?.side === "left") {
            kind = "single-left";
            label = "Left";
            phrase = "Follow person on the left";
          } else if (match?.side === "right") {
            kind = "single-right";
            label = "Right";
            phrase = "Follow person on the right";
          } else if (match?.side === "center") {
            kind = "single-center";
            label = "Middle";
            phrase = "Follow person in the middle";
          }
        }
      }
    }
  }

  const from = formatClipTime(start, end - start), to = formatClipTime(end, end - start);
  const num = (index ?? 0) + 1, count = total ?? 1;
  const ariaLabel = `Section ${num} of ${count}: ${phrase}, ${from} to ${to}${edited ? ", edited" : ""}`;
  const title = `Section ${num} of ${count}: ${phrase} (${from}–${to}${edited ? ", edited" : ""})`;
  return { kind, label, phrase, ariaLabel, title, edited };
}

/**
 * Binary search returning the active 0-based segment index at `seconds`.
 * Uses K.EPS = 5e-4 so a timestamp a hair before a cut matches the new section
 * (identical to planner.js `indexAt`). Returns -1 if `segments` is empty.
 */
export function segmentIndexAt(segments, seconds) {
  if (!segments?.length) return -1;
  const t = Number.isFinite(seconds) ? seconds : 0;
  let lo = 0, hi = segments.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (segments[m].start <= t + K.EPS) lo = m;
    else hi = m - 1;
  }
  return lo;
}

/**
 * Resolve which section index a tap at `xPx` (in [0, widthPx]) targets,
 * expanding narrow sections (< 28px) by up to min(12px, neighborWidth * 0.25)
 * without crossing midpoints between adjacent narrow sections.
 */
export function hitTestSection(segments, length, widthPx, xPx) {
  if (!segments?.length || !(length > 0) || !(widthPx > 0)) return -1;
  const x = Math.max(0, Math.min(widthPx, Number.isFinite(xPx) ? xPx : 0));
  const boxes = segments.map(seg => {
    const left = (seg.start / length) * widthPx;
    const right = (seg.end / length) * widthPx;
    return { left, right, width: right - left, center: (left + right) / 2 };
  });

  // Narrow sections (< 28px) claim an expanded grace zone so small scenes stay tappable.
  let bestNarrow = -1, bestDist = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.width >= NARROW_PX) continue;
    const prev = boxes[i - 1], next = boxes[i + 1];
    const padL = prev ? Math.min(12, Math.floor(prev.width * 0.25)) : 0;
    const padR = next ? Math.min(12, Math.floor(next.width * 0.25)) : 0;
    let zoneL = b.left - padL;
    let zoneR = b.right + padR;
    if (prev && prev.width < NARROW_PX) zoneL = Math.max(zoneL, Math.min(b.left, (prev.center + b.center) / 2));
    if (next && next.width < NARROW_PX) zoneR = Math.min(zoneR, Math.max(b.right, (b.center + next.center) / 2));
    if (x >= zoneL && x <= zoneR) {
      const dist = Math.abs(x - b.center);
      if (dist < bestDist) {
        bestDist = dist;
        bestNarrow = i;
      }
    }
  }
  if (bestNarrow >= 0) return bestNarrow;

  // Direct geometric containment.
  for (let i = 0; i < boxes.length; i++) {
    if (x >= boxes[i].left && x <= boxes[i].right) return i;
  }
  return x <= boxes[0].left ? 0 : boxes.length - 1;
}

/** Pixels per second for a scrolling strip `width` pixels wide, or 0 when every section fits. */
export function stripScale(segments, length, width, was = 0) {
  if (!(segments?.length > MANY) || !(length > 0) || !(width > 0)) return 0;
  const typical = median(segments.map(s => s.end - s.start)), fits = typical / length * width;
  // An edit or a small resize keeps the scale, so blocks never change size under a finger.
  if (was) return fits < ROOMY ? was : 0;
  return typical > 0 && fits < CRAMPED ? BLOCK / typical : 0;
}

/**
 * Where each section starts on the scrolling strip, in pixels, and where the last one
 * ends. None is under BLOCK wide, and none takes more than `most`, one stripful.
 */
export function stripEdges(segments, scale, most = Infinity) {
  const edges = [0];
  for (const { start, end } of segments) edges.push(edges.at(-1) + Math.max(BLOCK, Math.min(Math.floor(most), Math.round((end - start) * scale))));
  return edges;
}
// Time runs evenly inside a section, so the needle meets every seam exactly on its cut.
const share = (at, from, to) => to > from ? Math.max(0, Math.min(1, (at - from) / (to - from))) : 0;
export function stripX(segments, edges, seconds) {
  const i = segmentIndexAt(segments, seconds);
  return i < 0 ? 0 : edges[i] + share(seconds, segments[i].start, segments[i].end) * (edges[i + 1] - edges[i]);
}
/** The section under `x`, and the time there. */
export function stripAt(segments, edges, x) {
  const i = Math.max(0, Math.min(segments.length - 1, edges.findLastIndex(edge => edge <= x))), { start, end } = segments[i];
  return { index: i, time: start + share(x, edges[i], edges[i + 1]) * (end - start) };
}

/**
 * Where a strip `width` wide on a `tape` that long should sit to show a..b.
 * "center" puts it in the middle, "page" turns to the next stretch near the right
 * edge, "peek" also shows a little of what comes before and after, "show" only
 * moves when part of it is hidden.
 */
export function stripLeft(left, width, tape, a, b, how) {
  const put = x => Math.round(Math.max(0, Math.min(tape - width, x)));
  if (how === "center") return put((a + b - width) / 2);
  if (how === "page") return a < left || b > left + width - EDGE / 2 ? put(a - width / 5) : left;
  const pad = Math.max(0, Math.min(how === "peek" ? EDGE : 0, (width - b + a) / 2));
  return a - pad < left ? put(a - pad) : b + pad > left + width ? put(Math.min(a - pad, b + pad - width)) : left;
}

/**
 * Create the segmented scene timeline and docked scrub rail.
 * `onSeek(seconds)` moves playback. `onSelectSection(index, segment)` fires on explicit
 * section selection. `onJump(line)` receives the status text after `jump(step)`.
 */
export function createTimeline({
  onSeek,
  onSelectSection = () => {},
  onJump = () => {},
  playing = () => false,
}) {
  const life = new AbortController();
  const on = (target, type, fn, opts) => target.addEventListener(type, fn, { signal: life.signal, ...opts });

  const node = el("div", "rf-line");
  const track = el("div", "rf-track");
  track.setAttribute("role", "listbox");
  track.setAttribute("aria-label", "Video sections");
  track.setAttribute("aria-orientation", "horizontal");
  track.style.touchAction = "pan-y";

  const scrubRow = el("div", "rf-scrub-row");
  const railTrack = el("div", "rf-rail-track");
  railTrack.setAttribute("aria-hidden", "true");
  const railFill = el("div", "rf-rail-fill");
  railTrack.append(railFill);

  const seek = scrollSafe(el("input", "scrub rf-scrub"));
  Object.assign(seek, { type: "range", min: 0, max: 1000, step: "any", value: 0 });
  seek.setAttribute("aria-label", "Seek playback");
  seek.style.touchAction = "pan-y";
  scrubRow.append(railTrack, seek);

  const playheadStage = el("div", "rf-playhead-stage");
  playheadStage.setAttribute("aria-hidden", "true");
  const playhead = el("div", "rf-playhead");
  playhead.style.transform = "translateX(0%)";
  playhead.append(el("i", "rf-playhead-cap"), el("i", "rf-needle"));
  playheadStage.append(playhead);

  const strip = el("div", "rf-strip"), tape = el("div", "rf-tape");
  tape.append(track, playheadStage);
  strip.append(tape);
  node.append(strip, scrubRow);

  const clock = el("span", "timecode");
  const badge = el("span", "rf-tl-badge");
  badge.setAttribute("aria-hidden", "true");
  const badgeWord = el("span", "rf-badge-word"), badgeCount = el("span", "rf-badge-count");
  badge.append(badgeWord, badgeCount);
  // The longest text a counter can get. The styles keep room for it, so 9 becoming 10
  // never moves the keys beside it.
  const room = (node, text) => { if (node.getAttribute("data-room") !== text) node.setAttribute("data-room", text); };

  let segments = [], cuts = [], segNodes = [], length = 0, now = 0, activeIndex = -1;
  let lastFrac = -1, lastClock = "", drag = null;
  // The scrolling strip: its scale and block edges (0 and null when everything fits), its
  // width, where it sits, whether we are moving it, and whether someone swiped it away.
  let scale = 0, edges = null, view = 0, left = 0, sending = false, away = false, swiped = -Infinity;

  // Blocks follow the clock while they all fit, and `edges` once the strip scrolls.
  function lay() {
    scale = stripScale(segments, length, view - THUMB, scale);
    edges = scale ? stripEdges(segments, scale, view - THUMB) : null;
    segNodes.forEach((block, i) => {
      const { start, end } = segments[i];
      const leftPct = length > 0 ? Math.max(0, Math.min(100, (start / length) * 100)) : 0;
      const widthPct = length > 0 ? Math.max(0, Math.min(100 - leftPct, ((end - start) / length) * 100)) : 0;
      if (!edges && widthPct < TINY_PCT) block.setAttribute("data-tiny", "true");
      else block.removeAttribute("data-tiny");
      block.style.left = edges ? `${edges[i]}px` : pct(leftPct);
      block.style.width = edges ? `${edges[i + 1] - edges[i]}px` : pct(widthPct);
    });
    strip.classList.toggle("rf-long", !!edges);
    tape.style.width = edges ? `${edges.at(-1) + THUMB}px` : "";
    track.style.touchAction = edges ? "pan-x pan-y" : "pan-y";
    // Firefox would make the strip itself a tab stop. Its sections already are one.
    if (edges) {
      strip.tabIndex = -1;
      left = Math.max(0, Math.min(left, edges.at(-1) + THUMB - view));
    } else {
      strip.removeAttribute("tabindex");
      left = 0;
      away = false;
    }
    lastFrac = -1;
  }
  // Never reads the page: `left` and `view` come from the scroll and resize events.
  function follow(how, a = stripX(segments, edges, now), b = a, glide = how === "page") {
    const to = stripLeft(left, view, edges.at(-1) + THUMB, THUMB / 2 + a, THUMB / 2 + b, how);
    if (Math.abs(to - left) < 1) return;
    left = to;
    sending = true;
    strip.scrollTo({ left, behavior: glide && !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant" });
  }
  // Someone chose this section, so a swipe from before no longer counts.
  function reveal(index, how) {
    away = false;
    if (edges) follow(how, edges[index], edges[index + 1], true);
  }
  // A hand on the strip stops it, so a section never slides out from under a finger.
  on(strip, "pointerdown", () => {
    if (!sending) return;
    sending = false;
    strip.scrollTo({ left: left = strip.scrollLeft, behavior: "instant" });
  });
  for (const type of ["touchstart", "wheel"]) on(strip, type, () => { sending = false; }, { passive: true });
  on(strip, "scroll", () => {
    if (!edges) return;
    const at = strip.scrollLeft;
    if (Math.abs(at - left) < 1.5) sending = false; // where we sent it
    else if (!sending) {
      left = at;
      away = true;
      swiped = performance.now();
    }
  }, { passive: true });
  let hidden = false;
  const sized = typeof ResizeObserver === "function" ? new ResizeObserver(entries => {
    const { width } = entries.at(-1).contentRect, back = hidden;
    hidden = !(width > 0);
    if (hidden || width === view && !back) return;
    view = width;
    lay();
    updateVisualTime(now);
    if (!edges) return;
    // Some browsers forget where a hidden strip was.
    if (back) strip.scrollTo({ left, behavior: "instant" });
    if (!away) follow("show");
  }) : null;
  sized?.observe(strip);

  const key = (name, path, step) => {
    const press = button("", () => jump(step));
    press.classList.add("rf-icon");
    press.innerHTML = glyph(path);
    press.setAttribute("aria-label", name);
    press.title = name;
    press.disabled = true;
    return press;
  };
  const back = key("Previous cut", "M18 6 10 12l8 6zM6 5v14", -1);
  const next = key("Next cut", "m6 6 8 6-8 6zM18 5v14", 1);

  function updateBadge() {
    const total = segments.length;
    if (total <= 0) {
      badgeWord.textContent = "";
      badgeCount.textContent = "";
    } else if (total === 1) {
      badgeWord.textContent = "";
      badgeCount.textContent = "1 section";
    } else {
      const shown = activeIndex >= 0 ? activeIndex + 1 : 1;
      badgeWord.textContent = "Section ";
      badgeCount.textContent = `${shown} / ${total}`;
    }
    room(badgeCount, total > 1 ? `${total} / ${total}` : "");
  }

  function setActive(index) {
    const valid = segments.length > 0 ? Math.max(0, Math.min(segments.length - 1, index)) : -1;
    if (valid === activeIndex) return;
    const prev = segNodes[activeIndex];
    if (prev) {
      prev.setAttribute("aria-selected", "false");
      prev.tabIndex = -1;
    }
    activeIndex = valid;
    const cur = segNodes[activeIndex];
    if (cur) {
      cur.setAttribute("aria-selected", "true");
      cur.tabIndex = 0;
    }
    updateBadge();
  }

  function updateVisualTime(seconds) {
    const clamped = Number.isFinite(seconds) ? Math.max(0, length > 0 ? Math.min(length, seconds) : seconds) : 0;
    now = clamped;
    const frac = length > 0 ? Math.max(0, Math.min(1, now / length)) : 0;
    if (frac !== lastFrac) {
      lastFrac = frac;
      playhead.style.transform = `translateX(${(edges ? stripX(segments, edges, now) / edges.at(-1) : frac) * 100}%)`;
      railFill.style.transform = `scaleX(${frac})`;
    }
    const value = length > 0 ? 1000 * frac : 0;
    if (seek.valueAsNumber !== value) seek.value = value;
    if (segments.length) {
      const idx = segmentIndexAt(segments, now);
      if (idx !== activeIndex) setActive(idx);
    }
    const at = formatClipTime(now, length), end = formatClipTime(length), text = at + " / " + end;
    if (text !== lastClock) {
      lastClock = text;
      clock.textContent = text;
      room(clock, end + " / " + end);
      seek.setAttribute("aria-valuetext", at + " of " + end);
    }
  }

  function time(seconds) {
    const before = now;
    updateVisualTime(seconds);
    if (!edges || now === before) return;
    const x = THUMB / 2 + stripX(segments, edges, now), turning = playing() && !drag;
    // Never fight a swipe. Playback takes over again once the needle is back in view and
    // the strip has rested. A leap means someone moved the picture, for example with Undo.
    if (Math.abs(now - before) > LEAP || turning && x > left && x < left + view && performance.now() - swiped > REST) away = false;
    if (!away && (!drag || drag.dragged)) follow(turning ? "page" : "show");
  }

  function select(index, { focus = false } = {}) {
    if (!segments.length || !Number.isFinite(index)) return;
    const idx = Math.max(0, Math.min(segments.length - 1, Math.trunc(index)));
    const target = idx === 0 ? 0 : segments[idx].start + 0.001;
    updateVisualTime(target);
    setActive(idx);
    if (focus) segNodes[idx]?.focus?.({ preventScroll: true });
    reveal(idx, focus ? "peek" : "show");
    onSeek(target);
    onSelectSection(idx, segments[idx]);
  }

  function jump(step) {
    if (!cuts.length) return;
    const i = nextCut(cuts, now, step, playing());
    if (i < cuts.length) {
      // A hair past the cut, so the new framing is the one on screen.
      const target = i < 0 ? 0 : cuts[i].time + 0.001;
      const nextIdx = i < 0 ? 0 : (cuts[i].segmentIndex ?? i + 1);
      updateVisualTime(target);
      if (segments.length) setActive(nextIdx);
      reveal(activeIndex, "peek");
      onSeek(target);
    }
    onJump(cutLine(cuts, i));
  }

  // ---- Pointer state machine on .rf-track (tap-to-select vs drag-to-scrub) ----
  on(track, "pointerdown", e => {
    if (e.isPrimary === false || e.button > 0 || drag || !segments.length || !(length > 0)) return;
    // A touch that stops a strip still gliding from a swipe picks nothing.
    if (edges && e.pointerType !== "mouse" && performance.now() - swiped < MOVING) return;
    const rect = track.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startTime: now,
      startedAt: performance.now(),
      dragged: false,
      rect,
      left: strip.scrollLeft,
    };
  });

  on(track, "pointermove", e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.dragged) {
      if (Math.abs(e.clientX - drag.startX) < SLOP) return;
      // A finger swipes the long strip along. The bar underneath still scrubs.
      if (edges && e.pointerType !== "mouse") { drag = null; return; }
      drag.dragged = true;
      track.classList.add("scrubbing");
      try { track.setPointerCapture?.(e.pointerId); } catch {}
    }
    const x = e.clientX - drag.rect.left;
    // The long strip moves on when the mouse pulls past its edge.
    const t = edges ? stripAt(segments, edges, x + left - drag.left).time : Math.max(0, Math.min(1, x / drag.rect.width)) * length;
    updateVisualTime(t);
    away = false;
    if (edges) follow("show");
    onSeek(t);
  });

  on(track, "pointerup", e => {
    if (!drag || e.pointerId !== drag.id) return;
    const g = drag;
    drag = null;
    if (!g.dragged) {
      const idx = edges ? stripAt(segments, edges, g.startX - g.rect.left).index : hitTestSection(segments, length, g.rect.width, e.clientX - g.rect.left);
      if (idx >= 0) select(idx);
      return;
    }
    track.classList.remove("scrubbing");
    try { track.releasePointerCapture?.(e.pointerId); } catch {}
    const from = g.startTime, to = now;
    try {
      control("player.scrub_drag", {
        position_s: Math.round(to),
        jump_s: Math.round(Math.abs(to - from)),
        ...(to !== from ? { direction: to > from ? "forward" : "backward" } : {}),
        drag: true,
        drag_ms: performance.now() - g.startedAt,
      });
    } catch { /* Best effort. */ }
  });

  on(track, "pointercancel", e => {
    if (!drag || e.pointerId !== drag.id) return;
    const g = drag;
    drag = null;
    track.classList.remove("scrubbing");
    try { track.releasePointerCapture?.(e.pointerId); } catch {}
    if (g.dragged) {
      updateVisualTime(g.startTime);
      if (edges) follow("show");
      onSeek(g.startTime);
    }
  });

  // ---- Keyboard navigation inside .rf-track (roving tabindex horizontal listbox) ----
  on(track, "keydown", e => {
    if (!segments.length || e.altKey || e.ctrlKey || e.metaKey) return;
    const cur = activeIndex >= 0 ? activeIndex : 0;
    let nextIdx = null;
    if (e.key === "ArrowRight") nextIdx = Math.min(segments.length - 1, cur + 1);
    else if (e.key === "ArrowLeft") nextIdx = Math.max(0, cur - 1);
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = segments.length - 1;
    else if (e.key === "Enter") nextIdx = cur;
    else return; // Space and all other keys bubble naturally.
    e.preventDefault();
    e.stopPropagation();
    select(nextIdx, { focus: true });
  });

  // ---- Native fine scrub rail ----
  on(seek, "input", () => {
    const t = length * (seek.valueAsNumber || 0) / 1000;
    updateVisualTime(t);
    away = false;
    if (edges) follow("center");
    onSeek(t);
  });
  trackScrub(seek, { get duration() { return length; }, get currentTime() { return now; } });

  function set(segList, cutList, seconds, facesAtFn) {
    // Guard legacy V1 3-arg call: set(cuts, length, startEdited?)
    if (typeof cutList === "number") {
      const legacyCuts = Array.isArray(segList) ? segList : [];
      const legacyLength = Number.isFinite(cutList) && cutList > 0 ? cutList : 0;
      const startEdited = !!seconds;
      const built = [];
      if (legacyLength > 0) {
        let start = 0;
        legacyCuts.forEach((c, idx) => {
          built.push({ start, end: c.time, layout: "single", targets: [], edited: idx === 0 ? startEdited : !!legacyCuts[idx - 1]?.edited });
          start = c.time;
        });
        built.push({ start, end: legacyLength, layout: "single", targets: [], edited: legacyCuts.length === 0 ? startEdited : !!legacyCuts.at(-1)?.edited });
      }
      segList = built;
      cutList = legacyCuts;
      seconds = legacyLength;
      facesAtFn = undefined;
    }

    const hadFocus = typeof document !== "undefined" && document.activeElement && track.contains?.(document.activeElement);
    segments = Array.isArray(segList) ? segList : [];
    cuts = Array.isArray(cutList) ? cutList : [];
    length = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    back.disabled = next.disabled = segments.length <= 1;

    const cutBySeg = new Map();
    cuts.forEach((c, idx) => cutBySeg.set(c.segmentIndex ?? idx + 1, c));

    const total = segments.length;
    segNodes = segments.map((seg, i) => {
      const info = describeSegment(seg, i, total, facesAtFn);
      const block = el("div", "rf-seg");
      block.setAttribute("role", "option");
      block.tabIndex = -1;
      block.setAttribute("aria-selected", "false");
      block.setAttribute("data-index", String(i));
      block.setAttribute("data-kind", info.kind);

      let cutKind = "start";
      if (i > 0) {
        const cut = cutBySeg.get(i);
        if (cut?.kind === "shot" || cut?.kind === "speaker") cutKind = cut.kind;
        else cutKind = (seg?.jump || (seg?.shot !== undefined && segments[i - 1]?.shot !== undefined && seg.shot !== segments[i - 1].shot)) ? "shot" : "speaker";
      }
      block.setAttribute("data-cut", cutKind);
      if (info.edited) block.setAttribute("data-edited", "true");

      block.setAttribute("aria-label", info.ariaLabel);
      block.title = info.title;

      const ico = el("span", "rf-seg-ico");
      ico.setAttribute("aria-hidden", "true");
      ico.innerHTML = segGlyph(info.kind);
      const lbl = el("span", "rf-seg-label", info.label);
      lbl.setAttribute("aria-hidden", "true");
      block.append(ico, lbl);
      return block;
    });

    track.replaceChildren(...segNodes);
    lay();
    activeIndex = -1;
    lastClock = "";

    if (segments.length) {
      setActive(segmentIndexAt(segments, now));
      if (hadFocus) segNodes[activeIndex]?.focus?.({ preventScroll: true });
    } else {
      updateBadge();
    }
    updateVisualTime(now);
    if (edges && !away) follow("show");
  }

  return {
    node,
    clock,
    badge,
    back,
    next,
    get activeIndex() { return activeIndex; },
    set,
    time,
    jump,
    select,
    dispose() {
      drag = null;
      track.classList.remove("scrubbing");
      sized?.disconnect();
      life.abort();
    },
  };
}
