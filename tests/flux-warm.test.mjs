import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { createImageTool } from "../src/tools/generate-image.js";
import { setHostSave } from "../src/tools/controls.js";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { onDiagnostic } from "../src/ui/metrics.js";

const read = (file) =>
  readFileSync(new URL("../public/flux/" + file, import.meta.url), "utf8");
const shapes = JSON.parse(read("shapes.json"));
class GPUOutOfMemoryError extends Error {}

// Execute the real worker control flow, including every load, flush and
// dispatch. Only count buffer sizes. No shader execution, OPFS or model bytes.
function engine() {
  const devices = [], messages = [], timers = new Map(), tokens = [];
  let loads = 0, seeds = 0, locks = 0, prepares = 0;
  const adapter = {
    requestDevice() {
      const live = new Set();
      const lost = Promise.withResolvers();
      const d = {
        live, lost: lost.promise, lose: lost.resolve,
        destroy() { this.destroyed = true; live.clear(); lost.resolve(); },
        createBuffer({ size }) {
          const b = {
            size,
            destroy() { live.delete(b); },
            mapAsync() {}, getMappedRange() { return new ArrayBuffer(size); }, unmap() {},
          };
          live.add(b);
          return b;
        },
        queue: {
          submit() {}, onSubmittedWorkDone() {},
          writeBuffer(b, dataOffset, data) {
            if (data.constructor.name === "Float32Array") {
              if (data.length === 512) tokens.push([...data]);
            } else b.weight = true;
          },
        },
        createCommandEncoder() {
          return {
            copyBufferToBuffer() {}, finish() {},
            beginComputePass: () => ({
              setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {},
            }),
          };
        },
        createShaderModule() {},
        createComputePipeline: () => ({ getBindGroupLayout() {} }),
        createBindGroup({ entries }) {
          for (const entry of entries) assert.ok(live.has(entry.resource.buffer));
        },
      };
      devices.push(d);
      return d;
    },
  };
  const file = {
    slice(start, end) {
      loads++;
      const byteLength = end - start;
      return { arrayBuffer: () => byteLength % 4 ? new ArrayBuffer(byteLength) : { byteLength } };
    },
  };
  const files = Object.fromEntries(Object.values(shapes).map(([, , name]) => [name, file]));
  files["tokenizer/tokenizer.json"] = {
    text: () => JSON.stringify({
      model: { merges: [], vocab: Object.fromEntries(
        Array.from({ length: 512 }, (_, i) => [String.fromCodePoint(i), i]),
      ) },
      added_tokens: [{ content: "<think>", id: 1000 }, { content: "</think>", id: 1001 }],
    }),
  };
  const ctx = vm.createContext({
    self: { location: { origin: "https://example.com" } },
    navigator: { locks: { request: async (name, options, task) => {
      assert.equal(name, "td-klein");
      locks++;
      return task({});
    } } },
    fetch(url) {
      assert.ok(url.endsWith("/flux/shapes.json"));
      return { json: () => shapes };
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    crypto: { getRandomValues: a => a.fill(++seeds) },
    postMessage: m => messages.push(m),
    TextEncoder, GPUOutOfMemoryError,
    OffscreenCanvas: class {
      getContext() {
        return {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData() {},
        };
      }
      convertToBlob() { return { synthetic: seeds }; }
    },
  });
  vm.runInContext(read("kernels.js") + "\n" + read("engine.js"), ctx);
  ctx.prepare = async ({ prompt, size }) => {
    prepares++;
    await ctx.generate(prompt, files, adapter, ctx.imageGrid({size}), 2 ** 31);
  };
  return {
    devices, messages, tokens, timers,
    replaceCache(handle) {
      ctx.handle = handle;
      vm.runInContext("resident.inventory = [{ handle, size: 10, stamp: 7 }]", ctx);
    },
    counts: () => ({ locks, prepares, loads, seeds }),
    async job(prompt, options) {
      await ctx.self.onmessage({ data: { action: "generate", prompt, size: 512, retain: true, ...options } });
      return messages.at(-1);
    },
  };
}

test("same dimensions reuse just weights and model metadata, with fresh prompts and noise", async t => {
  const e = engine();
  const first = await e.job("red fox");
  assert.equal(first.reused, false, first.error);
  const d = e.devices[0];
  const weights = [...d.live];
  assert.ok(weights.length > 0 && weights.every(b => b.weight));
  const second = await e.job("blue lake");
  assert.equal(second.reused, true, second.error);
  assert.notDeepEqual(first.blob, second.blob);
  assert.equal(e.tokens.length, 2);
  assert.notDeepEqual(e.tokens[0], e.tokens[1]);
  assert.equal(e.devices.length, 1);
  assert.deepEqual(e.counts(), { locks: 2, prepares: 1, loads: weights.length, seeds: 2 });
  assert.ok(d.live.size === weights.length && weights.every(b => d.live.has(b)));
  const bytes = weights.reduce((sum, b) => sum + b.size, 0);
  t.diagnostic(`Simulated GPU: ${weights.length} weight buffers, ${bytes} bytes, no repeat reads`);
  assert.equal(e.timers.size, 1);
  const [[expire, ms]] = e.timers;
  assert.equal(ms, 60_000);
  expire();
  assert.ok(d.destroyed && !d.live.size && !e.timers.size);
  assert.ok(e.messages.at(-1).released);
});

test("geometry changes and idle device loss drop the whole session", async () => {
  const e = engine();
  await e.job("fox", { width: 768, height: 1024 });
  const rotated = await e.job("lake", { width: 1024, height: 768 });
  assert.equal(rotated.reused, false, rotated.error);
  assert.ok(e.devices[0].destroyed);
  e.devices[1].lose();
  await Promise.resolve();
  assert.ok(e.messages.at(-1).released && e.devices[1].destroyed);
  assert.equal((await e.job("hill")).reused, false);
  const failure = await e.job("f".repeat(600));
  assert.match(failure.error, /shorter/);
  assert.ok(e.devices[2].destroyed && !e.timers.size);
});

test("GPU memory exhaustion retries once with staged loading and no parked device", async () => {
  const e = engine();
  await e.job("fox");
  const d = e.devices[0];
  d.queue.submit = () => d.onuncapturederror({ error: new GPUOutOfMemoryError() });
  const result = await e.job("lake");
  assert.equal(result.resident, false, result.error);
  assert.ok(result.blob);
  assert.equal(e.devices.length, 2);
  assert.ok(e.devices.every(device => device.destroyed));
  assert.equal(e.timers.size, 0);
  assert.equal(e.messages.filter(m => m.blob).length, 2);
});

async function panel(t, initial, onImageEvent, overrides = {}) {
  // Private preview, absent from the live collector's tool list. No reports.
  const events = [];
  const unsubscribe = onDiagnostic(e => events.push(e.event));
  t.after(() => { unsubscribe(); assert.deepEqual(events, []); });
  const workers = [], busy = [];
  class Worker {
    constructor(url) { this.url = url; workers.push(this); }
    postMessage(data) { this.sent = data; }
    terminate() { this.stopped = true; }
    reply(data) { this.onmessage({ data }); }
  }
  const node = () => Object.assign(new EventTarget(), {
    children: [], style: {}, focus() {}, cloneNode: node, replaceWith(next) { this.next = next; }, removeAttribute() {}, setAttribute() {},
    classList: { toggle() {} }, querySelector() { return this.children[0]; },
    replaceChildren(...nodes) { this.children = nodes; },
    append(...nodes) { this.children.push(...nodes); this.firstChild = this.children[0]; },
  });
  const stubs = {
    window: Object.assign(new EventTarget(), { confirm: () => true }),
    document: Object.assign(new EventTarget(), { createElement: node, querySelector: () => null }),
    Worker, fetch: async () => ({ ok: true, blob: () => new Blob() }),
    ...overrides,
  };
  for (const [key, value] of Object.entries(stubs)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const container = node();
  const tool = createImageTool({ container, onImageEvent, onBusyChange: b => busy.push(b) });
  t.after(() => tool.dispose());
  await new Promise(resolve => setImmediate(resolve));
  const [field, shape, , controls, note, , transfer, picture, actions, pro] = container.children[0].children;
  const [size] = shape.children; const [submit, , cancel] = controls.children;
  size.value = "512x512";
  const ready = { ready: true, stored: 10, total: 10, revision: "synthetic" };
  if (!overrides.fetch) workers[0].reply(initial ?? ready);
  function generate(prompt = "red fox") {
    field.value = prompt;
    submit.onclick();
    return workers.at(-1);
  }
  function finish(w) {
    w.reply({ ...ready, size: 512, blob: new Blob(), resident: w.sent.retain });
  }
  return { input: shape.children[1], generate, finish, workers, busy, picture, submit, cancel, size, note, transfer, pro, save: actions.children[0], remove: actions.children[2], tool };
}

test("panel reclaims the worker, ignores a queued expiry, cancels and rejects stale PNGs", async t => {
  const { generate, finish, workers, busy, picture, cancel, tool } = await panel(t);
  const a = generate();
  finish(a);
  const firstURL = picture.src;
  assert.ok(a.sent.retain && !a.stopped);
  assert.equal(a.sent.allowDownload, false);
  assert.equal(generate("blue lake"), a);
  assert.equal(a.sent.prompt, "blue lake");
  a.reply({ released: true });
  assert.equal(busy.at(-1), true);
  cancel.onclick();
  assert.ok(a.stopped);
  const inspect = workers.at(-1);
  assert.equal(inspect.sent.action, "inspect");
  assert.ok(!("prompt" in inspect.sent));
  inspect.reply({ ready: true, stored: 10, total: 10, revision: "synthetic" });
  const b = generate("green hills");
  finish(a);
  assert.equal(picture.src, firstURL);
  finish(b);
  assert.notEqual(picture.src, firstURL);
  assert.ok(!b.stopped);
  tool.dispose();
  assert.ok(b.stopped);
});

test("panel sheds idle weights on tab, size, removal and pressure changes", async t => {
  const { generate, finish, size, remove, workers } = await panel(t);
  const a = generate();
  finish(a);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.ok(a.stopped);
  document.hidden = false;
  const b = generate();
  finish(b);
  size.dispatchEvent(new Event("change"));
  assert.ok(b.stopped);
  const c = generate();
  finish(c);
  remove.onclick();
  assert.ok(c.stopped);
  assert.equal(workers.at(-1).sent.action, "remove");
  assert.equal(workers.at(-1).sent.revision, "synthetic");
  workers.at(-1).reply({ ready: false, stored: 0 });
  const d = generate();
  finish(d);
  window.dispatchEvent(new Event("memorypressure"));
  assert.ok(d.stopped);
  const staged = generate();
  assert.equal(staged.sent.retain, false);
  finish(staged);
  assert.ok(staged.stopped);
});

test("only explicit download, repair or resume actions authorize transfer", async t => {
  const partial = { stored: 3, total: 10, ready: false, revision: "test" };
  const { generate, submit, workers, remove } = await panel(t, { ...partial, stored: 0 });
  assert.match(submit.textContent, /Download/);
  const download = generate();
  assert.equal(download.sent.allowDownload, true);
  download.onerror();
  assert.ok(!remove.hidden && !remove.disabled);
  assert.equal(submit.textContent, "Check model");
  submit.onclick();
  const check = workers.at(-1);
  assert.equal(check.sent.allowDownload, false);
  check.reply(partial);
  assert.match(submit.textContent, /Resume/);
  const resume = generate();
  assert.equal(resume.sent.allowDownload, true);
  resume.reply({ error: "Download interrupted." });
  submit.onclick();
  workers.at(-1).reply({ ...partial, stored: 10 });
  const verify = generate();
  assert.equal(verify.sent.allowDownload, false);
  verify.reply({ error: "Repair required.", code: "needs_download" });
  assert.match(submit.textContent, /repair/);
  assert.equal(generate().sent.allowDownload, true);
});

test("inspect retries briefly after cancellation, then reports contention without waiting indefinitely", async () => {
  const messages = [];
  let blocked = 1, waits = 0;
  const ctx = vm.createContext({
    self: {}, postMessage: m => messages.push(m),
    setTimeout(resolve, delay) { waits += delay; resolve(); },
    navigator: { locks: { request: (name, options, callback) => {
      assert.equal(options.ifAvailable, true);
      return callback(blocked-- > 0 ? null : {});
    } } },
  });
  vm.runInContext(read("kernels.js") + "\n" + read("engine.js"), ctx);
  const inspect = () => ctx.self.onmessage({ data: { action: "inspect" } });
  ctx.prepare = () => ctx.postMessage({ ready: true, stored: 10, total: 10, revision: "test" });
  await inspect();
  assert.match(messages[0].status, /Another tab/);
  assert.ok(messages.at(-1).ready && waits > 0);
  blocked = Infinity;
  waits = 0;
  await inspect();
  assert.match(messages.at(-1).error, /Another tab/);
  assert.equal(waits, 500);
  blocked = 0;
  ctx.prepare = () => { throw Object.assign(Error("private"), { code: "needs_download" }); };
  await inspect();
  assert.equal(messages.at(-1).code, "needs_download");
  assert.doesNotMatch(messages.at(-1).error, /private/);
});

test("a warm worker notices deletion in another tab before using its weights", async () => {
  const e = engine();
  await e.job("a tiny fox");
  const entry = {size: 10, lastModified: 7};
  e.replaceCache({getFile: async () => entry});
  assert.equal((await e.job("a red fox")).reused, true);
  entry.size = 0;
  assert.equal((await e.job("a sleeping fox")).reused, false);
  assert.equal(e.counts().prepares, 2);
  assert.equal(e.devices[0].destroyed, true);
});

test("desktop beta checks the selected size without sending the draft or authorizing transfer", async t => {
  globalThis.__FLUX_BETA__ = true;
  t.after(() => { delete globalThis.__FLUX_BETA__; });
  const events = [];
  const partial = { stored: 3, total: 10, ready: false, revision: "test" };
  const { workers, submit, pro, note, size, generate, cancel, transfer } =
    await panel(t, partial, (...args) => events.push(args));
  assert.equal(workers[0].sent.delivery, "direct");
  assert.equal(workers[0].sent.allowDownload, false);
  assert.ok(submit.disabled);
  assert.deepEqual(workers[1].sent, { width: 512, height: 512, handheld: false, stored: 3, total: 10 });
  workers[1].reply({ ok: false, message: "Free more disk space." });
  assert.equal(note.textContent, "Free more disk space.");
  assert.equal(submit.textContent, "Check model");
  assert.equal(pro.hidden, false);
  assert.equal(pro.href, "/pro");
  pro.onclick();
  size.value = "1024x768";
  size.dispatchEvent(new Event("change"));
  assert.ok(pro.hidden);
  workers.at(-1).reply(partial);
  assert.equal(workers.at(-1).sent.width, 1024);
  workers.at(-1).reply({ ok: true });
  assert.match(note.textContent, /Hugging Face/);
  assert.match(note.textContent, /16 GB of free space.*extra room/);
  assert.match(submit.textContent, /Resume/);
  const w = generate("An orange kite above a lake");
  assert.equal(w.sent.delivery, "direct");
  assert.equal(w.sent.revision, partial.revision);
  assert.equal(w.sent.allowDownload, true);
  w.reply({ transfer: { received: 2, total: 7 } });
  assert.equal(transfer.children.length, 1);
  cancel.onclick();
  assert.equal(transfer.children.length, 0);
  assert.ok(w.stopped);
  assert.equal(workers.at(-1).sent.allowDownload, false);
  w.reply({ status: "Reading your description…" });
  assert.deepEqual(events, [["unsupported"], ["pro_interest"], ["download_started"]]);
});

test("only a successful save reports the last completed PNG after a failed replacement", async t => {
  const events = [];
  const { generate, save, picture, note } = await panel(t, { stored: 0, total: 10 },
    (...args) => events.push(args));
  assert.equal(await save.onclick(), false);
  const w = generate();
  assert.equal(w.sent.delivery, "local");
  for (const received of [5, 10]) w.reply({ transfer: { received, total: 10 } });
  assert.deepEqual(events, [["download_started"]]);
  w.reply({ status: "Verified", ready: true, stored: 10, total: 10 });
  w.reply({ activity: true });
  assert.ok(!w.stopped);
  assert.deepEqual(events.at(-1), ["generate_started"]);
  w.reply({ status: "Reading your description…" });
  const pixels = Buffer.alloc(512 * 512 * 4, Buffer.from([25, 70, 140, 255]));
  const blob = new Blob([encodePng(512, 512, pixels)], { type: "image/png" });
  w.reply({ blob, size: 512, stored: true, ready: true });
  assert.match(note.textContent, /512 × 512 PNG/);
  const preview = picture.src;
  const failed = generate("A sailboat crossing a lake");
  failed.reply({ status: "Reading your description…" });
  failed.reply({ error: "Generation interrupted" });
  assert.equal(picture.src, preview);
  t.after(() => setHostSave(undefined));
  setHostSave(async () => { throw Error("blocked"); });
  assert.equal(await save.onclick(), false);
  assert.match(note.textContent, /Allow downloads/);
  setHostSave(async () => false);
  assert.equal(await save.onclick(), false);
  const saved = [];
  setHostSave(async (file, name) => { saved.push({ file, name }); return true; });
  assert.equal(await save.onclick(), true);
  assert.deepEqual(saved, [{ file: blob, name: "tooldrawer-image.png" }]);
  assert.equal(parsePng(Buffer.from(await saved[0].file.bytes())).width, 512);
  assert.deepEqual(events, ["download_started", "download_completed", "generate_started",
    "generate_completed", "generate_started", "generate_failed", "saved"].map(label => [label]));
});

test("offline manifest failure leaves removal available for the bundled revision", async t => {
  const { remove, workers, submit } = await panel(t, { error: "Manifest unavailable" });
  assert.equal(submit.textContent, "Check model");
  assert.equal(remove.hidden, false);
  remove.onclick();
  assert.deepEqual(workers.at(-1).sent, {
    action: "remove", delivery: "local", allowDownload: false,
    revision: JSON.parse(read("manifest.json")).revision,
  });
});

test("consent and removal target the inspected revision through quota failure and retry", async t => {
  const { generate, remove, workers, submit, note } = await panel(t, {
    stored: 0, total: 10, revision: "version-A",
  });
  const w = generate();
  assert.equal(w.sent.revision, "version-A");
  assert.equal(w.sent.allowDownload, true);
  w.reply({ error: "Free disk space and retry to resume." });
  assert.match(note.textContent, /Check model to resume/);
  assert.equal(remove.hidden, false);
  remove.onclick();
  assert.equal(workers.at(-1).sent.revision, "version-A");
  workers.at(-1).reply({ error: "Another tab is using the model." });
  submit.onclick();
  workers.at(-1).reply({ stored: 4, total: 10, revision: "version-B" });
  const next = generate();
  assert.equal(next.sent.revision, "version-B");
  next.reply({ error: "Download interrupted." });
  remove.onclick();
  assert.equal(workers.at(-1).sent.revision, "version-B");
});

test("offline inventory permits only reinspection or removal of the reported revision", async t => {
  globalThis.__FLUX_BETA__ = true;
  t.after(() => { delete globalThis.__FLUX_BETA__; });
  const offline = { offline: true, stored: 8, total: 0, ready: false, revision: "saved-version" };
  const { workers, submit, remove } = await panel(t, offline);
  assert.equal(workers.length, 1);
  assert.equal(remove.hidden, false);
  assert.equal(submit.textContent, "Check model");
  submit.onclick();
  assert.equal(workers.at(-1).sent.action, "inspect");
  assert.equal(workers.at(-1).sent.allowDownload, false);
  workers.at(-1).reply(offline);
  remove.onclick();
  assert.equal(workers.at(-1).sent.revision, offline.revision);
  workers.at(-1).reply({ stored: 0, ready: false });
  assert.equal(remove.hidden, true);
  assert.equal(submit.textContent, "Check model");
  assert.equal(workers.length, 3);
});

test("without an engine script, offline removal respects contention and deletes only the pin", async t => {
  const deleted = [];
  let lock = null;
  const { remove, workers } = await panel(t, null, undefined, {
    fetch: async () => { throw Error("offline"); },
    navigator: {
      locks: { request(name, options, fn) {
        assert.equal(name, "td-klein");
        assert.equal(options.ifAvailable, true);
        return fn(lock);
      } },
      storage: { getDirectory: () => ({ removeEntry: (...args) => deleted.push(args) }) },
    },
  });
  assert.equal(remove.hidden, false);
  await remove.onclick();
  assert.deepEqual(deleted, []);
  assert.equal(remove.hidden, false);
  lock = {};
  await remove.onclick();
  assert.deepEqual(deleted, [["klein-" + JSON.parse(read("manifest.json")).revision, { recursive: true }]]);
  assert.equal(remove.hidden, true);
  assert.equal(workers.length, 0);
});

test("the beta probe worker runs independently and fails closed without PNG support", async t => {
  globalThis.__FLUX_BETA__ = true;
  t.after(() => { delete globalThis.__FLUX_BETA__; });
  const create = t.mock.method(URL, "createObjectURL");
  const { workers } = await panel(t, { stored: 0, total: 10, revision: "test" });
  const script = new vm.Script(await create.mock.calls.at(-1).arguments[0].text());
  const replies = [];
  const self = { postMessage: data => replies.push(data), location: { origin: "https://example.com" } };
  script.runInNewContext({ self });
  const data = workers.at(-1).sent;
  await self.onmessage({ data });
  assert.equal(replies[0].ok, false);
  self.OffscreenCanvas = class { convertToBlob() {} };
  self.importScripts = url => {
    assert.equal(url, "https://example.com/flux/device.js");
    self.probeFluxDevice = options => ({ ok: options === data });
  };
  await self.onmessage({ data });
  assert.equal(replies[1].ok, true);
});

test("a pending reference replacement cannot submit the previous file", async t => {
  const frame = { width: 32, height: 32, close() {} };
  let resume;
  const { input, submit, generate, workers, note } = await panel(t, undefined, undefined, {
    createImageBitmap: file => file.name === "first.png" ? frame : new Promise(resolve => { resume = resolve; }),
  });
  const png = encodePng(32, 32, Buffer.alloc(32 * 32 * 4, 180));
  input.files = [new File([png], "first.png", { type: "image/png" })];
  await input.onchange();
  const replacement = new File([png], "next.png", { type: "image/png" });
  input.next.files = [replacement];
  const pending = input.next.onchange();
  await new Promise(resolve => setImmediate(resolve));
  generate();
  assert.equal(workers.length, 1, "only the inspection worker should have run");
  assert.equal(submit.disabled, true);
  assert.match(note.textContent, /Checking reference/);
  resume(frame);
  await pending;
  assert.equal(submit.disabled, false);
  assert.equal(generate().sent.reference, replacement);
});

test("packed downloads separate received bytes from unpacked progress and remaining storage", async t => {
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const inventory = { stored: 0, total: 16e9, revision: "A" };
  const { generate, submit, note, transfer, cancel, workers } = await panel(t,
    inventory, undefined, { performance: { now: () => now } });
  assert.equal(workers[0].sent.allowDownload, false);
  assert.match(submit.textContent, /Download up to 16 GB/);
  assert.match(note.textContent, /16 GB of free space/);
  const worker = generate();
  assert.equal(worker.sent.allowDownload, true);
  const sample = (received, wireBytes) =>
    worker.reply({ transfer: { packed: true, received, total: 16e9, wireBytes } });
  sample(1e9, 700e6);
  now = 5000;
  sample(1.5e9, 900e6);
  const [meter, detail] = transfer.children;
  assert.equal(meter.children[1].textContent, "1500.0 / 16000.0 MB unpacked");
  assert.equal(detail.textContent, "900 MB received this time · About 3 min left to download and unpack");
  t.mock.timers.tick(16000);
  assert.equal(detail.textContent, "900 MB received this time");
  now += 16000;
  sample(2e9);
  assert.equal(detail.textContent, "");
  sample(16e9, 11e9);
  assert.match(note.textContent, /Checking the download/);
  assert.equal(detail.textContent, "11000 MB received this time");
  cancel.onclick();
  workers.at(-1).reply({ ...inventory, stored: 12e9 });
  assert.match(note.textContent, /4 GB left to store.*4.4 GB free.*16 GB with repairs/);
  assert.equal(transfer.children.length, 1);
});

test("resume measures new bytes only and drops stale estimates on stalls, repair and cancel", async t => {
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { generate, transfer, note, cancel, workers } = await panel(t,
    { stored: 12e9, total: 16e9, revision: "A" }, undefined, { performance: { now: () => now } });
  assert.match(note.textContent, /4 GB left.*16 GB with repairs/);
  const worker = generate();
  const sample = (received, total = 4e9) => worker.reply({ transfer: { received, total } });
  sample(1e9);
  now = 2000;
  sample(1.04e9);
  assert.equal(transfer.children.length, 1);
  now = 5000;
  sample(1.1e9);
  const estimate = transfer.children[1];
  assert.match(estimate.textContent, /About 3 min/);
  now += 16000;
  t.mock.timers.tick(16000);
  assert.equal(estimate.textContent, "");
  sample(2e9);
  assert.equal(estimate.textContent, "");
  now += 5000;
  sample(3e9);
  assert.match(estimate.textContent, /Less than a minute/);
  sample(3.1e9, 5e9);
  assert.equal(estimate.textContent, "");
  cancel.onclick();
  sample(5e9, 5e9);
  assert.equal(transfer.children.length, 0);
  assert.equal(workers.at(-1).sent.allowDownload, false);
});

test("space recovery keeps saved files and requires fresh consent after the browser check", async t => {
  const inventory = { stored: 12e9, total: 16e9, revision: "A" };
  const events = [];
  const { workers, submit, remove, pro, transfer, note, generate, size, tool } =
    await panel(t, inventory, label => events.push(label), { __FLUX_BETA__: true });
  workers.at(-1).reply({ ok: false, code: "quota" });
  assert.match(note.textContent, /4.4 GB.*Check model/);
  assert.ok(pro.hidden && !remove.hidden);
  submit.onclick();
  assert.equal(workers.at(-1).sent.allowDownload, false);
  workers.at(-1).reply(inventory);
  workers.at(-1).reply({ ok: true, message: "Free space is unknown. Check disk space before downloading." });
  const warning = transfer.children[0].textContent;
  assert.match(warning, /Free space is unknown.*run out of memory.*24 GB or 32 GB.*512 × 512/);
  assert.match(warning, /stay on this device/);
  generate("  ");
  assert.match(note.textContent, /Hugging Face/);
  tool.applyInput({ text: "A green kite above a lake" });
  const stale = submit.onclick;
  const staleCount = workers.length;
  size.dispatchEvent(new Event("change"));
  workers.at(-1).reply({ ...inventory, ready: true, stored: inventory.total, revision: "B" });
  workers.at(-1).reply({ ok: true });
  assert.match(note.textContent, /Ready to generate/);
  assert.equal(transfer.children.length, 0);
  const count = workers.length;
  assert.equal(count, staleCount + 2);
  stale();
  assert.equal(workers.length, count);
  assert.equal(generate().sent.allowDownload, false);
  assert.deepEqual(events, []);
});

test("a free edit stays in the local worker across a crash, unsupported device and retry", async t => {
  const events = [], requests = [];
  const sendBeacon = t.mock.fn(() => false);
  const { workers, input, generate, submit, pro, picture, finish } =
    await panel(t, undefined, (...args) => events.push(args), {
      __FLUX_BETA__: true,
      navigator: { sendBeacon },
      createImageBitmap: () => ({ width: 32, height: 32, close() {} }),
      fetch: async (url, options) => {
        requests.push([url, Object.keys(options ?? {})]);
        return new Response("engine");
      },
    });
  const probe = () => {
    assert.deepEqual(workers.at(-1).sent, { action: "inspect", delivery: "direct", allowDownload: false });
    workers.at(-1).reply({ ready: true, stored: 10, total: 10, revision: "synthetic" });
    assert.deepEqual(workers.at(-1).sent, { width: 512, height: 512, handheld: false, stored: 10, total: 10 });
    return workers.at(-1);
  };
  probe().reply({ ok: true });
  const png = encodePng(32, 32, Buffer.alloc(32 * 32 * 4, 180));
  const reference = new File([png], "kite.png", { type: "image/png" });
  input.files = [reference];
  await input.onchange();
  const prompt = "Make the kite blue";
  const first = generate(prompt);
  assert.equal(first.sent.action, "generate");
  assert.equal(first.sent.delivery, "direct");
  assert.equal(first.sent.prompt, prompt);
  assert.equal(first.sent.reference, reference);
  assert.equal(first.sent.allowDownload, false);
  first.onerror();
  assert.ok(first.stopped && pro.hidden);
  assert.equal(workers.length, 3);
  submit.onclick();
  probe().reply({ ok: false, code: "webgpu", message: "Graphics unavailable." });
  assert.equal(pro.hidden, false);
  assert.equal(pro.href, "/pro");
  assert.equal(workers.length, 5);
  submit.onclick();
  probe().reply({ ok: true });
  assert.ok(pro.hidden);
  submit.onclick();
  const retry = workers.at(-1);
  assert.equal(retry.sent.prompt, prompt);
  assert.equal(retry.sent.reference, reference);
  assert.deepEqual(retry.sent, first.sent);
  finish(retry);
  assert.match(picture.src, /^blob:/);
  for (const worker of workers) assert.match(worker.url, /^blob:/);
  assert.deepEqual(events, [["generate_failed"], ["unsupported"], ["generate_started"], ["generate_completed"]]);
  assert.equal(sendBeacon.mock.callCount(), 0);
  assert.deepEqual(requests, [["/flux/engine.js", ["signal"]]]);
});

test("unsupported desktops can explore future Pro separately without sharing the draft", async t => {
  const events = [];
  const { workers, pro, tool } = await panel(t, { stored: 0, total: 16e9, revision: "A" },
    (...args) => events.push(args), { __FLUX_BETA__: true });
  tool.applyInput({ text: "A yellow bicycle near the sea" });
  workers.at(-1).reply({ ok: false, code: "webgpu", message: "Enable hardware acceleration." });
  assert.deepEqual(events, [["unsupported"]]);
  assert.equal(pro.href, "/pro");
  assert.equal(pro.target, "_blank");
  assert.match(pro.rel, /noreferrer/);
  assert.match(pro.textContent, /future paid cloud/);
  pro.onclick();
  assert.deepEqual(events, [["unsupported"], ["pro_interest"]]);
  assert.equal(workers.length, 2);
  assert.ok(workers.every(w => !w.sent.allowDownload && !("prompt" in w.sent)));
});
