// Offline accounting and readiness checks. No browser, network or model timings.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { measureJob, options, outputReady, startup, visit } from "../scripts/bench/web-latency.mjs";
import { monitorRenderer, rendererMiB } from "../scripts/bench/renderer-memory.mjs";

test("resource measurements separate site requests from remote downloads", () => {
  assert.equal(options([]).resources, false);
  assert.equal(options(["--resources", "--repeats", "0"]).repeats, 0);
  for (const base of ["https://localhost", "http://example.com", "http://localhost.example.com"]) {
    assert.throws(() => options(["--resources", "--base", base]), /loopback/);
  }
  for (const args of [["--visits", "0"], ["--repeats", "2.5"], ["--think", "-1"]]) {
    assert.throws(() => options(args), /Invalid/);
  }
});

test("missing paint observations stay unknown even when startup is measurable", () => {
  const visits = [{ ready: 8 }, { ready: 10.1, fcp: 6.8 }, { ready: 15, lcp: null }];
  assert.deepEqual(startup(visits), { ready: 10, fcp: 7, lcp: null });
});

test("RSS sums owned renderers only and rejects incomplete process lists", async () => {
  const cdp = { send: async () => ({ processInfo: [
    { type: "renderer", id: 1 }, { type: "GPU", id: 2 }, { type: "renderer", id: 3 },
  ] }) };
  if (process.platform !== "win32") {
    const calls = [];
    assert.equal(await rendererMiB(cdp, (cmd, args) => {
      calls.push([cmd, args]);
      return { stdout: "1024\n  2048\n" };
    }), 3);
    assert.deepEqual(calls, [["ps", ["-o", "rss=", "-p", "1,3"]]]);
  }
  for (const stdout of ["", "1024", "0 2048", "1024 NaN"]) assert.equal(await rendererMiB(cdp, () => ({ stdout })), null);
  assert.equal(await rendererMiB(null), null);
});

test("a peak survives a lower end sample and stop waits for an in-flight poll only once", async () => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  let calls = 0;
  const stop = await monitorRenderer(() => {
    calls++;
    if (calls === 1) return 12;
    if (calls === 2) { started.resolve(); return pending.promise; }
    return 14;
  }, 1);
  await started.promise;
  const done = stop();
  pending.resolve(20);
  assert.deepEqual(await done, { baseMiB: 12, endMiB: 14, peakMiB: 20, deltaMiB: 8, samples: 3, missed: 0 });
  assert.equal(await stop(), await done);
  assert.equal(calls, 3);
});

test("missing memory cannot turn into a zero increase", async () => {
  for (const values of [[null, 10], [10, null], [null, null]]) {
    const stop = await monitorRenderer(() => values.shift());
    const row = await stop();
    assert.equal(row.deltaMiB, null);
    assert.equal(row.peakMiB, row.endMiB);
    assert.ok(row.missed);
  }
});

const request = (bytes, url = "https://models.tooldrawer.app/private") => ({
  url: () => url, sizes: () => ({ responseBodySize: bytes }),
});

test("failed fallback, unknown sizes and absent cold requests stay incomplete", async () => {
  const context = new EventEmitter();
  const job = work => measureJob(context, () => null, "cold", work);
  const { download } = await job(() => {
    for (const bytes of [-1, null, 13]) {
      const req = request(bytes);
      context.emit("request", req);
      context.emit(bytes < 0 ? "requestfailed" : "requestfinished", req);
    }
  });
  assert.equal(download.bodyBytes, null);
  assert.equal(download.spanMs, null);
  assert.deepEqual(download.gaps, { unavailable: 1, failed: 1, pending: 0, measuredBytes: 13 });
  assert.equal((await job(() => {})).download.bodyBytes, null);
  await assert.rejects(job(() => { throw Error("cancelled"); }), /cancelled/);
  assert.deepEqual(context.eventNames(), []);
});

const button = textContent => ({ textContent, getClientRects: () => [1] });
const evaluate = (fn, arg, globals) => runInNewContext(`(${fn})(arg)`, { arg, ...globals });

test("only usable results count, with separate playback and save times", () => {
  const nodes = { "#tx-copyBtn": button("Copy"), "#tx-output": { textContent: "Hi" },
    "#v-wavBtn": button("Save"), "#v-cancel": { hidden: true } };
  const lat = { clicked: 10, sounds: [] };
  const check = id => evaluate(outputReady, id, { window: { __lat: lat }, performance: { now: () => 40 },
    document: { querySelector: selector => nodes[selector] } });
  assert.equal(check("transcribe").ms, 30);
  nodes["#tx-copyBtn"].disabled = true;
  assert.equal(check("transcribe"), false);
  assert.equal(check("voice"), false);
  lat.sounds.push(12);
  nodes["#v-cancel"].hidden = false;
  assert.equal(check("voice"), false);
  nodes["#v-cancel"].hidden = true;
  assert.equal(check("voice").ms, 2);
  assert.equal(check("voice").exportMs, 30);
  for (const [id, label] of [["cutout", "Save transparent PNG"], ["clean-audio", "Save clean WAV"], ["upscale", "Save PNG"]]) {
    const save = button(label);
    nodes[`main[data-panel="${id}"]`] = { querySelectorAll: () => [button("Upscale again"), save] };
    assert.equal(check(id).ms, 30);
    save.getClientRects = () => [];
    assert.equal(check(id), false);
  }
});

test("a visit counts worker downloads from navigation through the job and hashes enhanced pixels", async () => {
  const context = new EventEmitter(), cdp = new EventEmitter();
  const window = { __lat: { clicked: 30, long: [], shift: 0 } };
  const performance = { now: () => 50, getEntriesByName: () => [], getEntriesByType: () => [{ responseStart: 5 }] };
  const document = { querySelector: selector => {
    if (selector.endsWith("canvas")) {
      const bytes = selector.endsWith(".compare-side:nth-child(2) canvas") ? "enhanced" : "original";
      return { width: 2, toBlob: resolve => resolve(new Blob([bytes])) };
    }
    return { querySelectorAll: () => [button("Save PNG")] };
  } };
  const globals = { window, document, performance };
  const send = req => {
    context.emit("request", req);
    context.emit("requestfinished", req);
  };
  let closed = 0, jobs = 0;
  const locator = { waitFor() {}, getByRole: () => locator, locator: () => locator, isVisible: () => false,
    click() { if (!jobs++) send(request(7)); } };
  const page = {
    addInitScript() {}, on() {}, waitForTimeout() {}, close() { closed++; },
    goto(url) {
      assert.equal(url, "http://127.0.0.1:8961/upscale?td_probe=audit");
      send(request(90, url));
      send(request(3));
    },
    locator: () => locator,
    evaluate: (fn, arg) => evaluate(fn, arg, globals),
    waitForFunction: (fn, arg) => ({ jsonValue: () => evaluate(fn, arg, globals) }),
  };
  cdp.send = () => {};
  context.newCDPSession = () => cdp;
  context.newPage = () => page;
  const run = seed => visit(context, "upscale", options(["--resources"]), seed ? 2 : 1, seed, () => 10);
  const cold = await run(0), later = await run(1);
  const [first] = cold.jobs, [back, warm] = later.jobs;
  assert.deepEqual([first.phase, back.phase, warm.phase], ["cold", "return", "warm"]);
  assert.equal(first.navigation_to_result_ms, 50);
  assert.equal(first.ms, 20);
  assert.equal(first.export_ms, 20);
  assert.equal(first.download.bodyBytes, 10);
  assert.equal(first.download.requests, 2);
  assert.ok(Number.isFinite(first.download.spanMs));
  assert.equal(first.download.byHost.mirror.responseBodyBytes, 10);
  assert.equal(first.hash, createHash("sha256").update([...Buffer.from("enhanced")].join()).digest("hex").slice(0, 12));
  assert.doesNotMatch(JSON.stringify(cold), /private|https?:|enhanced/);
  assert.equal(back.download.bodyBytes, 3);
  assert.equal(warm.download.bodyBytes, 0);
  assert.equal(warm.download.spanMs, null);
  assert.equal(warm.navigation_to_result_ms, undefined);
  assert.equal(closed, 2);
  assert.deepEqual(context.eventNames(), []);
});
