// Library telemetry: drawer browsing, recent and favorite tools, the browse
// handoff and homepage card previews. Synthetic input only; nothing leaves the
// process because reporting is never turned on here (entries stay in the local
// diagnostics log, which records every call).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import library from "../src/telemetry/controls/library.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { diagnosticLog } from "../src/ui/metrics.js";

const OWNED = ["library.js", "browse-tools.js", "recent-tools.js", "catalog.js", "card-previews.js"]
  .map(name => [name, readFileSync(new URL("../src/ui/" + name, import.meta.url), "utf8")]);
const since = n => diagnosticLog().slice(n);
const mark = () => diagnosticLog().length;

test("every library control ID is valid, sorted and accepted", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("library:")), []);
  assert.deepEqual([...library].sort(), library);
  for (const id of library) assert.ok(CONTROL_SET.has(id), id);
});

test("every control the library code emits is in the library list", () => {
  const used = new Set();
  for (const [, source] of OWNED) {
    for (const [, id] of source.matchAll(/control\("(library\.[a-z0-9_.]+)"[,)]/g)) used.add(id);
  }
  // The filter tabs build their ID from fixed tab names.
  for (const tab of ["all", "favorites", "recent"]) used.add("library.filter_" + tab);
  for (const id of used) assert.ok(library.includes(id), id + " missing from controls/library.js");
  for (const id of library) assert.ok(used.has(id), id + " is listed but never emitted");
});

test("library code never sends the search text, only its length", () => {
  const source = OWNED.find(([name]) => name === "library.js")[1];
  for (const line of source.split("\n").filter(l => /control\(/.test(l))) {
    assert.doesNotMatch(line.replace(/search\.value\.trim\(\)\.length/g, ""), /search\.value|\bq\b|query/, line);
  }
});

test("browse handoff records the query length but never the words", async t => {
  const listeners = new Map();
  const stored = new Map();
  const saved = {};
  for (const key of ["addEventListener", "removeEventListener", "location", "sessionStorage", "setTimeout"]) saved[key] = globalThis[key];
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } });
  let assigned;
  globalThis.addEventListener = (name, fn) => listeners.set(name, fn);
  globalThis.removeEventListener = name => listeners.delete(name);
  globalThis.location = { assign: url => { assigned = url; } };
  globalThis.sessionStorage = { setItem: (k, v) => stored.set(k, v) };
  globalThis.setTimeout = () => 0; // The 10 s listener cleanup would hold the test open.
  const { browseTools } = await import("../src/ui/browse-tools.js");
  const start = mark();
  let prevented = false;
  browseTools({ button: 0, preventDefault: () => { prevented = true; } }, "  invoice for Maple Street Bakery  ");
  assert.equal(assigned, "/tools#find");
  assert.ok(prevented);
  const entries = since(start);
  assert.deepEqual(entries.map(e => [e.event, e.action]), [["control", "library.browse_tools"]]);
  assert.deepEqual(entries[0].fields, { chars: "invoice for Maple Street Bakery".length });
  assert.doesNotMatch(JSON.stringify(entries), /Maple|invoice|Bakery/);
  listeners.get("pagehide")();
  assert.match(stored.get("td:find"), /Maple/, "the handoff itself still works");

  // A storage failure other than the sandbox's SecurityError is reported, without text.
  globalThis.sessionStorage = { setItem() { throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" }); } };
  const before = mark();
  browseTools({ button: 0, preventDefault() {} }, "Maple");
  listeners.get("pagehide")();
  const errors = since(before).filter(e => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "storage");
  assert.doesNotMatch(JSON.stringify(errors), /Maple/);
});

test("recent tools report storage failures, except the sandbox's expected denial", async t => {
  const saved = globalThis.localStorage;
  t.after(() => { if (saved === undefined) delete globalThis.localStorage; else globalThis.localStorage = saved; });
  const { writeRecent, listRecent } = await import("../src/ui/recent-tools.js");
  globalThis.localStorage = {
    getItem() { throw Object.assign(new Error("The operation is insecure."), { name: "SecurityError" }); },
    setItem() { throw Object.assign(new Error("The operation is insecure."), { name: "SecurityError" }); },
  };
  let start = mark();
  assert.deepEqual(listRecent("recent"), []);
  writeRecent("favorites", ["voice"]);
  assert.deepEqual(listRecent("favorites"), ["voice"], "session-only favorites still work");
  assert.equal(since(start).filter(e => e.event === "error").length, 0);

  // A different error from the browse test, so the 2 s duplicate filter keeps it.
  globalThis.localStorage = { setItem() { throw new TypeError("storage is broken"); } };
  start = mark();
  writeRecent("recent", ["voice"]);
  const errors = since(start).filter(e => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "storage");
});

test("card previews: one play/stop control per press, one compare event per drag, playback errors reported", async t => {
  const saved = {};
  const keys = ["document", "window", "Audio", "matchMedia", "requestAnimationFrame", "cancelAnimationFrame"];
  for (const key of keys) saved[key] = globalThis[key];
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } });
  const docListeners = {}, groupListeners = {};
  globalThis.document = { addEventListener: (n, fn) => { docListeners[n] = fn; }, hidden: false };
  globalThis.window = { addEventListener() {} };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  let playResult = Promise.resolve();
  globalThis.Audio = class { constructor(src) { this.src = src; } play() { return playResult; } pause() {} };

  const card = { dataset: { app: "voice" } };
  const attrs = new Map([["aria-label", "Play Heart sample"]]);
  const clip = {
    dataset: { clip: "/examples/heart.mp3" }, style: { setProperty() {}, removeProperty() {} },
    parentElement: { removeAttribute() {}, toggleAttribute() {} },
    getAttribute: k => attrs.get(k), setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k),
    closest: sel => sel === "[data-clip]" ? clip : sel === ".app-card" ? card : null,
  };
  const range = { type: "range", value: "40", dataset: {}, parentElement: { style: { setProperty() {} } }, setAttribute() {},
    closest: sel => sel === ".app-card" ? card : null };
  const group = {
    dataset: {}, contains: () => true, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (n, fn) => { groupListeners[n] = fn; },
  };
  const { initPreviews } = await import("../src/ui/card-previews.js");
  const toasts = [];
  initPreviews(group, () => {}, m => toasts.push(m));
  const click = target => docListeners.click({ target: { closest: sel => sel === "[data-clip]" ? target : null } });

  let start = mark();
  click(clip);
  click(clip);
  assert.deepEqual(since(start).map(e => [e.action, e.fields]), [
    ["library.preview_play", { tool: "voice", on: true }],
    ["library.preview_play", { tool: "voice", on: false }],
  ]);

  start = mark();
  for (const value of ["35", "30", "25"]) { range.value = value; groupListeners.input({ target: range }); }
  groupListeners.change({ target: range });
  const compare = since(start);
  assert.equal(compare.length, 1);
  assert.equal(compare[0].action, "library.preview_compare");
  assert.equal(compare[0].fields.drag, true);
  assert.equal(compare[0].fields.tool, "voice");
  assert.ok(Number.isInteger(compare[0].fields.drag_ms));

  start = mark();
  playResult = Promise.reject(Object.assign(new Error("play() failed because the user didn't interact"), { name: "NotAllowedError" }));
  playResult.catch(() => {});
  click(clip);
  await new Promise(r => setTimeout(r, 0));
  const errors = since(start).filter(e => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "playback");
  assert.equal(errors[0].fields.err_name, "NotAllowedError");
  assert.equal(errors[0].fields.tool, "voice");
  assert.deepEqual(toasts, ["Couldn’t play this example. Try again."], "the visible message is unchanged");
});
