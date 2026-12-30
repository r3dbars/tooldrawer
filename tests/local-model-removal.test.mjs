import test from "node:test";
import assert from "node:assert/strict";
import { createModelStorage } from "../src/tools/local-model-removal.js";
import { compactBucket, videoBucket, sampleBucket } from "../src/tools/model-storage.js";
import { webUpscaler } from "../src/tools/real-upscale.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";

const speech = VIDEO_ASSETS.find(file => file.path.startsWith("nano/") && !file.optional);
const extras = VIDEO_ASSETS.filter(file => !file.path.startsWith("nano/"));
const optional = VIDEO_ASSETS.find(file => file.optional);
const code = value => error => error.code === value;

function fixture() {
  const deleted = [], opened = [], stores = new Map();
  function put(bucket, { url, bytes }) {
    if (!stores.has(bucket)) stores.set(bucket, new Map());
    stores.get(bucket).set(url, { status: 200, headers: new Headers({ "Content-Length": String(bytes) }) });
  }
  const storage = {
    match: (url, { cacheName }) => stores.get(cacheName)?.get(url),
    has: bucket => stores.has(bucket),
    open(bucket) {
      opened.push(bucket);
      const files = stores.get(bucket);
      return {
        match: url => files.get(url),
        keys: () => [...files.keys()].map(url => ({ url })),
        delete(url) {
          deleted.push([bucket, url]);
          return files.delete(url);
        },
      };
    },
  };
  const locks = { request: (_name, _options, run) => run({}) };
  const options = { storage, locks, origin: "https://example.com" };
  return { put, stores, deleted, opened, options, ...createModelStorage(options) };
}

test("reinstalling the same key during the busy check invalidates removal", async () => {
  const f = fixture(), gate = Promise.withResolvers();
  let version = 0;
  f.options.modelVersion = () => version;
  f.options.inUse = () => gate.promise;
  f.put(compactBucket, webUpscaler);
  await f.listLocalModels();
  const pending = f.removeModel("upscale");
  f.stores.get(compactBucket).delete(webUpscaler.url);
  f.put(compactBucket, webUpscaler);
  version++;
  gate.resolve(false);
  await assert.rejects(pending, code("stale"));
  assert.deepEqual(f.deleted, []);
});

test("removes only the observed current key, excluding samples, other buckets, old revisions and unrelated entries", async () => {
  const f = fixture();
  f.put(compactBucket, webUpscaler);
  f.put(sampleBucket, webUpscaler);
  f.put(compactBucket, { url: webUpscaler.url.replace(/resolve\/[^/]+/, "resolve/old"), bytes: 9 });
  f.put(compactBucket, { url: "https://example.com/other", bytes: 7 });
  await f.listLocalModels();
  assert.deepEqual(await f.removeModel("upscale"), { removed: 1, shared: 0 });
  assert.deepEqual(f.deleted, [[compactBucket, webUpscaler.url]]);
  assert.equal(f.stores.get(compactBucket).size, 2);
  assert.equal(f.stores.get(sampleBucket).size, 1);
  await assert.rejects(f.removeModel("upscale"), code("unavailable"));
});

test("removing a tool's files also removes the kept blocks of one that never finished, but not a shared one's", async () => {
  const f = fixture();
  const [saved, unfinished] = extras, blocks = file => ({ url: file.url + "?td-block=0", bytes: 4 });
  for (const file of [saved, speech, blocks(unfinished), blocks(speech)]) f.put(videoBucket, file);
  await f.listLocalModels();
  await f.removeModel("edit-video");
  assert.deepEqual([...f.stores.get(videoBucket).keys()], [speech.url, blocks(speech).url]);
});

test("shared speech and optional files survive removal from either tool", async () => {
  const f = fixture();
  for (const file of [speech, optional, ...extras]) f.put(videoBucket, file);
  await f.listLocalModels();
  await assert.rejects(f.removeModel("add-captions"), code("shared"));
  assert.deepEqual(f.opened, []);
  await f.listLocalModels();
  const result = await f.removeModel("edit-video");
  assert.deepEqual(result, { removed: new Set(extras.map(file => file.url)).size, shared: 1 });
  assert.deepEqual([...f.stores.get(videoBucket).keys()], [speech.url, optional.url]);
});

test("editing files can be removed while the shared speech encoder is saved in parts", async () => {
  const f = fixture();
  const { url, cacheParts: { urls, sizes } } = VIDEO_ASSETS.find(file => file.cacheParts);
  urls.forEach((url, i) => f.put(videoBucket, { url, bytes: sizes[i] }));
  const files = f.stores.get(videoBucket);
  files.get(url).headers.set("x-tooldrawer-parts", String(urls.length));
  f.put(videoBucket, extras[0]);
  await f.listLocalModels();
  await f.removeModel("edit-video");
  assert.deepEqual([...files.keys()], urls);
  assert.deepEqual(f.deleted, [[videoBucket, extras[0].url]]);
});

test("swapping two equally sized partial encoder entries invalidates removal", async () => {
  const f = fixture();
  const { urls, sizes } = VIDEO_ASSETS.find(file => file.cacheParts).cacheParts;
  f.put(videoBucket, extras[0]);
  f.put(videoBucket, { url: urls[1], bytes: sizes[1] });
  await f.listLocalModels();
  f.stores.get(videoBucket).delete(urls[1]);
  f.put(videoBucket, { url: urls[2], bytes: sizes[1] });
  await assert.rejects(f.removeModel("edit-video"), code("stale"));
  assert.deepEqual(f.deleted, []);
  await f.listLocalModels();
  await f.removeModel("edit-video");
  assert.deepEqual([...f.stores.get(videoBucket).keys()], [urls[2]]);
});

test("changed partial sets, sizes and vanished buckets invalidate the listing before any deletion", async () => {
  const f = fixture();
  f.put(videoBucket, extras[0]);
  f.put(videoBucket, extras[1]);
  await f.listLocalModels();
  f.stores.get(videoBucket).delete(extras[1].url);
  f.put(videoBucket, { ...extras[2], bytes: extras[1].bytes });
  await assert.rejects(f.removeModel("edit-video"), code("stale"));
  await f.listLocalModels();
  f.put(videoBucket, { ...extras[2], bytes: 1 });
  await assert.rejects(f.removeModel("edit-video"), code("stale"));
  await f.listLocalModels();
  f.stores.clear();
  await assert.rejects(f.removeModel("edit-video"), code("stale"));
  assert.equal(f.opened.length, 2);
  assert.deepEqual(f.deleted, []);
});

test("no listing, unknown ids, FLUX, missing files and unreadable caches cannot authorize removal", async () => {
  const f = fixture();
  await assert.rejects(f.removeModel("upscale"), code("unavailable"));
  f.options.fluxBeta = true;
  f.options.inspectFlux = () => ({ id: "generate-image", state: "ready" });
  await f.listLocalModels();
  for (const id of ["generate-image", "constructor", "__proto__", webUpscaler.url]) {
    await assert.rejects(f.removeModel(id), code("unavailable"));
  }
  await assert.rejects(f.removeModel("upscale"), code("missing"));
  f.options.storage.match = () => { throw Error("private"); };
  await f.listLocalModels();
  await assert.rejects(f.removeModel("upscale"), code("unknown"));
  assert.deepEqual(f.opened, []);
});

test("a busy or unavailable lock prevents deletion, and local calls cannot overlap", async () => {
  const f = fixture();
  f.put(compactBucket, webUpscaler);
  await f.listLocalModels();
  f.options.locks.request = (name, options, run) => {
    assert.equal(name, "td-model-removal:" + compactBucket);
    assert.deepEqual(options, { ifAvailable: true });
    return run(null);
  };
  const pending = f.removeModel("upscale");
  await Promise.all([
    assert.rejects(pending, code("busy")),
    assert.rejects(f.removeModel("upscale"), code("busy")),
    assert.rejects(f.listLocalModels(), code("busy")),
  ]);
  await f.listLocalModels();
  f.options.locks = null;
  await assert.rejects(f.removeModel("upscale"), code("unavailable"));
  assert.deepEqual(f.opened, []);
});

test("a concurrent refill is reported and never deleted a second time", async () => {
  const f = fixture();
  f.put(compactBucket, webUpscaler);
  let version = 0;
  f.options.modelVersion = () => version;
  f.options.onChange = () => version++;
  const other = createModelStorage(f.options);
  await other.listLocalModels();
  const open = f.options.storage.open;
  f.options.storage.open = bucket => {
    const cache = open(bucket);
    return { ...cache, delete(url) {
      cache.delete(url);
      f.put(bucket, webUpscaler);
      return true;
    } };
  };
  await f.listLocalModels();
  await assert.rejects(f.removeModel("upscale"), code("stale"));
  await assert.rejects(other.removeModel("upscale"), code("stale"));
  assert.equal(f.deleted.length, 1);
  assert.ok(f.stores.get(compactBucket).has(webUpscaler.url));
});

test("closing the view during block enumeration keeps partial downloads", async () => {
  const f = fixture(), controller = new AbortController();
  const block = { url: extras[1].url + "?td-block=0", bytes: 4 };
  f.put(videoBucket, extras[0]);
  f.put(videoBucket, block);
  await f.listLocalModels();
  const open = f.options.storage.open;
  f.options.storage.open = bucket => {
    const cache = open(bucket);
    return { ...cache, keys() { controller.abort(); return cache.keys(); } };
  };
  await assert.rejects(f.removeModel("edit-video", { signal: controller.signal }), code("cancelled"));
  assert.ok(f.stores.get(videoBucket).has(block.url));
});
