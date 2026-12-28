import test from "node:test";
import assert from "node:assert/strict";
import { listLocalModels, readModelInventory } from "../src/tools/local-model-inventory.js";
import { compactBucket, downloadMB, videoBucket, reframeBucket } from "../src/tools/model-storage.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { REFRAME_ASSETS } from "../src/tools/reframe-video/assets.js";
import { websiteApps } from "../src/website.js";
import { webUpscaler } from "../src/tools/real-upscale.js";
import { models } from "../src/tools/model-manifest.js";

const origin = "https://example.com";
const list = match => listLocalModels({ origin, storage: { match } });
const row = (rows, id) => rows.find(item => item.id === id);
const counted = rows => rows.reduce((sum, item) => sum + item.countedBytes, 0);
const response = bytes => ({
  status: 200,
  headers: new Headers(bytes === undefined ? {} : { "Content-Length": String(bytes) }),
  get body() { throw Error("Unexpected body read"); },
});

test("missing caches return the website catalog, with only public fields", async () => {
  const rows = await list(() => undefined);
  assert.deepEqual(rows.map(item => item.id).sort(), Object.keys(downloadMB).sort());
  assert.deepEqual(new Set(rows.flatMap(item => item.usedBy)), new Set(Object.values(websiteApps)));
  for (const item of rows) {
    assert.deepEqual(Object.keys(item).sort(), [
      "countedBytes", "id", "label", "model", "sharedBytes", "sizeUnknown", "state", "stored", "total", "usedBy",
    ]);
    assert.equal(item.usedBy.length, 1);
    assert.equal(item.sharedBytes, 0);
    assert.equal(item.countedBytes, 0);
    assert.equal(item.state, "missing");
    assert.equal(item.stored, 0);
    assert.ok(Number.isSafeInteger(item.total) && item.total >= 0);
  }
});

test("an offline lookup uses only scoped matches, without creating caches or reading bodies", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", () => { throw Error("Offline"); });
  const storage = new Proxy({
    match(url, { cacheName }) {
      calls.push([url, cacheName]);
      if (url === webUpscaler.url && cacheName === compactBucket) return response(webUpscaler.bytes);
    },
  }, { get(target, key) { calls.push(key); return target[key]; } });
  const rows = await listLocalModels({ storage, origin });
  assert.equal(fetch.mock.callCount(), 0);
  assert.ok(calls.every(call => call === "match" || (Array.isArray(call) && call[1])));
  assert.deepEqual(row(rows, "upscale"), {
    id: "upscale", label: "Real-ESRGAN General x4v3", stored: webUpscaler.bytes,
    total: webUpscaler.bytes, state: "ready", model: "Real-ESRGAN General x4v3",
    usedBy: ["Image Upscaler"], countedBytes: webUpscaler.bytes, sharedBytes: 0, sizeUnknown: false,
  });
});

test("stale revisions are ignored, and stale sizes or absent lengths cannot establish readiness", async () => {
  const old = webUpscaler.url.replace(/resolve\/[^/]+/, "resolve/old");
  const rows = await list(url => url === old ? response(webUpscaler.bytes) : undefined);
  assert.equal(row(rows, "upscale").state, "missing");
  for (const size of [webUpscaler.bytes - 1, undefined, "bad"]) {
    const result = await list(url => url === webUpscaler.url ? response(size) : undefined);
    assert.equal(row(result, "upscale").state, "unchecked");
    assert.equal(row(result, "upscale").sizeUnknown, typeof size !== "number");
  }
});

test("shared encoder parts count once and need every expected length", async () => {
  const encoder = VIDEO_ASSETS.find(f => f.cacheParts);
  const { urls } = encoder.cacheParts;
  const files = new Map(VIDEO_ASSETS.filter(f => !f.optional).map(f => [f.url, response(f.bytes)]));
  const match = (url, { cacheName }) => cacheName === videoBucket ? files.get(url) : undefined;
  const whole = await list(match);
  const offset = i => Math.floor(i * encoder.bytes / urls.length);
  urls.forEach((url, i) => files.set(url, response(offset(i + 1) - offset(i))));
  files.get(encoder.url).headers.set("x-tooldrawer-parts", String(urls.length));
  assert.deepEqual(await list(match), whole);
  const last = urls.at(-1);
  const size = Number(files.get(last).headers.get("Content-Length"));
  files.set(last, response(size - 1));
  assert.equal(row(await list(match), "add-captions").state, "unchecked");
  files.delete(last);
  const partial = await list(match);
  for (const id of ["add-captions", "edit-video"]) {
    assert.equal(row(partial, id).state, "partial");
    assert.equal(row(partial, id).stored, row(whole, id).stored - size);
  }
  assert.equal(counted(partial), counted(whole) - size);
});

test("captions can be complete while editing is partial, with one read per shared file", async () => {
  const files = new Map(VIDEO_ASSETS.filter(file => !file.optional).map(file => [file.url, file]));
  const saved = new Set([...files.values()].filter(file => file.path.startsWith("nano/")).map(file => file.url));
  const reads = [];
  const match = (url, { cacheName }) => {
    if (cacheName !== videoBucket) return;
    reads.push(url);
    if (saved.has(url)) return response(files.get(url).bytes);
  };
  const rows = await list(match);
  assert.deepEqual(reads.sort(), [...files.keys()].sort());
  const captions = row(rows, "add-captions"), edit = row(rows, "edit-video");
  assert.equal(captions.state, "ready");
  assert.equal(edit.state, "partial");
  assert.equal(edit.stored, captions.total);
  assert.equal(captions.model, "Cohere Transcribe 2 Nano");
  assert.deepEqual(captions.usedBy, ["Add Captions", "Remove Fillers & Pauses"]);
  assert.deepEqual(edit.usedBy, ["Remove Fillers & Pauses", "Add Captions"]);
  assert.equal(edit.sharedBytes, captions.total);
  assert.equal(captions.sharedBytes, captions.total);
  assert.equal(counted(rows), captions.total);
  for (const url of files.keys()) saved.add(url);
  const all = await list(match);
  const complete = row(all, "edit-video");
  assert.equal(complete.state, "ready");
  assert.equal(complete.stored, [...files.values()].reduce((sum, file) => sum + file.bytes, 0));
  assert.equal(counted(all), complete.stored);
  assert.equal(complete.sharedBytes, captions.total);
});

test("the same speech detector stored in two buckets counts twice, without claiming sharing", async () => {
  const detector = REFRAME_ASSETS.find(file => file.path === "silero.onnx");
  assert.ok(VIDEO_ASSETS.some(file => file.url === detector.url));
  const rows = await list((url, { cacheName }) =>
    [videoBucket, reframeBucket].includes(cacheName) && url === detector.url && response(detector.bytes));
  assert.equal(counted(rows), detector.bytes * 2);
  for (const id of ["edit-video", "reframe-video"]) {
    const item = row(rows, id);
    assert.deepEqual(item.usedBy, [websiteApps[id]]);
    assert.equal(item.sharedBytes, 0);
  }
});

test("either Kokoro precision works independently", async () => {
  const pin = models["Kokoro-82M-v1.0-ONNX"];
  for (const path of ["onnx/model.onnx", "onnx/model_quantized.onnx"]) {
    const url = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + path;
    const item = row(await list(key => key === url ? response(pin.files[path].bytes) : undefined), "kokoro");
    assert.equal(item.state, "ready");
    assert.equal(item.total, pin.files[path].bytes);
    assert.deepEqual(item.usedBy, ["Text to Speech"]);
  }
});

test("two saved Kokoro precisions count separately without extending removal to the other copy", async () => {
  const pin = models["Kokoro-82M-v1.0-ONNX"];
  const q8 = pin.files["onnx/model_quantized.onnx"].bytes, fp32 = pin.files["onnx/model.onnx"].bytes;
  const { rows, snapshots } = await readModelInventory({ origin, storage: {
    match(url) {
      if (!url.includes("/Kokoro-82M-v1.0-ONNX/")) return;
      return response(url.endsWith("model.onnx") ? fp32 : q8);
    },
  } });
  const voice = row(rows, "kokoro");
  assert.equal(voice.stored, q8);
  assert.deepEqual(voice.otherCopy, { stored: fp32, sizeUnknown: false, state: "ready" });
  assert.equal(counted(rows), q8 + fp32);
  assert.equal(snapshots.get("kokoro").hits.size, 1);
  assert.equal([...snapshots.get("kokoro").hits.values()][0].bytes, q8);
});

test("unavailable storage is unknown, and one blocked bucket does not hide other results", async () => {
  assert.ok((await listLocalModels({ storage: null, origin })).every(item => item.state === "unknown"));
  const rows = await list(async (url, { cacheName }) => {
    if (cacheName === compactBucket) throw Error("private detail");
  });
  assert.equal(row(rows, "upscale").state, "unknown");
  assert.equal(row(rows, "edit-video").state, "missing");
  assert.ok(!JSON.stringify(rows).includes("private detail"));
});
