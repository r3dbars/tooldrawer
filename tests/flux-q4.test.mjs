import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { test } from "node:test";
import vm from "node:vm";
import { fluxQ4Enabled } from "../scripts/build-cache.mjs";
import { startFluxPreview } from "../scripts/flux-preview.mjs";
import { openQ4, q4Worker } from "../scripts/flux-q4-worker.mjs";
import { createImageTool } from "../src/tools/generate-image.js";
import { fluxQ4 } from "../src/tools/flux-q4.js";

const block = 4 * 1024 ** 2;
const revision = "e7b7dc27f91deacad38e78976d1f2b499d76a294";
const digest = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);

function fixture() {
  const data = {
    "text.bin": Buffer.alloc(block * 2 + 13, 1), "transformer.bin": Buffer.alloc(40, 2),
    "vae.bin": Buffer.alloc(30, 3), "tokenizer.json": Buffer.from("{}"),
  };
  const files = Object.fromEntries(Object.entries(data).map(([name, bytes]) => [name, {
    bytes: bytes.length, sha256: digest(bytes),
    parts: Array.from({ length: Math.ceil(bytes.length / block) }, (_, i) =>
      digest(bytes.subarray(i * block, (i + 1) * block), "base64")),
  }]));
  const raw = Buffer.from(JSON.stringify({ format: "flux-q4-package-v1", revision, files, tensors: {} }));
  return { data, files, raw, total: Object.values(data).reduce((n, b) => n + b.length, 0) };
}

// Run the served worker against memory-only browser storage. No model, no GPU.
function browser({ data, raw }) {
  const dirs = new Map([["klein-" + revision, new Map([["original", { bytes: Buffer.from("keep"), at: 1 }]])]]);
  const messages = [], requests = [], jobs = [];
  let clock = 1, failAt = Infinity;
  const missing = () => Object.assign(Error(), { name: "NotFoundError" });
  const directory = files => ({
    async getFileHandle(name, { create } = {}) {
      if (!files.has(name)) {
        if (!create) throw missing();
        files.set(name, { bytes: Buffer.alloc(0), at: clock++ });
      }
      const entry = files.get(name);
      const write = (view, at = 0) => {
        const next = Buffer.alloc(Math.max(entry.bytes.length, at + view.length));
        entry.bytes.copy(next); next.set(view, at);
        Object.assign(entry, { bytes: next, at: clock++ });
        return view.length;
      };
      return {
        getFile: async () => new File([entry.bytes], name, { lastModified: entry.at }),
        createSyncAccessHandle: async () => ({
          getSize: () => entry.bytes.length, truncate() {}, flush() {}, close() {},
          read: (view, { at }) => entry.bytes.copy(view, 0, at, at + view.length),
          write: (view, { at }) => write(view, at),
        }),
        createWritable: async () => ({ write: async text => write(Buffer.from(text)), close: async () => {}, abort: async () => {} }),
      };
    },
    async removeEntry(name) { if (!files.delete(name)) throw missing(); },
  });
  const ctx = vm.createContext({
    self: { location: { origin: "http://127.0.0.1:1" } }, Blob, File, TextEncoder, TextDecoder, btoa, performance,
    crypto: webcrypto, setTimeout, clearTimeout, postMessage: m => messages.push(m),
    navigator: {
      gpu: { requestAdapter: async () => ({ limits: { maxBufferSize: 2 ** 31, maxStorageBufferBindingSize: 2 ** 31 } }) },
      locks: { request: (_name, _options, task) => task({}) },
      storage: {
        estimate: async () => ({ quota: 1e12, usage: 0 }),
        getDirectory: async () => ({
          getDirectoryHandle: async (name, { create } = {}) => {
            if (!dirs.has(name)) { if (!create) throw missing(); dirs.set(name, new Map()); }
            return directory(dirs.get(name));
          },
          removeEntry: async name => { if (!dirs.delete(name)) throw missing(); },
        }),
      },
    },
    fetch: async url => {
      const [, name, part] = /^http:\/\/127\.0\.0\.1:1\/flux\/q4\/files\/([\w.]+)\?part=(\d+)$/.exec(url);
      requests.push(name + part);
      if (requests.length > failAt) throw Error("offline");
      return new Response(data[name].subarray(part * block, (Number(part) + 1) * block));
    },
  });
  vm.runInContext(q4Worker(raw, digest(raw)), ctx);
  ctx.verifyPackage = async ({ files }, pin) => { assert.equal(pin, digest(raw)); return files; };
  ctx.generate = async (prompt, files) => {
    jobs.push([prompt, Object.keys(files), vm.runInContext("q4Seed", ctx)]);
    ctx.postMessage({ blob: "png" });
  };
  return {
    dirs, messages, requests, jobs, failAfter(n) { failAt = requests.length + n; },
    async send(data) { await ctx.self.onmessage({ data }); return messages.at(-1); },
  };
}

test("the served worker asks first, resumes missing blocks, repairs damage and reuses its own copy", async () => {
  const f = fixture(), b = browser(f);
  const job = { action: "generate", prompt: "Three pears", width: 512, height: 512 };
  const empty = await b.send({ action: "inspect" });
  assert.deepEqual([empty.stored, empty.total, empty.ready, empty.revision], [0, f.total, false, revision]);
  const refused = await b.send(job);
  assert.equal(refused.code, "needs_download");
  assert.match(refused.error, /4\.04 GB/);
  assert.deepEqual(b.requests, []);

  b.failAfter(2);
  assert.match((await b.send({ ...job, allowDownload: true })).error, /Retry to resume/);
  b.failAfter(Infinity);
  assert.equal((await b.send({ action: "inspect" })).stored, 2 * block);
  b.requests.length = 0;
  assert.equal((await b.send({ ...job, allowDownload: true })).blob, "png");
  assert.deepEqual(b.requests, ["text.bin2", "transformer.bin0", "vae.bin0", "tokenizer.json0"]);
  const transfer = b.messages.filter(m => m.transfer).at(-1).transfer;
  assert.deepEqual({ ...transfer }, { received: f.total - 2 * block, total: f.total - 2 * block });

  b.requests.length = 0;
  assert.equal((await b.send({ action: "inspect" })).ready, true);
  assert.equal((await b.send({ ...job, seed: 17 })).blob, "png");
  assert.deepEqual(b.requests, []);
  assert.deepEqual(b.jobs, [["Three pears", Object.keys(f.files), null], ["Three pears", Object.keys(f.files), 17]]);

  b.dirs.get(fluxQ4.directory).get(f.files["text.bin"].sha256).bytes[block] ^= 1;
  assert.equal((await b.send(job)).code, "needs_download");
  assert.deepEqual(b.requests, []);
  await b.send({ ...job, allowDownload: true });
  assert.deepEqual(b.requests, ["text.bin1"]);

  await b.send({ action: "remove", revision });
  assert.deepEqual([...b.dirs.keys()], ["klein-" + revision], "the original copy stays");
});

test("the served worker refuses references, other sizes and an unpinned package", async () => {
  const f = fixture(), b = browser(f);
  for (const extra of [{ width: 1024, height: 1024 }, { width: 512, height: 512, reference: {} }])
    assert.match((await b.send({ action: "generate", prompt: "Pears", allowDownload: true, ...extra })).error, /supported image size/);
  assert.deepEqual(b.requests, []);
  assert.throws(() => q4Worker(f.raw), /does not match its pin/);
});

test("the relay serves four-bit blocks to its own page and only when the flag is on", async t => {
  const reads = [];
  const q4 = { engine: "q4", part: url => url === "/flux/q4/files/vae.bin?part=0" ? { name: "q4/vae.bin" } : null,
    read: async part => { reads.push(part.name); return Buffer.from("block"); } };
  async function get(server, path, headers = { "sec-fetch-site": "same-origin" }) {
    const req = request({ host: "127.0.0.1", port: server.address().port, path, headers }).end();
    const [res] = await once(req, "response");
    let body = "";
    for await (const chunk of res) body += chunk;
    return [res.statusCode, body];
  }
  const on = await startFluxPreview({ port: 0, q4 });
  const off = await startFluxPreview({ port: 0 });
  t.after(() => { on.close(); off.close(); });
  assert.deepEqual(await get(on, "/flux/q4/engine.js"), [200, "q4"]);
  assert.deepEqual(await get(on, "/flux/q4/files/vae.bin?part=0"), [200, "block"]);
  assert.equal((await get(on, "/flux/q4/files/vae.bin?part=0", {}))[0], 403);
  assert.equal((await get(on, "/flux/q4/files/..%2fvae.bin?part=0"))[0], 416);
  assert.deepEqual(reads, ["q4/vae.bin"]);
  for (const path of ["/flux/q4/engine.js", "/flux/q4/files/vae.bin?part=0"])
    assert.equal((await get(off, path))[0], 416);
});

test("only the private preview build can offer the four-bit model", () => {
  const on = { TOOLDRAWER_FLUX_Q4: "1" };
  assert.equal(fluxQ4Enabled({ ...on, TOOLDRAWER_FLUX_DEV: "1" }), true);
  for (const env of [{}, on, { ...on, TOOLDRAWER_FLUX_BETA: "1" }, { ...on, TOOLDRAWER_FLUX_DEV: "0" }])
    assert.equal(fluxQ4Enabled(env), false);
});

async function panel(t, q4) {
  if (q4) globalThis.__FLUX_Q4__ = true;
  t.after(() => { delete globalThis.__FLUX_Q4__; });
  const workers = [], fetched = [], confirms = [];
  class Worker {
    constructor() { workers.push(this); }
    postMessage(data) { this.sent = data; }
    terminate() { this.stopped = true; }
    reply(data) { this.onmessage({ data }); }
  }
  const node = tag => Object.assign(new EventTarget(), {
    tag, children: [], style: {}, attrs: {}, focus() {}, removeAttribute() {},
    setAttribute(key, value) { this.attrs[key] = value; },
    replaceChildren(...nodes) { this.children = nodes; }, append(...nodes) { this.children.push(...nodes); },
  });
  for (const [key, value] of Object.entries({
    window: Object.assign(new EventTarget(), { confirm: text => { confirms.push(text); return true; } }),
    document: Object.assign(new EventTarget(), { createElement: node }), Worker,
    fetch: async url => { fetched.push(url); return { ok: true, blob: async () => new Blob() }; },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const container = node(), settle = () => new Promise(resolve => setImmediate(resolve));
  const tool = createImageTool({ container, onBusyChange() {} });
  t.after(() => tool.dispose());
  await settle();
  const all = root => [root, ...root.children.filter(Boolean).flatMap(all)];
  const find = test => all(container).find(test);
  return {
    workers, fetched, confirms, settle, find,
    text: () => all(container).map(n => n.textContent).filter(Boolean).join("\n"),
    model: find(n => n.attrs?.["aria-label"] === "Image model"),
    size: find(n => n.attrs?.["aria-label"] === "Image dimensions"),
    field: find(n => n.tag === "textarea"),
    button: name => find(n => n.tag === "button" && n.textContent === name),
  };
}

test("the original stays the default and normal previews show no model choice", async t => {
  const p = await panel(t, false);
  assert.equal(p.model, undefined);
  assert.deepEqual(p.fetched, ["/flux/engine.js"]);
});

test("choosing the smaller model discloses its size, sends one consented 512 job and removes only itself", async t => {
  const p = await panel(t, true);
  const empty = total => ({ stored: 0, total, ready: false, revision });
  assert.deepEqual(p.fetched, ["/flux/engine.js"]);
  p.workers[0].reply(empty(15975635268));
  assert.ok(p.button("Download up to 16 GB & generate"));
  assert.equal(p.workers.length, 1);

  p.model.value = "q4";
  p.model.onchange();
  await p.settle();
  assert.deepEqual(p.fetched, ["/flux/engine.js", "/flux/q4/engine.js"]);
  assert.equal(p.workers[1].sent.action, "inspect");
  p.workers[1].reply(empty(fluxQ4.bytes));
  const start = p.button("Download 4.04 GB & generate");
  assert.match(p.text(), /copies the 4\.04 GB.*Fine details can differ.*512 × 512.*stays on this device/);
  assert.match(p.text(), /Allow 4\.5 GB/);
  p.size.value = "1024x1024";
  p.field.value = "A red kite";
  start.onclick();
  const job = p.workers.at(-1);
  assert.deepEqual([job.sent.width, job.sent.height, job.sent.allowDownload, job.sent.reference], [512, 512, true, undefined]);
  assert.ok(!("seed" in job.sent));
  assert.equal(p.model.disabled, true);
  job.reply({ blob: new Blob(["png"]), width: 512, height: 512, stored: true, ready: true, resident: true, model: "q4" });
  assert.match(p.text(), /512 × 512 PNG · Created on this device with the smaller test model/);
  assert.equal(p.model.disabled, false);

  p.button("Remove model").onclick();
  assert.match(p.confirms[0], /smaller test model.*original model.*stay/);
  p.workers.at(-1).reply({ stored: 0, ready: false });
  assert.match(p.text(), /Model removed from this browser/);
  assert.ok(p.button("Check model"));

  p.model.value = "original";
  p.model.onchange();
  assert.ok(job.stopped, "the four-bit engine lets go of the GPU before the original is checked");
  assert.equal(p.fetched.length, 2, "both engines stay loaded for a switch back");
  p.workers.at(-1).reply({ stored: 10, total: 10, ready: true, revision });
  p.button("Generate image").onclick();
  assert.equal(p.workers.at(-1).sent.width, 1024);
});

// Set TOOLDRAWER_Q4_PACKAGE to the private package folder to check the real files.
const folder = process.env.TOOLDRAWER_Q4_PACKAGE;
test("the real package opens at its pinned size", { skip: !folder || !existsSync(folder) }, async () => {
  const q4 = await openQ4(folder);
  const part = q4.part("/flux/q4/files/vae.bin?part=0");
  assert.equal((await q4.read(part)).length, block);
  assert.doesNotThrow(() => new vm.Script(q4.engine));
});
