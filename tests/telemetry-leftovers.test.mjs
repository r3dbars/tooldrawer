import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import home from "../src/telemetry/controls/home.js";
import atelier from "../src/telemetry/controls/atelier.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { initTourClip } from "../src/ui/tour-clip.js";

const read = f => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
const clipSrc = read("src/ui/tour-clip.js");
const pageSrc = read("public/in-chat/page.js");
const audioSrc = read("src/tools/workflow-audio.js");

const CLIP = ["home.clip_cut", "home.clip_play", "home.clip_save", "home.clip_undo"];
const PAGE = ["atelier.chapter_link", "atelier.composer_edit", "atelier.composer_file", "atelier.composer_send",
  "atelier.footer_wave", "atelier.menu", "atelier.pip", "atelier.rail_stop"];

test("the new labels are listed in their area and merged", () => {
  for (const id of CLIP) assert.ok(home.includes(id) && CONTROL_SET.has(id), id);
  for (const id of PAGE) assert.ok(atelier.includes(id) && CONTROL_SET.has(id), id);
});

test("tour clip and the story page emit exactly their listed labels", () => {
  const used = src => new Set([...src.matchAll(/"((?:home|atelier)\.[a-z0-9_.]+)"/g)].map(m => m[1]));
  assert.deepEqual([...used(clipSrc)].sort(), CLIP);
  assert.deepEqual([...used(pageSrc)].sort(), PAGE);
});

test("story page control calls carry fixed fields only, never what was typed", () => {
  for (const [call] of pageSrc.matchAll(/control\([^;]*\);/g)) {
    assert.doesNotMatch(call, /textContent|innerText|\.name\b|href|aria-label|\.value\b(?!\))/, call);
  }
  // The composer: one event per editing session with lengths, and the ask only as a length.
  assert.match(pageSrc, /control\("atelier\.composer_edit", editShape\(before, cIn\.value\)\)/);
  assert.match(pageSrc, /control\("atelier\.composer_send", \{ on: !!hit\?\.id, chars: text\.length/);
  // Panel and sample failures are reported before the chat says so.
  assert.equal((pageSrc.match(/give\(e, [a-zA-Z.]+\)\.catch\(\(\) => false\)/g) || []).length, 0);
  assert.match(pageSrc, /reportError\('panel', err, \{ tool: e\.tool \}\);\n\s+console\.warn\('ToolDrawer panel did not load/);
});

test("Translate Subtitles and Speaker Turns time their model loads", () => {
  assert.match(audioSrc, /timeModel\(ctx, "translate-subtitles", \(c\) =>\s*infer\(\s*c,\s*"translate-subtitles"/);
  assert.match(audioSrc, /timeModel\(ctx, "speaker-turns", \(c\) => infer\(c, "speaker-turns", pcm\)\)/);
  assert.doesNotMatch(audioSrc, /await infer\(ctx, "(translate-subtitles|speaker-turns)"/);
});

// A small stand-in for the demo's markup: enough DOM for initTourClip.
class Node extends EventTarget {
  constructor() {
    super();
    this.attrs = new Map();
    this.classes = new Set();
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.classList = {
      add: c => this.classes.add(c), remove: c => this.classes.delete(c),
      toggle: (c, on) => (on ?? !this.classes.has(c)) ? this.classes.add(c) : this.classes.delete(c),
    };
  }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(n) { return n; }
  focus() {}
  click() { this.onclick?.({ isTrusted: false }); }
  set href(v) { this.setAttribute("href", v); }
}
class FakeAudio extends Node {
  constructor() { super(); this.paused = true; this.ended = false; this.currentTime = 0; this.error = null; }
  pause() { this.paused = true; }
  play() { return Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" })); }
  set src(v) { this.setAttribute("src", v); }
}

test("the edit-by-words demo sends one event per press and reports its failures", async () => {
  const els = {
    ".cut-phrase": new Node(), ".sample-instruction": new Node(), audio: new FakeAudio(), ".play-clip": new Node(),
    ".sample-save": new Node(), ".clip-status": new Node(), ".undo-cut": new Node(), ".clip-wave": new Node(), ".clip-time": new Node(),
  };
  const saved = { document: globalThis.document, IntersectionObserver: globalThis.IntersectionObserver, fetch: globalThis.fetch };
  globalThis.document = { createDocumentFragment: () => new Node(), createElement: () => new Node() };
  globalThis.IntersectionObserver = class { observe() {} };
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  const seen = [];
  const off = onDiagnostic(e => seen.push(e));
  try {
    initTourClip({ querySelector: s => els[s] });
    const press = (el, trusted = true) => el.onclick({ isTrusted: trusted });

    press(els[".cut-phrase"]);
    await new Promise(r => setTimeout(r, 0));
    press(els[".undo-cut"]);
    await press(els[".play-clip"]);
    els[".sample-save"].setAttribute("href", "blob:sample");
    els[".sample-save"].dispatchEvent(new Event("click"));
    els.audio.dispatchEvent(new Event("error")); // no sample yet: nothing to report
    els.audio.setAttribute("src", "blob:sample");
    els.audio.error = Object.assign(new Error("decode"), { name: "MediaError", code: 3 });
    els.audio.dispatchEvent(new Event("error"));

    const controls = seen.filter(e => e.event === "control").map(e => [e.action, e.fields.on]);
    // The undo's own programmatic press of the phrase is not a second cut.
    assert.deepEqual(controls, [
      ["home.clip_cut", true], ["home.clip_undo", undefined], ["home.clip_play", true], ["home.clip_save", undefined],
    ]);
    const errors = seen.filter(e => e.event === "error");
    assert.ok(errors.some(e => e.action === "network" && e.fields.status === 404), "sample fetch failure");
    assert.equal(errors.filter(e => e.action === "playback").length, 1, "sample audio error");
    for (const e of errors) assert.equal(e.fields.tool, "home");
  } finally {
    off?.();
    Object.assign(globalThis, saved);
  }
});

test("an AbortError from play() is not reported", () => {
  assert.match(clipSrc, /if \(error\.name !== "AbortError"\) \{\n\s+reportError\("playback", error/);
});
