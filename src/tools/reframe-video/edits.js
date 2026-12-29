// What a person changed about the automatic framing, and how to take it back.
// State is plain frozen JSON. Overrides are stretches of time, not segment
// numbers, so they survive a new plan, a mode change and a reload.
import { K, planVideo } from "./planner.js";

const KEYS = ["targetTrackId", "layout", "offsetX", "offsetX2"], CLEAR = { targetTrackId: null, layout: null, offsetX: null, offsetX2: null };
const MODES = ["auto", "split", "fit"], PARTS = ["single", "split", "fit", "slides", "auto"], TINY = 1e-3;
export const START = Object.freeze({ v: 1, mode: "auto", autoSplit: true, overrides: Object.freeze([]) });
const freeze = s => { s.overrides.forEach(Object.freeze); Object.freeze(s.overrides); return Object.freeze(s); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const known = (value, list) => { if (!list.includes(value)) throw new RangeError(`Unknown layout: ${value}`); };

/** Lay `patch` over [from, to). null removes a key. Ranges stay sorted and never overlap. */
export function paint(list, from, to, patch) {
  const out = [];
  const put = (a, b, o) => {
    if (b - a < TINY) return;
    const r = { from: a, to: b }, last = out.at(-1);
    for (const k of KEYS) if (o[k] != null && o[k] !== 0) r[k] = o[k];
    if (!KEYS.some(k => k in r)) return;
    if (last && Math.abs(last.to - a) < TINY && KEYS.every(k => last[k] === r[k])) last.to = b; else out.push(r);
  };
  let at = from;
  for (const o of list) {
    if (o.to <= from) { put(o.from, o.to, o); continue; }
    if (o.from >= to) { put(at, to, patch); at = to; put(o.from, o.to, o); continue; }
    put(o.from, from, o);
    put(at, o.from, patch);
    at = Math.min(o.to, to);
    put(Math.max(o.from, from), at, { ...o, ...patch });
    put(to, o.to, o);
  }
  put(at, to, patch);
  return out;
}

/** Takes the analysis, or a pure `state => plan` in its place. A damaged save starts fresh. */
export function createEdits(source, saved) {
  const planFor = typeof source === "function" ? source : state => planVideo(source, state), tracks = source.tracks;
  const done = [], undone = [];
  let state = restore(saved), plan = planFor(state), drag = null;

  const show = next => { state = freeze(next); plan = planFor(state); return true; };
  function record(before) {
    done.push(before);
    if (done.length > 100) done.shift();
    undone.length = 0;
  }
  function change(next) {
    if (same(next, state)) return false;
    record(state);
    return show(next);
  }
  function travel(from, to) {
    api.endDrag();
    if (!from.length) return false;
    to.push(state);
    return show(from.pop());
  }
  const at = t => plan.segments.findLast(s => s.start <= t + K.EPS) ?? plan.segments[0];
  // A flash that joined the section shows another picture, so a choice made here leaves it alone.
  const over = (seg, patch, base = state) => ({ ...base, overrides: paint(base.overrides, seg.from ?? seg.start, seg.own ?? seg.end, patch) });

  // Where one panel can be moved: `to(dx)` gives the state with its crop dx crop widths further right.
  function handle(t, panel) {
    const seg = at(t), range = seg.views[panel]?.offsetRange, key = panel ? "offsetX2" : "offsetX", base = state;
    if (!range) return null;
    const from = seg.from ?? seg.start, was = base.overrides.find(o => o.from <= from + TINY && o.to > from + TINY)?.[key] ?? 0;
    const limit = v => Math.min(range[1], Math.max(range[0], v)), start = limit(was);
    const put = v => over(seg, { [key]: v }, base);
    return {
      center: () => put(0),
      to(dx) {
        const v = limit(start + dx);
        if (Math.abs(v - start) < 1e-9) return base; // already at the edge
        return put(Math.abs(v) < 0.015 ? 0 : Math.round(v * 1e4) / 1e4); // a soft click back to automatic
      },
    };
  }

  const api = {
    get state() { return state; },
    get plan() { return plan; },
    get segments() { return plan.segments; },
    /** The same framing always has the same version, also after undo. */
    get version() { return JSON.stringify(state); },
    get canUndo() { return done.length > 0; },
    get canRedo() { return undone.length > 0; },
    get changed() { return !same(state, START); },
    at,
    /** This part follows the clicked person. False when that changes nothing. */
    pickFace(t, trackId) {
      api.endDrag();
      const s = at(t), framed = s.layout === "single" && s.targets.length === 1 && s.targets[0] === trackId;
      if (framed || s.layout === "whole" || tracks && !tracks.some(q => q.id === trackId && q.shot === s.shot)) return false;
      return change(over(s, { ...CLEAR, targetTrackId: trackId, layout: "single" }));
    },
    /** Layout for this part only. "auto" gives the part back to the planner. */
    setLayout(t, layout) {
      api.endDrag();
      if (layout === "follow") layout = "single";
      known(layout, PARTS);
      const s = at(t);
      return s.layout !== "whole" && change(over(s, { ...CLEAR, layout: layout === "auto" ? null : layout }));
    },
    /** Layout for the whole video. Hand-made parts stay until Reset. */
    setMode(mode) { api.endDrag(); known(mode, MODES); return change({ ...state, mode }); },
    /** Apply one layout across the whole video, clearing per-section overrides as one Undo step. */
    applyAll(mode) { api.endDrag(); known(mode, MODES); return change({ ...state, mode, overrides: [] }); },
    setAutoSplit(on) { api.endDrag(); return change({ ...state, autoSplit: !!on }); },
    /** Moves the crop by a share of its width: negative is left, 0 returns to automatic. */
    nudge(t, deltaX, panel = 0) {
      api.endDrag();
      const h = handle(t, panel);
      return !!h && change(deltaX ? h.to(deltaX) : h.center());
    },
    startDrag(t, panel = 0) {
      api.endDrag();
      const h = handle(t, panel);
      if (h) drag = { ...h, before: state };
      return !!h;
    },
    /** dx: how far the picture was pulled since the start, as a share of the panel's width. Right is positive. */
    drag(dx) {
      const next = drag?.to(-dx);
      return !!next && !same(next, state) && show(next);
    },
    /** One drag is one undo step. */
    endDrag() {
      if (drag && !same(drag.before, state)) record(drag.before);
      drag = null;
    },
    cancelDrag() {
      if (drag && !same(drag.before, state)) show(drag.before);
      drag = null;
    },
    undo: () => travel(done, undone),
    redo: () => travel(undone, done),
    reset() { api.endDrag(); return change(START); },
    save: () => JSON.stringify(state),
  };
  return api;
}

const sane = o => Number.isFinite(o.from) && o.to > o.from && KEYS.every(k => o[k] == null || typeof o[k] === (k.startsWith("offset") ? "number" : "string"));
function restore(saved) {
  try {
    const s = typeof saved === "string" ? JSON.parse(saved) : saved;
    if (s.v === 1 && MODES.includes(s.mode) && s.overrides.every(sane))
      return freeze({ v: 1, mode: s.mode, autoSplit: s.autoSplit !== false, overrides: s.overrides.reduce((l, o) => paint(l, o.from, o.to, o), []) });
  } catch { /* nothing saved, or unreadable */ }
  return START;
}
