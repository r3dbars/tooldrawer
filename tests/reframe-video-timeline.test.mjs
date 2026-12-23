// Segmented scene timeline: pure helpers, DOM/ARIA contract, tap vs scrub,
// keyboard navigation, zero layout reads in the 60 fps time() hot path, and disposal.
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
  createTimeline,
} = await import("../src/tools/reframe-video/timeline.js");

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

// ---- 5. createTimeline DOM contract, .rf-tl-badge, empty & single states ----

test("createTimeline builds frozen DOM contract with .rf-tl-badge and handles empty/single/multi states", t => {
  installFakeDom(t);
  const seeks = [];
  const tl = createTimeline({ onSeek: s => seeks.push(s) });

  assert.equal(tl.node.className, "rf-line");
  assert.equal(tl.clock.className, "timecode");
  assert.ok(tl.badge.classList.contains("rf-tl-badge"));
  assert.ok(!tl.badge.classList.contains("rf-badge"), "must use .rf-tl-badge, never .rf-badge");
  assert.equal(tl.badge.getAttribute("aria-hidden"), "true");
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
  assert.equal(tl.badge.textContent, "");
  assert.equal(tl.back.disabled, true);
  assert.equal(tl.next.disabled, true);
  tl.select(0);
  tl.jump(1);
  assert.deepEqual(seeks, []);

  // Single section video.
  tl.set([{ start: 0, end: 8, layout: "fit", targets: [] }], [], 8);
  assert.equal(tl.activeIndex, 0);
  assert.equal(tl.badge.textContent, "1 scene");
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
  assert.equal(tl.badge.textContent, "Scene 1 / 5");
  assert.equal(tl.badge.querySelector(".rf-badge-word").textContent, "Scene ");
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

test("createTimeline legacy 3-arg set(cuts, length, startEdited) guard works cleanly", t => {
  installFakeDom(t);
  const tl = createTimeline({ onSeek: () => {} });
  tl.set(sampleCuts(), 10, true);
  const segs = tl.node.querySelectorAll(".rf-seg");
  assert.equal(segs.length, 4);
  assert.equal(segs[0].getAttribute("data-edited"), "true");
  assert.equal(segs[2].getAttribute("data-edited"), "true");
  assert.equal(tl.badge.textContent, "Scene 1 / 4");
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
  assert.equal(tl.badge.textContent, "Scene 2 / 4");
  assert.equal(track.children[0].getAttribute("aria-selected"), "false");
  assert.equal(track.children[0].tabIndex, -1);
  assert.equal(track.children[1].getAttribute("aria-selected"), "true");
  assert.equal(track.children[1].tabIndex, 0);

  tl.time(8.5);
  assert.equal(tl.activeIndex, 3);
  assert.equal(tl.badge.textContent, "Scene 4 / 4");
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
