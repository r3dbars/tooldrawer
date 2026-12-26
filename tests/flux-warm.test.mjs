import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { createImageTool } from "../src/tools/generate-image.js";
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

async function panel(t, initial) {
  // Private preview, absent from the live collector's tool list. No reports.
  const events = [];
  const unsubscribe = onDiagnostic(e => events.push(e.event));
  t.after(() => { unsubscribe(); assert.deepEqual(events, []); });
  const workers = [], busy = [];
  class Worker {
    constructor() { workers.push(this); }
    postMessage(data) { this.sent = data; }
    terminate() { this.stopped = true; }
    reply(data) { this.onmessage({ data }); }
  }
  const node = () => Object.assign(new EventTarget(), {
    children: [], style: {}, removeAttribute() {}, setAttribute() {}, replaceChildren() {},
    append(...nodes) { this.children.push(...nodes); },
  });
  const stubs = {
    window: Object.assign(new EventTarget(), { confirm: () => true }),
    document: Object.assign(new EventTarget(), { createElement: node }),
    Worker, fetch: async () => ({ ok: true, blob: () => new Blob() }),
  };
  for (const [key, value] of Object.entries(stubs)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const container = node();
  const tool = createImageTool({ container, onBusyChange: b => busy.push(b) });
  t.after(() => tool.dispose());
  await new Promise(resolve => setImmediate(resolve));
  const [field, shape, , controls, , , picture, actions] = container.children[0].children;
  const [size] = shape.children; const [submit, , cancel] = controls.children;
  size.value = "512x512";
  const ready = { ready: true, stored: 10, total: 10, revision: "synthetic" };
  workers[0].reply(initial ?? ready);
  function generate(prompt = "red fox") {
    field.value = prompt;
    submit.onclick();
    return workers.at(-1);
  }
  function finish(w) {
    w.reply({ ...ready, size: 512, blob: new Blob(), resident: w.sent.retain });
  }
  return { generate, finish, workers, busy, picture, submit, cancel, size, remove: actions.children[2], tool };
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
