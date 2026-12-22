// Reframe Video without the panel: the page module that does the work, the local
// command around it, its loopback server and its model cache. Chrome, the video
// and the models are stand-ins, so this says nothing about how a real video looks.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";
import { EXIT_CODES, networkError } from "../packages/tooldrawer/src/core/errors.mjs";
import { errorCode } from "../packages/tooldrawer/src/core/reasons.mjs";
import { prepareReframeModels, reframeCacheStatus, reframeModels } from "../packages/tooldrawer/src/core/reframe-assets.mjs";
import { startReframeServer } from "../packages/tooldrawer/src/core/reframe-server.mjs";
import { checkReframeFacts, insidePage, launchError, pageError, reframeVideo } from "../packages/tooldrawer/src/tools/reframe-video.mjs";

const AGENT = fileURLToPath(new URL("../src/tools/reframe-video/agent.js", import.meta.url));
const BASE = "http://127.0.0.1:4100/secret/";
const FACTS = {
  width: 1080, height: 1920, originalWidth: 1920, originalHeight: 1080, durationSec: 12.34567,
  shots: 3, speakerCuts: 2, layout: "mixed", wholePictureScenes: 1,
};
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(3 * 2 ** 20, 7)]);
const hash = (data, as = "hex") => createHash("sha256").update(data).digest(as);
const never = () => new Promise(() => {});

let dir, clip, cacheBefore;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "td-reframe-"));
  clip = path.join(dir, "interview.mov");
  await writeFile(clip, "a video");
  cacheBefore = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = path.join(dir, "cache");
});
afterEach(async () => {
  if (cacheBefore === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
  else process.env.TOOLDRAWER_CACHE_DIR = cacheBefore;
  await rm(dir, { recursive: true, force: true });
});

// A browser that records what happens to it. `startServer` may be the real one.
function stage({ work, made = MP4, size = made.length, launch, startServer, limitMs } = {}) {
  const seen = { closed: 0, serverClosed: 0 }, heard = {}, bound = {};
  const page = {
    on: (name, fn) => { heard[name] = fn; },
    exposeFunction: async (name, fn) => { bound[name] = fn; },
    goto: async (url) => { seen.url = url; },
    locator: () => ({ setInputFiles: async (file) => { seen.input = file; } }),
    evaluate: async (_fn, options) => {
      if (!options) return;
      seen.options = options;
      return work ? work({ heard, bound, seen }) : { facts: FACTS, size };
    },
    waitForEvent: async () => ({ path: async () => {
      const file = path.join(dir, "download.tmp");
      await writeFile(file, made);
      return file;
    } }),
  };
  const context = {
    on: (name, fn) => { heard[name] = fn; },
    route: async (_match, fn) => { seen.route = fn; },
    pages: () => [page],
    close: async () => { seen.closed++; heard.close?.(); },
  };
  return { seen, parts: {
    limitMs,
    chromium: { launchPersistentContext: async (profile, options) => {
      Object.assign(seen, { profile, launch: options });
      return launch ? launch(context) : context;
    } },
    startReframeServer: async (options) => {
      seen.server = options;
      const server = await startServer?.(options);
      return { url: server?.url ?? BASE, close: async () => { seen.serverClosed++; await server?.close(); } };
    },
  } };
}

// Small synthetic models under made-up pins.
function pins() {
  const big = Buffer.alloc(9 * 2 ** 20 + 5, 3), small = Buffer.from("small model");
  big.fill(4, 4 * 2 ** 20);
  const pin = (bytes) => ({
    bytes: bytes.length, sha256: hash(bytes),
    parts: Array.from({ length: Math.ceil(bytes.length / 2 ** 22) }, (_, i) => hash(bytes.subarray(i * 2 ** 22, (i + 1) * 2 ** 22), "base64")),
  });
  return { big, small, origins: {
    faces: { revision: "a".repeat(40), repo: "example/faces", files: { "onnx/model.onnx": pin(big) } },
    voices: { revision: "b".repeat(40), files: { "voice.onnx": pin(small) } },
  } };
}
const FACES = `https://huggingface.co/example/faces/resolve/${"a".repeat(40)}/onnx/model.onnx`;
const VOICES = `https://huggingface.co/onnx-community/voices/resolve/${"b".repeat(40)}/voice.onnx`;

async function fakeRuntime(names) {
  const folder = path.join(dir, "runtime");
  await mkdir(folder);
  for (const name of names) await writeFile(path.join(folder, name), `/* ${name} */ self.ran = true;`);
  return folder;
}
const ALL = ["reframe-agent.js", "reframe-worker.js", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];

describe("reframe video command", () => {
  it("refuses bad options and output paths before opening anything", async () => {
    const { seen, parts } = stage();
    const taken = path.join(dir, "taken.mp4"), same = path.join(dir, "same.mp4");
    await writeFile(taken, "kept");
    await link(clip, same);
    for (const [options, message] of [
      [{ mode: "follow" }, /mode must be auto, split or fit/],
      [{ mode: null }, /mode must be auto, split or fit/],
      [{ mode: ["fit"] }, /mode must be auto, split or fit/],
      [{ offline: "true" }, /offline must be true or false/],
      [{ overwrite: 1 }, /overwrite must be true or false/],
      [{ outputPath: path.join(dir, "out.mov") }, /saves MP4 files, not MOV/],
      [{ outputPath: taken }, /already exists/],
      [{ outputPath: same, overwrite: true }, /is the input file/],
      [{ inputPath: path.join(dir, "gone.mp4") }, /File not found/],
      [{ inputPath: undefined }, /path is required/],
    ]) {
      await assert.rejects(reframeVideo({ inputPath: clip, ...options }, parts),
        (error) => error.exitCode === EXIT_CODES.INPUT && message.test(error.message), JSON.stringify(options));
    }
    assert.equal(seen.launch, undefined);
    assert.equal(await readFile(taken, "utf8"), "kept");
    assert.equal(await readFile(clip, "utf8"), "a video");
  });

  it("never replaces the input, even with overwrite", async () => {
    const { parts } = stage(), input = path.join(dir, "talk.mp4");
    await writeFile(input, "a video");
    await assert.rejects(reframeVideo({ inputPath: input, outputPath: input, overwrite: true }, parts), /is the input file/);
    assert.equal(await readFile(input, "utf8"), "a video");
  });

  it("saves a checked MP4 beside the input and closes everything", async () => {
    const { seen, parts } = stage({ work: async ({ bound }) => {
      for (const fraction of [0, 0.5, 0.9]) await bound.tooldrawerProgress(fraction);
      return { facts: { ...FACTS, extra: "dropped" }, size: MP4.length };
    } });
    const events = [], result = await reframeVideo({ inputPath: clip, onProgress: (event) => events.push(event) }, parts);
    const saved = path.join(dir, "interview-vertical.mp4");
    assert.deepEqual(result, {
      tool: "reframe-video", inputPath: clip, path: saved, ...FACTS, durationSec: 12.346, bytes: MP4.length, sha256: hash(MP4),
    });
    assert.deepEqual(await readFile(saved), MP4);
    assert.equal(seen.input, clip);
    assert.deepEqual(seen.options, { agent: `${BASE}reframe-agent.js`, options: { mode: "auto" } });
    assert.deepEqual([seen.server.mode, seen.server.offline], ["auto", false]);
    assert.deepEqual([seen.closed, seen.serverClosed], [1, 1]);
    assert.deepEqual(events.filter(({ stage }) => stage === "edit").map(({ message }) => message),
      ["Opening the video", "Finding scenes and people", "Making the vertical video"]);
    assert.equal(events.at(-1).progress, 1);
  });

  it("opens installed Chrome with an empty profile and no way out", async () => {
    const { seen, parts } = stage();
    await reframeVideo({ inputPath: clip }, parts);
    assert.equal(seen.profile, "");
    const { channel, headless, chromiumSandbox, serviceWorkers, args } = seen.launch;
    assert.deepEqual({ channel, headless, chromiumSandbox, serviceWorkers }, { channel: "chrome", headless: true, chromiumSandbox: true, serviceWorkers: "block" });
    assert.ok(args.includes("--no-proxy-server"));
    assert.ok(args.includes("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost , EXCLUDE [::1]"));
    const asked = async (url) => {
      let answer;
      await seen.route({ request: () => ({ url: () => url }), continue: async () => { answer = "sent"; }, abort: async () => { answer = "blocked"; } });
      return answer;
    };
    assert.equal(await asked(`${BASE}reframe-worker.js`), "sent");
    for (const url of ["https://example.com/", FACES, "http://127.0.0.1:4100/elsewhere"]) assert.equal(await asked(url), "blocked", url);
  });

  it("refuses a server that is not on this computer", async () => {
    const { parts } = stage({ startServer: async () => ({ url: "http://192.0.2.1:80/secret/", close: async () => {} }) });
    await assert.rejects(reframeVideo({ inputPath: clip }, parts), /Could not start the local video reframer/);
  });

  it("saves nothing when the page fails, returns nonsense or cuts the file short", async () => {
    for (const [options, check] of [
      [{ work: async () => ({ failure: { message: "This video is already vertical. Choose a wide one.", code: "unsupported_format", plain: true } }) },
        (error) => error.exitCode === EXIT_CODES.INPUT && /already vertical/.test(error.message)],
      [{ work: async () => ({ facts: { ...FACTS, shots: 0 }, size: MP4.length }) }, /did not come out right/],
      [{ size: MP4.length + 1 }, /did not come out right/],
      [{ made: Buffer.from("not a video at all") }, /did not come out right/],
      [{ launch: async () => { throw Error("Chromium distribution 'chrome' is not found at /example"); } },
        (error) => error.exitCode === EXIT_CODES.UNSUPPORTED],
      [{ work: async ({ heard }) => { heard.crash(); return never(); } }, /Chrome stopped/],
      [{ work: never, limitMs: 20 }, /took too long/],
    ]) {
      const { seen, parts } = stage(options);
      await assert.rejects(reframeVideo({ inputPath: clip }, parts), check);
      assert.equal(existsSync(path.join(dir, "interview-vertical.mp4")), false);
      assert.equal(seen.closed, options.launch ? 0 : 1);
    }
    assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith(".tmp") && name !== "download.tmp"), []);
  });

  it("ends the job when a model cannot be had, or when the caller stops it", async () => {
    const offline = stage({ work: async ({ seen }) => { seen.server.onFailure(networkError("No model.")); return never(); } });
    await assert.rejects(reframeVideo({ inputPath: clip }, offline.parts), { exitCode: EXIT_CODES.NETWORK, message: "No model." });
    const caller = new AbortController();
    const stopped = stage({ work: async () => { caller.abort(Error("stopped by the caller")); return never(); } });
    await assert.rejects(reframeVideo({ inputPath: clip, signal: caller.signal }, stopped.parts), /stopped by the caller/);
    for (const { seen } of [offline, stopped]) assert.deepEqual([seen.closed, seen.serverClosed], [1, 1]);
    assert.equal(existsSync(path.join(dir, "interview-vertical.mp4")), false);
  });

  it("--mode fit runs offline on an empty cache and never asks for a model", async (t) => {
    const runtime = await fakeRuntime(["reframe-agent.js"]), real = globalThis.fetch, asked = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
      asked.push(String(url));
      return real(url, init);
    });
    const fit = { ...FACTS, shots: 1, speakerCuts: 0, layout: "fit" };
    const { seen, parts } = stage({
      startServer: (options) => startReframeServer({ ...options, runtimeDirs: [runtime] }),
      work: async ({ seen }) => {
        assert.equal((await real(seen.url + "reframe-agent.js")).status, 200);
        for (const { name } of await reframeModels()) assert.equal((await real(seen.url + "models/" + name)).status, 404, name);
        return { facts: fit, size: MP4.length };
      },
    });
    const result = await reframeVideo({ inputPath: clip, mode: "fit", offline: true }, parts);
    assert.equal(result.path, path.join(dir, "interview-vertical.mp4"));
    assert.deepEqual([result.layout, result.shots, result.speakerCuts], ["fit", 1, 0]);
    assert.deepEqual(seen.options.options, { mode: "fit" });
    assert.deepEqual(asked, []);
    assert.equal(existsSync(process.env.TOOLDRAWER_CACHE_DIR), false, "nothing was put in the cache");
  });
});

describe("reframe video errors and facts", () => {
  it("accepts only facts that can be true, in a fixed order", () => {
    assert.deepEqual(Object.keys(checkReframeFacts({ plan: {}, ...FACTS })), Object.keys(FACTS));
    assert.equal(checkReframeFacts({ ...FACTS, width: 720, height: 1280 }).width, 720);
    for (const bad of [
      undefined, null, {}, { width: 1920, height: 1080 }, { width: 0, height: 0 }, { originalWidth: 0 }, { durationSec: 0 },
      { durationSec: NaN }, { durationSec: "12" }, { shots: 0 }, { shots: 1.5 }, { speakerCuts: -1 }, { wholePictureScenes: undefined },
      { layout: "single" }, { layout: undefined },
    ]) assert.throws(() => checkReframeFacts(bad && Object.keys(bad).length ? { ...FACTS, ...bad } : bad), /did not come out right/, JSON.stringify(bad));
  });

  it("gives each page failure a fixed exit code", () => {
    for (const [code, exit] of [
      ["too_large", EXIT_CODES.INPUT], ["unsupported_format", EXIT_CODES.INPUT], ["decode_failed", EXIT_CODES.INPUT], ["invalid_input", EXIT_CODES.INPUT],
      ["not_supported", EXIT_CODES.UNSUPPORTED], ["wasm_unsupported", EXIT_CODES.UNSUPPORTED],
      ["http_503", EXIT_CODES.NETWORK], ["fetch_failed", EXIT_CODES.NETWORK], ["stalled", EXIT_CODES.NETWORK],
      ["encode_failed", EXIT_CODES.ERROR], ["worker_crashed", EXIT_CODES.ERROR], [undefined, EXIT_CODES.ERROR],
    ]) assert.equal(pageError({ message: "Words for people.", code, plain: true }).exitCode, exit, code);
    assert.equal(errorCode(pageError({ message: "x", code: "encode_failed", plain: true })), "encode_failed");
    const raw = pageError({ message: "TypeError: x is undefined", code: "worker_failed" });
    assert.equal(raw.message, "Could not reframe this video.");
    assert.equal(raw.cause, "TypeError: x is undefined");
    assert.equal(pageError().exitCode, EXIT_CODES.ERROR);
  });

  it("tells a missing Chrome from one that will not start", () => {
    const missing = launchError(Error("Chromium distribution 'chrome' is not found at /example"));
    assert.equal(missing.exitCode, EXIT_CODES.UNSUPPORTED);
    assert.match(missing.hint, /google\.com\/chrome/);
    const broken = launchError(Error("Target closed"));
    assert.deepEqual([broken.exitCode, errorCode(broken)], [EXIT_CODES.ERROR, "worker_failed"]);
  });

  it("lets the page reach only its own server and its own data", () => {
    for (const url of [BASE, `${BASE}models/faces/onnx/model.onnx`, "data:,", "blob:http://127.0.0.1:4100/1-2"]) assert.equal(insidePage(url, BASE), true, url);
    for (const url of ["http://127.0.0.1:4100/", "http://127.0.0.1:41000/secret/", "blob:http://127.0.0.1:41000/1-2", "http://localhost:4100/secret/",
      "https://127.0.0.1:4100/secret/", "https://example.com/", "file:///etc/hosts"]) assert.equal(insidePage(url, BASE), false, url);
  });
});

describe("reframe video models", () => {
  it("lists the website's own pins, at the addresses its worker asks for", async () => {
    const { REFRAME_ASSETS } = await import("../src/tools/reframe-video/assets.js"), models = await reframeModels();
    assert.deepEqual(new Map(models.map(({ url, bytes }) => [url, bytes])), new Map(REFRAME_ASSETS.map(({ url, bytes }) => [url, bytes])));
    for (const { sha256, parts, bytes } of models) {
      assert.match(sha256, /^[0-9a-f]{64}$/);
      assert.equal(parts.length, Math.ceil(bytes / 2 ** 22));
    }
  });

  it("downloads once, then works offline from the reframe-video folder", async (t) => {
    const { big, small, origins } = pins(), asked = [], cacheDir = path.join(dir, "cache", "reframe-video");
    t.mock.method(globalThis, "fetch", async (url) => { asked.push(String(url)); return new Response(url === FACES ? big : small); });
    await assert.rejects(prepareReframeModels({ origins, offline: true }), (error) => error.exitCode === EXIT_CODES.NETWORK && errorCode(error) === "offline");
    assert.deepEqual(asked, []);
    assert.deepEqual(await reframeCacheStatus({ origins }).then(({ ready, missingBytes }) => [ready, missingBytes]), [false, big.length + small.length]);
    const progress = [], first = await prepareReframeModels({ origins, onProgress: (event) => progress.push(event) });
    assert.deepEqual(first, { cacheDir, files: [
      { name: "faces/onnx/model.onnx", sha256: hash(big), bytes: big.length, path: path.join(cacheDir, hash(big) + ".bin"), cached: false },
      { name: "voices/voice.onnx", sha256: hash(small), bytes: small.length, path: path.join(cacheDir, hash(small) + ".bin"), cached: false },
    ] });
    assert.deepEqual(progress.at(-1), { modelKey: "voices", fileName: "voice.onnx", loaded: small.length, total: small.length });
    assert.ok((await prepareReframeModels({ origins, offline: true })).files.every(({ cached }) => cached));
    assert.deepEqual(asked, [FACES, VOICES]);
    assert.equal((await reframeCacheStatus({ origins })).ready, true);
    // A damaged copy is not used.
    await writeFile(first.files[1].path, "SMALL MODEL");
    await assert.rejects(prepareReframeModels({ origins, offline: true }), { exitCode: EXIT_CODES.NETWORK });
  });

  it("continues after the last good part, in this run and the next", async (t) => {
    const { big, small, origins } = pins(), ranges = [];
    let good = false;
    t.mock.method(globalThis, "fetch", async (url, { headers }) => {
      if (url !== FACES) return new Response(small);
      ranges.push(headers.range);
      const from = Number(/\d+/.exec(headers.range)?.[0] ?? 0), body = Buffer.from(big.subarray(from));
      if (!good) body[5 * 2 ** 20 - from] ^= 1; // In the second part.
      return new Response(body, from ? { status: 206, headers: { "content-range": `bytes ${from}-${big.length - 1}/${big.length}` } } : {});
    });
    await assert.rejects(prepareReframeModels({ origins, waits: [1] }), (error) => errorCode(error) === "hash_mismatch" && error.exitCode === EXIT_CODES.NETWORK);
    assert.deepEqual(ranges, [undefined, `bytes=${2 ** 22}-`]);
    good = true;
    const { cacheDir, files } = await prepareReframeModels({ origins, waits: [] });
    assert.equal(ranges.at(-1), `bytes=${2 ** 22}-`);
    assert.deepEqual(await readFile(files[0].path), big);
    assert.deepEqual((await readdir(cacheDir)).sort(), [hash(big), hash(small)].map((name) => name + ".bin").sort(), "no partial file or lock is left");
  });

  it("does not repeat a request that cannot succeed", async (t) => {
    const { origins } = pins();
    let tries = 0;
    t.mock.method(globalThis, "fetch", async () => { tries++; return new Response(null, { status: 404 }); });
    await assert.rejects(prepareReframeModels({ origins, waits: [1, 1] }), (error) => error.exitCode === EXIT_CODES.NETWORK && errorCode(error) === "http_404");
    assert.equal(tries, 1);
  });
});

describe("reframe video server", () => {
  // Sends the path as given. fetch() would tidy "..", and set its own Host.
  const raw = (url, target, { method = "GET", headers } = {}) => new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    request({ hostname, port, path: target, method, headers }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject).end();
  });

  it("serves the page, the runtime and checked models from an isolated loopback address", async (t) => {
    const { big, small, origins } = pins(), real = globalThis.fetch, asked = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (String(url).startsWith("http://127.0.0.1:")) return real(url, init);
      asked.push(String(url));
      return new Response(url === FACES ? big : small);
    });
    const server = await startReframeServer({ origins, runtimeDirs: [path.join(dir, "missing"), await fakeRuntime(ALL)], onFailure: assert.fail });
    t.after(() => server.close());
    const { url } = server;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}\/$/);
    assert.deepEqual(asked, [], "no model is fetched before the page has checked the video");
    for (const name of ["", ...ALL]) {
      const { status, headers } = await fetch(url + name);
      assert.equal(status, 200, name);
      assert.equal(headers.get("cross-origin-opener-policy"), "same-origin");
      assert.equal(headers.get("cross-origin-embedder-policy"), "require-corp");
      assert.deepEqual([...new Set(headers.get("content-security-policy").match(/https?:\/\/[^\s;]+/g))], [url]);
    }
    assert.match(await (await fetch(url)).text(), /<input type="file"/);
    for (let i = 0; i < 2; i++) assert.deepEqual(Buffer.from(await (await fetch(url + "models/faces/onnx/model.onnx")).arrayBuffer()), big);
    assert.deepEqual(asked, [FACES]);

    // The worker's own requests for the pinned addresses come back here.
    const sent = [], self = { fetch: async (input) => { sent.push(String(input)); }, caches: {} };
    vm.runInNewContext(await (await fetch(url + "reframe-worker.js")).text(), { self, AbortController, Object, String });
    assert.equal(self.ran, true);
    assert.equal(self.caches, undefined);
    await self.fetch(VOICES);
    await self.fetch("https://example.com/");
    assert.deepEqual(sent, [`${url}models/voices/voice.onnx`, "https://example.com/"]);
  });

  it("answers nothing outside the exact list", async (t) => {
    const { origins } = pins(), server = await startReframeServer({ origins, runtimeDirs: [await fakeRuntime(ALL)] });
    t.after(() => server.close());
    const { pathname, port } = new URL(server.url);
    for (const target of ["/", "/reframe-agent.js", "/x" + pathname.slice(2), ...["../interview.mov", "%2e%2e/interview.mov", "worker.js", "models/", "models/faces",
      "models/../reframe-agent.js", "models/constructor", "constructor"].map((name) => pathname + name)]) assert.equal(await raw(server.url, target), 404, target);
    assert.equal(await raw(server.url, pathname, { headers: { host: "example.com:" + port } }), 404);
    assert.equal(await raw(server.url, pathname, { method: "POST" }), 405);
  });

  it("fails at once offline without models, and reports a failed download", async (t) => {
    const { origins } = pins(), runtimeDirs = [await fakeRuntime(ALL)], real = globalThis.fetch;
    await assert.rejects(startReframeServer({ origins, runtimeDirs, offline: true }), (error) => error.exitCode === EXIT_CODES.NETWORK && errorCode(error) === "offline");
    await assert.rejects(startReframeServer({ origins, runtimeDirs: [path.join(dir, "missing")] }), /missing a file: reframe-agent\.js/);
    t.mock.method(globalThis, "fetch", async (url, init) => String(url).startsWith("http://127.0.0.1:") ? real(url, init) : new Response(null, { status: 404 }));
    const failures = [], server = await startReframeServer({ origins, runtimeDirs, onFailure: (error) => failures.push(error) });
    t.after(() => server.close());
    assert.equal((await fetch(server.url + "models/voices/voice.onnx")).status, 424);
    assert.equal((await fetch(server.url + "models/faces/onnx/model.onnx")).status, 424);
    assert.deepEqual(failures.map(errorCode), ["http_404"], "only the first failure is told");
  });
});

describe("reframe video in the page", () => {
  // The real module and planner, with stand-ins for the video and the analysis.
  let run;
  const scene = globalThis.reframeStandIn = {};
  beforeEach(async () => {
    Object.assign(scene, { calls: [], opened: { width: 1920, height: 1080, length: 10, format: { mp4: true } }, exported: {}, analysis: null, disposed: 0 });
    if (run) return;
    const { outputFiles: [{ text }] } = await build({
      entryPoints: [AGENT], bundle: true, write: false, format: "esm", platform: "browser", logLevel: "error",
      plugins: [{ name: "stand-ins", setup(b) {
        b.onResolve({ filter: /^\.\/(media|analyze)\.js$/ }, ({ path }) => ({ path, namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ contents: `const s = globalThis.reframeStandIn;
          export const openVideo = async (file, options) => { s.calls.push(["open", options]); if (s.openError) throw s.openError;
            return { ...s.opened, input: { dispose() { s.disposed++; } } }; };
          export const analyzeVideo = async (file, tell, signal, options) => { s.calls.push(["analyze", options]);
            tell("Finding scenes", 0.5); tell("Finding scenes", 0.2); if (s.analyzeError) throw s.analyzeError; return s.analysis; };
          export const exportReframed = async (file, planAt, options) => { s.calls.push(["export", options, planAt]); options.onProgress(1);
            return { blob: new Blob(["x"]), mp4: true, width: 1080, height: 1920, length: s.opened.length, ...s.exported }; };` }));
      } }],
    });
    // The worker's address is read from the module's own, which a data: address cannot hold.
    const code = text.replaceAll("import.meta.url", JSON.stringify(BASE + "reframe-agent.js"));
    ({ run } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64")));
  });
  const names = () => scene.calls.map(([name]) => name);

  it("fit skips the analysis and shows the whole picture throughout", async () => {
    const told = [], { blob, plan, ...facts } = await run({}, { mode: "fit" }, (fraction) => told.push(fraction));
    assert.deepEqual(names(), ["open", "export"]);
    assert.deepEqual(facts, {
      width: 1080, height: 1920, originalWidth: 1920, originalHeight: 1080, durationSec: 10,
      shots: 1, speakerCuts: 0, layout: "fit", wholePictureScenes: 1,
    });
    assert.deepEqual(checkReframeFacts(facts), facts, "the command accepts what the page returns");
    assert.ok(blob.size);
    assert.deepEqual(plan.segments, [{ start: 0, end: 10, layout: "fit", targets: [], why: "chosen" }]);
    const [, { movesFn }, planAt] = scene.calls[1];
    for (const at of [0, 5, 9.99]) {
      const { views, backdrop } = planAt(at);
      assert.equal(backdrop, "blur");
      assert.deepEqual(views.map(({ kind, src }) => [kind, src]), [["contain", { x: 0, y: 0, w: 1920, h: 1080 }]]);
    }
    assert.equal(movesFn(0, 10), false);
    assert.deepEqual(told, [...told].sort((a, b) => a - b));
    assert.equal(told.at(-1), 1);
    assert.equal(scene.disposed, 1);
  });

  it("auto analyzes with the worker next door and counts scenes shown whole", async () => {
    scene.analysis = { width: 1920, height: 1080, shots: [{ id: "a", start: 0, end: 4 }, { id: "b", start: 4, end: 10 }], tracks: [] };
    const told = [], { shots, speakerCuts, layout, wholePictureScenes } = await run({}, { size: 720 }, (fraction) => told.push(fraction));
    assert.deepEqual(names(), ["open", "analyze", "export"]);
    assert.deepEqual(scene.calls[0][1], { size: 720 });
    assert.deepEqual(scene.calls[1][1], { workerUrl: BASE + "reframe-worker.js" });
    assert.equal(scene.calls[2][1].size, 720);
    assert.deepEqual({ shots, speakerCuts, layout, wholePictureScenes }, { shots: 2, speakerCuts: 0, layout: "fit", wholePictureScenes: 2 });
    assert.deepEqual(told, [...told].sort((a, b) => a - b), "progress never goes back");
  });

  it("stops before any analysis when this browser cannot save an MP4", async () => {
    scene.opened.format = { mp4: false };
    for (const mode of ["auto", "split", "fit"]) await assert.rejects(run({}, { mode }), { code: "not_supported", plain: true });
    assert.deepEqual(names(), ["open", "open", "open"]);
    await assert.rejects(run({}, { mode: "follow" }), { code: "invalid_input", plain: true });
    await assert.rejects(run({}, { size: 500 }), { code: "invalid_input", plain: true });
    assert.equal(scene.calls.length, 3);
  });

  it("gives every failure plain words and a fixed code", async (t) => {
    t.after(() => { delete scene.openError; delete scene.analyzeError; });
    scene.analyzeError = Object.assign(Error("internal"), { code: "http_503" });
    await assert.rejects(run({}), (error) => error.plain && error.code === "http_503" && /people in this video/.test(error.message) && error.cause.message === "internal");
    scene.analyzeError = new DOMException("internal", "DataCloneError"); // Its code is a number.
    await assert.rejects(run({}), { code: "worker_failed", plain: true });
    scene.openError = Object.assign(Error("This video is already vertical. Choose a wide one."), { code: "unsupported_format", plain: true });
    await assert.rejects(run({}), { message: "This video is already vertical. Choose a wide one.", code: "unsupported_format" });
  });

  it("brings no panel, style or report code with it", async () => {
    const { metafile } = await build({
      entryPoints: [AGENT], bundle: true, write: false, format: "esm", platform: "browser", metafile: true, logLevel: "silent",
      external: existsSync(path.join(path.dirname(AGENT), "analyze.js")) ? [] : ["./analyze.js"],
    });
    const inputs = Object.keys(metafile.inputs);
    assert.ok(inputs.some((name) => name.endsWith("reframe-video/media.js")));
    assert.deepEqual(inputs.filter((name) => /src\/(ui|telemetry)\/|reframe-video\.js$|loads\.js$|\.css$/.test(name)), []);
  });
});
