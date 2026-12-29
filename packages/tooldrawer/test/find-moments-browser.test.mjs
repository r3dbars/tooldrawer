import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measure } from "../src/core/diagnostics.mjs";
import { serializeError } from "../src/core/errors.mjs";
import { browserIndex } from "../src/tools/find-moments-browser.mjs";

const never = () => new Promise(() => {});
const input = "private-example.mp4";
const options = { timestamps: [1], stepSec: 1, assets: new Map(), onProgress() {} };

function browser() {
  const page = Object.assign(new EventEmitter(), {
    goto: async () => {},
    locator: () => ({ setInputFiles: async () => {} }),
    exposeFunction: async () => {},
    evaluate: async () => [{ t: 1, embedding: [0.25, 0.5] }],
  });
  const context = Object.assign(new EventEmitter(), {
    route: async (_, handler) => { context.handler = handler; },
    newPage: async () => page,
    closed: 0,
    close: async () => { context.closed++; context.emit("close"); },
  });
  const chromium = {
    async launchPersistentContext(profile, config) {
      context.profile = profile;
      context.config = config;
      return context;
    },
  };
  return { page, context, parts: { chromium, startMs: 1000, closeMs: 20 } };
}

test("a crashed Chrome startup settles with one bounded Find Video Moments report even if closing stalls", { timeout: 3000 }, async t => {
  const { context, parts } = browser();
  context.newPage = () => {
    queueMicrotask(() => context.emit("close"));
    return never();
  };
  context.close = never;
  const dir = await mkdtemp(join(tmpdir(), "td-moments-report-"));
  const run = randomUUID().slice(0, 8) + "qa";
  const env = { TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: run, DO_NOT_TRACK: "" };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reports = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    reports.push({ url, init });
    return new Response(null, { status: 204 });
  });
  await assert.rejects(measure("find-moments", "0.12.0", null, false,
    () => browserIndex(input, options, parts)), error => {
    assert.equal(error.errCode, "worker_crashed");
    assert.doesNotMatch(JSON.stringify(serializeError(error)), /private-example|playwright|Target closed/i);
    return true;
  });
  assert.equal(reports.length, 1);
  const [{ url, init }] = reports;
  assert.equal(url, "https://tooldrawer.app/api/local-events");
  assert.equal(new Headers(init.headers).get("x-tooldrawer-qa-run"), run);
  assert.equal(new Headers(init.headers).get("x-tooldrawer-probe"), "audit");
  const row = JSON.parse(init.body);
  assert.deepEqual([row.tool, row.ok, row.err_code], ["find-moments", false, "worker_crashed"]);
  assert.doesNotMatch(init.body, /private-example|playwright|https?:|\.mp4/i);
});

test("a missing browser allows native decoding but a crashed launch is a redacted failure", async () => {
  const { parts } = browser();
  parts.chromium.launchPersistentContext = async () => { throw Error("Chrome is not installed"); };
  assert.equal(await browserIndex(input, options, parts), null);
  parts.chromium.launchPersistentContext = async () => {
    throw Object.assign(Error("Stopped while reading private-example.mp4"), { name: "TargetClosedError" });
  };
  await assert.rejects(browserIndex(input, options, parts), error => {
    assert.equal(error.errCode, "worker_crashed");
    assert.doesNotMatch(JSON.stringify(serializeError(error)), /private-example/);
    return true;
  });
});

test("Chrome can exit before the context close listener is attached", async () => {
  const { context, parts } = browser();
  context.isClosed = () => true;
  context.newPage = async () => { throw Error("Target closed"); };
  await assert.rejects(browserIndex(input, options, parts), { errCode: "worker_crashed" });
});

test("a Playwright target-closed error can arrive before either disconnect signal", async () => {
  const { context, parts } = browser();
  context.isClosed = () => false;
  context.browser = () => ({ isConnected: () => true });
  context.newPage = async () => {
    throw Error("browserContext.newPage: Target page, context or browser has been closed\nBrowser logs: private-example.mp4");
  };
  await assert.rejects(browserIndex(input, options, parts), error => {
    assert.equal(error.errCode, "worker_crashed");
    assert.doesNotMatch(JSON.stringify(serializeError(error)), /private-example|Browser logs|browserContext/);
    return true;
  });
  context.newPage = async () => { throw Error("Could not create a page for private-example.mp4"); };
  await assert.rejects(browserIndex(input, options, parts), { errCode: "worker_failed" });
});

test("a crashed index page or a closed tab interrupts a pending model call", { timeout: 3000 }, async () => {
  for (const event of ["crash", "close"]) {
    const { page, context, parts } = browser();
    page.evaluate = () => {
      queueMicrotask(() => page.emit(event));
      return never();
    };
    await assert.rejects(browserIndex(input, options, parts), { errCode: "worker_crashed" });
    assert.equal(context.closed, 1);
  }
});

test("an unresponsive startup times out, and a caller cancellation closes a late browser", { timeout: 3000 }, async () => {
  const { context, parts } = browser();
  context.route = never;
  await assert.rejects(browserIndex(input, options, { ...parts, startMs: 20 }), { errCode: "timeout" });
  assert.equal(context.closed, 1);
  const cancel = new AbortController();
  let finish;
  parts.chromium.launchPersistentContext = () => new Promise(resolve => {
    finish = resolve;
    cancel.abort();
  });
  await assert.rejects(browserIndex(input, { ...options, signal: cancel.signal }, parts), { name: "AbortError" });
  finish(context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.closed, 2);
});

test("a healthy index keeps the temporary profile, Chrome sandbox and loopback filter", async () => {
  const { context, parts } = browser();
  const frames = await browserIndex(input, options, parts);
  assert.deepEqual(frames, [{ t: 1, embedding: Float32Array.of(0.25, 0.5) }]);
  assert.equal(context.closed, 1);
  assert.equal(context.profile, "");
  assert.equal(context.config.chromiumSandbox, true);
  assert.equal(context.config.serviceWorkers, "block");
  assert.ok(context.config.args.some(arg => arg.includes("MAP * ~NOTFOUND")));
  assert.equal(await context.handler({
    request: () => ({ url: () => "https://example.com/ort.wasm.min.mjs" }),
    abort: () => "blocked",
  }), "blocked");
});
