// Export and model delivery failures report a fixed reason and the original
// error name, never the file name. The DOM, FileReader and host are stand-ins.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";
import { installDelivery } from "../src/tools/delivery.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { classifyError, errorStatus } from "../src/telemetry/vocab.js";
import deliveryControls from "../src/telemetry/controls/delivery.js";

const FILE = "harbor-picnic-notes";

class FakeNode extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.parts = [];
    this.attributes = new Map();
    this.style = {};
    this.dataset = {};
    this.open = false;
    this.returnValue = "";
  }
  get textContent() { return this.parts.map(p => typeof p === "string" ? p : p.textContent).join(""); }
  set textContent(value) { this.parts = [String(value)]; }
  append(...nodes) { this.parts.push(...nodes); }
  prepend(...nodes) { this.parts.unshift(...nodes); }
  replaceChildren(...nodes) { this.parts = nodes; }
  insertBefore(node) { this.parts.push(node); }
  remove() {}
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  focus() {}
  showModal() { this.open = true; }
  close(value) {
    if (!this.open) return;
    this.open = false;
    if (value !== undefined) this.returnValue = value;
    setImmediate(() => this.dispatchEvent(new Event("close")));
  }
}

function setup(t, { canDownload = true, respond, readError } = {}) {
  const nodes = [];
  globalThis.document = {
    body: new FakeNode("body"),
    createElement: tag => { const node = new FakeNode(tag); nodes.push(node); return node; },
    getElementById: () => null,
    querySelector: selector => selector === "main:not([hidden])" ? { dataset: { panel: "voice" } } : null,
  };
  globalThis.FileReader = class {
    async readAsDataURL(part) {
      if (readError) { this.error = readError; return this.onerror(); }
      this.result = "data:;base64," + Buffer.from(await part.arrayBuffer()).toString("base64");
      this.onload();
    }
    abort() {}
  };
  installHostDownloads({
    getHostCapabilities: () => ({ downloadFile: canDownload ? {} : undefined }),
    openLink: async () => ({}),
    downloadFile: async () => respond(),
  });
  const entries = [];
  const stop = onDiagnostic(entry => entries.push(entry));
  t.after(() => {
    stop();
    setHostSave(undefined);
    delete globalThis.document;
    delete globalThis.FileReader;
  });
  const click = label => nodes.find(n => n.tagName === "BUTTON" && n.textContent === label).onclick();
  const errors = () => entries.filter(e => e.event === "error");
  return { nodes, click, entries, errors };
}

function assertPrivate(entries) {
  const text = JSON.stringify(entries);
  assert.ok(!text.includes(FILE), "file name leaked into telemetry");
  assert.ok(!text.includes("file:"), "resource URI leaked into telemetry");
}

test("a host refusal reports host_refused without the host's text or the file name", async t => {
  const { click, entries, errors } = setup(t, { respond: () => ({ isError: true, content: [{ type: "text", text: "Refused " + FILE }] }) });
  const saved = save(new Blob([Buffer.of(1, 2, 3)], { type: "audio/wav" }), FILE + ".wav");
  await click("Save via chat app");
  const [error] = errors();
  assert.equal(error.action, "export");
  assert.equal(error.fields.err_code, "host_refused");
  assert.equal(errors().length, 1);
  // The existing export outcome keeps format and rounded size.
  const requested = entries.find(e => e.event === "export" && e.action === "requested");
  assert.deepEqual([requested.fields.format, requested.fields.bytes_mb], ["audio", 1]);
  assert.ok(entries.some(e => e.event === "export" && e.action === "failed"));
  assertPrivate(entries);
  saved.catch(() => {});
});

test("a host timeout reports host_timeout with the original error name", async t => {
  const { click, entries, errors } = setup(t, { respond: () => { throw Object.assign(new TypeError("Request timed out"), { code: -32001 }); } });
  save(new Blob(["plain words"], { type: "text/plain" }), FILE + ".txt");
  await click("Save via chat app");
  const [error] = errors();
  assert.deepEqual([error.action, error.fields.err_code, error.fields.err_name], ["export", "host_timeout", "TypeError"]);
  assert.ok(entries.some(e => e.event === "export" && e.action === "timeout"));
  assertPrivate(entries);
});

test("another host rejection keeps the original error", async t => {
  const { click, errors } = setup(t, { respond: () => { throw new DOMException("Blocked by sandbox", "SecurityError"); } });
  save(new Blob([Buffer.of(9)], { type: "image/png" }), FILE + ".png");
  await click("Save via chat app");
  const [error] = errors();
  assert.deepEqual([error.fields.err_name, error.fields.err_code], ["SecurityError", "sandbox_blocked"]);
});

test("a file read failure before the request reports encode_failed", async t => {
  const readError = new DOMException("The file could not be read", "NotReadableError");
  const { click, errors } = setup(t, { readError, respond: () => assert.fail("must not reach the host") });
  save(new Blob([Buffer.of(4, 5)], { type: "video/mp4" }), FILE + ".mp4");
  await click("Save via chat app");
  const [error] = errors();
  assert.deepEqual([error.fields.err_name, error.fields.err_code], ["NotReadableError", "encode_failed"]);
});

test("a host without downloadFile reports host_unsupported and tags the browser link", async t => {
  const { nodes, errors } = setup(t, { canDownload: false });
  save(new Blob([Buffer.of(7)], { type: "audio/mpeg" }), FILE + ".mp3");
  await new Promise(setImmediate);
  const [error] = errors();
  assert.deepEqual([error.action, error.fields.err_code], ["export", "host_unsupported"]);
  const link = nodes.find(n => n.tagName === "A" && n.attributes.has("data-td-control"));
  assert.equal(link.getAttribute("data-td-control"), "delivery.open_in_browser");
  assert.ok(CONTROL_SET.has("delivery.open_in_browser"));
});

test("a large binary save tags its low-memory browser link", async t => {
  const { nodes, click, errors } = setup(t, { respond: () => ({}) });
  const saved = save(new Blob([new Uint8Array(32 * 1024 * 1024)], { type: "video/webm" }), FILE + ".webm");
  await new Promise(setImmediate);
  const link = nodes.find(n => n.getAttribute("data-td-control") === "delivery.large_file_browser");
  assert.ok(link);
  await click("Save via chat app");
  assert.equal(await saved, true);
  assert.equal(errors().length, 0, "a successful save reports no error");
});

test("delivery control IDs are sorted, bounded and registered", () => {
  assert.deepEqual([...deliveryControls].sort(), deliveryControls);
  for (const id of deliveryControls) {
    assert.match(id, /^delivery\.[a-z0-9_.]{1,54}$/);
    assert.ok(CONTROL_SET.has(id));
  }
});

// Model delivery runs in workers, where only the message may survive.
const url = "https://huggingface.co/onnx-community/test/resolve/main/weights";
const sha = data => createHash("sha256").update(data).digest();
function fixture(data, fetch, parts) {
  const weights = { bytes: data.length, parts: parts ?? [sha(data).toString("base64")], sha256: sha(data).toString("hex") };
  const scope = { fetch, caches: { open: async () => ({}) } };
  installDelivery({ test: { revision: "pinned", files: { weights } } }, scope);
  return scope;
}
async function failure(promise) {
  try { await promise; } catch (error) { return error; }
  assert.fail("expected a failure");
}
function sameReason(error, code) {
  assert.equal(error.code, code);
  assert.equal(classifyError(error), code);
  assert.equal(classifyError({ message: error.message }), code, "the message alone keeps the reason");
  assert.ok(!error.message.includes("://"), "message must not carry a URL");
  assert.match(error.message, /download/i, "engine.js connection advice needs the download wording");
}

test("a corrupt model file carries hash_mismatch in code and wording", async () => {
  const data = Buffer.alloc(64, 3);
  const scope = fixture(data, () => new Response(data), [sha(Buffer.alloc(64, 4)).toString("base64")]);
  sameReason(await failure(scope.fetch(url)), "hash_mismatch");
});

test("an oversized model file carries size_mismatch", async () => {
  const data = Buffer.alloc(64, 3);
  const scope = fixture(data, () => new Response(Buffer.alloc(65, 3)));
  sameReason(await failure(scope.fetch(url)), "size_mismatch");
});

test("a short model file carries truncated", async () => {
  const data = Buffer.alloc(64, 3);
  const scope = fixture(data, () => new Response(Buffer.alloc(10, 3)));
  sameReason(await failure(scope.fetch(url)), "truncated");
});

test("an HTTP failure carries its status", async () => {
  const data = Buffer.alloc(64, 3);
  const scope = fixture(data, () => new Response("missing", { status: 404 }));
  const error = await failure(scope.fetch(url));
  assert.equal(error.status, 404);
  assert.equal(errorStatus({ message: error.message }), 404);
  assert.equal(classifyError(error), "http_404");
  assert.equal(classifyError({ message: error.message }), "http_404");
});
