import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { cutoutHandoff } from "../../src/tools/flux-cutout-handoff.js";
import { saveImage } from "./save.mjs";
import { imageQueue } from "./queue.mjs";
import { offlineSource, revision } from "./offline.mjs";

const pixels = Buffer.alloc(512 * 512 * 4, 255);
pixels.fill(35, 0, 512);
const blob = new Blob([encodePng(512, 512, pixels)], { type: "image/png" });
const done = { blob, width: 512, height: 512, ready: true };
const ready = { ready: true, revision };
const tick = () => new Promise(resolve => setImmediate(resolve));

async function decode(blob) {
  const image = parsePng(Buffer.from(await blob.arrayBuffer()));
  assert.ok(image.pixels);
  return image;
}

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-flux-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(t, n = 2, options = {}) {
  const workers = [];
  const requests = Array.isArray(n) ? n : Array.from({ length: n }, () => ({
    prompt: " A porcelain bowl ", allowDownload: true, action: "remove", delivery: "direct",
  }));
  const q = imageQueue(requests, () => {
    assert.ok(workers.every(w => w.stopped));
    const worker = {
      postMessage(message) { this.sent = message; },
      reply(data) { this.onmessage({ data }); },
      terminate() { this.stopped = true; },
    };
    workers.push(worker);
    return worker;
  }, { decode, ...options });
  t.after(() => q.dispose());
  await tick();
  assert.deepEqual(workers[0].sent, { action: "inspect", revision, allowDownload: false });
  return { q, workers, states: () => q.snapshot().items.map(r => r.state) };
}

test("sequential, bounded PNG handoff pauses without evicting earlier pictures", async t => {
  const { q, workers, states } = await setup(t, 5);
  workers[0].reply(ready);
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(workers[i].sent, {
      action: "generate", prompt: "A porcelain bowl", width: 512, height: 512,
      revision, retain: false, allowDownload: false,
    });
    workers[i].reply({ status: "Reading your description…", ready: true });
    workers[i].reply({ activity: true });
    assert.equal(states()[i], "generating");
    workers[i].reply(done);
    await tick();
  }
  assert.equal(workers.length, 4);
  assert.equal(q.snapshot().paused, "save_results");
  const { items } = q.snapshot();
  assert.equal(new Set(items.slice(0, 4).map(r => r.filename)).size, 4);
  assert.match(items[0].filename, /^tooldrawer-[a-f0-9-]+-001-512x512\.png$/);
  assert.ok(!JSON.stringify(items).includes("porcelain"));
  assert.deepEqual(parsePng(Buffer.from(await q.result(1).arrayBuffer())).pixels, new Uint8Array(pixels));
  assert.ok(q.release(1));
  await tick();
  assert.equal(q.result(1), undefined);
  assert.equal(states()[4], "generating");
  q.cancelAll();
  assert.equal(q.result(2), blob);
  q.dispose();
  assert.equal(q.result(2), undefined);
  assert.equal(q.retry(5), false);
});

test("cancel pending and running, ignore late success, retry at tail", async t => {
  const { q, workers, states } = await setup(t, 3);
  workers[0].reply(ready);
  workers[0].reply(done);
  q.cancel(1);
  q.cancel(2);
  assert.ok(q.retry(1));
  assert.ok(!q.retry(1));
  await tick();
  workers[0].reply(done);
  assert.deepEqual(states(), ["queued", "cancelled", "checking"]);
  assert.equal(workers[1].sent.action, "inspect");
  workers[1].reply(ready);
  workers[1].reply({ error: "GPU disconnected" });
  await tick();
  workers[2].reply(ready);
  workers[2].reply(done);
  await tick();
  assert.deepEqual(states(), ["ready", "cancelled", "failed"]);
  assert.equal(q.snapshot().items[0].attempt, 2);
  q.retry(3);
  await tick();
  workers[3].onerror();
  assert.equal(q.snapshot().items[2].reason, "engine_error");
});

test("duplicate status cannot hide a stall and changing progress has a deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { q, workers, states } = await setup(t);
  workers[0].reply(ready);
  const status = { status: "Drawing · Step 1 of 4" };
  workers[0].reply(status);
  t.mock.timers.tick(119000);
  workers[0].reply(status);
  t.mock.timers.tick(1000);
  await tick();
  workers[1].reply(ready);
  assert.deepEqual(states(), ["failed", "generating"]);
  assert.equal(q.snapshot().items[0].reason, "stalled");
  for (let i = 0; i < 15; i++) {
    workers[1].reply({ status: String(i) });
    t.mock.timers.tick(60000);
  }
  assert.equal(q.snapshot().items[1].reason, "stalled");
  assert.ok(workers.every(w => w.stopped));
});

test("model misses, revision drift, repair and unexpected transfer stop the batch", async t => {
  const { q, workers } = await setup(t);
  for (const message of [{ ready: false, revision }, { ready: true, revision: "old" },
    { code: "needs_download", error: "Repair" }, { transfer: {} }]) {
    const w = workers.at(-1);
    if (!("ready" in message)) w.reply(ready);
    w.reply(message);
    await tick();
    const expected = message.revision === "old" ? "assets_unavailable" :
      message.transfer ? "transfer_blocked" : "needs_download";
    assert.equal(q.snapshot().paused, expected);
    assert.equal(workers.at(-1), w);
    assert.ok(w.stopped);
    q.retry(1);
    await tick();
    assert.equal(workers.at(-1).sent.action, "inspect");
  }
});

test("reject invalid inputs, mismatched headers and oversized results", async t => {
  for (const input of [[], Array(101), Array(1), [null], [{ prompt: "x" }, { prompt: " " }],
    [{ prompt: "x".repeat(1201) }], [{ prompt: "x", width: 777 }]])
    assert.throws(() => imageQueue(input, () => assert.fail("Started invalid batch"), { decode }),
      /Queue 1 to 100 images|Invalid image request at position/);
  const { q, workers } = await setup(t);
  workers[0].reply(ready);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  bytes[18] = 3;
  for (const part of [bytes, new Uint8Array(6 * 1024 ** 2 + 1)]) {
    workers.at(-1).reply({ ...done, blob: new Blob([part], { type: "image/png" }) });
    await tick();
  }
  assert.deepEqual(q.snapshot().items.map(r => r.reason), ["invalid_png", "invalid_png"]);
});

test("real engine inspects empty synthetic storage with local assets only", async () => {
  const read = file => readFileSync(new URL("../../public/flux/" + file, import.meta.url), "utf8");
  const assets = { engine: read("engine.js"), kernels: read("kernels.js"),
    manifest: read("manifest.json"), shapes: read("shapes.json") };
  assert.throws(() => offlineSource({ ...assets, shapes: "" }));
  const messages = [];
  const dir = { getFileHandle: () => ({ getFile: () => new Blob() }) };
  const scope = {
    location: { origin: "https://example.invalid" }, Response,
    postMessage: message => messages.push(message),
    navigator: {
      locks: { request: (_, options, run) => run(true) },
      storage: { getDirectory: () => ({ getDirectoryHandle: () => dir }) },
      get gpu() { assert.fail("inspection touched GPU"); },
    },
  };
  scope.self = scope;
  vm.runInNewContext(offlineSource(assets), scope);
  await scope.onmessage({ data: { action: "inspect", revision, allowDownload: false } });
  assert.equal(messages.at(-1).ready, false);
  assert.equal(messages.at(-1).revision, revision);
  assert.ok(messages.at(-1).total > 1e10);
  assert.equal(typeof scope.fluxKernels, "function");
  assert.deepEqual(await (await scope.fetch(scope.location.origin + "/flux/shapes.json")).json(),
    JSON.parse(assets.shapes));
  await assert.rejects(scope.fetch(scope.location.origin + "/weights"), /Offline/);
  assert.throws(() => scope.importScripts("extra.js"), /Offline/);
});

test("stable positions, duplicate prompts, separate filenames and no content in snapshots", async t => {
  const requests = ["Blue kite", "Red cup", "Blue kite"].map(prompt => ({
    prompt, id: 77, filename: "../../escape.png", reference: blob,
  }));
  const a = await setup(t, requests);
  const b = await setup(t, requests);
  requests[0].prompt = "changed";
  for (const { q, workers } of [a, b]) {
    workers[0].reply(ready);
    workers[0].reply({ status: "Blue kite" });
    assert.doesNotMatch(JSON.stringify(q.snapshot()), /kite|escape|cup/i);
    workers[0].reply(done);
    await tick();
    workers[1].reply({ error: "Red cup" });
    await tick();
    workers[2].reply(ready);
    workers[2].reply(done);
    await tick();
    assert.deepEqual(workers.map(w => w.sent.prompt), ["Blue kite", "Red cup", "Blue kite"]);
    assert.deepEqual(q.snapshot().items.map(r => r.id), [1, 2, 3]);
    assert.doesNotMatch(JSON.stringify(q.snapshot()), /kite|escape|cup/i);
    assert.ok(!q.retry(1) && !q.cancel(3));
    assert.equal(q.retryAll(), 1);
  }
  assert.notEqual(a.q.snapshot().items[0].filename, b.q.snapshot().items[0].filename);
});

test("late decoder completion after cancel cannot replace a retry", async t => {
  const first = Promise.withResolvers();
  let calls = 0, closed = false;
  const { q, workers } = await setup(t, 1, { decode: file => ++calls === 1 ? first.promise : decode(file) });
  workers[0].reply(ready);
  workers[0].reply(done);
  await tick();
  assert.equal(calls, 1);
  q.cancelAll();
  assert.equal(q.retryAll(), 1);
  await tick();
  workers[1].reply(ready);
  const second = blob.slice(0, blob.size, blob.type);
  workers[1].reply({ ...done, blob: second });
  await tick();
  first.resolve({ width: 512, height: 512, close() { closed = true; } });
  await tick();
  assert.ok(closed);
  assert.equal(q.result(1), second);
});

test("reject truncated, corrupt, mislabeled and mismatched images", async t => {
  const corrupted = new Uint8Array(await blob.arrayBuffer());
  corrupted[48] ^= 1;
  const { q, workers } = await setup(t, 4);
  workers[0].reply(ready);
  for (const reply of [
    { ...done, blob: blob.slice(0, -1, blob.type) },
    { ...done, blob: new Blob([corrupted], { type: blob.type }) },
    { ...done, blob: blob.slice(0, blob.size, "text/plain") },
    { ...done, width: 1024 },
  ]) {
    workers.at(-1).reply(reply);
    await tick();
  }
  assert.ok(q.snapshot().items.every(row => row.reason === "invalid_png" && !q.result(row.id)));
});

test("save refuses existing entries, keeps bytes on cancellation, and releases only after success", async t => {
  const dir = await folder(t);
  const { q, workers } = await setup(t, 1);
  workers[0].reply(ready);
  workers[0].reply(done);
  await tick();
  const [{ filename }] = q.snapshot().items;
  const target = join(dir, filename);
  const other = join(dir, "keep.png");
  await writeFile(other, "keep");
  await symlink(other, target);
  await assert.rejects(saveImage(q, 1, dir));
  assert.equal(await readFile(other, "utf8"), "keep");
  await rm(target);
  await writeFile(target, "untouched");
  await assert.rejects(saveImage(q, 1, dir));
  assert.equal(await readFile(target, "utf8"), "untouched");
  await rm(target);
  await assert.rejects(saveImage(q, 1, dir, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(q.result(1), blob);
  const receipt = await saveImage(q, 1, dir);
  assert.deepEqual(receipt, { id: 1, path: target, bytes: blob.size });
  assert.equal(q.result(1), undefined);
  assert.equal(q.retry(1), false);
  assert.deepEqual(parsePng(await readFile(target)).pixels, new Uint8Array(pixels));
  await assert.rejects(saveImage(q, 1, dir), /not ready/);
});

test("a selected PNG reaches the Background Remover file boundary unchanged", async t => {
  const { q, workers } = await setup(t, 1);
  workers[0].reply(ready);
  workers[0].reply(done);
  await tick();
  let opened;
  const send = cutoutHandoff((tool, file) => { opened = { tool, file }; }, () => q.result(1));
  assert.ok(await send());
  assert.equal(opened.tool, "cutout");
  assert.equal(opened.file.type, "image/png");
  assert.deepEqual(await opened.file.arrayBuffer(), await blob.arrayBuffer());
  assert.equal(q.result(1), blob);
});

test("100 prompts, interrupt, resume, save 99, retry only the broken image", async t => {
  const dir = await folder(t);
  const requests = Array.from({ length: 100 }, (_, i) => ({ prompt: "Paper boat " + (i + 1) }));
  const { q, workers } = await setup(t, requests);
  const saved = new Map();
  async function run(id, fail = false) {
    const worker = workers.at(-1);
    if (worker.sent.action === "inspect") worker.reply(ready);
    assert.equal(worker.sent.prompt, requests[id - 1].prompt);
    worker.reply(fail ? { ...done, blob: new Blob() } : done);
    await tick();
    if (fail) return;
    assert.ok(!saved.has(id));
    const { path } = await saveImage(q, id, dir);
    assert.deepEqual(await readFile(path), Buffer.from(await blob.arrayBuffer()));
    saved.set(id, path);
  }
  for (let id = 1; id <= 40; id++) await run(id);
  q.cancelAll();
  assert.ok(workers.at(-1).stopped);
  assert.equal(q.retryAll(), 60);
  await tick();
  for (let id = 41; id <= 100; id++) await run(id, id === 64);
  assert.equal(saved.size, 99);
  assert.equal(q.snapshot().items[63].reason, "invalid_png");
  assert.equal(q.retryAll(), 1);
  await tick();
  await run(64);
  assert.equal(q.retryAll(), 0);
  assert.equal(workers.length, 102);
  assert.ok(q.snapshot().items.every(row => row.state === "released" &&
    row.attempt === ([41, 64].includes(row.id) ? 2 : 1)));
  assert.equal((await readdir(dir)).length, 100);
  assert.equal(saved.size, 100);
});
