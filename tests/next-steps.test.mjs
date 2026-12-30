// The shared next-tool row: wrap a result as a File without reading it, and
// open another tool only when this panel can.
import test from "node:test";
import assert from "node:assert/strict";
import { Element } from "./helpers.mjs";
import { nextSteps, resultFile } from "../src/tools/next-steps.js";

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

function page(t) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    value: { createElement: tag => new Element(tag), querySelector: () => null },
    configurable: true,
    writable: true,
  });
  t.after(() => old ? Object.defineProperty(globalThis, "document", old) : delete globalThis.document);
}

test("resultFile keeps a matching File and wraps a Blob without reading it", () => {
  const original = new File([new Uint8Array(4)], "talk.mp4", { type: "video/mp4" });
  assert.equal(resultFile(original, "talk.mp4"), original);
  assert.equal(resultFile(original, "talk.mp4", "video/mp4"), original);
  const blob = new Blob(["video"], { type: "video/mp4" });
  const wrapped = resultFile(blob, "talk-edited.mp4");
  assert.ok(wrapped instanceof File);
  assert.notEqual(wrapped, blob);
  assert.equal(wrapped.name, "talk-edited.mp4");
  assert.equal(wrapped.type, "video/mp4");
  assert.equal(wrapped.size, blob.size);
  assert.equal(resultFile(null, "talk.mp4"), null);
  assert.equal(resultFile(blob, ""), null);
});

test("nextSteps is absent without openLocal, and a press opens the File it was given", async t => {
  page(t);
  assert.equal(nextSteps({}, [{ id: "add-captions", label: "Add captions" }], () => null), null);
  assert.equal(nextSteps({ openLocal() {} }, [], () => null), null);

  const opened = [], asked = [];
  const file = new File([new Uint8Array(4)], "talk.mp4", { type: "video/mp4" });
  const row = nextSteps({ openLocal: (id, payload) => opened.push({ id, payload }) }, [
    { id: "add-captions", label: "Add captions" },
    { id: "reframe-video", label: "Reframe" },
  ], step => {
    asked.push(step.id);
    return file;
  });
  assert.equal(row.className, "tx-next");
  assert.equal(row.getAttribute("role"), "group");
  assert.deepEqual(row.children.map(node => node.textContent), ["Add captions", "Reframe"]);
  row.children[1].click();
  await settle();
  assert.deepEqual(asked, ["reframe-video"]);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].id, "reframe-video");
  assert.equal(opened[0].payload, file);
});

test("a declined or failed export returns lost keyboard focus to the pressed key for retry", async t => {
  page(t);
  document.body = new Element("body");
  document.hasFocus = () => true;
  let task;
  const opened = [], file = new File(["clip"], "clip.mp4");
  const row = nextSteps({ openLocal: id => opened.push(id) }, [
    { id: "add-captions", label: "Add captions" }, { id: "reframe-video", label: "Reframe" },
  ], () => task.promise);
  for (const key of row.children) {
    key.focus = () => { if (!key.disabled) document.activeElement = key; };
    key.focus();
    task = Promise.withResolvers();
    const pending = key.onclick();
    assert.ok(key.disabled);
    document.activeElement = document.body; // Chromium blurs a disabled key on the next frame.
    if (key === row.children[0]) task.resolve(null);
    else task.reject(new Error("export failed"));
    await pending;
    assert.equal(document.activeElement, key);
    task = Promise.withResolvers();
    const retry = key.onclick();
    document.activeElement = document.body;
    task.resolve(file);
    await retry;
    assert.equal(document.activeElement, document.body, "a successful handoff owns focus");
  }
  assert.deepEqual(opened, ["add-captions", "reframe-video"]);
});

test("a failed handoff leaves another focus target, dialog or newer request alone", async t => {
  page(t);
  document.body = new Element("body");
  const tasks = [], controller = new AbortController();
  let interrupt, modal = false, active = true;
  document.hasFocus = () => active;
  document.querySelector = selector => selector === "dialog[open]" && modal;
  const ctx = { activation: 0, signal: controller.signal, onInterrupt(fn) { interrupt = fn; }, openLocal() {} };
  const row = nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => {
    const task = Promise.withResolvers();
    tasks.push(task);
    return task.promise;
  });
  const key = row.children[0];
  key.focus = () => assert.fail("focus was taken back");
  function start(focused = true) {
    document.activeElement = focused ? key : document.body;
    const pending = key.onclick();
    document.activeElement = document.body;
    return pending;
  }
  const late = start();
  interrupt();
  const newer = start(false);
  tasks.shift().resolve(null);
  await late;
  assert.equal(key.disabled, true);
  tasks.shift().resolve(null);
  await newer;

  for (const move of [
    () => { document.activeElement = new Element("button"); },
    () => { modal = true; },
    () => { active = false; },
    () => { ctx.activation++; },
    () => interrupt(),
    () => controller.abort(),
  ]) {
    const pending = start();
    move();
    tasks.shift().resolve(null);
    await pending;
    modal = false;
    active = true;
  }
});

test("a delayed handoff cannot reopen a tool after leaving or replacing the source", async t => {
  page(t);
  const opened = [], controller = new AbortController();
  const ctx = { activation: 0, signal: controller.signal, openLocal: id => opened.push(id) };
  const file = new File(["video"], "short.mp4", { type: "video/mp4" });
  const row = nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => file);
  const button = row.children[0];
  const first = button.onclick();
  ctx.activation++;
  await first;
  assert.deepEqual(opened, []);
  await button.onclick();
  assert.deepEqual(opened, ["add-captions"]);
  const last = button.onclick();
  controller.abort();
  await last;
  assert.deepEqual(opened, ["add-captions"]);
});

test("a missing, failed or in-flight result does not open another tool", async t => {
  page(t);
  const opened = [];
  const ctx = { openLocal: (id, file) => opened.push({ id, file }) };

  nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => null).children[0].click();
  await settle();
  assert.deepEqual(opened, []);

  nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => { throw new Error("export failed"); }).children[0].click();
  await settle();
  assert.deepEqual(opened, []);

  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const row = nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => pending);
  row.children[0].click();
  row.children[0].click();
  const file = new File(["x"], "talk.mp4", { type: "video/mp4" });
  release(file);
  await settle();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].file, file);

  row.children[0].disabled = true;
  row.children[0].click();
  await settle();
  assert.equal(opened.length, 1);
});

test("a delayed tool load honors the last choice and the source that made the file", async t => {
  const { createVoiceHarness, flush } = await import("./voice-harness.mjs");
  t.mock.method(globalThis, "fetch", async () => new Response(""));
  createVoiceHarness(t, { search: "?td_probe=audit" });
  await flush();
  const nodes = new Map();
  document.getElementById = id => {
    if (id === "toolSwitch") return null;
    if (!nodes.has(id)) nodes.set(id, document.createElement("div"));
    return nodes.get(id);
  };
  const { state, withToolCode } = await import("../src/ui/app.js");
  const { toolById } = await import("../src/tools/registry.js");
  const target = toolById("upscale"), mount = target.mount;
  t.after(() => { target.mount = mount; });
  // In the single-file test build loadTool resolves in the next microtask.
  target.mount = null;
  const source = { changes: 0 }, calls = [];
  state.activeTab = "cutout";
  state.mountedTools.set("cutout", source);
  const send = file => withToolCode(target.id, () => calls.push(file), "panel");
  send("first.png");
  source.changes++;
  await flush();
  assert.deepEqual(calls, [], "the source was replaced");
  send("second.png");
  state.panelRevision++;
  await flush();
  assert.deepEqual(calls, [], "the person picked a different panel");
  let selected = true;
  withToolCode(target.id, () => calls.push("previous.wav"), "panel", () => selected);
  selected = false;
  await flush();
  assert.deepEqual(calls, [], "the recording changed during the load");
  send("third.png");
  send("latest.png");
  await flush();
  assert.deepEqual(calls, ["latest.png"]);

  // The second press comes before the first tool loads, but preparing its
  // file takes longer. The shell hasn't received the second file yet.
  const cleanup = toolById("clean-audio"), original = cleanup.mount;
  t.after(() => { cleanup.mount = original; });
  cleanup.mount = null;
  state.activeTab = "remove-music";
  state.mountedTools.set(state.activeTab, source);
  const second = Promise.withResolvers();
  const voice = new File(["voice"], "voice.wav", { type: "audio/wav" });
  const row = nextSteps({
    openLocal: (id, file, current) => withToolCode(id, () => calls.push(id), "panel", current),
  }, [
    { id: "clean-audio", label: "Clean up voice" },
    { id: "transcribe", label: "Transcribe" },
  ], step => step.id === "clean-audio" ? voice : second.promise);
  const first = row.children[0].onclick();
  await Promise.resolve(); // File ready, withToolCode still awaiting loadTool.
  const pending = row.children[1].onclick();
  await first;
  await flush();
  second.resolve(voice);
  await pending;
  assert.deepEqual(calls, ["latest.png", "transcribe"]);
});
