// The local page server behind video editing. Every test runs a copy of the
// server beside a tiny stand-in runtime and stand-in models: no real download,
// browser or network beyond 127.0.0.1.
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const CORE = fileURLToPath(new URL("../src/core/", import.meta.url));
const RUNTIME = ["inter.woff2", "agent.js", "worker.js", "transformers.min.js", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];
const ONE = "https://models.example/one.onnx", TWO = "https://models.example/two.onnx";

async function setup(t, videoModel, models = [{ url: ONE, sha256: "a", bytes: 5 }, { url: TWO, sha256: "b", bytes: 3 }], place = "") {
  const root = await mkdtemp(path.join(os.tmpdir(), "td-video-server-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, place), core = path.join(dir, "core"), runtime = path.join(dir, "video-runtime");
  await mkdir(core, { recursive: true });
  await mkdir(runtime);
  await writeFile(path.join(dir, "package.json"), '{"type":"module"}');
  for (const name of ["video-server.mjs", "errors.mjs"]) await copyFile(path.join(CORE, name), path.join(core, name));
  await writeFile(path.join(core, "video-assets.mjs"),
    "export const VIDEO_MODELS = [], hooks = {}; export const announceVideoModels = async () => {}; export const videoModel = (...args) => hooks.videoModel(...args);");
  for (const name of RUNTIME) await writeFile(path.join(runtime, name), "/* " + name + " */ self.ran = true;");
  await writeFile(path.join(dir, "secret.txt"), "private");
  const stub = await import(pathToFileURL(path.join(core, "video-assets.mjs")));
  stub.VIDEO_MODELS.push(...models);
  stub.hooks.videoModel = videoModel ?? (async ({ url }) => ({ path: null, bytes: Buffer.from(url === ONE ? "first" : "two") }));
  const { startVideoServer } = await import(pathToFileURL(path.join(core, "video-server.mjs")));
  const start = async options => {
    const server = await startVideoServer(options);
    t.after(() => server.close());
    return server;
  };
  return { dir, runtime, start };
}

// Sends the path exactly as given. fetch() would tidy "..", and set its own Host.
const raw = (url, target, { method = "GET", headers, body } = {}) => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(url);
  const req = request({ hostname, port, path: target, method, headers }, res => {
    const parts = [];
    res.on("data", part => parts.push(part));
    res.on("error", reject);
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
  });
  req.on("error", reject);
  req.end(body);
});

const until = async check => {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("waited too long");
};

test("serves the page and the runtime from an isolated, secret loopback address", async t => {
  const { start } = await setup(t);
  const { url, error } = await start(), other = await start();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}\/$/);
  assert.notEqual(new URL(url).pathname, new URL(other.url).pathname);
  const page = await fetch(url);
  assert.match(await page.text(), /<input type="file"/);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  for (const name of RUNTIME) {
    const response = await fetch(url + name + "?v=build");
    assert.equal(response.status, 200, name);
    assert.match(await response.text(), new RegExp(name.replaceAll(".", "\\.")));
    assert.equal(response.headers.get("content-type"), name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".woff2") ? "font/woff2" : "text/javascript; charset=utf-8");
    // Workers and threads need these on their own responses too.
    assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  }
  const policy = page.headers.get("content-security-policy");
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /'wasm-unsafe-eval'/);
  const sources = policy.match(/https?:\/\/[^\s;]+/g);
  assert.ok(sources.length);
  assert.deepEqual([...new Set(sources)], [url], "the only address the page may reach is its own folder");
  assert.doesNotMatch(policy, /\*|'self'|https:/);
  assert.equal(error(), null);
});

test("answers nothing outside the exact list", async t => {
  let asked = 0;
  const { start } = await setup(t, async () => { asked++; return { path: null, bytes: Buffer.from("first") }; });
  const { url, error } = await start();
  const base = new URL(url).pathname, secret = base.slice(1, -1);
  const wrong = "/" + (secret[0] === "A" ? "B" : "A") + secret.slice(1) + "/";
  for (const target of [
    "/", "/agent.js", "/favicon.ico", "/" + secret, wrong, wrong + "agent.js", wrong + "model/0", "//" + secret + "/", url,
    base + "../secret.txt", base + "%2e%2e/secret.txt", base + "..%2fsecret.txt", base + "../core/errors.mjs", base + "./agent.js",
    base + "/agent.js", base + "agent.js/", base + "AGENT.JS", base + "agent%2ejs", base + "..\\secret.txt", base + "secret.txt",
    base + "constructor", base + "__proto__", base + "model/", base + "model/2", base + "model/-1", base + "model/00", base + "model/1.0",
    base + "model/length", base + "model/9999999", base + "model/0/x", base + "model/" + encodeURIComponent(ONE),
  ]) {
    const { status, body } = await raw(url, target);
    assert.equal(status, 404, target);
    assert.equal(body, "", target);
  }
  assert.equal(asked, 0);
  assert.equal(error(), null);
});

test("refuses another host name, other methods and any upload", async t => {
  const { start } = await setup(t);
  const { url, error } = await start();
  const { pathname, port } = new URL(url);
  for (const host of ["evil.example", "localhost:" + port, "127.0.0.1", "127.0.0.1:1"]) {
    assert.equal((await raw(url, pathname, { headers: { host } })).status, 404, host);
  }
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"]) {
    assert.equal((await raw(url, pathname, { method })).status, 405, method);
  }
  assert.equal((await raw(url, pathname, { method: "POST", body: "video" })).status, 405);
  assert.equal((await raw(url, pathname, { headers: { "content-length": 5 }, body: "video" })).status, 400);
  assert.equal((await raw(url, pathname, { headers: { "transfer-encoding": "chunked" }, body: "video" })).status, 400);
  assert.equal((await raw(url, pathname)).status, 200, "still serving");
  assert.equal(error(), null);
});

test("prepares each model once and serves it from a file or from memory", async t => {
  const calls = [];
  const big = Buffer.alloc(9 * 2 ** 20 + 7);
  for (let i = 0; i < big.length; i += 4093) big[i] = i % 251;
  const onProgress = () => {};
  const { dir, start } = await setup(t, async (model, options) => {
    calls.push([model.url, options]);
    if (model.url === TWO) return { path: null, bytes: Buffer.from("two") };
    const file = path.join(dir, "big.bin");
    await writeFile(file, big);
    return { path: file };
  }, [{ url: ONE, sha256: "a", bytes: big.length }, { url: TWO, sha256: "b", bytes: 3 }]);
  const { url, error } = await start({ offline: true, onProgress });
  const bodies = await Promise.all([0, 0, 1].map(async i => {
    const response = await fetch(url + "model/" + i);
    assert.equal(response.status, 200);
    const body = Buffer.from(await response.arrayBuffer());
    assert.equal(Number(response.headers.get("content-length")), body.length);
    return body;
  }));
  assert.ok(bodies[0].equals(big));
  assert.ok(bodies[1].equals(big));
  assert.equal(bodies[2].toString(), "two");
  assert.deepEqual(calls.map(([address]) => address).sort(), [ONE, TWO]);
  for (const [, options] of calls) {
    assert.equal(options.offline, true);
    assert.equal(options.onProgress, onProgress);
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.equal(error(), null);
});

test("the worker's pinned downloads go through this server and nothing else changes", async t => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const { start } = await setup(t, async ({ url }) => {
    if (url === TWO) await waiting;
    return { path: null, bytes: Buffer.from(url === ONE ? "first" : "two") };
  });
  const { url } = await start();
  const code = await (await fetch(url + "worker.js")).text();
  const seen = [];
  const worker = vm.createContext({
    AbortController, caches: { open() {} },
    fetch: (input, init) => { seen.push([String(input), init]); return fetch(input, init); },
  });
  worker.self = worker;
  vm.runInContext(code, worker);
  assert.equal(worker.ran, true, "the worker's own code still runs");
  assert.equal(worker.caches, undefined, "the browser keeps no second copy");

  assert.equal(await (await worker.fetch(ONE, { headers: { Range: "bytes=0-" } })).text(), "first");
  assert.equal(await (await worker.fetch(new URL(ONE))).text(), "first");
  assert.equal(await (await worker.fetch(new Request(ONE))).text(), "first");
  assert.ok(seen.every(([address]) => address === url + "model/0"));

  // Any address that is not an exact match is left alone, for the page policy to block.
  seen.length = 0;
  const options = { method: "GET" };
  await worker.fetch(url + "agent.js?" + ONE, options);
  assert.deepEqual(seen, [[url + "agent.js?" + ONE, options]]);

  // The worker's 12 second limit must not end a download Node is still making.
  const timer = new AbortController();
  const slow = worker.fetch(TWO, { signal: timer.signal });
  timer.abort(Object.assign(Error("Model download timed out"), { code: "timeout" }));
  await new Promise(resolve => setTimeout(resolve, 30));
  const cancel = new AbortController();
  const cancelled = worker.fetch(TWO, { signal: cancel.signal });
  cancel.abort(Error("cancelled"));
  await assert.rejects(cancelled, /cancelled/);
  release();
  assert.equal(await (await slow).text(), "two");
});

test("keeps the first model failure for the caller and tells the worker not to retry", async t => {
  let calls = 0;
  const first = Object.assign(Error("No connection for the speech model."), { code: "network_error" });
  const { start } = await setup(t, ({ url }) => {
    calls++;
    if (url === ONE) throw first;
    return Promise.reject(Error("second"));
  });
  const { url, error } = await start();
  assert.equal(error(), null);
  for (const i of [0, 1, 0]) {
    const response = await fetch(url + "model/" + i);
    assert.equal(response.status, 424);
    assert.equal(await response.text(), "", "no detail reaches the page");
  }
  assert.equal(calls, 2);
  assert.equal(error(), first);
});

test("refuses a saved model whose size is no longer right", async t => {
  const { dir, start } = await setup(t, async ({ url }) => {
    if (url === TWO) return { path: null, bytes: Buffer.from("wrong size") };
    await writeFile(path.join(dir, "cut.bin"), "cut");
    return { path: path.join(dir, "cut.bin") };
  });
  const { url, error } = await start();
  assert.equal((await fetch(url + "model/0")).status, 424);
  assert.equal(error().code, "cache_error");
  assert.equal((await fetch(url + "model/1")).status, 424);
  assert.equal(error().code, "cache_error", "the first failure stays");
});

test("close stops a model download, open transfers and the port", async t => {
  let aborted = false;
  const size = 64 * 2 ** 20;
  const { dir, start } = await setup(t, async ({ url }, { signal }) => {
    if (url === TWO) {
      return new Promise((_, reject) => signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }));
    }
    await writeFile(path.join(dir, "big.bin"), Buffer.alloc(size));
    return { path: path.join(dir, "big.bin") };
  }, [{ url: ONE, sha256: "a", bytes: size }, { url: TWO, sha256: "b", bytes: 3 }]);
  const server = await start();
  const transfer = await fetch(server.url + "model/0"); // Headers only. The body is left unread.
  const download = fetch(server.url + "model/1").then(() => "answered", () => "dropped");
  await new Promise(resolve => setTimeout(resolve, 30));
  const closing = server.close();
  assert.equal(server.close(), closing, "closing twice is one close");
  await closing;
  assert.equal(aborted, true);
  assert.equal(await download, "dropped");
  await assert.rejects(transfer.arrayBuffer());
  await assert.rejects(fetch(server.url));
  assert.equal(server.error(), null, "stopping is not a model failure");
});

test("a browser that leaves mid-transfer is not a failure, and the model stays ready", async t => {
  const size = 64 * 2 ** 20;
  let calls = 0;
  const { dir, start } = await setup(t, async () => {
    calls++;
    await writeFile(path.join(dir, "big.bin"), Buffer.alloc(size));
    return { path: path.join(dir, "big.bin") };
  }, [{ url: ONE, sha256: "a", bytes: size }]);
  const { url, error } = await start();
  const leave = new AbortController();
  await fetch(url + "model/0", { signal: leave.signal });
  leave.abort();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(error(), null);
  assert.equal((await (await fetch(url + "model/0")).arrayBuffer()).byteLength, size);
  assert.equal(calls, 1);
});

test("the caller's signal stops the server, before or after it starts", async t => {
  const { start } = await setup(t, (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  await assert.rejects(start({ signal: AbortSignal.abort(Error("cancelled")) }), /cancelled/);
  const early = new AbortController();
  const starting = start({ signal: early.signal });
  early.abort(Error("cancelled"));
  await assert.rejects(starting, /cancelled/);
  const stop = new AbortController();
  const server = await start({ signal: stop.signal });
  const pending = fetch(server.url + "model/0").then(() => "answered", () => "dropped");
  await new Promise(resolve => setTimeout(resolve, 30));
  stop.abort();
  assert.equal(await pending, "dropped");
  await until(() => fetch(server.url).then(() => false, () => true));
  assert.equal(server.error(), null);
});

test("a package without its built runtime says so before anything starts", async t => {
  for (const [place, hint] of [["", "Run `npm run build:video-cli`."], ["node_modules/tooldrawer/src", "Reinstall the tooldrawer package."]]) {
    const { runtime, start } = await setup(t, undefined, undefined, place);
    await unlink(path.join(runtime, "transformers.min.js"));
    await assert.rejects(start(), { code: "runtime_missing", errCode: "module_load_failed", message: /transformers\.min\.js/, hint });
  }
});
