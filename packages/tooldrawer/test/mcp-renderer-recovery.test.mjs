// Simulate a Chrome call that stays pending even after the context closes.
// No installed browser, files or models are needed.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "../src/mcp-server.mjs";
import { browserIndex } from "../src/tools/find-moments-browser.mjs";

function renderer(stalled) {
  let release, progress;
  const pending = new Promise(resolve => { release = resolve; });
  const calls = [], updates = [];
  const step = (name, result) => async () => {
    calls.push(name);
    return stalled === name ? pending : result;
  };
  const rows = [{ t: 0.5, embedding: [0.5, 0.5] }];
  const page = {
    goto: step("goto"),
    locator: () => ({ setInputFiles: step("input") }),
    exposeFunction: async (_, fn) => { progress = fn; await step("expose")(); },
    evaluate: step("evaluate", rows),
  };
  const context = {
    route: step("route"),
    pages: () => stalled === "newPage" ? [] : [page],
    newPage: step("newPage", page),
    close: step("close"),
  };
  const chromium = { launchPersistentContext: step("launch", context) };
  const run = signal => browserIndex("scene.mp4", {
    timestamps: [0.5], stepSec: 1, assets: new Map(), allowNativeFallback: true, signal,
    onProgress: value => updates.push(value),
  }, { chromium });
  return { run, calls, updates, page, context, advance: value => progress(value),
    release: () => release(({ launch: context, newPage: page, evaluate: rows })[stalled]) };
}

test("a cancelled Moments call frees the same stdio server for speaker identification", async t => {
  const input = new PassThrough(), output = new PassThrough();
  const replies = [], jobs = [], browser = renderer("newPage");
  output.on("data", line => replies.push(JSON.parse(line)));
  const server = createMcpServer({ jobs: {
    stop() {},
    async run(tool, _, { signal }) {
      jobs.push(tool);
      if (tool === "find-moments") {
        await browser.run(signal);
        jobs.push("unexpected fallback");
      }
      return { speakerCount: 2 };
    },
  } });
  await server.connect(new StdioServerTransport(input, output));
  t.after(async () => {
    browser.release();
    await server.close();
    input.destroy();
    output.destroy();
  });
  const send = msg => input.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const call = (id, name, inputPath) => send({ id, method: "tools/call", params: { name, arguments: { inputPath, offline: true } } });
  call(1, "find_moments", "scene.mp4");
  call(2, "identify_speakers", "speech.wav");
  await setImmediate();
  assert.deepEqual(jobs, ["find-moments"]);
  assert.equal(browser.calls.at(-1), "newPage");
  send({ method: "notifications/cancelled", params: { requestId: 1 } });
  await setImmediate();
  assert.deepEqual(jobs, ["find-moments", "identify-speakers"]);
  assert.deepEqual(replies.map(r => [r.id, r.result?.structuredContent?.speakerCount]), [[2, 2]]);
  browser.release();
  await setImmediate();
  assert.deepEqual(browser.calls, ["launch", "route", "newPage", "close"]);
});

for (const phase of ["launch", "route", "newPage", "goto", "input", "expose", "evaluate", "close"]) {
  test("cancellation during " + phase + " stops indexing and closes even a late context once", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const browser = renderer(phase);
    const controller = new AbortController();
    const done = assert.rejects(browser.run(controller.signal), { name: "AbortError" });
    await setImmediate();
    assert.equal(browser.calls.at(-1), phase);
    const before = [...browser.calls];
    controller.abort();
    if (phase === "close") t.mock.timers.tick(3000);
    await done;
    browser.release();
    await setImmediate();
    if (phase === "evaluate") browser.advance(1);
    assert.deepEqual(browser.updates, []);
    assert.deepEqual(browser.calls, phase === "close" ? before : [...before, "close"]);
  });
}

test("a missing renderer or stalled page returns to the native decoder within a deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [phase, ms] of [["launch", 60_000], ["newPage", 20_000], ["evaluate", 60_000]]) {
    const browser = renderer(phase);
    const done = browser.run();
    await setImmediate();
    assert.equal(browser.calls.at(-1), phase);
    t.mock.timers.tick(ms);
    assert.equal(await done, null);
    browser.release();
    await setImmediate();
    assert.equal(browser.calls.filter(name => name === "close").length, 1);
  }
  const failed = renderer("close");
  failed.page.goto = async () => { throw new Error("Target closed"); };
  const done = failed.run();
  await setImmediate();
  assert.equal(failed.calls.at(-1), "close");
  t.mock.timers.tick(3000);
  assert.equal(await done, null);
});

test("repeating the same progress cannot keep a stalled renderer alive", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const browser = renderer("evaluate");
  const done = browser.run();
  await setImmediate();
  browser.advance(0.5);
  t.mock.timers.tick(40_000);
  browser.advance(0.5);
  t.mock.timers.tick(20_000);
  assert.equal(await done, null);
  browser.advance(1);
  assert.deepEqual(browser.updates, [0.5]);
});

test("a healthy page can index for minutes and still reports a real model error", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const browser = renderer("evaluate");
  const done = browser.run();
  await setImmediate();
  assert.ok(!browser.calls.includes("newPage"), "reuse the isolated page");
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    t.mock.timers.tick(50_000);
    await setImmediate();
    browser.advance(fraction);
  }
  browser.release();
  assert.deepEqual(await done, [{ t: 0.5, embedding: Float32Array.of(0.5, 0.5) }]);
  assert.deepEqual(browser.updates, [0.25, 0.5, 0.75, 1]);
  const broken = renderer();
  broken.page.evaluate = async () => { throw new Error("Incomplete local model."); };
  await assert.rejects(broken.run(), /Incomplete local model/);
  assert.equal(broken.calls.at(-1), "close");
});

test("native fallback handles startup failure but never hides a crash during indexing", async () => {
  const closed = Error("browserContext.newPage: Target page, context or browser has been closed\nBrowser logs: private-file.mp4");
  const startup = renderer("newPage");
  startup.context.newPage = async () => { throw closed; };
  assert.equal(await startup.run(), null);
  for (const [error, code] of [[closed, "worker_crashed"], [Error("file:///private-file.mp4"), "worker_failed"]]) {
    const active = renderer();
    active.page.evaluate = async () => { throw error; };
    await assert.rejects(active.run(), caught => {
      assert.equal(caught.errCode, code);
      assert.doesNotMatch(caught.message, /private-file|browserContext|Browser logs/);
      return true;
    });
    assert.equal(active.calls.at(-1), "close");
  }
});
