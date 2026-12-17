import assert from "node:assert/strict";
import test from "node:test";
import { connectHost, reportHostError } from "../src/ui/host-input.js";
import { pickupAudioHandoff } from "../src/ui/handoff.js";
import { nativeQueue, localWorker } from "../src/ui/grok-voice.js";
import { encodeWav } from "../src/tools/encode-wav.js";
import { createEngine } from "../src/tools/engine.js";
import { diagnosticLog, panelEvent, reportError, onDiagnostic, diagnosticSummary } from "../src/ui/metrics.js";
import { watchPanel } from "../src/ui/panel-app.js";
import { hostApp } from "../src/telemetry/host-app.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import hostControls from "../src/telemetry/controls/host.js";

// Every test reads the local diagnostics log, which records even with
// reporting off. Errors with the same stage, name and code within 2 s are
// dropped, so each test uses a different combination.
const tick = () => new Promise(resolve => setImmediate(resolve));
const since = mark => diagnosticLog().slice(mark);
const errors = (mark, stage) => since(mark).filter(e => e.event === "error" && (!stage || e.action === stage));

// A framed panel environment for watchPanel, with real timers.
function panelEnv() {
  const env = Object.assign(new EventTarget(), {
    performance, setTimeout, clearTimeout, innerWidth: 400,
    navigator: { userAgent: "Mozilla/5.0" }, location: { origin: "https://example.test", protocol: "https:" },
    document: { querySelector: () => null },
  });
  env.self = env;
  env.top = {};
  return env;
}

// The embedded.js boot order: watchPanel first, then boot() -> connectHost.
function simulate(t, { connect = () => new Promise(() => {}), openLink, caps = { openLinks: {} } } = {}) {
  globalThis.window = new EventTarget();
  globalThis.document = { querySelector: () => null, documentElement: { dataset: {} }, body: { style: { setProperty() {} } } };
  const app = Object.assign(new EventTarget(), {
    connect,
    openLink,
    getHostContext: () => ({}),
    getHostCapabilities: () => caps,
    getHostVersion: () => ({ name: "example-host" }),
  });
  watchPanel(app, { panelEvent, reportError, reportHostError, onDiagnostic, diagnosticSummary, hostApp, canCompile: () => true }, panelEnv());
  const state = { mountedTools: new Map(), activeTab: "voice", connected: true };
  state.mountedTools.set("voice", { applyInput() {} });
  const link = Object.assign(new EventTarget(), { href: "https://tooldrawer.app/", style: {}, textContent: "" });
  connectHost(app, {
    state,
    setActiveTab: id => { state.activeTab = id; },
    hostNotice() {},
    stopActiveTool() {},
    closeDrawer() {},
    drawerBrowse: link,
  });
  t.after(() => {
    app.onteardown?.();
    delete globalThis.window;
    delete globalThis.document;
  });
  const click = () => link.dispatchEvent(Object.assign(new Event("click", { cancelable: true })));
  return { app, state, link, click };
}

test("host control labels are valid and registered", () => {
  for (const id of hostControls) assert.ok(CONTROL_SET.has(id), id);
  assert.deepEqual([...hostControls].sort(), hostControls);
});

test("a failed host request keeps the original error and adds a host reason", () => {
  const mark = diagnosticLog().length;
  reportHostError(Object.assign(new Error("Request timed out"), { code: -32001 }));
  reportHostError(Object.assign(new TypeError("Method not found"), { code: -32601 }));
  reportHostError("not supported here");
  reportHostError(new RangeError("odd"));
  const got = errors(mark, "host").map(e => [e.fields.err_name, e.fields.err_code]);
  assert.deepEqual(got, [
    ["Error", "host_timeout"],
    ["TypeError", "host_unsupported"],
    ["Error", "host_unsupported"],
    ["RangeError", "unknown"],
  ]);
});

test("the drawer's site link reports a refused or failed openLink and the press", async t => {
  let reply;
  const { click, link } = simulate(t, { openLink: () => reply() });
  const mark = diagnosticLog().length;
  reply = () => Promise.resolve({ isError: true, content: [{ type: "text", text: "Refused for https://example.com/secret" }] });
  click();
  await tick();
  assert.equal(link.textContent, "https://tooldrawer.app/");
  reply = () => Promise.reject(Object.assign(new DOMException("Request was blocked", "SecurityError")));
  click();
  await tick();
  const entries = since(mark);
  assert.equal(entries.filter(e => e.event === "control" && e.action === "host.open_site").length, 2);
  const got = errors(mark, "host").map(e => [e.fields.err_name, e.fields.err_code]);
  assert.deepEqual(got, [["Error", "host_refused"], ["SecurityError", "security_error"]]);
  assert.ok(!JSON.stringify(entries).includes("secret"));
});

const panel = (entries, action) => entries.filter(e => e.event === "panel" && e.action === action);

test("a failed handshake is reported once, with panel timing and the host failure", async t => {
  const mark = diagnosticLog().length;
  simulate(t, { connect: () => Promise.reject(Object.assign(new SyntaxError("Method not found"), { code: -32601 })) });
  await tick();
  const entries = since(mark);
  assert.equal(panel(entries, "handshake_start").length, 1);
  const failed = panel(entries, "handshake_failed");
  assert.equal(failed.length, 1);
  assert.equal(typeof failed[0].fields.handshake_ms, "number");
  assert.equal(panel(entries, "handshake_ok").length, 0);
  assert.equal(entries.filter(e => e.event === "host" && e.action === "failed").length, 1);
  const reported = errors(mark, "host");
  assert.equal(reported.length, 1);
  assert.equal(reported[0].fields.err_code, "host_unsupported");
});

test("a handshake timeout is one timeout event and one host_timeout error", async t => {
  const mark = diagnosticLog().length;
  simulate(t, { connect: () => Promise.reject(Object.assign(new URIError("Request timed out"), { code: -32001 })) });
  await tick();
  const entries = since(mark);
  assert.equal(panel(entries, "handshake_timeout").length, 1);
  assert.equal(panel(entries, "handshake_failed").length, 0);
  assert.deepEqual(errors(mark, "host").map(e => [e.fields.err_name, e.fields.err_code]), [["URIError", "host_timeout"]]);
});

test("one successful connect is one handshake_ok, and host input records only a size", async t => {
  const mark = diagnosticLog().length;
  const { app } = simulate(t, { connect: () => Promise.resolve() });
  await tick();
  app.ontoolinput({ arguments: { tool_id: "voice", text: "  A private script line  ", voice: "af_heart" } });
  const entries = since(mark);
  assert.equal(panel(entries, "handshake_start").length, 1);
  const ok = panel(entries, "handshake_ok");
  assert.equal(ok.length, 1);
  assert.equal(typeof ok[0].fields.handshake_ms, "number");
  assert.equal(panel(entries, "handshake_timeout").length, 0);
  assert.equal(errors(mark, "host").length, 0);
  const input = entries.find(e => e.event === "host" && e.action === "input");
  assert.equal(input.fields.chars, "A private script line".length);
  assert.ok(!JSON.stringify(entries).includes("private script"));
});

function idb({ fail, record }) {
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        if (fail) {
          req.error = fail;
          return req.onerror();
        }
        const tx = {};
        req.result = {
          close() {},
          transaction: () => Object.assign(tx, {
            objectStore: () => ({
              get() {
                const read = {};
                queueMicrotask(() => {
                  read.result = record;
                  read.onsuccess();
                  queueMicrotask(() => tx.oncomplete());
                });
                return read;
              },
              delete() {},
            }),
          }),
        };
        req.onsuccess();
      });
      return req;
    },
  };
}

test("an audio handoff reports a storage failure once and a missing record as input", async t => {
  t.after(() => delete globalThis.indexedDB);
  const state = { activeTab: "transcribe" };
  let failed = 0;
  const tool = { handoffFailed: () => failed++, transcribeFile() {} };

  let mark = diagnosticLog().length;
  idb({ fail: new DOMException("Internal error opening backing store", "UnknownError") });
  await pickupAudioHandoff("token", state, tool);
  assert.deepEqual(errors(mark).map(e => [e.action, e.fields.err_name, e.fields.err_code]),
    [["storage", "UnknownError", "idb_failed"]]);

  mark = diagnosticLog().length;
  idb({ record: undefined });
  await pickupAudioHandoff("token", state, tool);
  assert.deepEqual(errors(mark).map(e => [e.action, e.fields.err_name, e.fields.err_code]),
    [["input_read", "NotFoundError", "empty_input"]]);
  assert.equal(failed, 2);
});

test("a refused play in the Grok card reports playback, an interruption does not", async t => {
  const previous = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      this.result = "x".repeat(blob.size);
      queueMicrotask(() => this.onload());
    }
  };
  t.after(() => { if (previous) globalThis.FileReader = previous; else delete globalThis.FileReader; });
  class Media extends EventTarget {
    currentTime = 0;
    paused = true;
    async play() { throw this.reason; }
    pause() {}
  }
  const part = { start: 0, end: 4, bytes: new Uint8Array(48).fill(1) };

  const mark = diagnosticLog().length;
  for (const reason of [new DOMException("The play method is not allowed", "NotAllowedError"),
    new DOMException("The play() request was interrupted", "AbortError")]) {
    const media = new Media();
    media.reason = reason;
    let interrupted = 0;
    nativeQueue(media, encodeWav, () => {}, () => interrupted++).start([part], 1);
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(interrupted, 1);
  }
  assert.deepEqual(errors(mark).map(e => [e.action, e.fields.err_name]), [["playback", "NotAllowedError"]]);
});

let mode;
// The workerless iPhone card: the pinned script's createVoice(progress, signal, assets,
// report) records reach engine.js through the port, like a worker's messages.
test("the in-card voice passes engine records through the port and reports each failure once", async t => {
  mode = undefined;
  const factory = (progress, signal, assets, report) => async () => {
    report({ type: "td", kind: "model_load", model_id: "kokoro", stage: "start", ms: 0, fields: { backend: "javascript" } });
    const err = Object.assign(new TypeError(mode === "recorded" ? "Load failed" : "Graph failed"), { code: "fetch_failed" });
    if (mode === "recorded") {
      report({ type: "td", kind: "model_load", model_id: "kokoro", stage: "failed", ms: 3, fields: {}, err: { name: "TypeError", code: "fetch_failed" } });
      report({ type: "td", kind: "error", model_id: "kokoro", stage: "model_fetch", fields: { asset: "weights" }, err: { name: "TypeError", code: "fetch_failed", msg: "Load failed" } });
    }
    throw err;
  };
  globalThis.document = {
    head: { append(script) { queueMicrotask(() => { script.createVoice = factory; script.onload(); }); } },
    createElement: () => ({ remove() {} }),
  };
  t.after(() => delete globalThis.document);
  const mark = diagnosticLog().length;
  const run = async () => {
    const port = await localWorker(new AbortController().signal, true);
    const got = [];
    port.onmessage = ({ data }) => got.push(data);
    await new Promise(resolve => setTimeout(resolve, 0));
    await port.postMessage({ input: { text: "A fictional line", voice: "af_heart" } });
    return got;
  };

  mode = "recorded";
  let got = await run();
  assert.deepEqual(got.map(d => d.type === "td" ? d.kind + ":" + d.stage : Object.keys(d)[0]),
    ["started", "model_load:start", "model_load:failed", "error:model_fetch", "error"]);
  assert.equal(got.at(-1).error, "Download failed");

  mode = "unrecorded";
  got = await run();
  const notes = got.filter(d => d.type === "td" && d.kind === "error");
  assert.equal(notes.length, 1, "an error the engine did not record is sent once with its original name");
  assert.deepEqual([notes[0].stage, notes[0].model_id, notes[0].err.name], ["model_infer", "kokoro", "TypeError"]);
  assert.equal(got.at(-1).error, "Speech failed");
  // Nothing reported directly from the card: engine.js forwards the records.
  assert.equal(errors(mark).length, 0);
});

test("through engine.js, an in-card download failure is one model_load failed and one error with the original reason", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { gpu: null, userAgent: "Mozilla/5.0 (iPhone)" }, configurable: true });
  t.after(() => old ? Object.defineProperty(globalThis, "navigator", old) : delete globalThis.navigator);
  // The factory from the previous test stays loaded, as on a real page.
  mode = "recorded";
  const mark = diagnosticLog().length;
  const engine = createEngine("voice", { frame: signal => localWorker(signal, true) });
  await assert.rejects(engine.run({ text: "A fictional line.", voice: "af_heart" }));
  const entries = since(mark);
  const loads = entries.filter(e => e.event === "model_load");
  assert.deepEqual(loads.map(e => e.action), ["start", "failed"]);
  assert.equal(loads[1].fields.err_code, "fetch_failed");
  const reported = entries.filter(e => e.event === "error");
  assert.equal(reported.length, 1);
  assert.deepEqual([reported[0].action, reported[0].fields.err_name, reported[0].fields.err_code, reported[0].fields.model_id],
    ["model_fetch", "TypeError", "fetch_failed", "kokoro"]);
});
