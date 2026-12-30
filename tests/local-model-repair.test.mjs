import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { models } from "../src/tools/model-manifest.js";
import { modelBucket, videoBucket } from "../src/tools/model-storage.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { createModelStorage } from "../src/tools/local-model-removal.js";
import { markModelUse, modelInUse } from "../src/ui/model-use.js";

const failure = code => error => error.code === code;
const response = data => new Response(data, { headers: { "Content-Length": String(data.length) } });

// Exercise the real inventory, download planner, block checks and Cache.put
// with a three-file synthetic pack. No network, model files or user storage.
function fixture(t) {
  const key = "moonshine-tiny-ONNX", entry = models[key];
  const paths = ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json"];
  const urls = paths.map(path => "https://huggingface.co/onnx-community/" + key + "/resolve/main/" + path);
  const data = ["first", "second", "third"];
  const bodies = new Map(), saved = new Map(), writes = [], requests = [];
  for (const [i, path] of paths.entries()) {
    const previous = entry.files[path];
    t.after(() => { entry.files[path] = previous; });
    const hash = createHash("sha256").update(data[i]).digest();
    entry.files[path] = { bytes: data[i].length, sha256: hash.toString("hex"), parts: [hash.toString("base64")] };
    bodies.set("https://models.tooldrawer.app/v1/" + hash.toString("hex") + ".bin", data[i]);
    saved.set(urls[i], response(data[i]));
  }
  const cache = {
    match: url => saved.get(url)?.clone(),
    delete() { assert.fail("repair must not delete"); },
    put(url, value) { writes.push(url); saved.set(url, value); },
  };
  const storage = {
    match: (url, { cacheName }) => cacheName === modelBucket ? cache.match(url) : undefined,
    has: bucket => bucket === modelBucket,
    open: () => cache,
  };
  const locks = { request: (_name, _options, run) => run({}) };
  const options = { origin: "https://example.com", locks, storage };
  const f = { saved, urls, data, requests, writes, options, cache, ...createModelStorage(options) };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push(url);
    assert.equal(init.credentials, "omit");
    assert.doesNotMatch(url, /resolve\/main/);
    if (f.fetch) return f.fetch(url, init);
    assert.ok(bodies.has(url));
    return response(bodies.get(url));
  });
  return f;
}

test("repairs only missing and same-length corrupt files, then verifies persisted bytes", async t => {
  const f = fixture(t);
  f.saved.delete(f.urls[1]);
  f.saved.set(f.urls[2], response("bad!!"));
  const first = f.saved.get(f.urls[0]);
  const row = (await f.listLocalModels()).find(item => item.id === "transcribe");
  assert.equal(row.state, "partial");
  assert.equal(row.canRepair, true);
  assert.equal(row.repairBytes, 16);
  assert.deepEqual(f.requests, []);
  const progress = [];
  assert.deepEqual(await f.repairModel(row.id, { progress: (...args) => progress.push(args) }), { repaired: 2, checked: 3 });
  assert.deepEqual(progress, [[6, 6], [5, 5]]);
  assert.deepEqual(f.writes, f.urls.slice(1));
  assert.equal(f.saved.get(f.urls[0]), first);
  assert.deepEqual(await Promise.all(f.urls.map(url => f.saved.get(url).clone().text())), f.data);
  await assert.rejects(f.repairModel(row.id), failure("unavailable"));
  assert.equal((await f.listLocalModels()).find(item => item.id === row.id).state, "ready");
  assert.deepEqual(await f.repairModel(row.id), { repaired: 0, checked: 3 });
  assert.equal(f.requests.length, 2);
});

test("bad replacement bytes and quota failures keep the previous copy", async t => {
  const f = fixture(t);
  const previous = response("short!");
  f.saved.set(f.urls[0], previous);
  f.fetch = url => url.includes("/resolve/") ? new Response(null, { status: 404 }) : response("wrong");
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe"), failure("unavailable"));
  assert.deepEqual(f.writes, []);
  assert.equal(f.saved.get(f.urls[0]), previous);
  f.fetch = undefined;
  f.cache.put = () => { throw Error("private detail"); };
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe"), failure("unavailable"));
  assert.equal(f.saved.get(f.urls[0]), previous);
  f.cache.put = () => {};
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe"), failure("unavailable"));
});

test("neither action can run during a job, including one begun during confirmation or transfer", async t => {
  const f = fixture(t);
  f.saved.delete(f.urls[1]);
  let busy = true;
  f.options.inUse = () => busy;
  for (const action of [f.removeModel, f.repairModel]) {
    await f.listLocalModels();
    await assert.rejects(action("transcribe"), failure("busy"));
  }
  assert.deepEqual(f.requests, []);
  busy = false;
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe", { progress: () => { busy = true; } }), failure("busy"));
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.writes, []);
});

test("cancel, stale listing or a refill during download cannot replace another job's bytes", async t => {
  const f = fixture(t);
  f.saved.delete(f.urls[0]);
  await f.listLocalModels();
  const stop = new AbortController();
  await assert.rejects(f.repairModel("transcribe", {
    signal: stop.signal, progress: () => stop.abort(),
  }), failure("cancelled"));
  await f.listLocalModels();
  f.saved.delete(f.urls[1]);
  await assert.rejects(f.repairModel("transcribe"), failure("stale"));
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe", {
    progress: () => f.saved.set(f.urls[0], response(f.data[0])),
  }), failure("stale"));
  assert.deepEqual(f.writes, []);
});

test("cancelling the last repair write keeps all completed files for the next check", async t => {
  const f = fixture(t);
  const stop = new AbortController();
  const last = f.urls.at(-1), first = f.saved.get(f.urls[0]);
  f.saved.delete(last);
  const put = f.cache.put;
  f.cache.put = (...args) => { put(...args); stop.abort(); };
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe", { signal: stop.signal }), failure("cancelled"));
  assert.equal(f.saved.get(f.urls[0]), first);
  assert.equal(await f.saved.get(last).clone().text(), f.data.at(-1));
  await f.listLocalModels();
  assert.deepEqual(await f.repairModel("transcribe"), { checked: 3, repaired: 0 });
  assert.deepEqual(f.writes, [last]);
  assert.equal(f.requests.length, 1);
});

test("shared-only rows have no removal and a repair never checks or writes shared bytes", async t => {
  const f = fixture(t);
  const speech = VIDEO_ASSETS.find(file => file.path.startsWith("nano/"));
  f.options.storage.match = (url, { cacheName }) => cacheName === videoBucket && url === speech.url ? response("x") : undefined;
  f.options.storage.has = bucket => bucket === videoBucket;
  f.cache.match = url => url === speech.url ? response("x") : undefined;
  const rows = await f.listLocalModels();
  const captions = rows.find(row => row.id === "add-captions");
  const edit = rows.find(row => row.id === "edit-video");
  assert.equal(captions.canRepair, false);
  assert.equal(captions.canRemove, false);
  assert.equal(edit.canRemove, false);
  assert.equal(edit.shared, 1);
  await assert.rejects(f.repairModel(captions.id), failure("shared"));
  await f.listLocalModels();
  f.fetch = () => new Response(null, { status: 404 });
  await assert.rejects(f.repairModel(edit.id), failure("unavailable"));
  assert.ok(f.requests.length);
  assert.ok(f.requests.every(url => !url.includes("cohere-transcribe")));
  assert.deepEqual(f.writes, []);
});

test("active, recording, preparing and other-tab jobs block maintenance until released", async t => {
  const tool = {};
  const state = { mountedTools: new Map([["transcribe", tool]]) };
  const app = { classList: { contains: () => false } };
  const held = [], pending = [];
  const locks = { query: () => ({ held, pending }) };
  const inUse = () => modelInUse(state, app, locks);
  assert.equal(await inUse(), false);
  for (const key of ["isRecording", "modelBusy"]) {
    tool[key] = true;
    assert.equal(await inUse(), true);
    tool[key] = false;
  }
  const before = Object.getOwnPropertyDescriptor(navigator, "locks");
  t.after(() => {
    markModelUse(tool, false);
    if (before) Object.defineProperty(navigator, "locks", before);
    else delete navigator.locks;
  });
  let done;
  locks.request = async (name, options, run) => {
    assert.equal(options.mode, "shared");
    held.push({ name });
    await (done = run());
    held.pop();
  };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  markModelUse(tool, true);
  assert.equal(await inUse(), true);
  pending.push(held[0]);
  markModelUse(tool, false);
  await done;
  assert.equal(held.length, 0);
  assert.equal(await inUse(), true);
  pending.pop();
  assert.equal(await inUse(), false);
});

test("a same-size refill during a repair survives with its own response intact", async t => {
  const f = fixture(t);
  const restored = response(f.data[0]);
  f.saved.set(f.urls[0], response("wrong"));
  let version = 0;
  f.options.modelVersion = () => version;
  f.options.onChange = () => version++;
  const other = createModelStorage(f.options);
  await other.listLocalModels();
  await f.listLocalModels();
  const result = await f.repairModel("transcribe", { progress: () => f.saved.set(f.urls[0], restored) });
  assert.equal(result.repaired, 0);
  assert.deepEqual(f.writes, []);
  assert.equal(f.saved.get(f.urls[0]), restored);
  await assert.rejects(other.removeModel("transcribe"), failure("stale"));
});

test("a fresh listing is required and repair cannot target an arbitrary key or a missing model", async t => {
  const f = fixture(t);
  await assert.rejects(f.repairModel("transcribe"), failure("unavailable"));
  await f.listLocalModels();
  for (const id of [f.urls[0], "__proto__", "generate-image"]) {
    await assert.rejects(f.repairModel(id), failure("unavailable"));
  }
  await assert.rejects(f.repairModel("upscale"), failure("missing"));
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.requests, []);
});

test("a full cache reports quota and retry after reopening writes only the unfinished file", async t => {
  const f = fixture(t);
  const [, second, last] = f.urls;
  f.saved.delete(second);
  f.saved.delete(last);
  const put = f.cache.put;
  f.cache.put = (url, value) => {
    if (url === last) throw new DOMException("private detail", "QuotaExceededError");
    put(url, value);
  };
  await f.listLocalModels();
  await assert.rejects(f.repairModel("transcribe"), error =>
    error.code === "quota_exceeded" && !error.message.includes("private"));
  assert.deepEqual(f.writes, [second]);
  assert.equal(await f.saved.get(second).clone().text(), f.data[1]);
  f.cache.put = put;
  const reopened = createModelStorage(f.options);
  const state = async () => (await reopened.listLocalModels()).find(row => row.id === "transcribe").state;
  assert.equal(await state(), "partial");
  assert.deepEqual(await reopened.repairModel("transcribe"), { repaired: 1, checked: 3 });
  assert.equal(await state(), "ready");
  assert.deepEqual(f.writes, [second, last]);
  assert.deepEqual(await Promise.all(f.urls.map(url => f.saved.get(url).clone().text())), f.data);
});

test("a same-size repair invalidates another view's removal confirmation", async t => {
  const f = fixture(t);
  f.saved.set(f.urls[0], response("wrong"));
  let version = 0;
  f.options.modelVersion = () => version;
  f.options.onChange = () => version++;
  const other = createModelStorage(f.options);
  await other.listLocalModels();
  await f.listLocalModels();
  await f.repairModel("transcribe");
  await assert.rejects(other.removeModel("transcribe"), failure("stale"));
  assert.equal(await f.saved.get(f.urls[0]).clone().text(), "first");
});
