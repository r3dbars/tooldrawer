// Segmented scene timeline: pure helpers, DOM/ARIA contract, tap vs scrub,
// keyboard navigation, zero layout reads in the 60 fps time() hot path, and disposal.
// Then long videos: the strip that scrolls, the time left, the screen lock and a crowd.
import test from "node:test";
import assert from "node:assert/strict";

// Lightweight DOM mock supporting everything createTimeline, controls.js, and trackScrub use.
class FakeText {
  constructor(text = "") {
    this.nodeType = 3;
    this.textContent = String(text);
    this.parentNode = null;
  }
}

class FakeElement {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attributes = Object.create(null);
    this.children = [];
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = Object.create(null);
    this.style = {};
    this._classes = new Set();
    this._text = "";
    this._innerHTML = "";
    this.tabIndex = -1;
    this.disabled = false;
    this.hidden = false;
    this.title = "";
    this.type = "";
    this.min = "";
    this.max = "";
    this.step = "";
    this._value = "";
    this.onclick = null;
    this.rect = { left: 0, top: 0, width: 400, height: 44 };
    this.capturedPointer = null;
    this.focusedCount = 0;
    this.classList = {
      add: (...names) => names.forEach(n => n && this._classes.add(n)),
      remove: (...names) => names.forEach(n => this._classes.delete(n)),
      toggle: (n, on) => (on === undefined
        ? (this._classes.has(n) ? (this._classes.delete(n), false) : (this._classes.add(n), true))
        : on ? (this._classes.add(n), true) : (this._classes.delete(n), false)),
      contains: n => this._classes.has(n),
    };
  }
  get className() { return [...this._classes].join(" "); }
  set className(v) {
    this._classes.clear();
    for (const part of String(v || "").split(/\s+/)) if (part) this._classes.add(part);
  }
  get value() { return this._value; }
  set value(v) { this._value = String(v); }
  get valueAsNumber() { return Number(this._value); }
  get textContent() {
    if (this.childNodes.length) return this.childNodes.map(c => c.textContent).join("");
    return this._text;
  }
  set textContent(v) {
    this.childNodes = [];
    this.children = [];
    this._text = String(v ?? "");
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v ?? "");
    this.childNodes = [];
    this.children = [];
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  hasAttribute(k) { return k in this.attributes; }
  removeAttribute(k) { delete this.attributes[k]; }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") {
        const tn = new FakeText(n);
        tn.parentNode = this;
        this.childNodes.push(tn);
      } else if (n) {
        n.parentNode = this;
        this.childNodes.push(n);
        if (n.nodeType === 1) this.children.push(n);
      }
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  querySelector(sel) {
    const match = el => {
      if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
      return el.tagName === sel.toUpperCase();
    };
    for (const child of this.children) {
      if (match(child)) return child;
      const deep = child.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const match = el => sel.startsWith(".") ? el.classList.contains(sel.slice(1)) : el.tagName === sel.toUpperCase();
    const walk = node => {
      for (const child of node.children) {
        if (match(child)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  getBoundingClientRect() { return this.rect; }
  setPointerCapture(id) { this.capturedPointer = id; }
  releasePointerCapture(id) { if (this.capturedPointer === id) this.capturedPointer = null; }
  focus() {
    this.focusedCount++;
    if (globalThis.document) globalThis.document.activeElement = this;
  }
  addEventListener(type, fn, opts) {
    if (opts?.signal?.aborted) return;
    const list = (this.listeners[type] ||= []);
    list.push(fn);
    opts?.signal?.addEventListener?.("abort", () => this.removeEventListener(type, fn), { once: true });
  }
  removeEventListener(type, fn) {
    const list = this.listeners[type];
    if (list) this.listeners[type] = list.filter(f => f !== fn);
  }
  dispatchEvent(event) {
    const ev = Object.assign({
      target: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    }, event);
    for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev);
    if (ev.type === "click" && typeof this.onclick === "function") this.onclick(ev);
    return ev;
  }
}

function installFakeDom(t) {
  const prevDoc = globalThis.document;
  let createCount = 0;
  let forbidCreate = false;
  const doc = {
    activeElement: null,
    createElement(tag) {
      if (forbidCreate) throw new Error(`Unexpected createElement(${tag}) during hot path`);
      createCount++;
      return new FakeElement(tag);
    },
    createTextNode(text) {
      if (forbidCreate) throw new Error("Unexpected createTextNode() during hot path");
      return new FakeText(text);
    },
    querySelector: () => null,
    getElementById: () => null,
  };
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });
  return {
    doc,
    getCreateCount: () => createCount,
    setForbidCreate: v => { forbidCreate = v; },
  };
}

const {
  placeMarks,
  nextCut,
  cutLine,
  describeSegment,
  segmentIndexAt,
  hitTestSection,
  stripScale,
  stripEdges,
  stripX,
  stripAt,
  stripLeft,
  createTimeline,
} = await import("../src/tools/reframe-video/timeline.js");
const { keepAwake } = await import("../src/tools/keep-awake.js");
const { withTime, frozenText, layoutText, openingText, sectionPeople } = await import("../src/tools/reframe-video.js");
const { createWork } = await import("../src/tools/reframe-video/analyze.js");

const JARGON = /\b(shot|track|keyframe)s?\b/i;

const sampleSegments = () => [
  { id: "t0", shot: 0, start: 0, end: 3.44, layout: "single", targets: ["left0"], why: "speaker" },
  { id: "t3440", shot: 0, start: 3.44, end: 5.88, layout: "single", targets: ["right0"], why: "speaker" },
  { id: "t5880", shot: 0, start: 5.88, end: 7.92, layout: "split", targets: ["left0", "right0"], why: "chosen", edited: true },
  { id: "t7920", shot: 1, start: 7.92, end: 10, layout: "fit", targets: [], why: "no-subject" },
];

const sampleCuts = () => [
  { time: 3.44, kind: "speaker", edited: false, segmentIndex: 1 },
  { time: 5.88, kind: "speaker", edited: true, segmentIndex: 2 },
  { time: 7.92, kind: "shot", edited: false, segmentIndex: 3 },
];

const twoFaces = () => [
  { trackId: "left0", side: "left" },
  { trackId: "right0", side: "right" },
];

// ---- 1. describeSegment ----

test("describeSegment maps all 9 framing states cleanly with zero jargon", () => {
  const threeFaces = () => [
    { trackId: "a", side: "left" },
    { trackId: "b", side: "center" },
    { trackId: "c", side: "right" },
  ];
  const cases = [
    [{ start: 0, end: 3, layout: "single", targets: ["a"] }, threeFaces, "single-left", "Left", "Follow person on the left"],
    [{ start: 3, end: 6, layout: "single", targets: ["c"] }, threeFaces, "single-right", "Right", "Follow person on the right"],
    [{ start: 6, end: 9, layout: "single", targets: ["b"] }, threeFaces, "single-center", "Middle", "Follow person in the middle"],
    [{ start: 0, end: 4, layout: "single", targets: ["solo"] }, () => [{ trackId: "solo", side: "left" }], "single", "Follow", "Follow speaker"],
    [{ start: 0, end: 4, layout: "single", targets: ["obj0"], why: "object" }, threeFaces, "single", "Follow", "Follow main subject"],
    [{ start: 0, end: 4, layout: "single", targets: ["a", "b"] }, threeFaces, "single-group", "Both", "Keep both people in frame"],
    [{ start: 0, end: 4, layout: "single", targets: ["a", "b", "c"] }, threeFaces, "single-group", "Group", "Keep all 3 people in frame"],
    [{ start: 0, end: 4, layout: "split", targets: ["a", "c"] }, threeFaces, "split", "Split", "Split screen"],
    [{ start: 0, end: 4, layout: "slides", targets: ["a"] }, threeFaces, "slides", "Slides", "Slides above speaker"],
    [{ start: 0, end: 4, layout: "fit", targets: [] }, threeFaces, "fit", "Whole", "Whole picture"],
    [{ start: 0, end: 4, layout: "whole", targets: [] }, threeFaces, "fit", "Whole", "Whole picture"],
  ];

  for (const [seg, fn, kind, label, phrase] of cases) {
    const res = describeSegment(seg, 0, 4, fn);
    assert.equal(res.kind, kind);
    assert.equal(res.label, label);
    assert.equal(res.phrase, phrase);
    assert.equal(res.edited, false);
    for (const text of [res.label, res.phrase, res.ariaLabel, res.title]) {
      assert.doesNotMatch(text, JARGON, `unexpected jargon in "${text}"`);
    }
  }
});

test("describeSegment formats ariaLabel, title, edited flag, and retries facesAtFn near start", () => {
  const calls = [];
  const flakyFaces = t => {
    calls.push(t);
    // Midpoint misses the target; retry near start finds both faces.
    return calls.length === 1 ? [] : [{ trackId: "p2", side: "right" }, { trackId: "p1", side: "left" }];
  };
  const info = describeSegment({ start: 14, end: 16, layout: "single", targets: ["p2"], edited: true }, 2, 8, flakyFaces);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], 15);
  assert.ok(Math.abs(calls[1] - 14.05) < 1e-6);
  assert.equal(info.kind, "single-right");
  assert.equal(info.label, "Right");
  assert.equal(info.edited, true);
  assert.equal(info.ariaLabel, "Section 3 of 8: Follow person on the right, 0:14 to 0:16, edited");
  assert.equal(info.title, "Section 3 of 8: Follow person on the right (0:14–0:16, edited)");

  const unedited = describeSegment({ start: 0, end: 3.44, layout: "single", targets: ["left0"] }, 0, 4, twoFaces);
  assert.equal(unedited.ariaLabel, "Section 1 of 4: Follow person on the left, 0:00 to 0:03");
  assert.equal(unedited.title, "Section 1 of 4: Follow person on the left (0:00–0:03)");
});

// ---- 2. segmentIndexAt ----

test("segmentIndexAt matches planner.js K.EPS = 5e-4 boundary semantics", () => {
  const segs = sampleSegments();
  assert.equal(segmentIndexAt([], 1), -1);
  assert.equal(segmentIndexAt(null, 1), -1);
  assert.equal(segmentIndexAt(segs, -1), 0);
  assert.equal(segmentIndexAt(segs, 0), 0);
  assert.equal(segmentIndexAt(segs, NaN), 0);
  assert.equal(segmentIndexAt(segs, 3.44 - 0.01), 0);
  assert.equal(segmentIndexAt(segs, 3.44 - 4e-4), 1);
  assert.equal(segmentIndexAt(segs, 3.44), 1);
  assert.equal(segmentIndexAt(segs, 5.88 - 0.01), 1);
  assert.equal(segmentIndexAt(segs, 5.88 - 4e-4), 2);
  assert.equal(segmentIndexAt(segs, 7.92 - 4e-4), 3);
  assert.equal(segmentIndexAt(segs, 10), 3);
  assert.equal(segmentIndexAt(segs, 99), 3);
});

// ---- 3. hitTestSection ----

test("hitTestSection handles direct taps, expanded narrow grace zones, and adjacent narrow midpoints", () => {
  assert.equal(hitTestSection([], 10, 400, 50), -1);
  assert.equal(hitTestSection(sampleSegments(), 0, 400, 50), -1);
  assert.equal(hitTestSection(sampleSegments(), 10, 0, 50), -1);

  // Wide sections on a 400px track: 0..100, 100..200, 200..400
  const wide = [
    { start: 0, end: 2.5 },
    { start: 2.5, end: 5 },
    { start: 5, end: 10 },
  ];
  assert.equal(hitTestSection(wide, 10, 400, 50), 0);
  assert.equal(hitTestSection(wide, 10, 400, 150), 1);
  assert.equal(hitTestSection(wide, 10, 400, 350), 2);
  assert.equal(hitTestSection(wide, 10, 400, -10), 0);
  assert.equal(hitTestSection(wide, 10, 400, 500), 2);

  // Narrow section (2% width = 6px on 300px track) flanked by wide sections:
  // S0: [0, 150], S1: [150, 156] (w=6 < 28, pad=12 each side -> [138, 168]), S2: [156, 300]
  const narrowMid = [
    { start: 0, end: 30 },
    { start: 30, end: 31.2 },
    { start: 31.2, end: 60 },
  ];
  assert.equal(hitTestSection(narrowMid, 60, 300, 137), 0);
  assert.equal(hitTestSection(narrowMid, 60, 300, 138), 1);
  assert.equal(hitTestSection(narrowMid, 60, 300, 145), 1);
  assert.equal(hitTestSection(narrowMid, 60, 300, 153), 1);
  assert.equal(hitTestSection(narrowMid, 60, 300, 168), 1);
  assert.equal(hitTestSection(narrowMid, 60, 300, 169), 2);

  // Neighbor 25% cap: S0 width = 32px -> padL = min(12, floor(32 * 0.25)) = 8px -> zoneL = 24
  const capped = [
    { start: 0, end: 3.2 },
    { start: 3.2, end: 3.8 },
    { start: 3.8, end: 10 },
  ];
  assert.equal(hitTestSection(capped, 10, 100, 23), 0);
  assert.equal(hitTestSection(capped, 10, 100, 24), 1);

  // Two adjacent narrow sections split cleanly at their midpoint:
  // On 400px track: S0 [0, 200], S1 [200, 208] (c=204), S2 [208, 216] (c=212), S3 [216, 400].
  // Midpoint between S1 and S2 is 208.
  const adjacent = [
    { start: 0, end: 50 },
    { start: 50, end: 52 },
    { start: 52, end: 54 },
    { start: 54, end: 100 },
  ];
  assert.equal(hitTestSection(adjacent, 100, 400, 195), 1);
  assert.equal(hitTestSection(adjacent, 100, 400, 207.9), 1);
  assert.equal(hitTestSection(adjacent, 100, 400, 208.1), 2);
  assert.equal(hitTestSection(adjacent, 100, 400, 224), 2);
  assert.equal(hitTestSection(adjacent, 100, 400, 230), 3);
});

// ---- 4. Preserved V1 pure helpers ----

test("placeMarks, nextCut, and cutLine preserve V1 semantics", () => {
  assert.deepEqual(placeMarks([], 10, 300), []);
  assert.deepEqual(placeMarks([{ time: 5, kind: "speaker", edited: false }], 0, 300), []);
  const marks = placeMarks([
    { time: 3, kind: "speaker", edited: true },
    { time: 3.05, kind: "shot", edited: false },
    { time: 7, kind: "speaker", edited: false },
  ], 10, 300);
  assert.equal(marks.length, 2);
  assert.equal(marks[0].kind, "shot");
  assert.equal(marks[0].edited, true);

  const cuts = sampleCuts();
  assert.equal(nextCut(cuts, 0, 1, false), 0);
  assert.equal(nextCut(cuts, 3.441, 1, false), 1);
  assert.equal(nextCut(cuts, 7.921, 1, false), 3);
  assert.equal(nextCut(cuts, 3.441, -1, false), -1);
  assert.equal(nextCut(cuts, 6.2, -1, true), 0); // within AGAIN = 0.8s while playing skips back past 5.88

  assert.equal(cutLine(cuts, -1), "Start of the video.");
  assert.equal(cutLine(cuts, 3), "That was the last cut.");
  assert.equal(cutLine(cuts, 0), "Cut 1 of 3, speaker change, 0:03.");
  assert.equal(cutLine(cuts, 2), "Cut 3 of 3, camera cut, 0:07.");
  assert.doesNotMatch(cutLine(cuts, 2), JARGON);
});

// ---- 5. createTimeline DOM contract, empty & single states ----

test("createTimeline builds frozen DOM contract and handles empty/single/multi states", t => {
  installFakeDom(t);
  const seeks = [];
  const tl = createTimeline({ onSeek: s => seeks.push(s) });

  assert.equal(tl.node.className, "rf-line");
  assert.equal(tl.clock.className, "timecode");
  assert.equal(tl.activeIndex, -1);
  assert.equal(tl.back.disabled, true);
  assert.equal(tl.next.disabled, true);

  const track = tl.node.querySelector(".rf-track");
  const scrubRow = tl.node.querySelector(".rf-scrub-row");
  const seek = tl.node.querySelector(".rf-scrub");
  const railFill = tl.node.querySelector(".rf-rail-fill");
  const playhead = tl.node.querySelector(".rf-playhead");
  assert.ok(track && scrubRow && seek && railFill && playhead);
  assert.equal(track.getAttribute("role"), "listbox");
  assert.equal(track.getAttribute("aria-label"), "Video sections");
  assert.equal(track.getAttribute("aria-orientation"), "horizontal");
  assert.equal(track.style.touchAction, "pan-y");
  assert.equal(seek.getAttribute("aria-label"), "Seek playback");
  assert.equal(seek.type, "range");
  assert.ok(seek.classList.contains("scrub"));

  // Empty segments handled cleanly without throwing.
  tl.set([], [], 0);
  assert.equal(tl.activeIndex, -1);
  assert.equal(track.children.length, 0);
  assert.equal(tl.back.disabled, true);
  assert.equal(tl.next.disabled, true);
  tl.select(0);
  tl.jump(1);
  assert.deepEqual(seeks, []);

  // Single section video.
  tl.set([{ start: 0, end: 8, layout: "fit", targets: [] }], [], 8);
  assert.equal(tl.activeIndex, 0);
  assert.equal(tl.back.disabled, true);
  assert.equal(tl.next.disabled, true);
  assert.equal(track.children.length, 1);
  assert.equal(track.children[0].style.left, "0%");
  assert.equal(track.children[0].style.width, "100%");
  assert.equal(track.children[0].getAttribute("data-cut"), "start");
  assert.equal(track.children[0].getAttribute("aria-selected"), "true");
  assert.equal(track.children[0].tabIndex, 0);

  // Multi-section video including a tiny (< 3%) section.
  const segs = [
    ...sampleSegments().slice(0, 3),
    { id: "t7920", shot: 1, start: 7.92, end: 8.12, layout: "fit", targets: [], why: "no-subject" }, // 2% width
    { id: "t8120", shot: 1, start: 8.12, end: 10, layout: "slides", targets: ["left0"], why: "slides" },
  ];
  const cuts = [
    ...sampleCuts(),
    { time: 8.12, kind: "speaker", edited: false, segmentIndex: 4 },
  ];
  tl.set(segs, cuts, 10, twoFaces);
  assert.equal(tl.activeIndex, 0);
  // The clock keeps room for the longest text it will show, so 9 becoming 10 moves nothing.
  const room = () => tl.clock.getAttribute("data-room");
  assert.equal(room(), "0:10 / 0:10");
  tl.set(Array.from({ length: 12 }, (_, i) => ({ start: 60 * i, end: 60 * i + 60, layout: "fit", targets: [] })), [], 720);
  assert.deepEqual([tl.clock.textContent, room()], ["0:00 / 12:00", "12:00 / 12:00"]);
  tl.set(segs, cuts, 10, twoFaces);
  assert.equal(tl.back.disabled, false);
  assert.equal(tl.next.disabled, false);
  assert.equal(track.children.length, 5);

  assert.equal(track.children[0].getAttribute("data-kind"), "single-left");
  assert.equal(track.children[0].getAttribute("data-cut"), "start");
  assert.equal(track.children[0].getAttribute("aria-selected"), "true");
  assert.equal(track.children[0].tabIndex, 0);
  assert.equal(track.children[1].getAttribute("data-kind"), "single-right");
  assert.equal(track.children[1].getAttribute("data-cut"), "speaker");
  assert.equal(track.children[1].getAttribute("aria-selected"), "false");
  assert.equal(track.children[1].tabIndex, -1);
  assert.equal(track.children[2].getAttribute("data-kind"), "split");
  assert.equal(track.children[2].getAttribute("data-edited"), "true");
  assert.equal(track.children[3].getAttribute("data-cut"), "shot");
  assert.equal(track.children[3].getAttribute("data-tiny"), "true");
  assert.equal(track.children[4].getAttribute("data-kind"), "slides");
  assert.equal(track.children[4].querySelector(".rf-seg-label").textContent, "Slides");

  tl.dispose();
});

test("a short video or section never reports an empty range", t => {
  installFakeDom(t);
  const tl = createTimeline({ onSeek: () => {} });
  t.after(() => tl.dispose());
  tl.set([{ start: 0, end: 0.25, layout: "fit", targets: [] }], [], 0.25);
  tl.time(0.12);
  assert.equal(tl.clock.textContent, "0:00.12 / 0:00.25");
  assert.equal(tl.node.querySelector(".rf-scrub").getAttribute("aria-valuetext"), "0:00.12 of 0:00.25");
  assert.match(tl.node.querySelector(".rf-seg").getAttribute("aria-label"), /0:00\.00 to 0:00\.25/);
  const brief = describeSegment({ start: 5.1, end: 5.4, layout: "fit", targets: [] }, 1, 4);
  assert.match(brief.title, /0:05\.10–0:05\.40/);
});

test("createTimeline legacy 3-arg set(cuts, length, startEdited) guard works cleanly", t => {
  installFakeDom(t);
  const tl = createTimeline({ onSeek: () => {} });
  tl.set(sampleCuts(), 10, true);
  const segs = tl.node.querySelectorAll(".rf-seg");
  assert.equal(segs.length, 4);
  assert.equal(segs[0].getAttribute("data-edited"), "true");
  assert.equal(segs[2].getAttribute("data-edited"), "true");
  tl.dispose();
});

// ---- 6. time(seconds) hot path: GPU transform, roving tabindex, zero layout reads ----

test("time(seconds) updates playhead with translateX, syncs active section, and does zero layout reads or DOM allocations", t => {
  const dom = installFakeDom(t);
  const tl = createTimeline({ onSeek: () => {} });
  tl.set(sampleSegments(), sampleCuts(), 10, twoFaces);

  const track = tl.node.querySelector(".rf-track");
  const seek = tl.node.querySelector(".rf-scrub");
  const railFill = tl.node.querySelector(".rf-rail-fill");
  const playhead = tl.node.querySelector(".rf-playhead");

  // Poison layout reads and DOM element allocation during the hot path.
  const forbidLayout = () => { throw new Error("Layout read forbidden in time()"); };
  for (const el of [tl.node, track, seek, railFill, playhead, ...track.children]) {
    el.getBoundingClientRect = forbidLayout;
    Object.defineProperty(el, "clientWidth", { get: forbidLayout, configurable: true });
    Object.defineProperty(el, "offsetWidth", { get: forbidLayout, configurable: true });
  }
  dom.setForbidCreate(true);

  for (let ms = 0; ms <= 10000; ms += 160) {
    tl.time(ms / 1000);
  }
  tl.time(3.5);
  assert.equal(tl.activeIndex, 1);
  assert.equal(playhead.style.transform, "translateX(35%)");
  assert.equal(railFill.style.transform, "scaleX(0.35)");
  assert.equal(tl.clock.textContent, "0:03 / 0:10");
  assert.equal(seek.getAttribute("aria-valuetext"), "0:03 of 0:10");
  assert.equal(track.children[0].getAttribute("aria-selected"), "false");
  assert.equal(track.children[0].tabIndex, -1);
  assert.equal(track.children[1].getAttribute("aria-selected"), "true");
  assert.equal(track.children[1].tabIndex, 0);

  tl.time(8.5);
  assert.equal(tl.activeIndex, 3);
  assert.equal(track.children[3].getAttribute("aria-selected"), "true");
  assert.equal(track.children[3].tabIndex, 0);

  dom.setForbidCreate(false);
  tl.dispose();
});

// ---- 7. Tap-to-select vs drag-to-scrub, pointercancel, scrub rail, jump, keyboard, dispose ----

test("pointer tap on .rf-track selects section; drag >= 6px scrubs continuously without snapping back", t => {
  installFakeDom(t);
  const seeks = [], selected = [];
  const tl = createTimeline({
    onSeek: s => seeks.push(s),
    onSelectSection: (i, seg) => selected.push([i, seg.id]),
  });
  tl.set(sampleSegments(), sampleCuts(), 10, twoFaces);
  const track = tl.node.querySelector(".rf-track");
  track.rect = { left: 100, top: 0, width: 400, height: 44 };

  // Tap on Section 2 ([3.44, 5.88] -> [137.6px, 235.2px] relative -> clientX 280 -> rel 180px).
  track.dispatchEvent({ type: "pointerdown", pointerId: 1, button: 0, isPrimary: true, clientX: 280 });
  assert.equal(seeks.length, 0, "pointerdown alone must not seek");
  // Small jitter (< 6px) still counts as tap.
  track.dispatchEvent({ type: "pointermove", pointerId: 1, clientX: 283 });
  assert.equal(seeks.length, 0);
  assert.ok(!track.classList.contains("scrubbing"));
  track.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: 283 });

  assert.equal(tl.activeIndex, 1);
  assert.deepEqual(seeks, [3.441]);
  assert.deepEqual(selected, [[1, "t3440"]]);

  // Tap on Section 1 seeks to exact 0.
  seeks.length = 0;
  selected.length = 0;
  track.dispatchEvent({ type: "pointerdown", pointerId: 2, button: 0, isPrimary: true, clientX: 120 });
  track.dispatchEvent({ type: "pointerup", pointerId: 2, clientX: 120 });
  assert.equal(tl.activeIndex, 0);
  assert.deepEqual(seeks, [0]);
  assert.deepEqual(selected, [[0, "t0"]]);

  // Horizontal drag >= 6px scrubs smoothly across sections and stays where released.
  seeks.length = 0;
  selected.length = 0;
  track.dispatchEvent({ type: "pointerdown", pointerId: 3, button: 0, isPrimary: true, clientX: 140 });
  track.dispatchEvent({ type: "pointermove", pointerId: 3, clientX: 146 }); // +6px crosses SLOP
  assert.ok(track.classList.contains("scrubbing"));
  assert.equal(track.capturedPointer, 3);
  track.dispatchEvent({ type: "pointermove", pointerId: 3, clientX: 380 }); // rel 280 / 400 = 0.7 -> 7.0s (section 2)
  assert.equal(tl.activeIndex, 2);
  track.dispatchEvent({ type: "pointerup", pointerId: 3, clientX: 380 });

  assert.ok(!track.classList.contains("scrubbing"));
  assert.equal(track.capturedPointer, null);
  assert.equal(selected.length, 0, "drag-to-scrub must not trigger select / snap to section start");
  assert.ok(Math.abs(seeks.at(-1) - 7.0) < 1e-6);

  tl.dispose();
});

test("pointercancel on .rf-track ignores pre-slop vertical scroll and restores time after drag", t => {
  installFakeDom(t);
  const seeks = [];
  const tl = createTimeline({ onSeek: s => seeks.push(s) });
  tl.set(sampleSegments(), sampleCuts(), 10, twoFaces);
  tl.time(2.0);
  const track = tl.node.querySelector(".rf-track");
  track.rect = { left: 0, top: 0, width: 400, height: 44 };

  // Vertical swipe before SLOP -> zero seeks.
  track.dispatchEvent({ type: "pointerdown", pointerId: 4, button: 0, isPrimary: true, clientX: 200 });
  track.dispatchEvent({ type: "pointercancel", pointerId: 4 });
  assert.deepEqual(seeks, []);

  // Cancelled after crossing SLOP -> restores 2.0s.
  track.dispatchEvent({ type: "pointerdown", pointerId: 5, button: 0, isPrimary: true, clientX: 80 });
  track.dispatchEvent({ type: "pointermove", pointerId: 5, clientX: 300 });
  assert.ok(track.classList.contains("scrubbing"));
  track.dispatchEvent({ type: "pointercancel", pointerId: 5 });
  assert.ok(!track.classList.contains("scrubbing"));
  assert.equal(seeks.at(-1), 2.0);
  assert.equal(tl.activeIndex, 0);

  tl.dispose();
});

test("native scrub input, jump(step), keyboard roving focus, and dispose() work cleanly", t => {
  const { doc } = installFakeDom(t);
  const seeks = [], selected = [], jumps = [];
  const tl = createTimeline({
    onSeek: s => seeks.push(s),
    onSelectSection: (i, seg) => selected.push(i),
    onJump: line => jumps.push(line),
  });
  tl.set(sampleSegments(), sampleCuts(), 10, twoFaces);
  const track = tl.node.querySelector(".rf-track");
  const seek = tl.node.querySelector(".rf-scrub");
  const playhead = tl.node.querySelector(".rf-playhead");

  // Native range input updates playhead & active section immediately.
  seek.value = "650";
  seek.dispatchEvent({ type: "input" });
  assert.ok(Math.abs(seeks.at(-1) - 6.5) < 1e-6);
  assert.equal(tl.activeIndex, 2);
  assert.equal(playhead.style.transform, "translateX(65%)");

  // jump(step) steps cuts and calls onJump.
  tl.time(0);
  tl.jump(1);
  assert.equal(tl.activeIndex, 1);
  assert.equal(seeks.at(-1), 3.441);
  assert.equal(jumps.at(-1), "Cut 1 of 3, speaker change, 0:03.");
  tl.jump(-1);
  assert.equal(tl.activeIndex, 0);
  assert.equal(seeks.at(-1), 0);
  assert.equal(jumps.at(-1), "Start of the video.");

  // Keyboard inside .rf-track: ArrowRight, ArrowLeft, End, Home, Enter, Space.
  selected.length = 0;
  const evRight = track.dispatchEvent({ type: "keydown", key: "ArrowRight" });
  assert.equal(evRight.defaultPrevented, true);
  assert.equal(evRight.propagationStopped, true);
  assert.equal(tl.activeIndex, 1);
  assert.equal(doc.activeElement, track.children[1]);

  const evEnd = track.dispatchEvent({ type: "keydown", key: "End" });
  assert.equal(evEnd.defaultPrevented, true);
  assert.equal(tl.activeIndex, 3);
  assert.equal(doc.activeElement, track.children[3]);

  const evLeft = track.dispatchEvent({ type: "keydown", key: "ArrowLeft" });
  assert.equal(evLeft.defaultPrevented, true);
  assert.equal(tl.activeIndex, 2);
  assert.equal(doc.activeElement, track.children[2]);

  const evHome = track.dispatchEvent({ type: "keydown", key: "Home" });
  assert.equal(evHome.defaultPrevented, true);
  assert.equal(tl.activeIndex, 0);
  assert.equal(doc.activeElement, track.children[0]);

  // Enter seeks back to start of active section.
  tl.time(1.5);
  const evEnter = track.dispatchEvent({ type: "keydown", key: "Enter" });
  assert.equal(evEnter.defaultPrevented, true);
  assert.equal(seeks.at(-1), 0);

  // Space bubbles untouched for Play / Pause toggle.
  const evSpace = track.dispatchEvent({ type: "keydown", key: " " });
  assert.equal(evSpace.defaultPrevented, false);
  assert.equal(evSpace.propagationStopped, false);

  // dispose() detaches all listeners cleanly.
  const countBefore = seeks.length;
  tl.dispose();
  track.dispatchEvent({ type: "keydown", key: "ArrowRight" });
  track.dispatchEvent({ type: "pointerdown", pointerId: 9, button: 0, isPrimary: true, clientX: 200 });
  track.dispatchEvent({ type: "pointerup", pointerId: 9, clientX: 200 });
  seek.value = "250";
  seek.dispatchEvent({ type: "input" });
  assert.equal(seeks.length, countBefore, "no listeners should fire after dispose()");
});

// ---- 8. Many sections: the strip scrolls, the bar stays the whole video ----

const many = (n, each = 4) => Array.from({ length: n }, (_, i) => ({ id: "s" + i, shot: i, start: i * each, end: (i + 1) * each, layout: "single", targets: ["a"] }));
const cutsOf = segs => segs.slice(1).map((s, i) => ({ time: s.start, kind: "shot", edited: false, segmentIndex: i + 1 }));
const widths = track => track.children.map(block => parseFloat(block.style.width));
// A talk with flashes, ordinary turns and one long answer: 69 sections in 310 s.
const uneven = () => {
  let at = 0;
  return Array.from({ length: 69 }, (_, i) => {
    const start = at;
    at = i === 68 ? 310 : at + (i === 30 ? 60 : i % 5 ? 4 : 0.5);
    return { id: "u" + i, shot: i, start, end: at, layout: "single", targets: ["a"] };
  });
};

test("stripScale leaves short videos alone and does not flip on a small change", () => {
  assert.equal(stripScale(many(4), 16, 60), 0, "4 sections never scroll, however narrow");
  assert.equal(stripScale(many(15, 1), 15, 100), 0, "nor do 15");
  assert.equal(stripScale(many(16), 64, 16 * 24), 0, "a typical section of 24 px still fits");
  assert.ok(stripScale(many(16), 64, 16 * 23.9) > 0);
  assert.equal(stripScale(many(40), 160, 304), 11, "44 px for a 4 s section");
  assert.equal(stripScale(many(40), 160, 40 * 28, 11), 11, "stays");
  assert.equal(stripScale(many(40), 160, 40 * 31, 11), 0, "until there is plenty of room");
  assert.equal(stripScale(many(40), 160, 0), 0);
  assert.equal(stripScale([], 0, 300), 0);
});

test("stripEdges gives every section 44 px or more, and none over one stripful", () => {
  const segs = uneven(), scale = stripScale(segs, 310, 304), edges = stripEdges(segs, scale, 304.5);
  const sizes = segs.map((_, i) => edges[i + 1] - edges[i]);
  assert.equal(scale, 11);
  assert.equal(edges.length, 70);
  assert.ok(sizes.every(size => size >= 44), "a half-second flash can be tapped too");
  assert.equal(sizes[5], 44);
  assert.equal(sizes[30], 304, "a one-minute answer takes one stripful, not 660 px");
  assert.ok(edges.at(-1) > 304 * 1.8, "there is always more than fits");
});

test("stripX and stripAt agree, and every cut lands on its seam", () => {
  const segs = uneven(), edges = stripEdges(segs, 11, 304);
  segs.forEach((s, i) => {
    assert.equal(stripX(segs, edges, s.start), edges[i]);
    assert.deepEqual(stripAt(segs, edges, edges[i]), { index: i, time: s.start });
    assert.equal(stripAt(segs, edges, edges[i + 1] - 1).index, i);
  });
  let last = -1;
  for (let t = 0; t <= 310; t += 0.37) {
    const x = stripX(segs, edges, t);
    assert.ok(x > last, "the needle never stops or goes back");
    assert.ok(Math.abs(stripAt(segs, edges, x).time - t) < 1e-3);
    last = x;
  }
  assert.equal(stripX(segs, edges, 310), edges.at(-1));
  assert.deepEqual([stripAt(segs, edges, -50).time, stripAt(segs, edges, 1e6).time], [0, 310]);
  assert.equal(stripX([], [0], 3), 0);
});

test("stripLeft moves no more than it must", () => {
  const at = (left, a, b, how) => stripLeft(left, 300, 3000, a, b, how);
  assert.equal(at(500, 520, 560, "show"), 500, "in view: a tapped section never moves");
  assert.equal(at(500, 480, 530, "show"), 480);
  assert.equal(at(500, 780, 830, "show"), 530);
  assert.equal(at(500, 760, 800, "peek"), 544, "the next section shows too");
  assert.equal(at(0, 0, 40, "peek"), 0);
  assert.equal(at(500, 900, 1200, "peek"), 900, "a section as wide as the strip fills it");
  assert.equal(at(500, 1000, 1000, "center"), 850);
  assert.equal(at(500, 700, 700, "page"), 500);
  assert.equal(at(500, 790, 790, "page"), 730, "playback turns the page");
  assert.equal(at(2700, 2995, 2995, "page"), 2700, "and stops at the end");
});

function longTimeline(t, { playing = () => false, still = false } = {}) {
  const { doc } = installFakeDom(t), was = { ro: globalThis.ResizeObserver, mm: globalThis.matchMedia, now: performance.now };
  let resize, clock = 1e6, gone = 0;
  globalThis.ResizeObserver = class { constructor(fn) { resize = width => fn([{ contentRect: { width } }]); } observe() {} disconnect() { gone++; } };
  globalThis.matchMedia = () => ({ matches: still });
  performance.now = () => clock;
  t.after(() => { globalThis.ResizeObserver = was.ro; globalThis.matchMedia = was.mm; performance.now = was.now; });
  const seeks = [], selected = [], tl = createTimeline({ onSeek: s => seeks.push(s), onSelectSection: i => selected.push(i), playing });
  const strip = tl.node.querySelector(".rf-strip"), track = tl.node.querySelector(".rf-track");
  strip.scrollLeft = 0;
  strip.moves = [];
  strip.scrollTo = ({ left, behavior }) => { strip.moves.push(behavior); strip.scrollLeft = left; strip.dispatchEvent({ type: "scroll" }); };
  const swipe = left => { strip.dispatchEvent({ type: "touchstart" }); strip.scrollLeft = left; strip.dispatchEvent({ type: "scroll" }); };
  // A press bubbles from the track to the strip, as it does in a browser.
  const press = (type, clientX, pointerType) => {
    const event = { type, pointerId: 1, button: 0, isPrimary: true, clientX, pointerType };
    track.dispatchEvent(event);
    strip.dispatchEvent(event);
  };
  const open = (segs, seconds, width = 320) => { resize(width); tl.set(segs, cutsOf(segs), seconds); };
  // The left and right edge of a section, from the left of the strip.
  const place = i => {
    const { left, width } = track.children[i].style, from = 8 + parseFloat(left) - strip.scrollLeft;
    return [from, from + parseFloat(width)];
  };
  return { doc, tl, strip, track, seeks, selected, swipe, press, open, place, resize: w => resize(w), wait: ms => { clock += ms; }, gone: () => gone };
}

test("40 dense sections scroll with 44 px blocks", t => {
  const { tl, strip, track, open, resize, gone } = longTimeline(t), tape = tl.node.querySelector(".rf-tape"), segs = many(40);
  open(segs, 160);
  assert.ok(strip.classList.contains("rf-long"));
  assert.equal(tape.style.width, "1776px", "40 sections of 44 px and the ends");
  assert.ok(track.children.every((block, i) => block.style.width === "44px" && block.style.left === `${44 * i}px`));
  assert.ok(track.children.every(block => !block.hasAttribute("data-tiny")));
  assert.equal(track.style.touchAction, "pan-x pan-y");
  assert.equal(strip.tabIndex, -1);
  resize(0);
  assert.ok(strip.classList.contains("rf-long"), "a hidden panel changes nothing");
  resize(1500);
  assert.ok(!strip.classList.contains("rf-long"), "with room for all of them it stops scrolling");
  assert.equal(tape.style.width, "");
  tl.dispose();
  assert.equal(gone(), 1);
});

test("an uneven 69-section video has no block under 44 px", t => {
  const { track, open } = longTimeline(t);
  open(uneven(), 310);
  assert.equal(track.children.length, 69);
  assert.ok(widths(track).every(w => w >= 44));
});

test("short videos look as they always have", t => {
  const { tl, strip, track, open } = longTimeline(t), tape = tl.node.querySelector(".rf-tape"), needle = tl.node.querySelector(".rf-playhead");
  open(sampleSegments(), 10);
  const plain = () => {
    assert.ok(!strip.classList.contains("rf-long"));
    assert.equal(tape.style.width, "");
    assert.equal(track.style.touchAction, "pan-y");
  };
  plain();
  assert.deepEqual(track.children.map(block => [block.style.left, block.style.width]), [["0%", "34.4%"], ["34.4%", "24.4%"], ["58.8%", "20.4%"], ["79.2%", "20.8%"]]);
  tl.time(3.5);
  assert.equal(needle.style.transform, "translateX(35%)");
  tl.jump(1);
  tl.select(3);
  open(many(15, 1), 15, 100);
  plain();
  assert.deepEqual(strip.moves, [], "nothing scrolls");
});

test("time(seconds) reads no layout while the long strip plays and turns its pages", t => {
  const { tl, strip, track, open } = longTimeline(t, { playing: () => true });
  open(uneven(), 310);
  const forbid = () => { throw new Error("Layout read forbidden in time()"); };
  let sits = 0;
  Object.defineProperty(strip, "scrollLeft", { get: forbid, set: v => { sits = v; }, configurable: true });
  strip.scrollTo = ({ left }) => { strip.moves.push(left); strip.scrollLeft = left; };
  for (const el of [tl.node, strip, track, tl.node.querySelector(".rf-tape"), ...track.children]) {
    el.getBoundingClientRect = forbid;
    for (const name of ["clientWidth", "offsetWidth", "offsetLeft", "scrollWidth"]) Object.defineProperty(el, name, { get: forbid, configurable: true });
  }
  const segs = uneven(), edges = stripEdges(segs, 11, 304);
  for (let at = 0; at < 310; at += 0.04) {
    tl.time(at);
    const x = 8 + stripX(segs, edges, at) - sits;
    assert.ok(x >= 0 && x <= 320, `the needle left the strip at ${at}`);
  }
  assert.equal(tl.activeIndex, 68);
  assert.ok(strip.moves.length > 5 && strip.moves.length < 25, `${strip.moves.length} page turns`);
});

test("the active section comes into view for a tap, a cut key and the arrow keys", t => {
  const { doc, tl, strip, track, seeks, open, place, swipe } = longTimeline(t);
  open(many(40), 160);
  const inView = (i, spare = 0) => { const [a, b] = place(i); assert.ok(a >= spare - 1 && b <= 320 - spare + 1, `section ${i} sits at ${a}..${b}`); };
  for (let i = 1; i < 40; i++) {
    track.dispatchEvent({ type: "keydown", key: "ArrowRight" });
    assert.equal(doc.activeElement, track.children[i]);
    inView(i, i < 39 ? 44 : 0);
  }
  track.dispatchEvent({ type: "keydown", key: "Home" });
  inView(0);
  assert.equal(strip.scrollLeft, 0);
  track.dispatchEvent({ type: "keydown", key: "End" });
  inView(39);
  assert.equal(strip.scrollLeft, 1776 - 320, "stops at the end of the tape");
  tl.jump(-1);
  tl.jump(-1);
  assert.equal(tl.activeIndex, 37);
  inView(37);
  swipe(0);
  tl.jump(1);
  inView(38, 0);
  assert.equal(strip.moves.at(-1), "smooth");
  swipe(20);
  tl.select(0);
  inView(0);
  tl.select(3);
  const still = strip.scrollLeft;
  tl.select(4);
  assert.equal(strip.scrollLeft, still, "a section already in view stays where it was tapped");
  assert.equal(seeks.at(-1), 16.001);
});

test("the strip follows the bar and playback, but not against a swipe", t => {
  let play = false;
  const { tl, strip, open, swipe, wait } = longTimeline(t, { playing: () => play }), seek = tl.node.querySelector(".rf-scrub");
  const run = (from, to) => { for (let at = from; at <= to; at += 0.04) tl.time(at); };
  open(many(40), 160);
  seek.value = "500";
  seek.dispatchEvent({ type: "input" });
  assert.equal(strip.scrollLeft, 728, "the needle sits in the middle while the bar moves");
  assert.equal(strip.moves.at(-1), "instant");
  play = true;
  run(80, 92);
  assert.equal(strip.scrollLeft, 728, "steady while the needle is in view");
  run(92, 93.5);
  assert.ok(strip.scrollLeft > 930, "then one page on");
  assert.equal(strip.moves.at(-1), "smooth");
  const turned = strip.scrollLeft;
  swipe(turned - 250);
  run(93.5, 96);
  assert.equal(strip.scrollLeft, turned - 250, "not even when the swipe takes the needle past the edge");
  wait(3000);
  run(96, 100);
  assert.equal(strip.scrollLeft, turned - 250, "a swipe is left alone while the needle is away");
  swipe(turned);
  run(100, 101);
  assert.equal(strip.scrollLeft, turned);
  wait(3000);
  run(101, 125);
  assert.ok(strip.scrollLeft > turned, "playback goes on once the needle is back and the strip has rested");
  swipe(0);
  play = false;
  tl.time(125.02);
  assert.equal(strip.scrollLeft, 0, "pausing is not a reason to move");
  tl.time(60);
  assert.ok(strip.scrollLeft > 300, "going somewhere else is");
});

test("a page turns without gliding when motion is reduced", t => {
  const { tl, strip, open } = longTimeline(t, { still: true });
  open(many(40), 160);
  tl.jump(1);
  tl.select(20);
  assert.ok(strip.moves.length && strip.moves.every(how => how === "instant"));
});

test("a finger swipes the long strip without scrubbing, a mouse still drags", t => {
  const { tl, strip, track, seeks, selected, open, press, swipe, wait } = longTimeline(t);
  track.rect = { left: 8, top: 0, width: 1760, height: 44 };
  open(many(40), 160);
  press("pointerdown", 108, "touch");
  press("pointermove", 68, "touch");
  press("pointerup", 48, "touch");
  assert.deepEqual([seeks, selected], [[], []]);
  press("pointerdown", 108, "touch");
  press("pointerup", 109, "touch");
  assert.deepEqual(selected, [2]);
  swipe(100);
  wait(50);
  press("pointerdown", 108, "touch");
  press("pointerup", 108, "touch");
  assert.deepEqual(selected, [2], "a touch that stops a gliding strip picks nothing");
  wait(500);
  swipe(0);
  wait(500);
  seeks.length = 0;
  press("pointerdown", 108, "mouse");
  press("pointermove", 228, "mouse");
  assert.equal(seeks.at(-1), 20);
  press("pointermove", 338, "mouse");
  assert.equal(seeks.at(-1), 30);
  assert.equal(strip.scrollLeft, 18, "past the edge the strip moves on");
  press("pointermove", 338, "mouse");
  assert.ok(seeks.at(-1) > 31);
  press("pointerup", 338, "mouse");
  assert.deepEqual(selected, [2], "a drag picks nothing");
  tl.dispose();
});

test("an edit keeps the scale and the place", t => {
  const { tl, strip, track, open } = longTimeline(t), segs = many(40), before = () => track.children.map(block => block.style.width);
  open(segs, 160);
  tl.select(20);
  const was = before(), sits = strip.scrollLeft;
  tl.set(segs.map((s, i) => i === 20 ? { ...s, layout: "fit", edited: true } : s), cutsOf(segs), 160);
  assert.deepEqual(before(), was);
  assert.equal(strip.scrollLeft, sits);
  assert.equal(track.children[20].getAttribute("data-edited"), "true");
});

// ---- 9. Time left ----

// Runs a save whose speed may change. Returns every label the progress row showed.
function saving({ seconds, speed = () => 1, step = 0.25 }) {
  let now = 0, done = 0;
  const pace = createWork({ clock: () => now }), said = [];
  while (done < 1) {
    now += step;
    done = Math.min(1, done + step / seconds * speed(done));
    said.push({ now, label: withTime("Saving your video…", pace.update(done).left) });
  }
  return said;
}
const changes = said => said.filter(({ label }, i) => label !== said[i - 1]?.label);

test("the time left joins the label, and only when there is one", () => {
  assert.equal(withTime("Finding scenes and people…", "about 2 min left"), "Finding scenes and people, about 2 min left");
  assert.equal(withTime("Saving your video…", ""), "Saving your video…");
  assert.equal(withTime("Preparing model…"), "Preparing model…");
});
test("a steady job counts down in whole minutes, after 5 quiet seconds", () => {
  const said = saving({ seconds: 200 });
  assert.deepEqual(changes(said).map(l => l.label), ["Saving your video…", ...["about 3", "about 2", "about 1", "under 1"].map(n => `Saving your video, ${n} min left`)]);
  assert.ok(said.filter(s => s.now < 5).every(s => s.label === "Saving your video…"));
  assert.equal(changes(saving({ seconds: 12 })).length, 1, "a short job says nothing more");
});
test("words hold for at least 10 seconds, however the pace jumps about", () => {
  for (const speed of [done => 1 + 0.8 * Math.sin(done * 300), done => done * 40 % 1 < 0.5 ? 0.4 : 2.5]) {
    const said = changes(saving({ seconds: 240, speed })).slice(1);
    assert.ok(said.length > 2);
    said.forEach(({ now }, i) => assert.ok(!i || now - said[i - 1].now >= 10, JSON.stringify(said)));
  }
});

// ---- 10. A long job and a damaged file ----

test("the screen stays on until the job ends, and refusals pass", async () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" }), locks = [], settle = () => new Promise(setImmediate);
  const nav = { wakeLock: { request: async kind => {
    const lock = Object.assign(new EventTarget(), { kind, held: true, release: async () => { lock.held = false; lock.dispatchEvent(new Event("release")); } });
    locks.push(lock);
    return lock;
  } } };
  const show = async state => { doc.visibilityState = state; doc.dispatchEvent(new Event("visibilitychange")); await settle(); };
  const held = () => locks.filter(lock => lock.held).length;

  const rest = keepAwake([], { nav, doc });
  await settle();
  assert.deepEqual([locks[0].kind, held()], ["screen", 1]);
  await locks[0].release(); // The browser does this when the page is hidden.
  await show("hidden");
  assert.equal(locks.length, 1);
  await show("visible");
  assert.deepEqual([locks.length, held()], [2, 1], "asked for again");
  await show("visible");
  assert.equal(locks.length, 2, "one is enough");
  rest();
  rest();
  await show("visible");
  assert.deepEqual([locks.length, held()], [2, 0], "finished");

  const cancel = new AbortController(), closed = new AbortController();
  keepAwake([cancel.signal, closed.signal], { nav, doc });
  await settle();
  assert.equal(held(), 1);
  cancel.abort();
  assert.equal(held(), 0, "cancelled");
  keepAwake([new AbortController().signal, closed.signal], { nav, doc });
  closed.abort(); // Before the browser has answered.
  await settle();
  assert.equal(held(), 0, "closed");
  const asked = locks.length;
  keepAwake([closed.signal], { nav, doc });
  await settle();
  assert.equal(locks.length, asked, "an ended job asks for nothing");

  keepAwake([], { nav: { wakeLock: { request: async () => { throw new DOMException("no", "NotAllowedError"); } } }, doc })();
  keepAwake([], { nav: {}, doc })();
  keepAwake([], { nav: undefined, doc: undefined })();
  await settle();
});

test("a damaged stretch gets one plain sentence, and a healthy file none", () => {
  for (const healthy of [0, undefined, null, NaN]) assert.equal(frozenText(healthy), "");
  assert.equal(frozenText(0.4), " About 0.4 s of damaged video was held still.");
  assert.equal(frozenText(0.02), " About 0.1 s of damaged video was held still.");
  assert.equal(frozenText(3), " About 3 s of damaged video was held still.");
});

test("a speaker check that broke off says where", () => {
  const facts = { faces: true, leads: 1, pairs: 1 }, said = to => openingText({ hasSound: true, hasAudio: true, speakerChecked: false, speakerCheckedTo: to }, facts);
  assert.match(said(760), /^Couldn't tell who is speaking after 12:40\. Sections after that follow the largest face\./);
  assert.match(said(undefined), /^Couldn't tell who is speaking\. Each section follows the largest face\./);
  assert.equal(openingText({ hasSound: true, hasAudio: true, speakerChecked: true }, facts), "");
});

test("with nobody in the video, the words say what is followed instead", () => {
  const said = (leads, only) => openingText({ hasSound: true, hasAudio: true }, { faces: false, leads, pairs: 0, only });
  assert.equal(said(1, "single"), "No faces found. It follows the main object.");
  assert.equal(said(1, "fit"), "No faces found, so the whole picture is shown.", "found, but too fast to follow");
  assert.equal(said(0, "fit"), "No faces found, so the whole picture is shown.");
  assert.equal(said(2, false), "No faces found, so sections follow their main object where there is one.");
  const one = [{ layout: "single" }], two = [...one, ...one];
  assert.equal(layoutText("follow", one, "subject"), "The section now follows the main object.");
  assert.equal(layoutText("follow", two, "person"), "All 2 sections now follow the largest face.");
  assert.equal(layoutText("follow", two), "All 2 sections now follow the speaker.");
  const silent = describeSegment({ start: 0, end: 4, layout: "single", targets: ["solo"] }, 0, 1, () => [{ trackId: "solo", side: "left" }], "person");
  assert.equal(silent.phrase, "Follow person");
});

// ---- 11. A crowd ----

test("a section keeps the same people from start to end, left to right, five at most", () => {
  const face = (id, x, w, from = 0, to = 10) => ({ id, shot: 0, kind: "person", frames: Array.from({ length: 250 }, (_, i) => i / 25).filter(t => t >= from && t < to)
    .map(t => ({ t, faceBox: { x, y: 200, w, h: w * 1.2 }, eyes: null, personBox: null, asdScore: 0 })) });
  const people = tracks => {
    const analysis = { width: 1920, height: 1080, duration: 10, fps: 25, hasAudio: true, hasSound: true, speakerChecked: true, out: { w: 1080, h: 1920 }, shots: [{ id: 0, start: 0, end: 10 }], tracks, audio: { hop: 0.04, vad: Array(250).fill(0) } };
    const segment = { start: 0, end: 10, layout: "single", targets: ["b"] }, list = sectionPeople(analysis, segment);
    assert.equal(sectionPeople(analysis, segment), list, "worked out once");
    return list;
  };
  assert.deepEqual(people([face("b", 1200, 200), face("a", 300, 220)]), ["a", "b"], "two people, as before");
  assert.deepEqual(people([face("a", 300, 220), face("b", 900, 200), face("brief", 1300, 200, 4, 5.5), face("far", 1600, 50)]), ["a", "b"]);
  const crowd = people([face("b", 1700, 90), ...[100, 400, 700, 1000, 1300, 1500].map((x, i) => face("p" + i, x, 150 + i))]);
  assert.ok(crowd.length <= 5 && crowd.length >= 2);
  assert.equal(crowd.at(-1), "b", "the followed person always has one");
});

// ---- 12. Quick keys ----

test("the newest seek wins when the last one lands before its event does", async t => {
  installFakeDom(t).doc.addEventListener = () => {};
  const { createReframePlayer } = await import("../src/tools/reframe-video/player.js"), was = globalThis.OffscreenCanvas;
  const context = new Proxy({}, { get: () => () => {}, set: () => true });
  globalThis.OffscreenCanvas = class { getContext() { return context; } };
  t.after(() => { if (was) globalThis.OffscreenCanvas = was; else delete globalThis.OffscreenCanvas; });
  const canvas = () => Object.assign(new FakeElement("canvas"), { getContext: () => context }), video = new FakeElement("video");
  let place = 0;
  Object.assign(video, { duration: 100, readyState: 0, seeking: false, pause() {}, load() {} });
  Object.defineProperty(video, "currentTime", { get: () => place, set(to) { place = to; video.seeking = true; } });
  const player = createReframePlayer({ video, output: canvas(), guide: canvas(), faceButtonsHost: new FakeElement("div"), planAt: () => null, facesAt: () => [] });
  t.after(() => player.dispose());
  player.seek(40);
  player.seek(30); // waits for 40 to land
  assert.equal(player.time, 30);
  video.seeking = false; // 40 has landed, but its event is still in the queue
  player.seek(20);
  assert.equal(player.time, 20);
  video.dispatchEvent({ type: "seeked" });
  assert.equal(place, 20, "the old 30 does not come back");
  // The usual order still ends on the newest target.
  player.seek(10);
  player.seek(5);
  video.seeking = false;
  video.dispatchEvent({ type: "seeked" });
  assert.equal(place, 5);
});
