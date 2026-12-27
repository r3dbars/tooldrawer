import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { cachedPart, directWorker, modelPart } from "../scripts/flux-delivery.mjs";
import { startFluxPreview } from "../scripts/flux-preview.mjs";

const asset = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const { revision, files } = JSON.parse(asset("manifest.json"));
const block = 4 * 1024 ** 2;
const hash = bytes => createHash("sha256").update(bytes).digest("base64");
const target = (name, index) => "/flux/files/" + name + "?part=" + index;
const same = { "sec-fetch-site": "same-origin" };

function keep(t, server) {
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

function send(port, path, headers = same, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", path, port, headers, method }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", part => { body += part; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

test("every pinned byte is reachable only in a bounded part, including offsets above 4 GiB", () => {
  assert.equal(Object.keys(files).length, 5);
  let bytes = 0;
  for (const [name, pin] of Object.entries(files)) {
    let offset = 0;
    for (const [index, digest] of pin.parts.entries()) {
      assert.match(digest, /^[a-zA-Z0-9+/]{43}=$/);
      const part = modelPart(target(name, index), files);
      assert.deepEqual(part, { name, index, start: offset, size: Math.min(block, pin.bytes - offset), total: pin.bytes });
      offset += part.size;
    }
    assert.equal(offset, pin.bytes);
    assert.equal(modelPart(target(name, pin.parts.length), files), null);
    bytes += offset;
  }
  assert.equal(bytes, 15975635268);
});

test("cache reads check file size, exact slice and hash, never repairing the native copy", async t => {
  const directory = mkdtempSync(join(tmpdir(), "flux-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = Buffer.from("sample");
  const pin = { bytes: input.length, sha256: createHash("sha256").update(input).digest("hex"), parts: [hash(input)] };
  const path = join(directory, pin.sha256);
  const part = { index: 0, start: 0, size: input.length };
  await assert.rejects(cachedPart(pin, part, directory), { code: "ENOENT" });
  writeFileSync(path, input);
  assert.deepEqual(await cachedPart(pin, part, directory), input);
  writeFileSync(path, "damage");
  await assert.rejects(cachedPart(pin, part, directory), /block/);
  assert.equal(readFileSync(path, "utf8"), "damage");
  writeFileSync(path, "short");
  await assert.rejects(cachedPart(pin, part, directory), /size/);
});

test("preview preserves the original worker, isolates cache routes and drops POSTs", async t => {
  const seen = [];
  const site = createServer((req, res) => {
    seen.push([req.url, req.headers]);
    res.end("local site");
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const loads = [];
  const server = await startFluxPreview({
    port: 0, sitePort: keep(t, site),
    load(pin, part) {
      loads.push({ pin, part });
      return Buffer.from("passed");
    },
  });
  const port = keep(t, server);
  assert.equal(server.address().address, "127.0.0.1");
  assert.equal((await send(port, "/flux/engine.js")).body, asset("engine.js"));
  assert.deepEqual(JSON.parse((await send(port, "/flux/manifest.json")).body), { revision, files });
  assert.equal((await send(port, "/flux/shapes.json")).body, asset("shapes.json"));
  const name = Object.keys(files)[0], path = target(name, 0);
  for (const headers of [{}, { "sec-fetch-site": "cross-site" }, { ...same, host: "example.com" },
    { ...same, origin: "https://example.com" }])
    assert.equal((await send(port, path, headers)).status, 403);
  for (const invalid of [target(name, "-1"), target(name, "00"), target(name, 99999),
    path + "&part=0", path + "&prompt=private", path.replace("?part=0", ""), target("../secret", 0),
    target("other/file", 0), target("%2e%2e/file", 0)])
    assert.equal((await send(port, invalid)).status, 416);
  assert.equal((await send(port, path, { ...same, range: "bytes=0-" })).status, 416);
  assert.equal((await send(port, "/api/events", same, "POST")).status, 204);
  assert.equal((await send(port, path, same, "PUT")).status, 405);
  assert.deepEqual(loads, []);
  const reply = await send(port, path);
  assert.deepEqual([reply.status, reply.body, reply.headers["cache-control"]], [200, "passed", "no-store"]);
  assert.deepEqual(loads, [{ pin: files[name], part: modelPart(path, files) }]);
  const page = "/generate-image?td_probe=audit";
  assert.equal((await send(port, page, { cookie: "private", authorization: "private" })).body, "local site");
  assert.equal(seen.length, 1);
  const [[url, headers]] = seen;
  assert.equal(url, page);
  assert.equal(headers.host, "127.0.0.1:" + port);
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
  assert.equal(headers["x-tooldrawer-probe"], "audit");
  assert.equal(headers["x-tooldrawer-flux"], "local");
  assert.match((await send(port, "/art/tools/generate-image.svg")).body, /<svg/);
  assert.match(headers["x-tooldrawer-qa-run"], /^[a-z0-9]{10}$/);
});

const origin = "http://127.0.0.1:60948";
function worker(source, network, extra = {}) {
  const context = vm.createContext({
    self: { location: { origin } }, fetch: network, Response, AbortController, setTimeout, clearTimeout,
    Uint8Array, btoa, crypto: webcrypto, performance, postMessage() {}, ...extra,
  });
  vm.runInContext(source, context);
  return context;
}

test("opt-in worker requests exactly one pinned range without forwarding user data", async t => {
  const port = keep(t, await startFluxPreview({ port: 0, direct: true }));
  const engine = (await send(port, "/flux/engine.js")).body;
  const name = "transformer/diffusion_pytorch_model.safetensors";
  const index = files[name].parts.length - 1;
  const path = target(name, index);
  assert.equal((await send(port, path)).status, 403);
  const { start, size, total } = modelPart(path, files);
  const calls = [];
  const context = worker(engine, async (url, options) => {
    calls.push({ url, options });
    return new Response(new Uint8Array(size), {
      status: 206, headers: { "Content-Range": `bytes ${start}-${total - 1}/${total}` },
    });
  });
  const get = vm.runInContext("fetch", context);
  for (const url of [origin + path + "&prompt=private", "https://example.com" + path, origin + target(name, index + 1)])
    await assert.rejects(get(url), /Invalid model request/);
  const response = await get(origin + path, { headers: { secret: "private" }, body: "private" });
  assert.equal((await response.arrayBuffer()).byteLength, size);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/" + revision + "/" + name);
  assert.deepEqual({ ...options.headers }, { Range: `bytes=${start}-${total - 1}` });
  assert.deepEqual([options.credentials, options.referrerPolicy, options.cache, options.body],
    ["omit", "no-referrer", "no-store", undefined]);
});

test("ignored, mismatched, truncated and oversized upstream responses fail closed", async () => {
  const name = "demo/file";
  const code = directWorker("", { revision, files: { [name]: { bytes: block + 3 } } });
  const range = { "content-range": `bytes ${block}-${block + 2}/${block + 3}` };
  let cancelled = 0;
  for (const response of [
    new Response(new ReadableStream({ cancel() { cancelled++; } }, { highWaterMark: 0 })),
    new Response("abc", { status: 206 }),
    new Response("abc", { status: 206, headers: { "content-range": "bytes 0-2/3" } }),
    new Response("abc", { status: 206, headers: { ...range, "content-length": "4" } }),
    new Response("ab", { status: 206, headers: range }),
    new Response("abcd", { status: 206, headers: range }),
  ]) {
    const context = worker(code, async () => response);
    await assert.rejects(vm.runInContext("fetch", context)(origin + target(name, 1)), /Retry to resume/);
  }
  assert.equal(cancelled, 1);
});

test("real worker resumes at the failed block and repairs only corrupt bytes with a mock upstream and OPFS", async () => {
  const name = "demo/file", prompt = "A blue bird in a tree";
  const chunks = [new Uint8Array(block).fill(7), Uint8Array.of(1, 2, 3)];
  const total = block + 3;
  const manifest = { revision, files: { [name]: { bytes: total, parts: chunks.map(hash), sha256: "a".repeat(64) } } };
  const stored = new Uint8Array(total);
  let size = 0, closed = 0, bad = true;
  const handle = {
    getFile: () => ({ size }),
    createSyncAccessHandle: () => ({
      getSize: () => size,
      read(view, { at }) {
        view.set(stored.subarray(at, at + view.length));
        return view.length;
      },
      write(view, { at }) {
        stored.set(view, at);
        size = Math.max(size, at + view.length);
        return view.length;
      },
      flush() {},
      close() { closed++; },
    }),
  };
  const navigator = {
    gpu: { requestAdapter: () => ({ limits: { maxBufferSize: 2 ** 31, maxStorageBufferBindingSize: 2 ** 31 } }) },
    storage: {
      getDirectory: () => ({ getDirectoryHandle: () => ({ getFileHandle: () => handle, removeEntry() {} }) }),
      estimate: () => ({ usage: size, quota: total }),
    },
  };
  const parts = [];
  const network = async (url, options) => {
    assert.ok(!JSON.stringify([url, options]).includes(prompt));
    if (url === origin + "/flux/manifest.json") return Response.json(manifest);
    const range = options.headers.Range.slice(6);
    const index = range === "0-4194303" ? 0 : 1;
    parts.push(index);
    const bytes = bad && index === 1 ? new Uint8Array(3) : chunks[index];
    return new Response(bytes, { status: 206, headers: { "content-range": `bytes ${range}/${total}` } });
  };
  const context = worker(directWorker(asset("engine.js"), manifest), network, { navigator });
  let generated = 0;
  context.generate = input => {
    assert.equal(input, prompt);
    generated++;
  };
  const job = { action: "generate", prompt, allowDownload: true };
  await context.prepare({ action: "inspect" });
  assert.deepEqual(parts, []);
  await assert.rejects(context.prepare(job), /verification/);
  assert.deepEqual([size, generated, closed], [block, 0, 1]);
  assert.deepEqual(parts, [0, 1]);
  bad = false;
  await context.prepare(job);
  assert.deepEqual(parts, [0, 1, 1]);
  assert.deepEqual(stored.subarray(block), chunks[1]);
  await context.prepare(job);
  assert.deepEqual(parts, [0, 1, 1]);
  stored[0] = 0;
  await context.prepare(job);
  assert.deepEqual(parts, [0, 1, 1, 0]);
  assert.equal(stored[0], 7);
  assert.deepEqual([size, generated, closed], [total, 3, 4]);
});

test("a stalled range aborts without exposing a remote error or starting another request", async () => {
  const name = "demo/file";
  const code = directWorker("", { revision, files: { [name]: { bytes: block + 3 } } });
  let requests = 0, timeout, delay;
  const context = worker(code, (_url, { signal }) => new Promise((_resolve, reject) => {
    requests++;
    signal.addEventListener("abort", () => reject(Error("private")));
  }), { setTimeout(fn, ms) { timeout = fn; delay = ms; } });
  const pending = vm.runInContext("fetch", context)(origin + target(name, 1));
  assert.equal(delay, 12000);
  timeout();
  await assert.rejects(pending, e => /Retry to resume/.test(e.message) && !e.message.includes("private"));
  assert.equal(requests, 1);
});

test("local saturation is bounded and a missing cache never falls through to another host", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let attempts = 0;
  const port = keep(t, await startFluxPreview({
    port: 0,
    async load() {
      if (++attempts === 4) started.resolve();
      await release.promise;
      throw Object.assign(Error("private"), { code: "ENOENT" });
    },
  }));
  const path = target(Object.keys(files)[0], 0);
  const running = Array.from({ length: 4 }, () => send(port, path));
  await started.promise;
  const busy = await send(port, path);
  release.resolve();
  assert.equal(busy.status, 503);
  assert.equal(attempts, 4);
  for (const reply of await Promise.all(running)) assert.deepEqual([reply.status, reply.body], [404, ""]);
  assert.equal((await send(port, path)).status, 404);
  assert.equal(attempts, 5);
});
