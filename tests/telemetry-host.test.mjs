import assert from "node:assert/strict";
import test from "node:test";
import { connectHost, reportHostError } from "../src/ui/host-input.js";
import { pickupAudioHandoff } from "../src/ui/handoff.js";
import { nativeQueue } from "../src/ui/grok-voice.js";
import { encodeWav } from "../src/tools/encode-wav.js";
import { diagnosticLog } from "../src/ui/metrics.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import hostControls from "../src/telemetry/controls/host.js";

// Every test reads the local diagnostics log, which records even with
// reporting off. Errors with the same stage, name and code within 2 s are
// dropped, so each test uses a different combination.
const tick = () => new Promise(resolve => setImmediate(resolve));
const since = mark => diagnosticLog().slice(mark);
const errors = (mark, stage) => since(mark).filter(e => e.event === "error" && (!stage || e.action === stage));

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

test("a failed handshake reports the host error and panel timing", async t => {
  const mark = diagnosticLog().length;
  simulate(t, { connect: () => Promise.reject(Object.assign(new Error("Method not found"), { code: -32601 })) });
  await tick();
  const entries = since(mark);
  assert.ok(entries.some(e => e.event === "panel" && e.action === "handshake_start"));
  const failed = entries.find(e => e.event === "panel" && e.action === "handshake_failed");
  assert.equal(typeof failed.fields.handshake_ms, "number");
  assert.ok(entries.some(e => e.event === "host" && e.action === "failed"));
  // The same reason within 2 s is dropped, so check the first one or the log.
  assert.ok(diagnosticLog().some(e => e.event === "error" && e.action === "host" && e.fields.err_code === "host_unsupported"));
});

test("a successful handshake records its time, and host input records only a size", async t => {
  const mark = diagnosticLog().length;
  const { app } = simulate(t, { connect: () => Promise.resolve() });
  await tick();
  app.ontoolinput({ arguments: { tool_id: "voice", text: "  A private script line  ", voice: "af_heart" } });
  const entries = since(mark);
  const ok = entries.find(e => e.event === "panel" && e.action === "handshake_ok");
  assert.equal(typeof ok.fields.handshake_ms, "number");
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
