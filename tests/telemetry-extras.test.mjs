import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import extrasControls from "../src/telemetry/controls/extras.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { diagnosticLog } from "../src/ui/metrics.js";

const files = [
  "src/ui/tab-audio.js", "src/ui/feedback.js", "src/ui/setup-copy.js", "src/ui/add-modal.js",
  "src/ui/add-modal.html", "src/ui/drawer-play.js", "src/ui/minimal.js", "src/ui/app-extras-lazy.js",
  "src/ui/components/header.js", "src/ui/showcase.js", "src/ui/sfx.js",
];
const source = files.map((p) => readFileSync(new URL("../" + p, import.meta.url), "utf8")).join("\n");

test("extras control IDs are valid, sorted and registered", () => {
  assert.ok(extrasControls.length > 0);
  assert.deepEqual([...extrasControls].sort(), extrasControls);
  assert.equal(new Set(extrasControls).size, extrasControls.length);
  for (const id of extrasControls) {
    assert.ok(CONTROL_SET.has(id), id);
    assert.ok(id.startsWith("extras."), id);
  }
  assert.deepEqual(INVALID_CONTROLS.filter((x) => x.startsWith("extras:")), []);
});

test("every extras control the code emits is listed, and every listed one is emitted", () => {
  const used = new Set(source.match(/"extras\.[a-z0-9_.]+"/g).map((s) => s.slice(1, -1)));
  // Built from fixed host keys: "extras.add_host_" + host, "extras.add_open_${modalHost}".
  for (const host of ["claude", "chatgpt"]) used.add("extras.add_host_" + host).add("extras.add_open_" + host);
  assert.match(source, /"extras\.add_host_" \+/);
  assert.match(source, /extras\.add_open_\$\{modalHost\}/);
  used.delete("extras.add_host_");
  assert.deepEqual([...used].sort(), [...extrasControls].sort());
});

test("telemetry calls in extras carry no text, labels or URLs", () => {
  const calls = source.match(/\b(?:control|reportError)\([^;]*?\)/g) ?? [];
  assert.ok(calls.length > 15);
  for (const call of calls) {
    const code = call.replace(/"[^"]*"/g, '""');
    assert.doesNotMatch(code, /textContent|aria|href|\.name\b|text\b|url\b/i, call);
  }
});

const since = (n) => diagnosticLog().slice(n).filter((e) => e.event === "error");

function element() {
  const listeners = {};
  return {
    hidden: false, disabled: false, open: false, textContent: "", style: {}, dataset: {},
    classList: { add() {}, remove() {} },
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    dispatch(type) { for (const fn of listeners[type] ?? []) fn({}); },
    focus() {}, removeAttribute() {}, after() {},
  };
}

function fakeTabDom() {
  const parts = new Map();
  const box = {
    set innerHTML(_) {}, className: "",
    querySelector(selector) {
      if (!parts.has(selector)) parts.set(selector, element());
      return parts.get(selector);
    },
  };
  globalThis.document = { createElement: () => box };
  return parts;
}

function setNavigator(value) {
  Object.defineProperty(globalThis, "navigator", { value, configurable: true, writable: true });
}

for (const [name, shown] of [
  ["NotAllowedError", /Nothing was shared/],
  ["NotFoundError", /unavailable here/],
  ["NotReadableError", /unavailable here/],
]) {
  test(`tab capture ${name} is reported under record with its real name`, async () => {
    const parts = fakeTabDom();
    setNavigator({ onLine: true, mediaDevices: { getDisplayMedia: () => Promise.reject(new DOMException("Private Video Title", name)) } });
    const { mountTabAudio } = await import("../src/ui/tab-audio.js");
    mountTabAudio({
      form: element(), importer: element(), canStart: () => true, lock() {}, ready() {}, announce() {},
      videoUrl: () => "",
    });
    const n = diagnosticLog().length;
    await parts.get("#yt-share").onclick();
    const errors = since(n);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].action, "record");
    assert.equal(errors[0].fields.err_name, name);
    assert.match(parts.get('[role="alert"]').textContent, shown);
    assert.equal(parts.get('[role="alert"]').hidden, false);
  });
}

test("tab guide toggle records the new state", async () => {
  const parts = fakeTabDom();
  const { mountTabAudio } = await import("../src/ui/tab-audio.js");
  mountTabAudio({ form: element(), importer: element(), canStart: () => true, lock() {}, ready() {}, announce() {}, videoUrl: () => "" });
  const n = diagnosticLog().length;
  parts.get("summary").onclick();
  const [entry] = diagnosticLog().slice(n).filter((e) => e.event === "control");
  assert.equal(entry.action, "extras.tab_guide");
  assert.equal(entry.fields.on, true);
});

test("a blocked clipboard is reported and the selection fallback still copies", async () => {
  setNavigator({ onLine: true, clipboard: { writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) } });
  globalThis.isSecureContext = true;
  const appended = [];
  globalThis.document = {
    activeElement: null,
    createElement: () => ({ setAttribute() {}, style: {}, select() {}, remove() {} }),
    execCommand: () => true,
  };
  const { copySetupText } = await import("../src/ui/setup-copy.js");
  const n = diagnosticLog().length;
  await copySetupText("claude mcp add tooldrawer", { appendChild: (x) => appended.push(x) });
  assert.equal(appended.length, 1);
  const errors = since(n);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "output");
  assert.equal(errors[0].fields.err_name, "NotAllowedError");
  assert.doesNotMatch(JSON.stringify(errors), /tooldrawer/);
});

test("a voice sample that cannot play reports playback with its real name", async () => {
  const { createAuditions } = await import("../src/ui/feedback.js");
  setNavigator({ onLine: true });
  globalThis.document = { documentElement: { dataset: {} } };
  globalThis.Audio = class { play() { return Promise.reject(new DOMException("blocked", "NotAllowedError")); } pause() {} };
  const shown = [];
  const auditions = createAuditions("/assets", () => {}, (m) => shown.push(m));
  const button = { querySelector: () => null, setAttribute() {}, set textContent(_) {}, set innerHTML(_) {} };
  const n = diagnosticLog().length;
  await auditions.hear({ name: "Luna" }, button);
  const errors = since(n);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "playback");
  assert.equal(errors[0].fields.err_name, "NotAllowedError");
  assert.equal(shown.length, 1);
});
