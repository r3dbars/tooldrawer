import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { serve } from "./preview.mjs";
import { variationWorker } from "./worker-source.mjs";

const host = "127.0.0.1:60948";
const page = "/prototypes/flux-variations/index.html?td_probe=audit";
function get(url, code = 200, method = "GET", hostname = host) {
  let result;
  serve({ headers: { host: hostname }, method, url }, {
    writeHead(status, headers) {
      assert.equal(status, code, url);
      if (status === 200) assert.equal(headers["Cache-Control"], "no-store");
      return this;
    },
    end(body) { result = body?.toString(); },
  });
  return result;
}

test("only the audited page and local runtime are served, without binding a port", () => {
  assert.match(get(page), /Add reference/);
  for (const path of ["/", page.split("?")[0], "/flux/files/model", "/flux/engine.js",
    "/prototypes/flux-variations/preview.mjs", "/.git/config", "/src/worker/index.js"])
    get(path, 404);
  get(page, 404, "POST");
  get(page, 404, "GET", "example.com");
  for (const path of ["/prototypes/flux-variations/start.mjs", "/prototypes/flux-variations/panel.mjs",
    "/prototypes/flux-variations/variations.mjs", "/src/tools/controls.js", "/src/tools/image-composition.js",
    "/src/tools/upscale-model.json", "/flux/shapes.json", "/flux/edit.js", "/flux/kernels.js"])
    assert.ok(get(path).length > 0);
});

const source = get("/flux/variation-worker.js");
const revision = JSON.parse(get("/flux/manifest.json")).revision;
const request = { action: "generate", width: 512, height: 512, seed: 0, prompt: "Blue light",
  reference: new Blob(["synthetic"]), allowDownload: false, retain: false, revision };

test("private worker refuses invalid requests, stale pins and missing cache without model transfers", async () => {
  const messages = [], reads = [];
  const dir = { getFileHandle: () => ({ getFile: () => new Blob() }) };
  const navigator = {
    storage: { getDirectory: () => ({ getDirectoryHandle: () => dir }) },
    locks: { request: (_, __, fn) => fn({}) },
  };
  const context = { self: { location: { origin: "http://" + host } }, navigator, Blob,
    postMessage: message => messages.push(message),
    fetch(url) {
      reads.push(url);
      return { json: () => ({ revision, files: { item: { bytes: 1, parts: ["A".repeat(43) + "="] } } }) };
    },
  };
  vm.runInNewContext(source, context);
  async function send(change) {
    await context.self.onmessage({ data: { ...request, ...change } });
    return messages.pop();
  }
  for (const invalid of [{ seed: -1 }, { seed: 2 ** 32 }, { seed: null }, { reference: null },
    { prompt: " " }, { allowDownload: true }, { action: "remove" }])
    assert.equal((await send(invalid)).error, "Invalid variation request.");
  assert.match((await send({ revision: "stale" })).error, /revision/);
  assert.deepEqual(reads, []);
  assert.equal((await send({})).code, "needs_download");
  assert.deepEqual(reads, ["http://" + host + "/flux/manifest.json"]);
});

test("engine noise repeats for seed zero and differs across wraparound, with seed echoed on result", () => {
  assert.throws(() => variationWorker(source), /Review/);
  const noise = source.slice(source.indexOf("let seed = initialSeed"), source.indexOf('status("Preparing image…")'));
  const sample = vm.runInNewContext(`(initialSeed, N = 1, put = x => x) => { ${noise} return z; }`);
  assert.equal(sample(0).length, 128);
  assert.deepEqual(sample(0), sample(0));
  assert.notDeepEqual(sample(0), sample(0xffffffff));
  assert.notDeepEqual(sample(0), sample(1));
  assert.match(source, /grid, limit, picture, request.seed\)/);
  assert.match(source, /seed: initialSeed, blob,/);
});

test("a checked cache passes the prepared reference and seed to generation, damaged bytes cannot trigger repair", async () => {
  const bytes = Uint8Array.of(42);
  const part = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("base64");
  const messages = [], reads = [], generated = [];
  const file = {
    getFile: () => new Blob([bytes]),
    createSyncAccessHandle: () => ({
      getSize: () => bytes.length, read(view) { view.set(bytes); return bytes.length; },
      flush() {}, close() {},
    }),
  };
  const navigator = {
    storage: {
      getDirectory: () => ({ getDirectoryHandle: () => ({ getFileHandle: () => file }) }),
      estimate: () => ({ quota: 1024, usage: 1 }),
    },
    locks: { request: (_, __, fn) => fn({}) },
    gpu: { requestAdapter: () => ({ limits: { maxStorageBufferBindingSize: 2 ** 30, maxBufferSize: 2 ** 30 } }) },
  };
  const picture = { width: 16, height: 16 };
  const prepared = [];
  const context = vm.createContext({
    self: { location: { origin: "http://" + host }, importScripts(url) { reads.push(url); },
      fluxEdit: { prepare(blob) { prepared.push(blob); return picture; } } },
    navigator, Blob, btoa, crypto, performance,
    postMessage: message => messages.push(message),
    fetch(url) {
      reads.push(url);
      return { json: () => ({ revision, files: { item: { bytes: 1, parts: [part] } } }) };
    },
  });
  vm.runInContext(source, context);
  context.generate = (...args) => generated.push(args);
  await context.self.onmessage({ data: request });
  assert.equal(prepared[0], request.reference);
  assert.equal(generated.length, 1);
  assert.equal(generated[0][0], request.prompt);
  assert.equal(generated[0][5], picture);
  assert.equal(generated[0][6], 0);
  bytes[0]++;
  await context.self.onmessage({ data: request });
  assert.equal(messages.at(-1).code, "needs_download");
  assert.equal(generated.length, 1);
  assert.deepEqual(reads, Array(2).fill(["http://" + host + "/flux/manifest.json", "http://" + host + "/flux/edit.js"]).flat());
});
