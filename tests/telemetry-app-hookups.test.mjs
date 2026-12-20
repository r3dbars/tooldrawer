import test from "node:test";
import assert from "node:assert/strict";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { diagnosticLog } from "../src/ui/metrics.js";
import { read } from "./helpers.mjs";

const [header, sfx, controls] = ["src/ui/components/header.js", "src/ui/sfx.js", "src/tools/controls.js"].map(read);
// The shell is split across app.js, boot.js and drawer.js; check them as one source.
const app = ["src/ui/app.js", "src/ui/boot.js", "src/ui/drawer.js"].map(read).join("\n");
const since = (n, event) => diagnosticLog().slice(n).filter(e => e.event === event);

// A tiny page: enough for save(), browserLink() and setupSound() to run in Node.
function fakeElement(tag) {
  const listeners = {};
  return {
    tag, dataset: {}, attributes: {}, href: "", textContent: "", style: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    fire(type, event) { for (const fn of listeners[type] || []) fn(event); },
    append() {}, remove() {}, replaceWith() {},
    click() { this.clicked = true; },
  };
}
const sound = fakeElement("button");
globalThis.document = {
  body: { append() {} },
  documentElement: { dataset: {} },
  createElement: fakeElement,
  getElementById: id => id === "sound" ? sound : null,
  querySelector: () => null,
};
globalThis.localStorage = { getItem: () => null, setItem() {} };

test("the tool switcher and the sound toggle are each counted once", () => {
  // The header tag is the switcher's only source; app.js must not add its own.
  assert.match(header, /id="toolSwitch" data-td-control="extras\.tool_switch"/);
  assert.doesNotMatch(app, /control\("app\.switcher"/);
  // The sound toggle is counted by setupSound with its new state, never by a tag.
  assert.doesNotMatch(header, /data-td-control="extras\.sound"/);
  assert.match(sfx, /control\("extras\.sound", \{ on: enabled \}\)/);
  // [data-open-add] buttons carry no tag; the dialog (extras.add_open) or the fallback (app.add_open) counts them.
  assert.doesNotMatch(app, /data-open-add[^\n]*tdControl/);
});

test("handoffs and host context are counted and their failures reported", () => {
  for (const id of ["host.handoff_tool", "host.handoff_voice", "host.send_context", "host.open_link"])
    assert.ok(CONTROL_SET.has(id), id);
  assert.match(app, /control\("host\.handoff_tool", \{ tool: id \}\)/);
  assert.match(app, /control\("host\.handoff_voice"\)/);
  assert.match(app, /if \(result\.isError\) hostFailed\(null/);
  assert.match(app, /catch \(err\) \{\n\s+hostFailed\(err/);
  // Sending context is automatic in app.js; the press is counted by the button that asks for it.
  assert.doesNotMatch(app, /control\("host\.send_context"/);
  // The voice link opener is counted and reported by device-speech.js, so app.js adds nothing.
  assert.doesNotMatch(app, /control\("host\.open_link"/);
  // handoff.js reports its own storage failures; app.js reports only a chunk that failed to load.
  assert.doesNotMatch(app, /takeAudio\([^)]*\)\)\.catch\(lazyFailed/);
  assert.equal([...app.matchAll(/\.catch\(chunkFailed\)/g)].length, 2);
});

test("setupSound records one sound control carrying the new state", async () => {
  const { setupSound } = await import("../src/ui/sfx.js");
  setupSound();
  const n = diagnosticLog().length;
  sound.fire("click", { isTrusted: true });
  sound.fire("click", { isTrusted: true });
  sound.fire("click", { isTrusted: false });
  const events = since(n, "control").filter(e => e.action === "extras.sound");
  assert.deepEqual(events.map(e => e.fields.on), [true, false]);
});

test("a failed browser download is reported as an export error and still throws", async () => {
  const { save } = await import("../src/tools/controls.js");
  const original = URL.createObjectURL;
  URL.createObjectURL = () => { throw new DOMException("Blocked", "SecurityError"); };
  try {
    const n = diagnosticLog().length;
    assert.throws(() => save(new Blob(["synthetic notes"], { type: "text/plain" }), "notes.txt"));
    const [error] = since(n, "error");
    assert.equal(error.action, "export");
    assert.equal(error.fields.err_name, "SecurityError");
    assert.equal(error.fields.err_code, "security_error");
    assert.doesNotMatch(JSON.stringify(error), /notes\.txt|synthetic/);
  } finally {
    URL.createObjectURL = original;
  }
});

test("a sandboxed frame that refuses the download is classified as download_blocked", async () => {
  const { save } = await import("../src/tools/controls.js");
  const original = URL.createObjectURL;
  globalThis.self = globalThis;
  globalThis.top = {};
  URL.createObjectURL = () => { throw new DOMException("Blocked", "SecurityError"); };
  try {
    const n = diagnosticLog().length;
    assert.throws(() => save(new Blob(["synthetic"], { type: "audio/wav" }), "clip.wav"));
    const [error] = since(n, "error");
    assert.equal(error.fields.err_code, "download_blocked");
  } finally {
    URL.createObjectURL = original;
    delete globalThis.top;
  }
});

test("Send to chat and a host-routed tool link are each counted once", async () => {
  assert.match(controls, /control\("host\.send_context", \{ tool: ctx\.tool\?\.id \}\)/);
  const { browserLink } = await import("../src/tools/controls.js");
  const opened = [];
  const host = {
    getHostCapabilities: () => ({ openLinks: {} }),
    openLink: async ({ url }) => { opened.push(url); return { isError: true }; },
  };
  const n = diagnosticLog().length;
  const link = browserLink(host, "voice");
  await link.onclick({ preventDefault() {} });
  // A caller that reuses the link for another address counts its own press.
  const other = browserLink(host, "youtube");
  other.href = "https://video.example/watch";
  await other.onclick({ preventDefault() {} });
  const presses = since(n, "control").filter(e => e.action === "host.open_link");
  assert.deepEqual(presses.map(e => e.fields.tool), ["voice"]);
  // Both refusals are reported; repeats within two seconds collapse into one event.
  const errors = since(n, "error").filter(e => e.action === "host");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.err_code, "host_refused");
  assert.equal(opened.length, 2);
});

test("an opaque card's refused storage estimate is a recorded condition, not an error", async () => {
  assert.match(app, /if \(globalThis\.origin === "null"\) metric\("lifecycle", "storage_blocked", errorFields\(err\)\);\n\s+else reportError\("storage", err, \{ err_site: "storage_estimate" \}\);/);
  // The collector accepts both expected conditions as basic, non-error events.
  const { validEvent } = await import("../src/worker/observability.js");
  const { randomUUID: id } = await import("node:crypto");
  const base = { tool: "voice", surface: "panel", edition: "full", basic: true, visit: id(), id: id() };
  assert.ok(validEvent({ ...base, event: "lifecycle", action: "storage_blocked", err_name: "TypeError", err_code: "unknown" }));
  assert.ok(validEvent({ ...base, event: "model_load", action: "fallback", model_id: "kokoro", backend: "wasm", attempt: 1,
    fallback: true, execution: "main", err_name: "ErrorEvent", err_code: "worker_failed" }));
  assert.equal(validEvent({ ...base, event: "lifecycle", action: "storage_refused" }), false);
});
