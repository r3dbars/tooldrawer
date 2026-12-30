import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { DRAWERS } from "../src/tools/drawers.js";
import { mountDrawer, needs } from "../src/tools/studio.js";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";
import { note, openPanel } from "./transcribe-harness.mjs";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

// The app plays the result sound for each onResult() call that is not marked quiet.

test("Speech to Text sounds for a transcript, not for an error, a cancel or silence", async t => {
  const calls = [];
  const panel = openPanel(t, { site: true, host: { onResult: quiet => calls.push(!!quiet) } });
  panel.failure = "Model unavailable";
  await panel.drop(note());
  assert.equal(panel.$("#tx-recovery").hidden, false);
  assert.deepEqual(calls, [], "error");
  panel.failure = null;

  const dropped = panel.drop(note());
  panel.$("#tx-cancel").click();
  await dropped;
  await flush();
  assert.deepEqual(calls, [], "cancel");

  panel.heard = "";
  await panel.drop(note());
  assert.match(panel.$("#tx-output").textContent, /No speech detected/);
  assert.deepEqual(calls, [true], "no speech");

  panel.heard = "Maple Harbor opens at nine.";
  await panel.drop(note());
  assert.equal(panel.$("#tx-output").textContent, panel.heard);
  assert.deepEqual(calls, [true, false]);
});

test("Text to Speech asks for no result sound, because the voice is the result", async t => {
  const calls = [];
  const { container } = createVoiceHarness(t, { onResult: quiet => calls.push(!!quiet) });
  container.querySelector("#v-playBtn").click();
  for (let i = 0; i < 20 && !calls.length; i++) await flush();
  assert.deepEqual(calls, [true]);
});

test("a file tool sounds for a finished file, not for an error or a cancel", async t => {
  const tool = DRAWERS.find(item => item.id === "upscale");
  checkReports(t, tool.id);
  const page = globalThis.document;
  globalThis.document = { createElement: tag => new Element(tag), body: new Element("body"), hasFocus: () => false };
  t.after(() => { globalThis.document = page; });
  let work;
  t.mock.method(needs.upscale, "open", ctx => work(ctx));
  const calls = [], container = new Element("main");
  const drawer = mountDrawer(tool, { container, onStatus() {}, isStandalone: () => true, onResult: quiet => calls.push(!!quiet) });
  t.after(() => drawer.dispose());
  const open = async () => {
    drawer.acceptFiles([new File(["image"], "fixture.png", { type: "image/png" })]);
    for (let i = 0; i < 5; i++) await setImmediate();
  };
  const press = label => container.querySelectorAll("button").find(b => b.textContent === label).click();

  work = async () => { throw new Error("The model stopped"); };
  await open();
  assert.deepEqual(calls, [], "error");

  let finish;
  work = async ctx => {
    await new Promise(resolve => { finish = resolve; });
    ctx.show(new Element("canvas"));
  };
  await open();
  press("Cancel");
  finish();
  await setImmediate();
  assert.deepEqual(calls, [], "cancel");

  work = async ctx => ctx.show(new Element("canvas"));
  await open();
  assert.ok(container.querySelector("canvas"));
  assert.deepEqual(calls, [false]);
});
