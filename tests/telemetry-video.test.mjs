import test from "node:test";
import assert from "node:assert/strict";
import { onDiagnostic } from "../src/ui/metrics.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import videoControls from "../src/telemetry/controls/video.js";
import { ERROR_CODES, ERROR_NAMES } from "../src/telemetry/vocab.js";
import { captionView, reportCaptionLookup } from "../src/tools/youtube.js";
import { pastedCaptions } from "../src/tools/pasted-captions.js";
import { mediaFailure, recordCaptions } from "../src/tools/video.js";

// Synthetic input only. Nothing leaves the process: reporting is off, so the
// local diagnostics log is the only sink.
const ID = "abcDE123_-4";

function capture() {
  const entries = [];
  const stop = onDiagnostic((entry) => entries.push(entry));
  return { entries, stop };
}

function assertNoLink(entries) {
  const text = JSON.stringify(entries);
  assert.ok(!text.includes(ID), "video ID must not be logged");
  assert.ok(!/youtube\.com|youtu\.be|https?:/i.test(text), "links must not be logged");
}

test("video control IDs are valid and registered", () => {
  assert.deepEqual([...videoControls].sort(), videoControls);
  for (const id of videoControls) assert.ok(CONTROL_SET.has(id), id);
});

test("caption lookup failures use bounded codes and never the link", () => {
  const { entries, stop } = capture();
  const cases = [
    [{ error: "lookup_blocked", status: 503 }, "CaptionError", "host_refused"],
    [{ error: "busy", status: 503 }, "CaptionError", "busy"],
    [{ error: "video_unavailable", status: 422 }, "CaptionError", "not_supported"],
    [{ error: "bad_json", status: 200 }, "CaptionError", "parse_failed"],
    [{ error: "other", status: 500 }, "CaptionError", "http_500"],
    [{ timedOut: true, err: { name: "AbortError", message: "signal is aborted without reason" } }, "TimeoutError", "timeout"],
    [{ err: new TypeError("Failed to fetch https://example.com/api/youtube/" + ID) }, "TypeError", "fetch_failed"],
  ];
  for (const [input, name, code] of cases) {
    const before = entries.length;
    reportCaptionLookup(input);
    const added = entries.slice(before);
    assert.equal(added.length, 1, code);
    assert.equal(added[0].event, "error");
    assert.equal(added[0].action, "network");
    assert.equal(added[0].fields.tool, "youtube");
    assert.equal(added[0].fields.err_name, name);
    assert.equal(added[0].fields.err_code, code);
    assert.ok(ERROR_NAMES.includes(name) && ERROR_CODES.includes(code));
  }
  const before = entries.length;
  reportCaptionLookup({ error: "no_captions", status: 404 });
  reportCaptionLookup({ cancelled: true, err: new Error("aborted") });
  reportCaptionLookup({ empty: true, error: "other", status: 200 });
  assert.equal(entries.length, before, "answers and cancels are not failures");
  stop();
  assertNoLink(entries);
});

test("an over-limit paste is told apart from an empty one", () => {
  const { entries, stop } = capture();
  assert.equal(pastedCaptions("0:00 Welcome to the demo\n0:05 Second line").length, 2);
  assert.equal(entries.length, 0);
  assert.deepEqual(pastedCaptions("x".repeat(500001)), []);
  assert.deepEqual(pastedCaptions(""), []);
  stop();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, "input_read");
  assert.equal(entries[0].fields.err_code, "too_large");
  assert.ok(!JSON.stringify(entries).includes("xxxx"));
});

test("media element errors map to fixed codes", () => {
  assert.equal(mediaFailure({ code: 3, message: "PIPELINE_ERROR_DECODE" }).code, "decode_failed");
  assert.equal(mediaFailure({ code: 4, message: "" }).code, "unsupported_format");
  assert.equal(mediaFailure({ code: 2 }).code, "fetch_failed");
  assert.equal(mediaFailure(null).name, "MediaError");
});

// Just enough DOM for captionView.
function installDom() {
  class Node {
    constructor(tag) {
      Object.assign(this, { tagName: tag.toUpperCase(), children: [], attributes: new Map(), listeners: {}, hidden: false, value: "", className: "", textContent: "" });
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k); }
    append(...nodes) { this.children.push(...nodes.filter((n) => n && typeof n === "object")); }
    replaceChildren() { this.children = []; }
    get childElementCount() { return this.children.length; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    querySelector(sel) { return this.children.find((c) => c.tagName === sel.toUpperCase()) || null; }
    focus() {}
    remove() {}
  }
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Node(tag) };
  return () => { globalThis.document = previous; };
}

test("caption view logs one search session and timestamp jumps without words or links", () => {
  const restore = installDom();
  const { entries, stop } = capture();
  try {
    const cues = Array.from({ length: 60 }, (_, i) => ({ ms: i * 2000, time: "0:" + String(i).padStart(2, "0"), text: (i % 2 ? "Beta" : "Alpha") + " line " + i }));
    const view = captionView(ID, { title: "Demo talk", cues, language: "English" }, () => document.createElement("a"));
    const [, search, , list, more] = view.children;
    assert.equal(more.getAttribute("data-td-control"), "video.caption_more");

    search.onfocus();
    for (const value of ["a", "al", "alp", "alpha"]) { search.value = value; search.oninput(); }
    search.onblur();
    // Focus and blur without a change is not an edit.
    search.onfocus();
    search.onblur();

    const link = list.children[2].children[0];
    for (const fn of link.listeners.click) fn({ isTrusted: true });
    for (const fn of link.listeners.click) fn({ isTrusted: false });

    const controls = entries.filter((e) => e.event === "control");
    assert.deepEqual(controls.map((e) => e.action), ["video.caption_search", "video.caption_jump"]);
    assert.deepEqual(controls[0].fields, { tool: "youtube", chars: 5, chars_added: 5, chars_removed: 0, count: 30 });
    assert.deepEqual(controls[1].fields, { tool: "youtube", index: 2, position_s: 8 });
    assert.ok(!/alpha|beta|demo/i.test(JSON.stringify(entries)));
    assertNoLink(entries);
  } finally {
    stop();
    restore();
  }
});

test("video export reports the original decode failure before the general message", async () => {
  const saved = { document: globalThis.document, MediaRecorder: globalThis.MediaRecorder, AudioContext: globalThis.AudioContext };
  const video = {
    pause() {}, load() {}, removeAttribute() {}, readyState: 0,
    set src(v) { setTimeout(() => { this.error = { code: 3, message: "PIPELINE_ERROR_DECODE: blob:https://tooldrawer.app/0123-4567" }; this.onerror?.(); }, 0); },
  };
  globalThis.document = {
    createElement: (tag) => (tag === "video" ? video : { captureStream() {} }),
    addEventListener() {}, removeEventListener() {},
  };
  globalThis.MediaRecorder = { isTypeSupported: () => true };
  globalThis.AudioContext = class {
    resume() { return new Promise(() => {}); }
    createMediaStreamDestination() { return { stream: { getTracks: () => [] } }; }
    close() { return Promise.resolve(); }
  };
  const { entries, stop } = capture();
  try {
    const ctx = { signal: new AbortController().signal, tool: { id: "caption" }, status() {} };
    await assert.rejects(recordCaptions(ctx, "blob:https://tooldrawer.app/0123-4567", []), /Could not create video here/);
    const errors = entries.filter((e) => e.event === "error");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].action, "input_decode");
    assert.equal(errors[0].fields.err_name, "MediaError");
    assert.equal(errors[0].fields.err_code, "decode_failed");
    assert.equal(errors[0].fields.tool, "caption");
    assert.ok(!JSON.stringify(entries).includes("tooldrawer.app"));
  } finally {
    stop();
    Object.assign(globalThis, saved);
  }
});

test("a cancelled export reports nothing", async () => {
  const saved = { document: globalThis.document, MediaRecorder: globalThis.MediaRecorder };
  globalThis.document = { createElement: () => ({ pause() {}, load() {}, removeAttribute() {} }) };
  globalThis.MediaRecorder = { isTypeSupported: () => false };
  const { entries, stop } = capture();
  try {
    const job = new AbortController();
    const ctx = { signal: job.signal, status() {} };
    // Unsupported recording is reported as an export failure.
    await assert.rejects(recordCaptions(ctx, "blob:x", []), /Save SRT or VTT/);
    assert.equal(entries.filter((e) => e.event === "error")[0]?.fields.err_code, "not_supported");
    job.abort();
    const before = entries.length;
    await assert.rejects(recordCaptions(ctx, "blob:x", []), { name: "AbortError" });
    assert.equal(entries.length, before);
  } finally {
    stop();
    Object.assign(globalThis, saved);
  }
});
