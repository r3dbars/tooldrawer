import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { createHash, webcrypto } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { test } from "node:test";
import vm from "node:vm";
import { fluxCompactEnabled } from "../scripts/build-cache.mjs";
import { startFluxPreview } from "../scripts/flux-preview.mjs";
import { compactWorker, openCompact } from "../scripts/flux-compact-worker.mjs";
import { createImageTool } from "../src/tools/generate-image.js";
import { fluxCompact } from "../src/tools/flux-compact.js";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { setHostSave } from "../src/tools/controls.js";

const block = 4 * 1024 ** 2;
const revision = "e7b7dc27f91deacad38e78976d1f2b499d76a294";
const digest = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);

function fixture(pack) {
  const data = {
    "text.bin": Buffer.alloc(block * 2 + 13, 1), "transformer.bin": Buffer.alloc(40, 2),
    "vae.bin": Buffer.alloc(30, 3), "tokenizer.json": Buffer.from("{}"),
  };
  const files = Object.fromEntries(Object.entries(data).map(([name, bytes]) => [name, {
    bytes: bytes.length, sha256: digest(bytes),
    parts: Array.from({ length: Math.ceil(bytes.length / block) }, (_, i) =>
      digest(bytes.subarray(i * block, (i + 1) * block), "base64")),
  }]));
  const raw = Buffer.from(JSON.stringify({ format: "flux-" + pack.id + "-package-v1", revision, files, tensors: {} }));
  return { data, files, raw, total: Object.values(data).reduce((n, b) => n + b.length, 0) };
}

// Run the served worker against memory-only browser storage. No model, no GPU.
function browser(pack, { data, raw }) {
  const dirs = new Map([["klein-" + revision, new Map([["original", { bytes: Buffer.from("keep"), at: 1 }]])]]);
  for (const other of Object.values(fluxCompact)) if (other !== pack) dirs.set(other.directory, new Map());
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
      const [, id, name, part] = /^http:\/\/127\.0\.0\.1:1\/flux\/(q\d)\/files\/([\w.]+)\?part=(\d+)$/.exec(url);
      assert.equal(id, pack.id);
      requests.push(name + part);
      if (requests.length > failAt) throw Error("offline");
      return new Response(data[name].subarray(part * block, (Number(part) + 1) * block));
    },
  });
  vm.runInContext(compactWorker(pack, raw, digest(raw)), ctx);
  ctx.verifyPackage = async ({ files }, pin, _shapes, _original, bits) => {
    assert.deepEqual([pin, bits], [digest(raw), pack.bits]);
    return files;
  };
  ctx.generate = async (prompt, files) => {
    jobs.push([prompt, Object.keys(files), vm.runInContext("compactSeed", ctx)]);
    ctx.postMessage({ blob: "png" });
  };
  return {
    dirs, messages, requests, jobs, failAfter(n) { failAt = requests.length + n; },
    async send(data) { await ctx.self.onmessage({ data }); return messages.at(-1); },
  };
}

for (const pack of Object.values(fluxCompact)) test(pack.id + " asks first, resumes missing blocks, repairs damage and reuses its own copy", async () => {
  const f = fixture(pack), b = browser(pack, f);
  const job = { action: "generate", prompt: "Three pears", width: 512, height: 512 };
  const empty = await b.send({ action: "inspect" });
  assert.deepEqual([empty.stored, empty.total, empty.ready, empty.revision], [0, f.total, false, revision]);
  const refused = await b.send(job);
  assert.equal(refused.code, "needs_download");
  assert.ok(refused.error.includes(pack.size));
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

  b.dirs.get(pack.directory).get(f.files["text.bin"].sha256).bytes[block] ^= 1;
  assert.equal((await b.send(job)).code, "needs_download");
  assert.deepEqual(b.requests, []);
  await b.send({ ...job, allowDownload: true });
  assert.deepEqual(b.requests, ["text.bin1"]);

  await b.send({ action: "remove", revision });
  const other = Object.values(fluxCompact).find(p => p !== pack);
  assert.deepEqual([...b.dirs.keys()], ["klein-" + revision, other.directory], "the other models stay");
});

test("a text-only worker refuses references, invalid sizes and an unpinned package", async () => {
  const pack = fluxCompact.q8, f = fixture(pack), b = browser(pack, f);
  const job = { action: "generate", prompt: "Pears", allowDownload: true, width: 1024, height: 1024 };
  assert.match((await b.send({ ...job, height: 512 })).error, /supported image size/);
  const refused = await b.send({ ...job, width: 512, height: 512, reference: new Blob(["picture"]) });
  assert.equal(refused.code, "edit_unavailable");
  assert.deepEqual(b.requests, []);
  assert.deepEqual(b.jobs, []);
  assert.throws(() => compactWorker(pack, f.raw), /does not match its pin/);
});

test("the relay serves smaller model blocks to its own page and only when the flag is on", async t => {
  const reads = [];
  const compact = { engines: new Map([["/flux/q4/engine.js", "q4"]]), part: url => url === "/flux/q4/files/vae.bin?part=0" ? { name: "q4/vae.bin" } : null,
    read: async part => { reads.push(part.name); return Buffer.from("block"); } };
  async function get(server, path, headers = { "sec-fetch-site": "same-origin" }) {
    const req = request({ host: "127.0.0.1", port: server.address().port, path, headers }).end();
    const [res] = await once(req, "response");
    let body = "";
    for await (const chunk of res) body += chunk;
    return [res.statusCode, body];
  }
  const on = await startFluxPreview({ port: 0, compact });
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

test("only the private preview build can offer the smaller models", () => {
  const on = { TOOLDRAWER_FLUX_COMPACT: "1" };
  assert.equal(fluxCompactEnabled({ ...on, TOOLDRAWER_FLUX_DEV: "1" }), true);
  for (const env of [{}, on, { ...on, TOOLDRAWER_FLUX_BETA: "1" }, { ...on, TOOLDRAWER_FLUX_DEV: "0" }])
    assert.equal(fluxCompactEnabled(env), false);
});

async function panel(t, compact) {
  if (compact) globalThis.__FLUX_COMPACT__ = true;
  t.after(() => { delete globalThis.__FLUX_COMPACT__; });
  const workers = [], fetched = [], confirms = [];
  class Worker {
    constructor() { workers.push(this); }
    postMessage(data) { this.sent = data; }
    terminate() { this.stopped = true; }
    reply(data) { this.onmessage({ data }); }
  }
  const node = tag => Object.assign(new EventTarget(), {
    tag, children: [], style: {}, attrs: {}, focus() {}, removeAttribute() {},
    cloneNode: () => node(tag), replaceWith(next) { this.next = next; },
    classList: { toggle() {} }, querySelector() { return this.children[0]; },
    setAttribute(key, value) { this.attrs[key] = value; },
    replaceChildren(...nodes) { this.children = nodes; },
    append(...nodes) { this.children.push(...nodes); this.firstChild = this.children[0]; },
  });
  for (const [key, value] of Object.entries({
    window: Object.assign(new EventTarget(), { confirm: text => { confirms.push(text); return true; } }),
    document: Object.assign(new EventTarget(), { createElement: node, querySelector: () => null }), Worker,
    createImageBitmap: async file => ({ ...parsePng(Buffer.from(await file.bytes())), close() {} }),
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
  let input = find(n => n.type === "file");
  return {
    workers, fetched, confirms, settle, find,
    async attach(file) {
      input.files = [file];
      await input.onchange();
      input = input.next;
    },
    async choose(value) {
      this.model.value = value;
      this.model.onchange();
      await settle();
      return workers.at(-1);
    },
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
  assert.deepEqual([p.workers[0].sent.action, p.workers[0].sent.allowDownload], ["inspect", false]);
});

test("losing a compact source never authorizes Original, even after switching to it", async t => {
  const p = await panel(t, true);
  p.size.value = "512x512";
  p.field.value = "A green kite over the dunes";
  p.workers[0].reply({ stored: 0, total: fluxCompact.q4.bytes, ready: false, revision });
  const approveCompact = p.button("Download 4.04 GB & generate").onclick;
  approveCompact();
  const job = p.workers.at(-1);
  assert.equal(job.sent.allowDownload, true);
  job.reply({ transfer: { received: block, total: fluxCompact.q4.bytes } });
  job.reply({ error: "Download interrupted. Retry to resume." });
  await p.settle();
  assert.deepEqual(p.fetched, ["/flux/q4/engine.js"]);
  assert.ok(p.button("Check model"));
  const original = await p.choose("original");
  assert.deepEqual([original.sent.action, original.sent.allowDownload], ["inspect", false]);
  original.reply({ stored: 0, total: 15975635268, ready: false, revision });
  approveCompact();
  assert.equal(p.workers.length, 3);
  assert.equal(p.field.value, "A green kite over the dunes");
  p.button("Download up to 16 GB & generate").onclick();
  const { sent } = p.workers.at(-1);
  assert.deepEqual([sent.action, sent.delivery, sent.allowDownload], ["generate", "local", true]);
  assert.deepEqual(p.fetched, ["/flux/q4/engine.js", "/flux/engine.js"]);
});

test("the smallest model is the default and each choice discloses and removes only itself", async t => {
  const p = await panel(t, true);
  const empty = total => ({ stored: 0, total, ready: false, revision });
  assert.deepEqual(p.model.children.map(o => o.value), ["q4", "q8", "original"]);
  assert.deepEqual(p.fetched, ["/flux/q4/engine.js"], "a visit checks only the default");
  assert.deepEqual([p.workers[0].sent.action, p.workers[0].sent.allowDownload], ["inspect", false]);
  p.workers[0].reply(empty(fluxCompact.q4.bytes));
  assert.equal(p.workers.length, 1);
  assert.match(p.text(), /copies the 4\.04 GB model.*Fine details can differ.*512 × 512.*stays on this device/);
  assert.match(p.text(), /Allow 4\.5 GB/);
  p.size.value = "1024x1024";
  p.field.value = "A red kite";
  p.button("Download 4.04 GB & generate").onclick();
  const job = p.workers.at(-1);
  assert.deepEqual([job.sent.width, job.sent.height, job.sent.allowDownload, job.sent.reference], [1024, 1024, true, undefined]);
  assert.ok(!("seed" in job.sent));
  assert.equal(p.model.disabled, true);
  assert.ok(!p.button("Download 4.04 GB & generate"), "an accepted download is no longer offered");
  assert.ok(p.button("Generate image").disabled);
  job.reply({ blob: new Blob(["png"]), width: 1024, height: 1024, stored: true, ready: true, resident: true, model: "q4" });
  assert.match(p.text(), /1024 × 1024 PNG · Created on this device with the 4\.04 GB model/);
  assert.equal(p.model.disabled, false);

  const larger = await p.choose("q8");
  assert.ok(job.stopped, "the last engine lets go of the GPU before another model is checked");
  assert.equal(p.fetched.at(-1), "/flux/q8/engine.js");
  assert.deepEqual([larger.sent.action, larger.sent.allowDownload], ["inspect", false]);
  larger.reply(empty(fluxCompact.q8.bytes));
  assert.match(p.text(), /Allow 8\.3 GB/);
  assert.ok(p.button("Download 7.54 GB & generate"));
  (await p.choose("q8")).reply({ stored: 9, total: 9, ready: true, revision });
  p.button("Remove model").onclick();
  assert.match(p.confirms[0], /Remove the 7\.54 GB model.*Other models.*stay/);
  p.workers.at(-1).reply({ stored: 0, ready: false });
  assert.match(p.text(), /Model removed from this browser/);
  assert.ok(p.button("Check model"));

  (await p.choose("original")).reply({ stored: 10, total: 10, ready: true, revision });
  p.button("Generate image").onclick();
  assert.equal(p.workers.at(-1).sent.width, 1024, "the original keeps its other sizes");
  assert.deepEqual(p.fetched, ["/flux/q4/engine.js", "/flux/q8/engine.js", "/flux/engine.js"]);
});

test("both compact models send every selected size and keep the last full PNG after failure", async t => {
  const p = await panel(t, true);
  const ready = { stored: 10, total: 10, ready: true, revision };
  const sizes = ["512x512", "1024x1024", "1024x768", "768x1024", "1024x576", "576x1024"];
  const view = p.find(n => n.textContent === "View full size");
  assert.ok(view.hidden);
  assert.deepEqual(p.size.children.map(o => o.value), sizes);
  p.field.value = "A green kite over the dunes";
  for (const id of ["q4", "q8"]) {
    const inspect = id === "q4" ? p.workers[0] : await p.choose(id);
    inspect.reply(ready);
    assert.ok(!p.find(n => n.children.includes(p.size)).hidden);
    assert.ok(p.button("Add reference").hidden, "no encoder is available");
    if (id === "q8") assert.equal(p.size.value, "576x1024");
    let previous;
    for (const size of sizes) {
      p.size.value = size;
      p.size.dispatchEvent(new Event("change"));
      p.button("Generate image").onclick();
      const job = p.workers.at(-1);
      if (previous) assert.equal(job, previous, "reuse the compact worker across sizes");
      previous = job;
      const [width, height] = size.split("x").map(Number);
      assert.deepEqual([job.sent.width, job.sent.height, job.sent.allowDownload], [width, height, false]);
      assert.equal(job.sent.prompt, "A green kite over the dunes");
      assert.ok(p.size.disabled);
      const pixels = Buffer.alloc(width * height * 4, Buffer.from([15, 80, 60, 255]));
      const blob = new Blob([encodePng(width, height, pixels)], { type: "image/png" });
      job.reply({ ...ready, width, height, blob, resident: true });
      assert.equal(view.hidden, false);
      assert.equal(view.href, p.find(n => n.alt === "Generated preview").src);
      assert.ok(p.text().includes(width + " × " + height + " PNG"));
    }
  }
  const last = view.href;
  const preview = resolveObjectURL(last);
  p.button("Generate image").onclick();
  p.workers.at(-1).reply({ error: "GPU disconnected" });
  assert.equal(view.href, last);
  let saved;
  setHostSave(async blob => { saved = blob; return true; });
  t.after(() => setHostSave(undefined));
  assert.equal(await p.button("Save PNG").onclick(), true);
  assert.deepEqual(await saved.bytes(), await preview.bytes());
  const { width, height } = parsePng(Buffer.from(await saved.bytes()));
  assert.deepEqual([width, height], [576, 1024]);
});

test("planned staging still allows a warm repeat, but memory pressure prevents one", async t => {
  const p = await panel(t, true);
  const ready = { stored: 10, total: 10, ready: true, revision };
  (await p.choose("q8")).reply(ready);
  p.field.value = "A red kite";
  for (const pressure of [false, true]) {
    p.size.value = "1024x1024";
    p.button("Generate image").onclick();
    p.workers.at(-1).reply({ ...ready, width: 1024, height: 1024, blob: new Blob(), resident: false, pressure });
    p.size.value = "512x512";
    p.button("Generate image").onclick();
    const job = p.workers.at(-1);
    assert.equal(job.sent.retain, !pressure);
    job.reply({ ...ready, size: 512, blob: new Blob(), resident: !pressure });
  }
});

const reference = () => new File([
  encodePng(48, 64, Buffer.alloc(48 * 64 * 4, Buffer.from([200, 65, 10, 255]))),
], "kite.png", { type: "image/png" });
const edit = { total: 68851712, stored: 0, ready: false };
const cached = { stored: 10, total: 10, ready: true, revision };

test("editing permission follows the exact model and attachment, with separate base and editing costs", async t => {
  const p = await panel(t, true);
  p.size.value = "768x1024";
  p.field.value = "Make the kite blue";
  p.workers[0].reply({ stored: 0, total: fluxCompact.q4.bytes, revision, edit });
  assert.equal(p.button("Add reference").hidden, false);
  const textConsent = p.button("Download 4.04 GB & generate").onclick;
  const file = reference();
  await p.attach(file);
  textConsent();
  assert.equal(p.workers.length, 1);
  assert.equal(p.field.placeholder, "Describe what to change");
  const both = p.button("Download 4.04 GB + 69 MB & generate").onclick;
  assert.match(p.text(), /69 MB of extra files/);
  both();
  const job = p.workers.at(-1);
  assert.equal(job.sent.reference, file);
  assert.deepEqual([job.sent.width, job.sent.height], [768, 1024]);
  assert.equal(job.sent.allowDownload, true);
  assert.equal(job.sent.allowEditDownload, true);
  job.reply({ transfer: { edit: true, received: block, total: edit.total } });
  assert.match(p.text(), /Downloading editing files/);
  p.button("Cancel").onclick();
  assert.ok(job.stopped);
  p.workers.at(-1).reply({ ...cached, edit: { ...edit, stored: block } });
  const resume = p.button("Download 69 MB & generate").onclick;
  p.button("Remove reference").onclick();
  resume();
  assert.equal(p.workers.length, 3);
  p.button("Generate image").onclick();
  const text = p.workers.at(-1);
  assert.equal(text.sent.allowDownload, false);
  assert.ok(!text.sent.allowEditDownload && !text.sent.reference);
  text.reply({ ...cached, edit, width: 768, height: 1024, blob: new Blob() });
  await p.attach(file);
  const beforeSwitch = p.button("Download 69 MB & generate").onclick;
  const larger = await p.choose("q8");
  assert.deepEqual(larger.sent, { action: "inspect", delivery: "local", allowDownload: false });
  larger.reply({ ...cached, edit });
  beforeSwitch();
  assert.equal(p.workers.at(-1), larger);
  p.button("Download 69 MB & generate").onclick();
  const next = p.workers.at(-1);
  assert.equal(next.sent.allowDownload, false);
  assert.equal(next.sent.allowEditDownload, true);
  assert.equal(next.sent.reference, file);
  assert.equal(next.sent.prompt, "Make the kite blue");
  assert.deepEqual([next.sent.width, next.sent.height], [768, 1024]);
  next.reply({ ...cached, edit: { ...edit, stored: edit.total, ready: true }, width: 768, height: 1024, blob: new Blob() });
  p.button("Generate image").onclick();
  const repeat = p.workers.at(-1);
  assert.ok(!repeat.sent.allowEditDownload && !repeat.sent.allowDownload);
  assert.equal(repeat.sent.reference, file);
  repeat.reply({ error: "Editing files need repair.", code: "needs_edit_download", edit });
  p.button("Download 69 MB & generate").onclick();
  assert.equal(p.workers.at(-1).sent.allowEditDownload, true);
  assert.equal(p.workers.at(-1).sent.allowDownload, false);
});

test("an unavailable encoder never silently drops a reference or authorizes a fallback", async t => {
  const p = await panel(t, true);
  p.workers[0].reply({ ...cached, edit });
  p.size.value = "1024x576";
  p.field.value = "Make it blue";
  const file = reference();
  await p.attach(file);
  (await p.choose("q8")).reply(cached);
  assert.ok(p.button("Generate image").disabled);
  assert.match(p.text(), /Choose Original to edit this picture/);
  assert.equal(p.button("Remove reference").hidden, false);
  (await p.choose("original")).reply(cached);
  p.button("Generate image").onclick();
  const job = p.workers.at(-1);
  assert.equal(job.sent.reference, file);
  assert.equal(job.sent.width, 1024);
  assert.ok(!job.sent.allowDownload && !job.sent.allowEditDownload);
  job.reply({ ...cached, width: 1024, height: 576, blob: new Blob() });
  (await p.choose("q8")).reply(cached);
  p.button("Remove reference").onclick();
  assert.equal(p.button("Generate image").disabled, false);
  p.button("Generate image").onclick();
  assert.ok(!p.workers.at(-1).sent.reference);
});

// Set TOOLDRAWER_FLUX_PACKAGES to the folder holding both private packages.
const folder = process.env.TOOLDRAWER_FLUX_PACKAGES;
const q4 = folder + "/q4pack/artifacts", q8 = folder + "/package/artifacts";
test("the real packages open at their pinned sizes", {
  skip: !(folder && existsSync(q4) && existsSync(q8)) && "needs the private model packages; set TOOLDRAWER_FLUX_PACKAGES",
}, async () => {
  const compact = await openCompact({ q4, q8 });
  for (const { id, engine } of Object.values(fluxCompact)) {
    const part = compact.part("/flux/" + id + "/files/text.bin?part=1");
    assert.equal((await compact.read(part)).length, block);
    assert.doesNotThrow(() => new vm.Script(compact.engines.get(engine)));
  }
  assert.equal(compact.part("/flux/q4/files/text.bin?part=500"), null);
  await assert.rejects(openCompact({ q4: q8, q8 }), /does not match its pin/);
});
