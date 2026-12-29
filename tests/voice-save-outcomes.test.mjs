// Voice WAV saves through the MCP host dialog, with opted-in export metrics.
// Everything outside host-download.js, controls.js and metrics.js is a Node
// stand-in: the DOM, FileReader, the host app and the events endpoint.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";
import { startMetrics, opened } from "../src/ui/metrics.js";
import { validEvent } from "../src/worker/event-schema.js";

class FakeNode extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.parts = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.style = {};
    this.dataset = {};
    this.open = false;
    this.returnValue = "";
  }
  get textContent() {
    return this.parts.map(part => typeof part === "string" ? part : part.textContent).join("");
  }
  set textContent(value) {
    this.replaceChildren(String(value));
  }
  adopt(node) {
    if (typeof node !== "string") {
      node.remove();
      node.parentNode = this;
    }
    return node;
  }
  append(...nodes) { this.parts.push(...nodes.map(node => this.adopt(node))); }
  prepend(...nodes) { this.parts.unshift(...nodes.map(node => this.adopt(node))); }
  replaceChildren(...nodes) {
    for (const part of this.parts) if (typeof part !== "string") part.parentNode = null;
    this.parts = [];
    this.append(...nodes);
  }
  insertBefore(node, ref) {
    this.adopt(node);
    const index = this.parts.indexOf(ref);
    this.parts.splice(index < 0 ? this.parts.length : index, 0, node);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.parts = this.parentNode.parts.filter(part => part !== this);
    this.parentNode = null;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  focus() { document.activeElement = this; }
  showModal() {
    assert.equal(this.open, false, "showModal on an open dialog");
    this.open = true;
  }
  // Like a browser: closing a closed dialog is a no-op, close() without a
  // value keeps returnValue, and the close event arrives in a later task.
  close(value) {
    if (!this.open) return;
    this.open = false;
    if (value !== undefined) this.returnValue = value;
    setImmediate(() => this.dispatchEvent(new Event("close")));
  }
}

function* walk(node) {
  for (const part of node.parts) {
    if (typeof part === "string") continue;
    yield part;
    yield* walk(part);
  }
}

const events = [], restore = [];
const flush = () => window.dispatchEvent(new Event("pagehide"));

before(() => {
  const storage = () => {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
  };
  for (const [key, value] of Object.entries({
    self: globalThis, window: new EventTarget(), innerWidth: 380,
    sessionStorage: storage(), localStorage: storage(),
    fetch: async (_, init) => { events.push(...JSON.parse(init.body)); },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restore.push(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  localStorage.setItem("td-metrics-v1", "on");
  startMetrics("app");
  opened("voice", "route");
  flush();
  events.length = 0;
});
after(() => restore.forEach(undo => undo()));

function setup(t, respond, canDownload = true) {
  const body = new FakeNode("body");
  const panel = { dataset: { panel: "voice" } };
  globalThis.document = {
    body,
    activeElement: null,
    createElement: tag => new FakeNode(tag),
    getElementById: () => null,
    // Voice confirms on its own button, so the shared notice stays hidden.
    querySelector: selector => selector === "main:not([hidden])" ? panel : null,
  };
  const reads = [];
  globalThis.FileReader = class {
    async readAsDataURL(part) {
      reads.push(part.size);
      this.result = "data:audio/wav;base64," + Buffer.from(await part.arrayBuffer()).toString("base64");
      this.onload();
    }
    abort() {}
  };
  const calls = [];
  installHostDownloads({
    getHostCapabilities: () => ({ downloadFile: canDownload ? {} : undefined, openLinks: {} }),
    openLink: async () => ({}),
    downloadFile(params, options) {
      const call = { params, options };
      call.promise = new Promise((resolve, reject) => Object.assign(call, { resolve, reject }));
      calls.push(call);
      respond?.(call);
      return call.promise;
    },
  });
  t.after(() => {
    flush();
    setHostSave(undefined);
    delete globalThis.document;
    delete globalThis.FileReader;
  });
  const events_start = events.length;
  const dialogs = () => [...walk(body)].filter(node => node.tagName === "DIALOG");
  const dialog = () => {
    const open = dialogs();
    assert.equal(open.length, 1, "expected exactly one save dialog");
    return open[0];
  };
  return {
    reads, calls, dialogs,
    controls: () => [...walk(dialog())].filter(node => ["BUTTON", "A"].includes(node.tagName)).map(node => node.textContent),
    message: () => [...walk(dialog())].find(node => node.id === "save-explanation").textContent,
    link: () => [...walk(dialog())].find(node => node.tagName === "A"),
    click(label) {
      const node = [...walk(dialog())].find(node => node.tagName === "BUTTON" && node.textContent === label);
      assert.ok(node, `Missing button: ${label}`);
      return node.onclick();
    },
    // Export events this test reported, each checked against the collector.
    exports(drain = true) {
      if (drain) flush();
      const mine = events.slice(events_start).filter(event => event.event === "export");
      for (const event of mine) {
        assert.ok(validEvent(event), `collector would drop ${JSON.stringify(event)}`);
        assert.equal(event.tool, "voice");
      }
      return mine;
    },
  };
}

const submitted = ["requested", "dialog_opened", "approved", "host_requested"];
const bytes = Buffer.alloc(1_500_000, Buffer.from("RIFF\0\0\0\0WAVEfmt "));
const wav = () => new Blob([bytes], { type: "audio/wav" });
const NAME = "tooldrawer-synthetic.wav";
const WAITING = "Waiting for the chat app. The file may still save if you stop waiting.";
const BROWSER = "Open the tool in a browser and run it there to save a copy.";

async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail("Timed out waiting for " + label);
}

function assertRequested(event) {
  assert.equal(event.action, "requested");
  assert.equal(event.format, "audio");
  assert.equal(event.bytes_mb, 2);
}

function assertFinished(event, action, encoded) {
  assert.equal(event.action, action);
  assert.ok(Number.isInteger(event.ms) && event.ms >= 0);
  if (encoded) assert.ok(Number.isInteger(event.encode_ms) && event.encode_ms >= 0);
  else assert.equal(event.encode_ms, undefined);
}

function assertSaveSequence(events, outcome) {
  assert.deepEqual(events.map(e => e.action), [...submitted, outcome]);
  const [requested, prompt, approved, sent, result] = events;
  assertRequested(requested);
  assertFinished(prompt, "dialog_opened", false);
  assertFinished(approved, "approved", false);
  assertFinished(sent, "host_requested", true);
  assertFinished(result, outcome, true);
}

test("declining consent reports declined without reading or sending the WAV", async t => {
  const host = setup(t);
  const saved = save(wav(), NAME);
  assert.deepEqual(host.controls(), ["Close", "Save via chat app"]);
  assert.equal(document.activeElement.textContent, "Close", "Close must hold focus, not Save");
  assert.match(host.message(), new RegExp(`receive the contents of ${NAME.replaceAll(".", "\\.")} for download`));
  assert.deepEqual(host.exports().map(e => e.action), ["requested","dialog_opened"], "only the prompt is reported before consent");
  host.click("Close");
  assert.equal(await saved, false);
  const [requested, prompt, declined, ...rest] = host.exports();
  assertRequested(requested);
  assertFinished(prompt, "dialog_opened", false);
  assertFinished(declined, "declined", false);
  assert.deepEqual(rest, []);
  assert.deepEqual(host.reads, []);
  assert.deepEqual(host.calls, []);
  assert.deepEqual(host.dialogs(), []);
});

test("host refusal reports failed, sends one exact copy and offers only a browser rerun", async t => {
  const host = setup(t, call => call.resolve({ isError: true }));
  const saved = save(wav(), NAME);
  await host.click("Save via chat app");
  assert.equal(host.calls.length, 1);
  const [{ params, options }] = host.calls;
  assert.deepEqual(Object.keys(params), ["contents"]);
  const { resource } = params.contents[0];
  assert.equal(resource.uri, "file:///" + NAME);
  assert.equal(resource.mimeType, "audio/wav");
  assert.ok(Buffer.from(resource.blob, "base64").equals(bytes), "host received different audio bytes");
  assert.equal(options.timeout, 60000);
  assert.equal(host.message(), "Download did not finish. You can try again. " + BROWSER);
  assert.deepEqual(host.controls(), ["Open tool", "Close"], "no in-dialog retry without new consent");
  assert.equal(host.link().href, "https://tooldrawer.app/voice");
  assert.deepEqual(host.exports(false).map(e => e.action), [...submitted, "failed"]);
  host.click("Close");
  assert.equal(await saved, false);
  assert.equal(options.signal.aborted, true, "finished saves abort their signal");
  assertSaveSequence(host.exports(), "failed");
  assert.equal(host.calls.length, 1);
  assert.deepEqual(host.dialogs(), []);
});

test("an unsupported host reports once while the browser fallback is still open", async t => {
  const host = setup(t, undefined, false);
  const saved = save(wav(), NAME);
  assert.deepEqual(host.exports(false).map(e => e.action), ["requested", "unsupported"]);
  assert.deepEqual(host.controls(), ["Open tool", "Close"]);
  assert.equal(host.calls.length, 0);
  host.click("Close");
  assert.equal(await saved, false);
  assert.equal(host.exports().length, 2);
});

for (const available of [true, false]) test(`a large WAV offers only available save options when the local link ${available ? "works" : "fails"}`, async t => {
  const host = setup(t);
  const file = wav();
  // Exercise the size gate without allocating a real 201 MiB recording.
  Object.defineProperty(file, "size", { value: 201 * 1024 * 1024 });
  if (!available) t.mock.method(URL, "createObjectURL", () => { throw new Error("No local link"); });
  const saved = save(file, NAME);
  assert.match(host.message(), /WAV is too large/);
  assert.equal(host.message().includes("Download directly"), available);
  assert.deepEqual(host.controls(), available ? ["Close", "Download directly", "Open tool"] : ["Open tool", "Close"]);
  assert.equal(host.link().className, "studio-btn primary");
  assert.equal(document.activeElement.textContent, "Close");
  assert.deepEqual(host.reads, []);
  assert.deepEqual(host.calls, []);
  host.click("Close");
  assert.equal(await saved, false);
  assert.deepEqual(host.exports().map(e => e.action), ["requested", "unsupported"]);
});

test("a host rejection without an error object still reports one failure before close", async t => {
  const host = setup(t, call => call.reject(null));
  const saved = save(wav(), NAME);
  await host.click("Save via chat app");
  assert.deepEqual(host.exports(false).map(e => e.action), [...submitted, "failed"]);
  host.click("Close");
  assert.equal(await saved, false);
  assert.equal(host.exports().length, submitted.length + 1);
});

test("an unanswered host times out at 60 s and warns to check Downloads before retrying", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Like the SDK: reject with RequestTimeout once options.timeout elapses.
  const host = setup(t, ({ options, reject }) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("MCP error -32001: Request timed out"), { code: -32001 })), options.timeout);
    options.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });
  const saved = save(wav(), NAME);
  const download = host.click("Save via chat app");
  await until(() => host.calls.length === 1, "the host call");
  assert.equal(host.message(), WAITING);
  assert.deepEqual(host.controls(), ["Stop waiting"]);
  t.mock.timers.tick(59999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.message(), WAITING, "timed out early");
  assert.deepEqual(host.exports(false).map(e => e.action), submitted);
  t.mock.timers.tick(1);
  await download;
  assert.equal(host.message(), "The chat app did not confirm the save. Check Downloads before retrying. " + BROWSER);
  assert.deepEqual(host.controls(), ["Open tool", "Close"]);
  // A user can abandon the panel without ever closing this dialog. No pagehide
  // or timer advance should be necessary to send the outcome.
  const sent = host.exports(false);
  assert.deepEqual(sent.map(e => e.action), [...submitted, "timeout"]);
  assert.equal(host.dialogs()[0].open, true);
  assert.equal(await save(wav(), NAME), false, "still waiting for dismissal");
  t.mock.timers.tick(10000);
  host.click("Close");
  assert.equal(await saved, false);
  assert.deepEqual(host.exports(), sent, "closing must not change or repeat the timeout");
  assertSaveSequence(host.exports(), "timeout");
  assert.equal(host.calls.length, 1);
  assert.deepEqual(host.dialogs(), []);
});

for (const [late, answer] of [
  ["confirmation", call => call.resolve({ isError: false })],
  ["refusal", call => call.resolve({ isError: true })],
  ["timeout", call => call.reject(Object.assign(new Error("MCP error -32001: Request timed out"), { code: -32001 }))],
]) {
  test(`a late host ${late} after Stop waiting stays unconfirmed and silent`, async t => {
    const host = setup(t);
    const saved = save(wav(), NAME);
    const download = host.click("Save via chat app");
    await until(() => host.calls.length === 1, "the host call");
    host.click("Stop waiting");
    assert.equal(await saved, false, "Stop waiting must not count as saved");
    assert.equal(host.calls[0].options.signal.aborted, true);
    assert.deepEqual(host.dialogs(), []);
    const reported = host.exports();
    answer(host.calls[0]);
    await download;
    assert.deepEqual(host.dialogs(), [], "late answer reopened the dialog");
    const all = host.exports();
    assert.deepEqual(all, reported, "late answer reported a second outcome");
    assertSaveSequence(all, "unconfirmed");
    assert.equal(host.calls.length, 1);
  });
}

test("duplicate saves and clicks while pending never stack dialogs or resend", async t => {
  const host = setup(t);
  const first = save(wav(), NAME);
  assert.equal(await save(wav(), NAME), false, "second save during consent");
  assert.equal(host.dialogs().length, 1);
  const download = host.click("Save via chat app");
  assert.deepEqual(host.controls(), ["Stop waiting"], "Save is removed after the first click");
  assert.throws(() => host.click("Save via chat app"), /Missing button/);
  await until(() => host.calls.length === 1, "the host call");
  assert.equal(await save(wav(), NAME), false, "second save while waiting");
  assert.deepEqual(host.exports().map(e => e.action), submitted, "refused duplicates report nothing");
  host.calls[0].resolve({ isError: false });
  await download;
  assert.equal(await first, true);
  assertSaveSequence(host.exports(), "host_confirmed");
  assert.deepEqual(host.dialogs(), []);

  // A finished save frees the slot, but sending again needs fresh consent.
  const again = save(wav(), NAME);
  assert.deepEqual(host.controls(), ["Close", "Save via chat app"]);
  host.click("Close");
  assert.equal(await again, false);
  assert.deepEqual(host.exports().map(e => e.action), [...submitted, "host_confirmed", "requested", "dialog_opened", "declined"]);
  assert.equal(host.calls.length, 1);
  assert.deepEqual(host.dialogs(), []);
});

test("a second save just after Close gets its own consent before the first close event", async t => {
  const host = setup(t);
  const first = save(wav(), NAME);
  host.click("Close");
  const second = save(wav(), "new-take.wav");
  assert.equal(await first, false);
  assert.equal(host.dialogs().length, 1);
  assert.match(host.message(), /new-take\.wav/);
  assert.equal(await save(wav(), NAME), false, "the first close did not unlock the second dialog");
  assert.deepEqual(host.reads, []);
  assert.deepEqual(host.calls, []);
  host.click("Close");
  assert.equal(await second, false);
  assert.equal(host.dialogs().length, 0);
  assert.equal(host.exports().filter(e => e.action === "declined").length, 2);
});

test("closing a copy-only save releases the dialog before a slow text read completes", async t => {
  const host = setup(t, undefined, false);
  const text = Promise.withResolvers();
  const file = new Blob(["example"], { type: "text/plain" });
  const read = t.mock.method(file, "text", () => text.promise);
  const saving = save(file, "notes.txt");
  assert.equal(read.mock.callCount(), 1);
  host.click("Close");
  await new Promise(setImmediate);
  assert.equal(host.dialogs().length, 0);
  assert.equal(await saving, false);
  text.reject(new Error("The old file went away"));
  await new Promise(setImmediate);
  assert.deepEqual(host.calls, []);
});
