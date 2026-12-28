// Reframe Video without the panel: the page module that does the work, the local
// command around it, its loopback server and its model cache. Chrome, the video
// and the models are stand-ins, so this says nothing about how a real video looks.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import fs, { copyFile, link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { gunzipSync, gzipSync } from "node:zlib";
import { build } from "esbuild";
import { clearCache, listCache } from "../packages/tooldrawer/src/core/assets.mjs";
import { EXIT_CODES, networkError } from "../packages/tooldrawer/src/core/errors.mjs";
import { errorCode } from "../packages/tooldrawer/src/core/reasons.mjs";
import {
  ANALYZER_VERSION,
  computeAnalysisKey,
  encodeCacheEnvelope,
  packAnalysis,
  readCachedAnalysis,
  readExternalAnalysis,
  reframeAnalysisCacheDir,
  unpackAnalysis,
  validateAnalysisObject,
  videoSource,
  writeCachedAnalysis,
  writeExternalAnalysis,
} from "../packages/tooldrawer/src/core/reframe-analysis-cache.mjs";
import { prepareReframeModels, reframeCacheStatus, reframeModels } from "../packages/tooldrawer/src/core/reframe-assets.mjs";
import { startReframeServer } from "../packages/tooldrawer/src/core/reframe-server.mjs";
import { runCli } from "../packages/tooldrawer/src/cli.mjs";
import { checkReframeFacts, insidePage, launchError, pageError, reframeVideo, resultNotice, sweepChromeHomes } from "../packages/tooldrawer/src/tools/reframe-video.mjs";
import {
  buildScenes,
  describeScenes,
  overridesNeedAnalysis,
  planForAgent,
  resolveOverrides,
  validateOverrides,
} from "../src/tools/reframe-video/agent-plan.js";
import { createEdits } from "../src/tools/reframe-video/edits.js";
import { cameraAt, planVideo } from "../src/tools/reframe-video/planner.js";

const AGENT = fileURLToPath(new URL("../src/tools/reframe-video/agent.js", import.meta.url));
const CLI_BIN = fileURLToPath(new URL("../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const BASE = "http://127.0.0.1:4100/secret/";
const SAMPLE_SCENES = [
  { scene: 1, start: 0, end: 4, layout: "follow", speaker: "left", people: [{ id: "s0p1", side: "left", speaking: true }], why: "speaker" },
  { scene: 2, start: 4, end: 8, layout: "split", speaker: null, people: [{ id: "s0p1", side: "left", speaking: true }, { id: "s0p2", side: "right", speaking: true }], why: "crosstalk" },
  { scene: 3, start: 8, end: 12.346, layout: "fit", speaker: null, people: [], why: "no-subject" },
];
const FACTS = {
  width: 1080, height: 1920, originalWidth: 1920, originalHeight: 1080, durationSec: 12.34567,
  shots: 3, speakerCuts: 2, layout: "mixed", wholePictureScenes: 1, scenes: SAMPLE_SCENES,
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
function stage({ work, made = MP4, size = made.length, launch, startServer, limitMs, gpu } = {}) {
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
    limitMs, tempDir: dir,
    chromium: { launchPersistentContext: async (profile, options) => {
      Object.assign(seen, { profile, launch: options });
      return launch ? launch(context) : context;
    } },
    startReframeServer: async (options) => {
      seen.server = options;
      const server = await startServer?.(options);
      return { url: server?.url ?? BASE, ...(gpu !== undefined && { gpu }), close: async () => { seen.serverClosed++; await server?.close(); } };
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
// The runtime that can use a graphics card.
const JSPI = ["ort.jspi.min.mjs", "ort-wasm-simd-threaded.jspi.mjs", "ort-wasm-simd-threaded.jspi.wasm"];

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
      tool: "reframe-video", inputPath: clip, path: saved, ...FACTS, durationSec: 12.346, analysisCached: false, bytes: MP4.length, sha256: hash(MP4),
    });
    assert.deepEqual(await readFile(saved), MP4);
    assert.equal(seen.input, clip);
    assert.deepEqual(seen.options, { agent: `${BASE}reframe-agent.js`, options: { mode: "auto" }, captureAnalysis: true });
    assert.deepEqual([seen.server.mode, seen.server.offline], ["auto", false]);
    assert.deepEqual([seen.closed, seen.serverClosed], [1, 1]);
    assert.deepEqual(events.filter(({ stage }) => stage === "edit").map(({ message }) => message),
      ["Opening the video", "Finding scenes and people", "Making the vertical video"]);
    assert.equal(events.at(-1).progress, 1);
  });

  it("opens installed Chrome with an empty profile and no way out", async () => {
    let inside;
    const { seen, parts } = stage({ work: async ({ seen }) => { inside = await readdir(seen.profile); return { facts: FACTS, size: MP4.length }; } });
    await reframeVideo({ inputPath: clip }, parts);
    const home = path.dirname(seen.profile);
    assert.equal(path.dirname(home), dir);
    assert.match(path.basename(home), new RegExp(`^tooldrawer-reframe-chrome-${process.pid}-\\w+$`));
    assert.deepEqual(inside, [], "a new profile");
    assert.deepEqual([seen.launch.downloadsPath, seen.launch.artifactsDir], [path.join(home, "files"), path.join(home, "files")]);
    assert.equal(existsSync(home), false, "nothing is left behind");
    const { channel, headless, chromiumSandbox, serviceWorkers, args } = seen.launch;
    assert.deepEqual({ channel, headless, chromiumSandbox, serviceWorkers }, { channel: "chrome", headless: true, chromiumSandbox: true, serviceWorkers: "block" });
    assert.ok(args.includes("--no-proxy-server"));
    assert.ok(args.includes("--webrtc-ip-handling-policy=disable_non_proxied_udp"));
    // Chrome offers WebGPU its software card only when asked for unsafe WebGPU.
    assert.deepEqual(args.filter((arg) => /gpu|swiftshader|angle|vulkan/i.test(arg)), []);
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
      [{ work: never, limitMs: 200 }, /took too long/],
    ]) {
      const { seen, parts } = stage(options);
      await assert.rejects(reframeVideo({ inputPath: clip }, parts), check);
      assert.equal(existsSync(path.join(dir, "interview-vertical.mp4")), false);
      // On a busy computer the time can be up before Chrome was opened.
      assert.equal(seen.closed, options.launch || !seen.launch ? 0 : 1);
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

  it("removes what a killed run left, and no other program's folders", async () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid, old = new Date(Date.now() - 3_600_000);
    const make = async (name, { chrome, fresh } = {}) => {
      const profile = path.join(dir, name, "profile");
      await mkdir(profile, { recursive: true });
      await writeFile(path.join(profile, "Local State"), "{}");
      if (chrome) await symlink(`${os.hostname()}-${chrome}`, path.join(profile, "SingletonLock"));
      if (!fresh) for (const folder of [profile, path.dirname(profile)]) await utimes(folder, old, old);
    };
    const dead = [`tooldrawer-reframe-chrome-${gone}-dead01`, `tooldrawer-reframe-chrome-${gone}-dead02`];
    const kept = [
      "playwright_chromiumdev_profile-abc123", "playwright-artifacts-abc123", `tooldrawer-other-${gone}-abc123`, `my-tooldrawer-reframe-chrome-${gone}-abc123`,
      `tooldrawer-reframe-chrome-${gone}-just01`, `tooldrawer-reframe-chrome-${process.pid}-live01`,
    ];
    await make(dead[0]);
    await make(dead[1], { chrome: gone });
    for (const name of kept) await make(name, { fresh: name.includes("just01") });
    // Chrome can outlive the command that opened it.
    const held = `tooldrawer-reframe-chrome-${gone}-held01`;
    if (process.platform !== "win32") await make(held, { chrome: process.pid });
    // In a shared folder, another computer's Chrome has a process id that means nothing here.
    const away = `tooldrawer-reframe-chrome-${gone}-away01`;
    if (process.platform !== "win32") {
      await make(away);
      await symlink(`studio-mac.example-${gone}`, path.join(dir, away, "profile", "SingletonLock"));
      await utimes(path.join(dir, away, "profile"), old, old);
    }
    // A link with our name must not lead the sweep somewhere else.
    await symlink(path.join(dir, kept[0]), path.join(dir, `tooldrawer-reframe-chrome-${gone}-link01`));

    const { parts } = stage();
    await reframeVideo({ inputPath: clip }, parts);
    assert.deepEqual(dead.filter((name) => existsSync(path.join(dir, name))), [], "the next run removes them");
    assert.deepEqual(kept.filter((name) => !existsSync(path.join(dir, name, "profile", "Local State"))), []);
    if (process.platform !== "win32") for (const name of [held, away]) assert.ok(existsSync(path.join(dir, name, "profile")), name);
    assert.equal(await sweepChromeHomes(dir), 0);
    assert.equal(await sweepChromeHomes(dir, { staleMs: 0 }), 1, "only the fresh one was waiting for its age");
    assert.equal(await sweepChromeHomes(path.join(dir, "missing")), 0);
  });

  it("cleans up its folder when Chrome cannot start, and says when there is no room for one", async () => {
    const { parts } = stage({ launch: async () => { throw Error("Target closed"); } });
    await assert.rejects(reframeVideo({ inputPath: clip }, parts), /could not start/);
    assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith("tooldrawer-reframe-chrome-")), []);
    await assert.rejects(reframeVideo({ inputPath: clip }, { ...stage().parts, tempDir: path.join(dir, "missing") }), /temporary folder for Chrome/);
  });

  it("offers the graphics card only when its runtime is served", async () => {
    for (const [gpu, options] of [[true, { mode: "auto", gpu: true }], [false, { mode: "auto" }]]) {
      const { seen, parts } = stage({ gpu });
      await reframeVideo({ inputPath: clip, overwrite: true }, parts);
      assert.deepEqual(seen.options.options, options);
    }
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
    assert.ok(result.scenes.every(s => s.scene === null), "a later follow edit will look for real scene boundaries");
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

  it("passes on scenes without a number and people nobody checked, but no impossible numbers", () => {
    const numbered = (numbers, edited = true) => SAMPLE_SCENES.map((s, i) => ({ ...s, scene: numbers[i], ...(i === 0 && edited && { edited }) }));
    const kept = (scenes) => checkReframeFacts({ ...FACTS, scenes }).scenes;
    for (const numbers of [[null, null, null], [1, null, 2], [null, 2, 5]]) assert.deepEqual(kept(numbered(numbers)).map((s) => s.scene), numbers);
    for (const numbers of [[2, null, 1], [1, 1, 2], [0, 1, 2], ["1", 2, 3], [undefined, 2, 3]]) assert.throws(() => kept(numbered(numbers)), /did not come out right/, String(numbers));
    assert.throws(() => kept(numbered([1, null, 2], false)), /did not come out right/, "numbers only go missing after an override");
    const [scene] = SAMPLE_SCENES, unchecked = { ...scene, people: [{ ...scene.people[0], speaking: null }] };
    assert.equal(kept([unchecked])[0].people[0].speaking, null);
    assert.throws(() => kept([{ ...scene, people: [{ ...scene.people[0], speaking: "no" }] }]), /did not come out right/);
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
    assert.equal(server.gpu, false);
    for (const name of JSPI) assert.equal((await fetch(url + name)).status, 404, name);

    // The worker's own requests for the pinned addresses come back here.
    const sent = [], posts = [], beating = new Set(), waits = [];
    const self = {
      fetch: (input) => { sent.push(String(input)); return new Promise((resolve, reject) => waits.push({ resolve, reject })); },
      postMessage: (message) => posts.push({ ...message }), caches: {},
    };
    vm.runInNewContext(await (await fetch(url + "reframe-worker.js")).text(), {
      self, AbortController, Object, String,
      setInterval: (work, ms) => { const beat = { work, ms }; beating.add(beat); return beat; }, clearInterval: (beat) => beating.delete(beat),
    });
    assert.equal(self.ran, true);
    assert.equal(self.caches, undefined);
    // Node may need minutes to download a model before the first byte gets here. The
    // page must hear in time that the worker is waiting, or it calls that a hang.
    const slow = self.fetch(VOICES), [beat] = beating;
    assert.ok(beat.ms * 3 <= 180_000, "well inside the page's three quiet minutes");
    for (let i = 0; i < 2; i++) beat.work();
    assert.deepEqual(posts, [{ beat: true }, { beat: true }]);
    waits.shift().resolve("the model");
    assert.equal(await slow, "the model");
    assert.equal(beating.size, 0, "no more beats once it has come");
    const broken = self.fetch(VOICES);
    assert.equal(beating.size, 1);
    waits.shift().reject(Error("gone"));
    await assert.rejects(broken, /gone/);
    assert.equal(beating.size, 0, "or once it has failed");
    const other = self.fetch("https://example.com/");
    assert.equal(beating.size, 0);
    waits.shift().resolve();
    await other;
    assert.deepEqual(sent, [...Array(2).fill(`${url}models/voices/voice.onnx`), "https://example.com/"]);
  });

  it("serves the graphics card's runtime whole or not at all, and never the asyncify build", async (t) => {
    const { origins } = pins(), other = ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.jsep.wasm"];
    const runtime = await fakeRuntime([...ALL, ...JSPI, "ort.webgpu.min.mjs", ...other]), start = async (options) => {
      const server = await startReframeServer({ origins, runtimeDirs: [runtime], onFailure: assert.fail, ...options });
      t.after(() => server.close());
      return server;
    };
    const { url, gpu } = await start();
    assert.equal(gpu, true);
    for (const name of [...ALL, ...JSPI, "ort.webgpu.min.mjs"]) {
      const response = await fetch(url + name), { headers } = response;
      assert.equal(response.status, 200, name);
      assert.equal(headers.get("content-type"), name.endsWith(".wasm") ? "application/wasm" : "text/javascript; charset=utf-8", name);
      assert.deepEqual(["opener", "embedder", "resource"].map((kind) => headers.get(`cross-origin-${kind}-policy`)), ["same-origin", "require-corp", "same-origin"], name);
      assert.match(headers.get("content-security-policy"), /^default-src 'none'; .*'wasm-unsafe-eval'/);
      assert.doesNotMatch(headers.get("content-security-policy"), /'unsafe-eval'/);
      assert.match(await response.text(), new RegExp(name.replaceAll(".", "\\.")));
    }
    for (const name of other) assert.equal((await fetch(url + name)).status, 404, name);
    // A job without any model has no use for it.
    const fit = await start({ mode: "fit" });
    assert.equal(fit.gpu, false);
    assert.equal((await fetch(fit.url + JSPI[0])).status, 404);
    await rm(path.join(runtime, "ort-wasm-simd-threaded.jspi.wasm"));
    const half = await start();
    assert.equal(half.gpu, false);
    for (const name of [...JSPI, "ort.webgpu.min.mjs"]) assert.equal((await fetch(half.url + name)).status, 404, name);
    assert.equal((await fetch(half.url + "ort.wasm.min.mjs")).status, 200, "the processor's runtime still works");
  });

  it("answers nothing outside the exact list", async (t) => {
    const { origins } = pins(), server = await startReframeServer({ origins, runtimeDirs: [await fakeRuntime(ALL)] });
    t.after(() => server.close());
    const { pathname, port } = new URL(server.url), wrong = pathname[1] === "x" ? "/y" : "/x";
    for (const target of ["/", "/reframe-agent.js", wrong + pathname.slice(2), ...["../interview.mov", "%2e%2e/interview.mov", "worker.js", "models/", "models/faces",
      "models/../reframe-agent.js", "models/constructor", "constructor"].map((name) => pathname + name)]) assert.equal(await raw(server.url, target), 404, target);
    assert.equal(await raw(server.url, pathname, { headers: { host: "example.com:" + port } }), 404);
    assert.equal(await raw(server.url, pathname, { method: "POST" }), 405);
  });

  it("lets the page read the video offline before it needs a model", async (t) => {
    const { origins } = pins(), runtimeDirs = [await fakeRuntime(ALL)], failures = [];
    const get = globalThis.fetch;
    t.mock.method(globalThis, "fetch", () => assert.fail("offline mode must not download anything"));
    const server = await startReframeServer({ origins, runtimeDirs, offline: true, onFailure: error => failures.push(error) });
    t.after(() => server.close());
    assert.equal((await get(server.url + "reframe-agent.js")).status, 200);
    assert.deepEqual(failures, []);
    assert.equal((await get(server.url + "models/voices/voice.onnx")).status, 424);
    assert.deepEqual(failures.map(errorCode), ["offline"]);
    assert.equal(failures[0].exitCode, EXIT_CODES.NETWORK);
    assert.match(failures[0].hint, /--mode fit/);
  });

  it("reports a missing runtime or a failed download", async (t) => {
    const { origins } = pins(), runtimeDirs = [await fakeRuntime(ALL)], real = globalThis.fetch;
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
  let run, settle;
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
    ({ run, settle } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64")));
  });
  const names = () => scene.calls.map(([name]) => name);

  it("fit skips the analysis and shows the whole picture throughout", async () => {
    const told = [], { blob, plan, analysis, ...facts } = await run({}, { mode: "fit" }, (fraction) => told.push(fraction));
    assert.deepEqual(names(), ["open", "export"]);
    assert.equal(analysis, null);
    assert.deepEqual(facts, {
      width: 1080, height: 1920, originalWidth: 1920, originalHeight: 1080, durationSec: 10,
      shots: 1, speakerCuts: 0, layout: "fit", wholePictureScenes: 1,
      scenes: [{ scene: 1, start: 0, end: 10, layout: "fit", speaker: null, people: [], why: "chosen" }],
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
    assert.deepEqual(scene.calls[1][1], { workerUrl: BASE + "reframe-worker.js", gpu: false });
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

  it("passes the graphics card on only when told that its runtime is there", async () => {
    scene.analysis = makeInterviewAnalysis();
    scene.opened.length = 16;
    await run({}, { gpu: true });
    assert.equal(scene.calls[1][1].gpu, true);
    await assert.rejects(run({}, { gpu: "yes" }), { code: "invalid_input", plain: true });
  });

  it("calls a silent analysis a hang, and a silent download a download", async (t) => {
    t.after(() => { delete scene.analyzeError; });
    scene.analyzeError = Object.assign(Error("internal"), { code: "stalled", stage: "worker" });
    await assert.rejects(run({}), { code: "worker_crashed", plain: true, message: /stopped moving/ });
    scene.analyzeError = Object.assign(Error("internal"), { code: "stalled", stage: "model_fetch" });
    await assert.rejects(run({}), { code: "stalled", plain: true });
  });

  it("says when the speaker check broke off, and not when there was nothing to hear", async () => {
    scene.opened.length = 16;
    for (const [change, said] of [
      [{ hasAudio: true, speakerChecked: false, speakerCheckedTo: 9.52 }, [false, 9.52]],
      [{ hasAudio: true, speakerChecked: false }, [false, undefined]],
      [{ hasAudio: false, speakerChecked: false }, [undefined, undefined]],
      [{ hasAudio: true, speakerChecked: true }, [undefined, undefined]],
    ]) for (const analyzeOnly of [false, true]) {
      scene.analysis = { ...makeInterviewAnalysis(), ...change };
      const made = await run({}, { analyzeOnly });
      assert.deepEqual([made.speakerChecked, made.speakerCheckedTo], said, JSON.stringify(change));
      assert.ok(made.scenes.length >= 3, "the scores from before still count");
      assert.equal(made.analysis.speakerChecked, change.hasAudio ? change.speakerChecked : null);
      assert.equal(encodeCacheEnvelope(made.analysis, { modelPinHash: "x" }) === null, said[0] === false, "only a failed check is kept out of the cache");
    }
  });

  it("says how long a damaged original makes the picture stand still, and nothing when it is whole", async () => {
    scene.opened.length = 16;
    for (const [frozenSeconds, passed, words] of [[0.334, 0.33, /about 0\.3 s of the new video/], [0.02, 0.02, /about 0\.1 s/], [4, 4, /about 4 s/], [0], [undefined], [NaN]]) {
      scene.analysis = makeInterviewAnalysis();
      scene.exported = { frozenSeconds };
      const { blob, plan, analysis, ...facts } = await run({}), checked = checkReframeFacts(facts), notice = resultNotice(checked);
      assert.equal(checked.frozenSeconds, passed);
      if (!words) { assert.deepEqual([notice, "frozenSeconds" in facts], [{}, false]); continue; }
      assert.deepEqual(Object.keys(notice), ["frozenSeconds", "warning"]);
      assert.match(notice.warning, words);
    }
    // With both troubles, one warning holds the two.
    const both = resultNotice(checkReframeFacts({ ...FACTS, frozenSeconds: 2, speakerChecked: false, speakerCheckedTo: 9 }));
    assert.match(both.warning, /^Couldn't check who is speaking after 0:09, .*about 2 s of the new video shows a still picture\./);
    assert.deepEqual([both.speakerChecked, both.speakerCheckedTo, both.fallbacks.length, both.frozenSeconds], [false, 9, 1, 2]);
  });

  it("plans a fresh video from exactly the numbers a saved analysis keeps", async () => {
    scene.opened.length = 16;
    scene.analysis = makeNoisyAnalysis();
    const loose = structuredClone(scene.analysis), fresh = await run({});
    const saved = JSON.parse(JSON.stringify(packAnalysis(JSON.parse(JSON.stringify(fresh.analysis)))));
    assert.deepEqual(unpackAnalysis(saved), fresh.analysis);
    const again = await run({}, { analysis: unpackAnalysis(saved) });
    assert.deepEqual([again.plan, again.scenes], [fresh.plan, fresh.scenes]);
    assert.equal(fresh.analysis.audio.rms, undefined);
    assert.deepEqual(settle(structuredClone(fresh.analysis)), fresh.analysis, "rounding twice changes nothing");
    fresh.analysis.tracks.forEach(({ frames }, k) => frames.forEach((frame, i) => {
      const was = loose.tracks[k].frames[i];
      assert.ok(Math.abs(frame.t - was.t) <= 5e-7);
      for (const box of ["faceBox", "personBox"]) for (const side in was[box]) assert.ok(Math.abs(frame[box][side] - was[box][side]) <= 0.0501);
      if (was.asdScore !== null) assert.ok(Math.abs(frame.asdScore - was.asdScore) <= 5.1e-5);
    }));
  });

  it("plans the crop a person previews on the website from the same numbers as the command", async (t) => {
    // The panel checks which way up a spare <video> shows the file. It loads at once here.
    globalThis.document = { visibilityState: "visible", addEventListener() {}, createElement: () => ({ append() {}, removeAttribute() {}, load() { this.onloadeddata?.(); } }) };
    t.after(() => { delete globalThis.document; });
    scene.opened.length = 16;
    scene.analysis = makeNoisyAnalysis();
    const raw = structuredClone(scene.analysis), { analysis, plan } = await run({}, { size: 1080 });
    // The real panel, up to where it starts planning. That step only hands over what it was given.
    const { outputFiles: [{ text }] } = await build({
      stdin: { contents: 'export { runReframe } from "./src/tools/reframe-video.js";', resolveDir: fileURLToPath(new URL("../", import.meta.url)) },
      bundle: true, write: false, format: "esm", platform: "browser", logLevel: "error", loader: { ".css": "empty" },
      plugins: [{ name: "stand-ins", setup(b) {
        b.onResolve({ filter: /^\.\/reframe-video\/(media|analyze|edits)\.js$/ }, ({ path }) => ({ path, namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ contents: `const s = globalThis.reframeStandIn;
          export const openVideo = async () => ({ ...s.opened, input: { dispose() {} } });
          export const analyzeVideo = async () => s.analysis;
          export const createEdits = analysis => { throw Object.assign(new Error("planning"), { analysis }); };
          export const checkPreviewOrientation = async () => true;` }));
      } }],
    });
    const { runReframe } = await import("data:text/javascript;base64," + Buffer.from(text).toString("base64"));
    scene.analysis = raw;
    const ctx = { signal: new AbortController().signal, status() {}, show() {}, cleanup() {} };
    const { analysis: shown } = await runReframe(ctx, [new Blob(["x"])]).then(() => assert.fail("it never planned"), (error) => { if (!error.analysis) throw error; return error; });
    assert.deepEqual(shown, analysis);
    const panel = planVideo(shown, { v: 1, mode: "auto", autoSplit: true, overrides: [] });
    assert.deepEqual(panel.segments.map(({ start, end, layout }) => [start, end, layout]), plan.segments.map(({ start, end, layout }) => [start, end, layout]));
    const sent = planForAgent(analysis, { size: 1080 }).plan;
    for (let t = 0; t < 16; t += 0.4) assert.deepEqual(cameraAt(panel, t).views, cameraAt(sent, t).views, `the crop at ${t} s`);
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

  it("analyzeOnly skips export even when mp4 encoding is unsupported, and reuses precomputed analysis", async () => {
    scene.opened.format = { mp4: false };
    scene.analysis = {
      width: 1920, height: 1080, duration: 10,
      shots: [{ id: "s0", start: 0, end: 10 }],
      tracks: [
        makeTrack("s0p1", "s0", 480, 0, 10, (t) => (t < 5 ? 0.95 : 0.05)),
        makeTrack("s0p2", "s0", 1440, 0, 10, (t) => (t >= 5 ? 0.95 : 0.05)),
      ],
      audio: { hop: 0.04, vad: new Array(250).fill(0.9) },
    };
    const inspected = await run({}, { analyzeOnly: true });
    assert.deepEqual(names(), ["open", "analyze"]);
    assert.equal(inspected.analyzedOnly, true);
    assert.equal(inspected.blob, undefined);
    assert.ok(inspected.analysis, "fresh analysis is returned for caching");
    assert.ok(inspected.scenes.length >= 2);
    assert.equal(inspected.scenes[0].speaker, "left");
    assert.equal(inspected.scenes[1].speaker, "right");

    // Re-run with precomputed analysis, different size, and an override: skips analyzeVideo!
    scene.calls.length = 0;
    scene.opened.format = { mp4: true, width: 720, height: 1280 };
    scene.exported = { width: 720, height: 1280 };
    const overridden = await run({}, {
      size: 720,
      analysis: inspected.analysis,
      overrides: [{ scene: 1, speaker: "right" }],
    });
    assert.deepEqual(names(), ["open", "export"]);
    assert.equal(overridden.analysis, null);
    assert.equal(overridden.plan.out.w, 720);
    assert.equal(overridden.plan.out.h, 1280);
    assert.equal(overridden.scenes[0].speaker, "right");
    assert.equal(overridden.scenes[0].edited, true);

    // Dimension mismatch fails loudly with invalid_input.
    await assert.rejects(
      run({}, { analysis: { ...inspected.analysis, width: 1280, height: 720 } }),
      { code: "invalid_input", plain: true },
    );
  });
});

// ---- Synthetic analysis builder for agent-plan & cache tests ----
function makeTrack(id, shot, cx, start, end, scoreFn, { fw = 180, fh = 220, cy = 420 } = {}) {
  const frames = [];
  for (let t = start; t <= end + 1e-6; t += 0.2) {
    const tt = Number(t.toFixed(3));
    frames.push({
      t: tt,
      faceBox: { x: cx - fw / 2, y: cy - fh / 2, w: fw, h: fh },
      personBox: { x: cx - fw * 1.1, y: cy - fh * 0.7, w: fw * 2.2, h: fh * 3.0 },
      asdScore: scoreFn(tt),
    });
  }
  return { id, shot, kind: "person", score: 1, frames };
}

function makeInterviewAnalysis() {
  // 16s single shot, two speakers: left talks 0-5s, both talk 5-9s (crosstalk split), right talks 9-16s.
  return {
    width: 1920,
    height: 1080,
    duration: 16,
    shots: [{ id: "s0", start: 0, end: 16 }],
    tracks: [
      makeTrack("s0p1", "s0", 480, 0, 16, (t) => (t < 9 ? 0.95 : 0.05)),
      makeTrack("s0p2", "s0", 1440, 0, 16, (t) => (t >= 5 ? 0.95 : 0.05)),
    ],
    audio: { hop: 0.04, vad: new Array(400).fill(0.95) },
  };
}

// What the models really give: 25 looks a second, long decimals, hidden faces and eyes.
function makeNoisyAnalysis() {
  const analysis = { ...makeInterviewAnalysis(), fps: 25, hasAudio: true, hasSound: true, speakerChecked: true, out: { w: 1080, h: 1920 } };
  let seed = 7;
  const noise = (by) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed / 2 ** 32 - 0.5) * by; };
  const box = (x, y, w, h) => ({ x: x + noise(6), y: y + noise(6), w: w + noise(4), h: h + noise(4) });
  analysis.tracks = analysis.tracks.map((track, k) => ({ ...track, score: 0.9 + noise(0.1), frames: Array.from({ length: 400 }, (_, i) => {
    const hidden = i % 97 === 5, cx = k ? 1440 : 480, loud = k ? i >= 125 : i < 225;
    return {
      t: i / 25, faceBox: hidden ? null : box(cx - 90, 310, 180, 220),
      eyes: hidden ? null : [{ x: cx - 40 + noise(3), y: 400 + noise(3) }, { x: cx + 40 + noise(3), y: 400 + noise(3) }],
      personBox: i % 41 === 7 ? null : box(cx - 200, 266, 400, 660), asdScore: hidden ? null : (loud ? 0.9 : 0.08) + noise(0.1),
    };
  }) }));
  analysis.audio = { hop: 0.04, vad: Array.from({ length: 400 }, () => 0.9 + noise(0.1)), rms: Array.from({ length: 400 }, () => 0.2 + noise(0.1)) };
  return analysis;
}

describe("agent-plan: scenes, override validation & compilation", () => {
  it("builds accurate 1-based scenes for 1, 2, 3, 4 people, slides+webcam and fit", () => {
    assert.equal(describeScenes, buildScenes);

    // 1 person on left / middle / right
    for (const [cx, expectedSide] of [[300, "left"], [960, "middle"], [1620, "right"]]) {
      const a = {
        width: 1920, height: 1080, duration: 6,
        shots: [{ id: "s0", start: 0, end: 6 }],
        tracks: [makeTrack("s0p1", "s0", cx, 0, 6, () => 0.9)],
        audio: { hop: 0.04, vad: new Array(150).fill(0.9) },
      };
      const { scenes } = planForAgent(a);
      assert.equal(scenes.length, 1);
      assert.deepEqual(scenes[0], {
        scene: 1, start: 0, end: 6, layout: "follow", speaker: expectedSide,
        people: [{ id: "s0p1", side: expectedSide, speaking: true }], why: "person",
      });
    }

    // 2 people with speaker cut + crosstalk split
    const interview = makeInterviewAnalysis();
    const { scenes: twoScenes } = planForAgent(interview);
    assert.ok(twoScenes.length >= 3, `expected >= 3 scenes, got ${twoScenes.length}`);
    assert.equal(twoScenes[0].layout, "follow");
    assert.equal(twoScenes[0].speaker, "left");
    assert.deepEqual(twoScenes[0].people.map((p) => [p.id, p.side]), [["s0p1", "left"], ["s0p2", "right"]]);
    const splitScene = twoScenes.find((s) => s.layout === "split");
    assert.ok(splitScene, "expected a crosstalk split scene");
    assert.equal(splitScene.speaker, null);
    assert.equal(splitScene.why, "crosstalk");
    assert.deepEqual(splitScene.people.map((p) => p.speaking), [true, true]);

    // autoSplit: false prevents crosstalk split
    const { scenes: noSplitScenes } = planForAgent(interview, { autoSplit: false });
    assert.ok(noSplitScenes.every((s) => s.layout !== "split"));

    // 3 people: left, middle, right
    const three = {
      width: 1920, height: 1080, duration: 6,
      shots: [{ id: "s0", start: 0, end: 6 }],
      tracks: [
        makeTrack("pA", "s0", 300, 0, 6, () => 0.9),
        makeTrack("pB", "s0", 960, 0, 6, () => 0.1),
        makeTrack("pC", "s0", 1620, 0, 6, () => 0.1),
      ],
      audio: { hop: 0.04, vad: new Array(150).fill(0.9) },
    };
    const { scenes: threeScenes } = planForAgent(three);
    assert.deepEqual(threeScenes[0].people.map((p) => [p.id, p.side]), [["pA", "left"], ["pB", "middle"], ["pC", "right"]]);

    // 4 people: two "middle" candidates — speaker: "middle" picks closest to active-area center (960)
    const four = {
      width: 1920, height: 1080, duration: 6,
      shots: [{ id: "s0", start: 0, end: 6 }],
      tracks: [
        makeTrack("p1", "s0", 240, 0, 6, () => 0.9),
        makeTrack("p2", "s0", 740, 0, 6, () => 0.1),
        makeTrack("p3", "s0", 1000, 0, 6, () => 0.1),
        makeTrack("p4", "s0", 1680, 0, 6, () => 0.1),
      ],
      audio: { hop: 0.04, vad: new Array(150).fill(0.9) },
    };
    const fourInternal = resolveOverrides(four, { overrides: [{ scene: 1, speaker: "middle" }] });
    assert.equal(fourInternal[0].targetTrackId, "p3", "1000 is closer to 960 than 740");

    // Slides + webcam
    const slides = {
      width: 1920, height: 1080, duration: 8,
      shots: [{
        id: "s0", start: 0, end: 8,
        content: {
          screen: { rect: { x: 0, y: 0, w: 1920, h: 1080 } },
          webcam: { trackId: "cam1", rect: { x: 1500, y: 700, w: 380, h: 320 } },
        },
      }],
      tracks: [makeTrack("cam1", "s0", 1690, 0, 8, () => 0.9, { fw: 120, fh: 150, cy: 840 })],
      audio: { hop: 0.04, vad: new Array(200).fill(0.9) },
    };
    const { scenes: slideScenes } = planForAgent(slides);
    assert.equal(slideScenes[0].layout, "slides");
    assert.equal(slideScenes[0].speaker, "right");
    assert.equal(slideScenes[0].why, "slides");
    assert.throws(() => planForAgent(slides, { overrides: [{ scene: 1, offsetX: 0.2 }] }), /offsetX needs/);

    // Fit unseen
    const unseenFit = { width: 1920, height: 1080, length: 16, shots: [{ id: "0", start: 0, end: 16 }], tracks: [] };
    const { scenes: fitScenes } = planForAgent(unseenFit, { mode: "fit" });
    assert.deepEqual(fitScenes, [{ scene: 1, start: 0, end: 16, layout: "fit", speaker: null, people: [], why: "chosen" }]);
  });

  it("validateOverrides rejects every malformed or conflicting override upfront", () => {
    assert.deepEqual(validateOverrides(undefined), []);
    assert.deepEqual(validateOverrides([]), []);
    for (const [bad, pattern] of [
      ["not-an-array", /must be an array/],
      [Array.from({ length: 101 }, () => ({ scene: 1, layout: "fit" })), /at most 100/],
      [[null], /must be an object/],
      [[{ scene: 1, layout: "fit", extra: true }], /unknown field "extra"/],
      [[{ layout: "fit" }], /either scene or start and end/],
      [[{ scene: 1, start: 0, end: 5, layout: "fit" }], /cannot combine scene/],
      [[{ scene: 0, layout: "fit" }], /integer >= 1/],
      [[{ scene: 1.5, layout: "fit" }], /integer >= 1/],
      [[{ start: -1, end: 5, layout: "fit" }], /start must be/],
      [[{ start: 5, end: 5, layout: "fit" }], /end must be/],
      [[{ start: 5, end: 3, layout: "fit" }], /end must be/],
      [[{ scene: 1 }], /at least one of layout, speaker, or offsetX/],
      [[{ scene: 1, layout: "single" }], /layout must be follow, split, or fit/],
      [[{ scene: 1, speaker: "   " }], /non-empty string/],
      [[{ scene: 1, layout: "split", speaker: "left" }], /speaker cannot be combined/],
      [[{ scene: 1, layout: "fit", speaker: "left" }], /speaker cannot be combined/],
      [[{ scene: 1, offsetX: 1.5 }], /between -1 and 1/],
      [[{ scene: 1, offsetX: -1.5 }], /between -1 and 1/],
      [[{ scene: 1, layout: "fit", offsetX: 0.2 }], /offsetX cannot be combined/],
      [[{ scene: 1, panel: 1 }], /at least one of/],
      [[{ scene: 1, layout: "split", panel: 1 }], /panel requires offsetX/],
      [[{ scene: 1, offsetX: 0.1, panel: 2 }], /panel must be 0 or 1/],
      [[{ scene: 1, layout: "follow", offsetX: 0.1, panel: 1 }], /panel 1 cannot be combined/],
    ]) {
      assert.throws(() => validateOverrides(bad), (e) => e.code === "invalid_input" && pattern.test(e.message), JSON.stringify(bad));
    }
  });

  it("resolveOverrides produces byte-identical cameraAt() framing to createEdits()", () => {
    const analysis = makeInterviewAnalysis();
    const basePlan = planVideo(analysis, { v: 1, mode: "auto", autoSplit: true, overrides: [] });
    const seg1Mid = (basePlan.segments[0].start + basePlan.segments[0].end) / 2;
    const splitSeg = basePlan.segments.find((s) => s.layout === "split");
    const splitIdx = basePlan.segments.indexOf(splitSeg) + 1;
    const splitMid = (splitSeg.start + splitSeg.end) / 2;

    // Apply via UI edits.js
    const ui = createEdits(analysis);
    ui.pickFace(seg1Mid, "s0p2");
    ui.nudge(splitMid, -0.1, 0);
    ui.nudge(splitMid, 0.1, 1);

    // Apply equivalent declarative overrides via agent-plan.js
    const { plan: agentPlan, scenes } = planForAgent(analysis, {
      overrides: [
        { scene: 1, speaker: "right" },
        { scene: splitIdx, panel: 0, offsetX: -0.1 },
        { scene: splitIdx, panel: 1, offsetX: 0.1 },
      ],
    });

    assert.equal(scenes[0].speaker, "right");
    assert.equal(scenes[0].edited, true);
    assert.equal(scenes[splitIdx - 1].edited, true);

    for (let t = 0; t <= 16; t = Number((t + 0.2).toFixed(2))) {
      assert.deepEqual(
        cameraAt(agentPlan, t).views,
        cameraAt(ui.plan, t).views,
        `cameraAt views diverged at t=${t}s`,
      );
    }
  });

  // Look, edit one section, then edit another, the way an agent does it.
  const cutUp = [{ start: 1, end: 3, layout: "fit" }];
  const framing = (plan, from, to) => {
    const views = [];
    for (let t = from; t < to - 1e-6; t += 0.04) views.push(cameraAt(plan, t + 0.02).views);
    return views;
  };

  it("a number in any reply points at the scene it was shown with, or there is none", () => {
    const analysis = makeInterviewAnalysis();
    const first = planForAgent(analysis).scenes;
    assert.deepEqual(first.map((s) => s.scene), first.map((_, i) => i + 1));

    const edited = planForAgent(analysis, { overrides: cutUp }).scenes;
    assert.ok(edited.length > first.length, "the edit cut a scene");
    assert.ok(edited.some((s) => s.scene === null));
    for (const shown of edited.filter((s) => s.scene !== null)) {
      const again = first[shown.scene - 1];
      assert.deepEqual([shown.start, shown.end], [again.start, again.end], `scene ${shown.scene}`);
    }
    // Two scenes joined by an override are no longer either of them.
    const joined = planForAgent(analysis, { overrides: [{ start: 0, end: 16, layout: "fit" }] }).scenes;
    assert.deepEqual(joined.map((s) => s.scene), [null]);
    assert.throws(() => planForAgent(analysis, { overrides: [...cutUp, { scene: edited.length + 1, layout: "fit" }] }),
      (e) => e.code === "invalid_input" && /out of range.*before any override.*start and end/.test(e.message));
    assert.throws(() => validateOverrides([{ scene: null, layout: "fit" }]), /send start and end/);
  });

  it("a second edit changes the section it names and nothing else", () => {
    const analysis = makeInterviewAnalysis();
    const one = planForAgent(analysis, { overrides: cutUp });
    for (const shown of one.scenes) {
      const target = shown.scene === null ? { start: shown.start, end: shown.end } : { scene: shown.scene };
      const layout = shown.layout === "fit" ? "follow" : "fit";
      const two = planForAgent(analysis, { overrides: [...cutUp, { ...target, layout }] });
      assert.equal(two.plan.segments.find((s) => s.start <= shown.start + 1e-6 && s.end > shown.start + 1e-6).layout, layout === "fit" ? "fit" : "single");
      assert.deepEqual(framing(two.plan, 0, shown.start), framing(one.plan, 0, shown.start), `before ${shown.start}`);
      assert.deepEqual(framing(two.plan, shown.end, 16), framing(one.plan, shown.end, 16), `after ${shown.end}`);
    }
  });

  it("a rounded range leaves no flash of the old framing beside a cut", () => {
    const analysis = makeInterviewAnalysis();
    const { scenes } = planForAgent(analysis), split = scenes.find((s) => s.layout === "split");
    const edges = (overrides) => planForAgent(analysis, { overrides }).plan.segments.flatMap((s) => [s.start, s.end]);
    const exact = edges([{ start: split.start, end: split.end, layout: "fit" }]);
    for (const off of [-0.08, -0.05, -0.02, 0.02, 0.05, 0.08]) {
      assert.deepEqual(edges([{ start: split.start + off, end: split.end + off, layout: "fit" }]), exact, `off by ${off}`);
    }
    // The edge of an earlier override is a cut too.
    assert.deepEqual(edges([...cutUp, { start: 3.05, end: 3.8, layout: "split" }]), edges([...cutUp, { start: 3, end: 3.8, layout: "split" }]));
    // Farther away is a choice, and a very short range is never swallowed.
    const [range] = resolveOverrides(analysis, { overrides: [{ start: split.start + 0.2, end: split.end, layout: "fit" }] });
    assert.equal(range.from, split.start + 0.2);
    const [brief] = resolveOverrides(analysis, { overrides: [{ start: split.start - 0.04, end: split.start + 0.04, layout: "fit" }] });
    assert.deepEqual([brief.from, brief.to], [split.start - 0.04, split.start + 0.04]);
  });

  it("refuses to move a second panel that is not there", () => {
    const analysis = makeInterviewAnalysis();
    const splitNumber = planForAgent(analysis).scenes.find((s) => s.layout === "split").scene;
    const nudge = { scene: 1, offsetX: 0.2, panel: 1 };
    const refused = (overrides, pattern, from = analysis) =>
      assert.throws(() => planForAgent(from, { overrides }), (e) => e.code === "invalid_input" && pattern.test(e.message), JSON.stringify(overrides));
    refused([nudge], /Override 1: panel 1 needs a split screen, and 0–\S+s has none/);
    refused([{ ...nudge, speaker: "right" }], /panel 1 cannot be combined with speaker/);
    const alone = { ...analysis, tracks: analysis.tracks.slice(0, 1) };
    refused([{ ...nudge, layout: "split" }], /needs two people/, alone);
    // Fine on a split screen, in either order, and when a later override replaces it.
    for (const overrides of [
      [{ ...nudge, scene: splitNumber }],
      [{ ...nudge, layout: "split" }],
      [nudge, { scene: 1, layout: "split" }],
      [{ ...nudge, scene: splitNumber }, { scene: splitNumber, layout: "fit" }],
    ]) assert.ok(planForAgent(analysis, { overrides }).scenes.length, JSON.stringify(overrides));
  });

  it("only nudges ranges with a crop, even when the layout comes from another edit", () => {
    const analysis = makeInterviewAnalysis();
    const nudge = { scene: 1, panel: 0, offsetX: 0.25 };
    const fit = { scene: 1, layout: "fit" };
    const follow = { scene: 1, layout: "follow" };
    assert.throws(() => planForAgent(analysis, { mode: "fit", overrides: [nudge] }), /offsetX needs/);
    assert.throws(() => planForAgent(analysis, { overrides: [fit, nudge] }), /Override 2.*offsetX needs/);
    const a = planForAgent(analysis, { overrides: [fit, nudge, follow] });
    const b = planForAgent(analysis, { overrides: [fit, follow, nudge] });
    assert.deepEqual(framing(a.plan, 0, 4), framing(b.plan, 0, 4));
    assert.notDeepEqual(framing(a.plan, 0, 4), framing(planForAgent(analysis).plan, 0, 4));
    assert.equal(planForAgent(analysis, { overrides: [nudge, fit] }).scenes[0].layout, "fit");
  });

  it("says null, not false, when nobody checked who was speaking", () => {
    const analysis = makeInterviewAnalysis();
    const unheard = { ...analysis, tracks: analysis.tracks.map((t) => ({ ...t, frames: t.frames.map((f) => ({ ...f, asdScore: null })) })) };
    for (const { people } of planForAgent(unheard).scenes) assert.deepEqual(people.map((p) => p.speaking), [null, null]);
    assert.ok(planForAgent(analysis).scenes.some(({ people }) => people.some((p) => p.speaking === false)), "checked and silent stays false");
  });

  it("mode fit with follow override requires analysis and follows only inside that range", () => {
    const overrides = [{ start: 0, end: 4, layout: "follow" }];
    assert.equal(overridesNeedAnalysis(overrides), true);
    assert.equal(overridesNeedAnalysis([{ start: 0, end: 4, layout: "fit" }]), false);

    const analysis = makeInterviewAnalysis();
    const { scenes } = planForAgent(analysis, { mode: "fit", overrides });
    assert.equal(scenes[0].layout, "follow");
    assert.equal(scenes[0].start, 0);
    assert.equal(scenes[0].end, 4);
    assert.equal(scenes[0].edited, true);
    assert.equal(scenes[1].layout, "fit");
    assert.equal(scenes[1].start, 4);
    assert.equal(scenes[1].end, 16);
  });
});

describe("reframe analysis cache, server analysis.json & zero-Chrome fast path", () => {
  it("serves analysis.json over loopback without touching models, and returns 404 when absent", async (t) => {
    const { origins } = pins();
    const runtime = await fakeRuntime(["reframe-agent.js"]);
    const payload = Buffer.from(JSON.stringify(makeInterviewAnalysis()), "utf8");

    const server = await startReframeServer({
      mode: "auto",
      needsAnalysis: true,
      analysisBytes: payload,
      offline: true,
      origins,
      runtimeDirs: [runtime],
      onFailure: assert.fail,
    });
    t.after(() => server.close());

    const res = await fetch(server.url + "analysis.json");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(res.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), payload);
    assert.equal((await fetch(server.url + "analysis.json", { method: "POST" })).status, 405);
    assert.equal((await fetch(server.url + "models/faces/onnx/model.onnx")).status, 404);
    assert.equal((await fetch(server.url + "reframe-worker.js")).status, 404);

    // Without analysisBytes, analysis.json is 404
    const noAnalysis = await startReframeServer({
      mode: "fit",
      runtimeDirs: [runtime],
      onFailure: assert.fail,
    });
    t.after(() => noAnalysis.close());
    assert.equal((await fetch(noAnalysis.url + "analysis.json")).status, 404);
  });

  it("fingerprints files accurately, enforces 0700/0600 modes, TTL/LRU eviction, and clears via clearCache", async () => {
    const { origins } = pins();
    const bigFile = path.join(dir, "long.mp4");
    const content = Buffer.alloc(200_000, 1);
    await writeFile(bigFile, content);

    const k1 = await computeAnalysisKey(bigFile, origins);
    const kSame = await computeAnalysisKey(bigFile, origins);
    assert.equal(k1.key, kSame.key);

    // Two exports can share their intro, credits, size and timestamp.
    const otherFile = path.join(dir, "different-middle.mp4");
    const sameEnds = Buffer.from(content);
    sameEnds[100_000] ^= 1;
    await writeFile(otherFile, sameEnds);
    for (const file of [bigFile, otherFile]) await utimes(file, 1e9, 1e9);
    assert.notEqual((await computeAnalysisKey(bigFile, origins)).key, (await computeAnalysisKey(otherFile, origins)).key);

    // Changing first 64 KiB changes key
    const headMod = Buffer.from(content);
    headMod[100] ^= 1;
    await writeFile(bigFile, headMod);
    const kHead = await computeAnalysisKey(bigFile, origins);
    assert.notEqual(kHead.key, k1.key);

    // Changing last 64 KiB changes key
    const tailMod = Buffer.from(content);
    tailMod[tailMod.length - 100] ^= 1;
    await writeFile(bigFile, tailMod);
    const kTail = await computeAnalysisKey(bigFile, origins);
    assert.notEqual(kTail.key, k1.key);

    // Changing mtime changes key
    const prevStat = await stat(bigFile);
    await utimes(bigFile, new Date(prevStat.atimeMs), new Date(prevStat.mtimeMs + 5000));
    const kMtime = await computeAnalysisKey(bigFile, origins);
    assert.notEqual(kMtime.key, kTail.key);

    // Changing file size changes key
    await writeFile(bigFile, Buffer.concat([tailMod, Buffer.from([9])]));
    const kSize = await computeAnalysisKey(bigFile, origins);
    assert.notEqual(kSize.key, kMtime.key);

    // Changing model pins changes key
    const otherOrigins = {
      ...origins,
      voices: { ...origins.voices, revision: "c".repeat(40) },
    };
    const kPin = await computeAnalysisKey(bigFile, otherOrigins);
    assert.notEqual(kPin.key, kSize.key);

    // Write cache entry and verify permissions (0700 dir, 0600 file)
    const analysis = makeInterviewAnalysis();
    const gz = encodeCacheEnvelope(analysis, kTail);
    assert.equal(await writeCachedAnalysis(kTail.key, gz), true);
    const cacheSubdir = reframeAnalysisCacheDir();
    const filePath = path.join(cacheSubdir, `${kTail.key}.json.gz`);
    if (process.platform !== "win32") {
      assert.equal((await stat(cacheSubdir)).mode & 0o777, 0o700);
      assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    }

    // Cache hit returns analysis; wrong pin misses and deletes
    const hit = await readCachedAnalysis(kTail.key, { expectedPinHash: kTail.modelPinHash });
    assert.equal(hit.width, 1920);
    assert.equal(await readCachedAnalysis(kTail.key, { expectedPinHash: "0".repeat(64) }), null);
    assert.equal(existsSync(filePath), false, "mismatched entry is pruned");

    // Corrupt entry is treated as miss and deleted
    await mkdir(cacheSubdir, { recursive: true, mode: 0o700 });
    await writeFile(filePath, "corrupt bytes");
    assert.equal(await readCachedAnalysis(kTail.key), null);
    assert.equal(existsSync(filePath), false);

    // LRU eviction enforces maxEntries
    const baseNow = Date.now();
    for (let i = 0; i < 4; i++) {
      const k = hash(`entry-${i}`);
      await writeCachedAnalysis(k, gz, { maxEntries: 2, now: baseNow + i * 1000 });
    }
    const remaining = (await readdir(cacheSubdir)).filter((n) => n.endsWith(".json.gz"));
    assert.equal(remaining.length, 2, "LRU caps entries to maxEntries");

    // TTL expiry deletes expired file on read
    const expiredKey = hash("expired");
    await writeCachedAnalysis(expiredKey, gz, { now: baseNow - 10_000 });
    const expiredPath = path.join(cacheSubdir, `${expiredKey}.json.gz`);
    await utimes(expiredPath, new Date(baseNow - 8 * 86_400_000), new Date(baseNow - 8 * 86_400_000));
    assert.equal(await readCachedAnalysis(expiredKey, { now: baseNow }), null);
    assert.equal(existsSync(expiredPath), false);

    // listCache includes analysis files so status and clearCache counts agree
    const listed = await listCache();
    assert.equal(listed.fileCount, 2);
    const cleared = await clearCache();
    assert.equal(cleared.removedFiles, 2);
    assert.equal(cleared.freedBytes, listed.totalBytes);
    assert.deepEqual(await readdir(cacheSubdir), []);
  });

  it("keeps a packed analysis small and gives back exactly the same one", async () => {
    // Rounded as the page does it.
    const rounded = JSON.parse(JSON.stringify(makeNoisyAnalysis(), (key, value) => typeof value === "number"
      ? key === "t" ? value : ["x", "y", "w", "h"].includes(key) ? Math.round(value * 10) / 10 : Math.round(value * 1e4) / 1e4 : value));
    delete rounded.audio.rms;
    const key = hash("packed"), meta = { modelPinHash: "p" }, bytes = encodeCacheEnvelope(rounded, meta);
    assert.ok(bytes.length * 5 < gzipSync(JSON.stringify(makeNoisyAnalysis())).length, "far smaller than the plain form");
    assert.equal(JSON.parse(gunzipSync(bytes)).analysis.packed, 1);
    assert.equal(await writeCachedAnalysis(key, bytes), true);
    const back = await readCachedAnalysis(key, { expectedPinHash: "p" });
    assert.deepEqual(back, rounded);
    const overrides = [{ scene: 1, speaker: "right" }, { start: 10, end: 12, layout: "split" }];
    for (const mode of ["auto", "split", "fit"]) {
      const plan = planVideo(rounded, { v: 1, mode, autoSplit: true, overrides: [] });
      assert.deepEqual(planVideo(back, { v: 1, mode, autoSplit: true, overrides: [] }), plan);
      assert.deepEqual(buildScenes(back, plan), buildScenes(rounded, plan));
      assert.deepEqual(resolveOverrides(back, { mode, overrides }), resolveOverrides(rounded, { mode, overrides }));
    }
    assert.equal(packAnalysis(packAnalysis(rounded)).packed, 1);
    assert.equal(unpackAnalysis(rounded), rounded, "a plain analysis passes through");

    // Numbers that do not round, and frames of a shape nobody expected, come back too.
    for (const frames of [
      makeNoisyAnalysis().tracks[0].frames, [], [{ t: 0, faceBox: { x: 1, y: 2, w: 3, h: 4, tilt: 5 }, note: "new" }],
      [{ t: 0, faceBox: null }, { t: 1 }], [{ t: 0, eyes: [{ x: 1, y: 2 }] }],
    ]) {
      const odd = { ...rounded, later: { kept: [1.23456789] }, tracks: [{ ...rounded.tracks[0], frames }] };
      assert.deepEqual(unpackAnalysis(JSON.parse(JSON.stringify(packAnalysis(odd)))), JSON.parse(JSON.stringify(odd)));
    }

    // A damaged column is a miss, and the file goes.
    const broken = JSON.parse(gunzipSync(bytes));
    broken.analysis.tracks[0].frames.fields[1][2].pop();
    await writeCachedAnalysis(key, gzipSync(JSON.stringify(broken)));
    assert.equal(await readCachedAnalysis(key), null);
    assert.equal(existsSync(path.join(reframeAnalysisCacheDir(), `${key}.json.gz`)), false);

    // A saved plan can be packed or plain. Only a plan tied to this video may be reused.
    const bound = { ...rounded, source: await videoSource(clip) };
    for (const [name, data] of [["copy.json.gz", encodeCacheEnvelope(bound, meta)], ["plain.json", JSON.stringify(bound)]]) {
      await writeFile(path.join(dir, name), data);
      assert.deepEqual((await readExternalAnalysis(path.join(dir, name), clip)).analysis, rounded, name);
    }
    await writeFile(path.join(dir, "unbound.json.gz"), bytes);
    await assert.rejects(readExternalAnalysis(path.join(dir, "unbound.json.gz"), clip), /does not say which video/);
  });

  it("ignores cached v4 and v5 analyses with obsolete movie clocks", async () => {
    const meta = await computeAnalysisKey(clip, pins().origins);
    const analysis = makeInterviewAnalysis();
    for (const analyzerVersion of ["reframe-analysis-v4", "reframe-analysis-v5"]) {
      await writeCachedAnalysis(meta.key, encodeCacheEnvelope(analysis, { ...meta, analyzerVersion }));
      assert.ok(!await readCachedAnalysis(meta.key));
    }
    await writeCachedAnalysis(meta.key, encodeCacheEnvelope(analysis, meta));
    assert.equal((await readCachedAnalysis(meta.key)).duration, analysis.duration);
  });

  it("never saves or reuses an analysis whose speaker check failed", async () => {
    const { origins } = pins(), poisoned = { ...makeInterviewAnalysis(), hasAudio: true, speakerChecked: false, speakerCheckedTo: 9.52 };
    const { key, modelPinHash, analyzerVersion } = await computeAnalysisKey(clip, origins);
    assert.equal(encodeCacheEnvelope(poisoned, { modelPinHash }), null);
    assert.equal(await writeCachedAnalysis(key, null), false);

    // One that got there some other way is a miss, and it goes.
    const file = path.join(reframeAnalysisCacheDir(), `${key}.json.gz`);
    await writeCachedAnalysis(key, gzipSync(JSON.stringify({ v: 1, analyzerVersion, modelPinHash, createdAt: 0, analysis: packAnalysis(poisoned) })));
    assert.equal(existsSync(file), true);
    assert.equal(await readCachedAnalysis(key, { expectedPinHash: modelPinHash }), null);
    assert.equal(existsSync(file), false);

    // The whole command: the video is saved with a warning, and the next run looks again.
    const failed = [{ from: "speaker_check", to: "largest_face", reason: "speaker_check_failed" }], seen = [];
    const parts = (analysis) => {
      const { parts, seen: page } = stage({ work: async ({ seen }) => {
        const { speakerChecked, speakerCheckedTo } = analysis;
        seen.analysis = analysis;
        return { facts: { ...FACTS, ...(speakerChecked === false && { speakerChecked, speakerCheckedTo }) }, size: MP4.length, hasAnalysis: true };
      } });
      seen.push(page);
      const { launchPersistentContext } = parts.chromium;
      parts.chromium.launchPersistentContext = async (...args) => {
        const context = await launchPersistentContext(...args), [page] = context.pages(), { waitForEvent } = page;
        let first = true;
        page.waitForEvent = async (...args) => {
          if (!first) return waitForEvent(...args);
          first = false;
          const download = path.join(dir, "analysis.tmp");
          await writeFile(download, gzipSync(JSON.stringify(analysis)));
          return { path: async () => download };
        };
        return context;
      };
      return { ...parts, origins };
    };
    const analysisOut = path.join(dir, "partial.json");
    const first = await reframeVideo({ inputPath: clip, analysisOut }, parts(poisoned));
    assert.deepEqual([first.speakerChecked, first.speakerCheckedTo, first.fallbacks], [false, 9.52, failed]);
    assert.deepEqual(first.scenes, SAMPLE_SCENES.map(s => ({ ...s, scene: null })), "offer time ranges only until the speaker check finishes");
    const lookup = await reframeVideo({ inputPath: clip, analysisIn: analysisOut, analyzeOnly: true });
    assert.ok(lookup.scenes.every(s => s.scene === null), "a supplied partial analysis is no more reliable");
    const edit = overrides => reframeVideo({ inputPath: clip, analysisIn: analysisOut, analyzeOnly: true, overrides });
    await assert.rejects(edit([{ scene: 1, layout: "fit" }]), /Scene numbers are unavailable/);
    const { start, end } = lookup.scenes[0];
    assert.equal((await edit([{ start, end, layout: "fit" }])).scenes[0].layout, "fit");
    assert.equal(existsSync(first.path), true);
    assert.equal(existsSync(file), false, "nothing was kept");
    assert.equal(JSON.parse(await readFile(analysisOut)).speakerChecked, false, "a file somebody asked for says so too");

    const second = await reframeVideo({ inputPath: clip, overwrite: true }, parts({ ...poisoned, speakerChecked: true, speakerCheckedTo: undefined }));
    assert.deepEqual([second.analysisCached, seen[1].server.analysisBytes, seen[1].options.captureAnalysis], [false, null, true], "the next run checks again");
    assert.deepEqual(["speakerChecked", "speakerCheckedTo", "fallbacks"].filter((name) => name in second), [], "a good run says nothing");
    assert.deepEqual(second.scenes, SAMPLE_SCENES);
    assert.equal(existsSync(file), true, "and a whole analysis is kept");
  });

  it("keeps the earlier analysis until a requested MP4 has been saved", async () => {
    const analysisIn = path.join(dir, "input.json"), analysisOut = path.join(dir, "scenes.json");
    const outputPath = path.join(dir, "vertical.mp4");
    await writeExternalAnalysis(analysisIn, makeInterviewAnalysis(), await videoSource(clip));
    for (const overwrite of [false, true]) {
      if (overwrite) {
        await writeFile(analysisOut, "old analysis");
        await writeFile(outputPath, "old video");
      }
      const job = { inputPath: clip, analysisIn, analysisOut, outputPath, overwrite };
      await assert.rejects(reframeVideo(job, stage({ size: MP4.length + 1 }).parts), /did not come out right/);
      if (overwrite) {
        assert.equal(await readFile(analysisOut, "utf8"), "old analysis");
        assert.equal(await readFile(outputPath, "utf8"), "old video");
      } else {
        assert.equal(existsSync(analysisOut), false);
        assert.equal(existsSync(outputPath), false);
      }
    }
    const done = await reframeVideo({ inputPath: clip, analysisIn, analysisOut, outputPath, overwrite: true }, stage().parts);
    assert.equal(done.analysisPath, analysisOut);
    assert.deepEqual(await readFile(outputPath), MP4);
    assert.deepEqual(await readFile(analysisOut), await readFile(analysisIn));
  });

  for (const cancel of [false, true]) {
    it(`scratch cleanup failure preserves the ${cancel ? "recovery path after cancellation" : "committed result"}`, async () => {
      const analysisIn = path.join(dir, "input.json");
      await writeExternalAnalysis(analysisIn, makeInterviewAnalysis(), await videoSource(clip));
      await writeFile(path.join(dir, "out.mp4"), "earlier");
      await writeFile(path.join(dir, "out.json"), "previous");
      // Isolate the fake native renderer and filesystem faults in the CLI process.
      const script = `
        import fs from "node:fs/promises";
        import { registerHooks, syncBuiltinESMExports } from "node:module";
        import { basename } from "node:path";
        registerHooks({ load(url, ctx, next) {
          if (!url.endsWith("/core/native-reframe.mjs")) return next(url, ctx);
          return { shortCircuit: true, format: "module", source:
            'import { writeFile } from "node:fs/promises";' +
            'export const inspectVideo = () => ({ video: { width: 1920, height: 1080, duration: 16 } });' +
            'export const renderPlan = (_, output) => writeFile(output, "0000ftypisom0000");' };
        } });
        const { rename, rm } = fs;
        const fail = () => { throw Object.assign(new Error("Failed"), { code: "EIO" }); };
        fs.rm = async (p, ...args) => basename(p).startsWith("td-video-") ? fail() : rm(p, ...args);
        fs.rename = async (from, to) => {
          if (from.endsWith(".bak")) fail();
          await rename(from, to);
          if (${cancel} && to.endsWith("out.mp4")) process.emit("SIGINT");
        };
        syncBuiltinESMExports();
        const { runCli } = await import(${JSON.stringify(new URL("../packages/tooldrawer/src/cli.mjs", import.meta.url).href)});
        process.exitCode = await runCli(process.argv.slice(1));
      `;
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, "reframe-video", clip,
        "--analysis-in", analysisIn, "--analysis-out", "out.json", "-o", "out.mp4", "--overwrite", "--offline", "--json"], {
        cwd: dir, encoding: "utf8", timeout: 10000,
        env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" },
      });
      const reply = JSON.parse(result.stdout);
      assert.equal(result.status, cancel ? 1 : 0, result.stdout);
      assert.equal(reply.ok, !cancel);
      assert.ok((await readdir(dir)).some(name => name.startsWith("td-video-")), "cleanup fault fired");
      assert.equal(await readFile(path.join(dir, "out.mp4"), "utf8"), "0000ftypisom0000");
      if (cancel) {
        const backup = (await readdir(dir)).find(name => name.endsWith(".bak"));
        assert.ok(backup && reply.error.hint?.includes(path.join(dir, backup)), result.stdout);
        assert.equal(await readFile(path.join(dir, backup), "utf8"), "earlier");
        assert.equal(await readFile(path.join(dir, "out.json"), "utf8"), "previous");
      } else {
        assert.deepEqual(await readFile(path.join(dir, "out.json")), await readFile(analysisIn));
      }
    });
  }

  for (const fault of ["ENOSPC", "cancel"]) {
    it(`keeps both earlier files after ${fault} between publishing the MP4 and analysis`, async () => {
      const [analysisIn, analysisOut, outputPath] = ["input.json", "scenes.json", "vertical.mp4"].map(name => path.join(dir, name));
      const source = await videoSource(clip);
      await writeExternalAnalysis(analysisIn, makeInterviewAnalysis(), source);
      await writeExternalAnalysis(analysisOut, { ...makeInterviewAnalysis(), speakerChecked: false }, source);
      const oldAnalysis = await readFile(analysisOut);
      const oldVideo = Buffer.concat([MP4, Buffer.from("earlier")]);
      await writeFile(outputPath, oldVideo);
      const stop = new AbortController(), events = [];
      const job = { inputPath: clip, analysisIn, analysisOut, outputPath, overwrite: true };
      const rename = fs.rename;
      let fired = false;
      fs.rename = async (from, to) => {
        if (fault === "ENOSPC" && to === analysisOut) {
          fired = true;
          throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
        }
        await rename(from, to);
        if (fault === "cancel" && to === outputPath) {
          fired = true;
          stop.abort();
        }
      };
      syncBuiltinESMExports();
      try {
        const run = reframeVideo({ ...job, signal: stop.signal, onProgress: e => events.push(e.stage) }, stage().parts);
        await assert.rejects(run, fault === "cancel" ? { name: "AbortError" } : { code: fault });
      } finally {
        fs.rename = rename;
        syncBuiltinESMExports();
      }
      assert.ok(fired);
      assert.ok(!events.includes("done"));
      assert.ok((await readFile(outputPath)).equals(oldVideo));
      assert.deepEqual(await readFile(analysisOut), oldAnalysis);
      assert.deepEqual((await readdir(dir)).filter(name => name.startsWith(".")), []);
      const retry = await reframeVideo(job, stage().parts);
      assert.deepEqual(await readFile(retry.path), MP4);
      assert.deepEqual(await readFile(retry.analysisPath), await readFile(analysisIn));
    });
  }

  it("keeps only times when an unreliable analysis is used, even with a finished speaker check", () => {
    const uncertain = { ...FACTS, speakerChecked: true, doubtful: true };
    assert.deepEqual(checkReframeFacts(uncertain).scenes, SAMPLE_SCENES.map(s => ({ ...s, scene: null })));
    assert.throws(() => checkReframeFacts(uncertain, { overrides: [{ scene: 1, layout: "fit" }] }), /Scene numbers are unavailable/);
    assert.equal(uncertain.scenes[0].scene, 1, "validation does not mutate the planner input");
  });

  it("never saves or reuses an analysis made while the graphics were failing", async () => {
    const { origins } = pins(), { key, modelPinHash, analyzerVersion } = await computeAnalysisKey(clip, origins);
    // Every other part of it looks fine, a finished speaker check included.
    const doubtful = { ...makeInterviewAnalysis(), hasAudio: true, speakerChecked: true, doubtful: true };
    assert.equal(encodeCacheEnvelope(doubtful, { modelPinHash }), null);
    await writeCachedAnalysis(key, gzipSync(JSON.stringify({ v: 1, analyzerVersion, modelPinHash, createdAt: 0, analysis: packAnalysis(doubtful) })));
    assert.equal(await readCachedAnalysis(key, { expectedPinHash: modelPinHash }), null);
    assert.equal(existsSync(path.join(reframeAnalysisCacheDir(), `${key}.json.gz`)), false);
  });

  it("treats every kind of damaged entry as a miss, before it can use much memory", async () => {
    const good = makeInterviewAnalysis(), packed = packAnalysis(good), [track, ...others] = packed.tracks, { shots: [shot, ...later] } = good;
    const save = (analysis) => gzipSync(JSON.stringify({ v: 1, analyzerVersion: ANALYZER_VERSION, createdAt: 0, analysis })), key = hash("damaged");
    const file = path.join(reframeAnalysisCacheDir(), `${key}.json.gz`), frames = (change) => ({ ...packed, tracks: [{ ...track, frames: { ...track.frames, ...change } }, ...others] });
    assert.ok(await writeCachedAnalysis(key, save(packed)));
    assert.ok(await readCachedAnalysis(key), "the same entry, whole");
    const damaged = {
      "a frame count no video has": frames({ count: 1e9 }), "a count below nothing": frames({ count: -1 }), "a count that is no number": frames({ count: "9" }),
      "frames without a field": frames({ count: 5, fields: [] }), "a scene that ends before it starts": { ...good, shots: [{ ...shot, end: shot.start - 1 }, ...later] },
      "a scene with no end": { ...good, shots: [{ ...shot, end: null }, ...later] }, "no scene": { ...good, shots: [null] },
      "a person without frames": { ...good, tracks: [{ id: "a" }] }, "no person": { ...good, tracks: [null] },
      "too many frames across tracks": { ...packed, tracks: Array.from({ length: 4 }, (_, i) => ({ ...track, id: `p${i}`, frames: { count: 150_000, fields: track.frames.fields } })) },
      "too many tracks": { ...packed, tracks: Array.from({ length: 5_001 }, (_, i) => ({ ...track, id: `p${i}`, frames: [] })) },
    };
    for (const [what, analysis] of Object.entries(damaged)) {
      await writeCachedAnalysis(key, save(analysis));
      assert.equal(await readCachedAnalysis(key), null, what);
      assert.equal(existsSync(file), false, what);
      await writeFile(path.join(dir, "bad.json"), JSON.stringify(analysis));
      await assert.rejects(readExternalAnalysis(path.join(dir, "bad.json")), { exitCode: EXIT_CODES.INPUT }, what);
    }
    // One that is far too large goes unread. Zeros after a good entry change nothing else.
    for (const [bytes, kept] of [[16 * 2 ** 20, true], [16 * 2 ** 20 + 1, false]]) {
      await writeFile(file, save(packed));
      await truncate(file, bytes);
      assert.deepEqual([await readCachedAnalysis(key) !== null, existsSync(file)], [kept, kept], `${bytes} bytes`);
    }
  });

  it("looks at the video again if the saved analysis contains a missing frame", async () => {
    const { origins } = pins(), meta = await computeAnalysisKey(clip, origins), file = path.join(reframeAnalysisCacheDir(), `${meta.key}.json.gz`);
    const good = makeInterviewAnalysis(), odd = { ...good, tracks: good.tracks.map((track) => ({ ...track, frames: [null] })) };
    for (const analyzeOnly of [true, false]) {
      await writeCachedAnalysis(meta.key, encodeCacheEnvelope(odd, meta));
      assert.ok(existsSync(file), "the cache holds a damaged entry");
      const { seen, parts } = stage();
      const made = await reframeVideo({ inputPath: clip, analyzeOnly, overwrite: true }, { ...parts, origins });
      assert.deepEqual([made.analysisCached, seen.server.analysisBytes, seen.options.captureAnalysis, existsSync(file)], [false, null, true, false]);
      // Somebody's own file is their choice, so they hear about it.
      await writeFile(path.join(dir, "odd.json"), JSON.stringify({ ...odd, source: await videoSource(clip) }));
      const own = stage();
      await assert.rejects(reframeVideo({ inputPath: clip, analyzeOnly, overwrite: true, analysisIn: path.join(dir, "odd.json") }, own.parts),
        { exitCode: EXIT_CODES.INPUT, message: /Not a valid analysis file/ });
      assert.equal(own.seen.launch, undefined, "before Chrome opens");
    }
    // A wrong override is told before Chrome opens too, and costs nobody the saved analysis.
    await writeCachedAnalysis(meta.key, encodeCacheEnvelope(good, meta));
    const wrong = stage();
    await assert.rejects(reframeVideo({ inputPath: clip, overwrite: true, overrides: [{ scene: 99, layout: "fit" }] }, { ...wrong.parts, origins }), { exitCode: EXIT_CODES.INPUT });
    assert.deepEqual([wrong.seen.launch, existsSync(file)], [undefined, true]);
  });

  it("warns people on stderr and agents in JSON when the speaker check failed", async () => {
    const file = path.join(dir, "partial.json"), ask = async (...args) => {
      const said = { out: "", err: "" };
      const code = await runCli(["reframe-video", clip, "--analyze-only", "--analysis-in", file, ...args], {
        stdout: { write: (text) => { said.out += text; } }, stderr: { write: (text) => { said.err += text; } },
      });
      assert.equal(code, 0, said.err);
      return said;
    };
    const source = await videoSource(clip);
    await writeFile(file, JSON.stringify({ ...makeInterviewAnalysis(), source, hasAudio: true, speakerChecked: false, speakerCheckedTo: 69.9 }));
    for (const args of [[], ["--quiet"], ["--json"]]) assert.match((await ask(...args)).err, /^Warning: Couldn't check who is speaking after 1:09, .*largest face/m, args.join());
    const { speakerChecked, speakerCheckedTo, fallbacks, warning } = JSON.parse((await ask("--json", "--quiet")).out);
    assert.deepEqual([speakerChecked, speakerCheckedTo], [false, 69.9]);
    assert.deepEqual(fallbacks, [{ from: "speaker_check", to: "largest_face", reason: "speaker_check_failed" }]);
    assert.match(warning, /Leave it out to check again/);

    // No sound means nobody to hear, which is no failure.
    for (const change of [{ hasAudio: false, speakerChecked: false }, { hasAudio: true, speakerChecked: true }, {}]) {
      await writeFile(file, JSON.stringify({ ...makeInterviewAnalysis(), source, ...change }));
      const { out, err } = await ask("--json");
      assert.doesNotMatch(err, /Warning/);
      assert.deepEqual(["speakerChecked", "warning"].filter((name) => name in JSON.parse(out)), []);
    }
  });

  it("runs analyzeOnly directly in Node (<10 ms, zero Chrome) on cache hit or --analysis-in", async () => {
    const { origins } = pins();
    const analysis = makeInterviewAnalysis();
    const keyMeta = await computeAnalysisKey(clip, origins);
    await writeCachedAnalysis(keyMeta.key, encodeCacheEnvelope(analysis, keyMeta));

    let chromeCalled = false;
    const parts = {
      origins,
      chromium: { launchPersistentContext: async () => { chromeCalled = true; throw Error("should not launch Chrome"); } },
    };

    const analysisOut = path.join(dir, "dumped-analysis.json");
    for (const override of [{ scene: 999, layout: "fit" }, { start: 99, end: 120, layout: "follow" }, { scene: 1, speaker: "absent" }]) {
      await assert.rejects(reframeVideo({ inputPath: clip, analyzeOnly: true, overrides: [override] }, parts),
        { code: "invalid_input", hint: /analyzeOnly|--analyze-only/ });
    }
    const inspected = await reframeVideo({
      inputPath: clip,
      analyzeOnly: true,
      overrides: [{ scene: 1, speaker: "right" }],
      analysisOut,
    }, parts);
    assert.equal(chromeCalled, false, "Chrome must not launch on cached analyzeOnly");
    assert.equal(inspected.analyzedOnly, true);
    assert.equal(inspected.analysisCached, true);
    assert.equal(inspected.path, undefined);
    assert.equal(inspected.analysisPath, analysisOut);
    assert.equal(inspected.scenes[0].speaker, "right");
    assert.equal(inspected.scenes[0].edited, true);

    // External --analysis-in also skips Chrome even with useAnalysisCache: false
    const loaded = await readExternalAnalysis(analysisOut, clip);
    assert.equal(loaded.analysis.width, 1920);
    const fromExt = await reframeVideo({
      inputPath: clip,
      analyzeOnly: true,
      analysisIn: analysisOut,
      useAnalysisCache: false,
      autoSplit: false,
    }, parts);
    assert.equal(chromeCalled, false);
    assert.equal(fromExt.analysisCached, true);
    assert.ok(fromExt.scenes.every((s) => s.layout !== "split"));
  });

  it("downloads fresh analysis from page to populate cache and reuses it on next export", async () => {
    const { origins } = pins();
    const analysis = makeInterviewAnalysis();
    const gzPayload = gzipSync(Buffer.from(JSON.stringify(analysis), "utf8"));

    let downloadIndex = 0;
    const seen = { serverCalls: [] };
    const makeParts = () => {
      const page = {
        on: () => {},
        exposeFunction: async () => {},
        goto: async () => {},
        locator: () => ({ setInputFiles: async () => {} }),
        evaluate: async (_fn, arg) => {
          if (!arg) return;
          seen.lastEval = arg;
          return {
            facts: { ...FACTS, scenes: SAMPLE_SCENES },
            size: MP4.length,
            hasAnalysis: Boolean(arg.captureAnalysis),
          };
        },
        waitForEvent: async () => ({
          path: async () => {
            const idx = downloadIndex++;
            const f = path.join(dir, `dl-${idx}.tmp`);
            await writeFile(f, idx === 0 ? gzPayload : MP4);
            return f;
          },
        }),
      };
      const context = { on: () => {}, route: async () => {}, pages: () => [page], close: async () => {} };
      return {
        origins,
        chromium: { launchPersistentContext: async () => context },
        startReframeServer: async (opts) => {
          seen.serverCalls.push(opts);
          return { url: BASE, close: async () => {} };
        },
      };
    };

    const out1 = path.join(dir, "pass1.mp4");
    const first = await reframeVideo({ inputPath: clip, outputPath: out1 }, makeParts());
    assert.equal(first.analysisCached, false);
    assert.equal(seen.serverCalls[0].analysisBytes, null);

    // Second run hits cache: passes analysisBytes to server, skips captureAnalysis
    downloadIndex = 1; // Only MP4 download happens
    const out2 = path.join(dir, "pass2.mp4");
    const second = await reframeVideo({
      inputPath: clip,
      outputPath: out2,
      size: 720,
      overrides: [{ scene: 1, layout: "fit" }],
    }, makeParts());
    assert.equal(second.analysisCached, true);
    assert.ok(Buffer.isBuffer(seen.serverCalls[1].analysisBytes));
    assert.equal(seen.lastEval.options.analysisUrl, `${BASE}analysis.json`);
    assert.equal(seen.lastEval.options.size, 720);
    assert.equal(seen.lastEval.captureAnalysis, undefined);

    // writeExternalAnalysis refuses overwriting input file
    await assert.rejects(writeExternalAnalysis(clip, analysis, await videoSource(clip), { overwrite: true, inputPaths: [clip] }), /is the input file/);
  });

  it("refuses a saved analysis of another video before Chrome opens, for a look and for a save", async () => {
    const { seen, parts } = stage();
    const saved = path.join(dir, "scenes.json");
    await writeExternalAnalysis(saved, makeInterviewAnalysis(), await videoSource(clip));

    // Same size on disk, and nothing about its shape or length can be known here.
    const other = path.join(dir, "other.mov");
    await writeFile(other, "b video");
    const wrong = { code: "invalid_input", message: /made from a different video/, hint: /--analysis-out/ };
    for (const options of [{ analyzeOnly: true }, { analyzeOnly: true, mode: "fit" }, { outputPath: path.join(dir, "o.mp4") }]) {
      await assert.rejects(reframeVideo({ inputPath: other, analysisIn: saved, ...options }, parts), wrong);
    }
    assert.equal(seen.launch, undefined, "Chrome never opened");
    assert.equal(existsSync(path.join(dir, "o.mp4")), false);

    // The same video under another name and date still matches.
    const moved = path.join(dir, "renamed.mov");
    await copyFile(clip, moved);
    await utimes(moved, new Date(0), new Date(0));
    const looked = await reframeVideo({ inputPath: moved, analysisIn: saved, analyzeOnly: true }, parts);
    assert.equal(looked.analysisCached, true);
    assert.equal(seen.launch, undefined);
    await reframeVideo({ inputPath: moved, analysisIn: saved, outputPath: path.join(dir, "m.mp4") }, parts);
    assert.deepEqual(JSON.parse(seen.server.analysisBytes), makeInterviewAnalysis(), "the page gets the plain analysis");

    // One changed byte in the middle of a long file is another video.
    const long = path.join(dir, "long.mov"), bytes = Buffer.alloc(400_000, 1);
    await writeFile(long, bytes);
    await writeExternalAnalysis(saved, makeInterviewAnalysis(), await videoSource(long), { overwrite: true });
    bytes[200_000] = 2;
    await writeFile(long, bytes);
    await assert.rejects(readExternalAnalysis(saved, long), { message: /made from a different video/ });

    const stop = AbortSignal.abort();
    await assert.rejects(videoSource(long, stop), { name: "AbortError" });
  });

  it("refuses an analysis file that does not say which video it came from", async () => {
    const old = path.join(dir, "old.json");
    const { bytes, sha256 } = await videoSource(clip);
    for (const source of [undefined, null, {}, { bytes }, { bytes, sha256: "x" }, { bytes: String(bytes), sha256 }]) {
      await writeFile(old, JSON.stringify({ ...makeInterviewAnalysis(), source }));
      await assert.rejects(reframeVideo({ inputPath: clip, analysisIn: old, analyzeOnly: true }), {
        code: "invalid_input", message: /does not say which video/,
      });
    }
  });

  it("ties a fresh --analysis-out file to the video as it was before the look", async () => {
    const gz = gzipSync(Buffer.from(JSON.stringify(makeInterviewAnalysis())));
    const { analyzedOnly, width, height, ...look } = { ...FACTS, analyzedOnly: true };
    const run = (analysisOut, during) => reframeVideo({ inputPath: clip, analyzeOnly: true, analysisOut, useAnalysisCache: false }, stage({
      made: gz, work: async () => { await during?.(); return { facts: { ...look, analyzedOnly }, hasAnalysis: true }; },
    }).parts);

    const good = path.join(dir, "good.json");
    assert.equal((await run(good)).analysisPath, good);
    assert.deepEqual((await readExternalAnalysis(good, clip)).analysis, makeInterviewAnalysis());

    const stale = path.join(dir, "stale.json");
    await run(stale, () => writeFile(clip, "another video"));
    await assert.rejects(readExternalAnalysis(stale, clip), { message: /made from a different video/ });
  });

  it("refuses a damaged analysis file and drops a damaged cache entry instead of planning from it", async () => {
    const { origins } = pins();
    const change = (edit) => { const a = makeInterviewAnalysis(); return edit(a) ?? a; };
    const damaged = {
      "a list": [],
      "an empty track": change((a) => { a.tracks = [{}]; }),
      "a null track": change((a) => { a.tracks = [null]; }),
      "frames that are not a list": change((a) => { a.tracks[0].frames = {}; }),
      "a null frame": change((a) => { a.tracks[0].frames[3] = null; }),
      "a frame without a time": change((a) => { delete a.tracks[0].frames[3].t; }),
      "frames out of order": change((a) => { a.tracks[0].frames.reverse(); }),
      "text in a box": change((a) => { a.tracks[0].frames[3].faceBox.x = "480"; }),
      "half a box": change((a) => { delete a.tracks[0].frames[3].personBox.w; }),
      "one eye": change((a) => { a.tracks[0].frames[3].eyes = [{ x: 1, y: 1 }]; }),
      "two tracks with one name": change((a) => { a.tracks[1].id = a.tracks[0].id; }),
      "a track in no shot": change((a) => { a.tracks[0].shot = "s9"; }),
      "no shots": change((a) => { a.shots = []; }),
      "no shots in a single frame": change((a) => { a.duration = 0.04; a.tracks = []; a.shots = []; }),
      "a null shot": change((a) => { a.shots = [null]; }),
      "a shot without an end": change((a) => { delete a.shots[0].end; }),
      "shots that stop early": change((a) => { a.shots[0].end = 9; }),
      "shots with a gap": change((a) => { a.shots = [{ id: "s0", start: 0, end: 4 }, { id: "s1", start: 6, end: 16 }]; }),
      "a webcam without a place": change((a) => { a.shots[0].content = { screen: {}, webcam: { trackId: "s0p1" } }; }),
      "an endless video": change((a) => { a.duration = a.shots[0].end = 1e12; }),
      "sound that is not a list": change((a) => { a.audio.vad = "loud"; }),
      "sound without a step": change((a) => { delete a.audio.hop; }),
    };
    const source = await videoSource(clip), file = path.join(dir, "damaged.json"), meta = await computeAnalysisKey(clip, origins);
    const entry = path.join(reframeAnalysisCacheDir(), `${meta.key}.json.gz`);
    for (const [name, analysis] of Object.entries(damaged)) {
      await writeFile(file, JSON.stringify(Array.isArray(analysis) ? analysis : { ...analysis, source }));
      await assert.rejects(reframeVideo({ inputPath: clip, analysisIn: file, analyzeOnly: true }), {
        code: "invalid_input", message: /^Not a valid analysis file/,
      }, name);

      // Insert the damaged value directly. The packer assumes well-formed tracks.
      await writeCachedAnalysis(meta.key, gzipSync(JSON.stringify({ v: 1, ...meta, createdAt: Date.now(), analysis })));
      const { seen, parts } = stage({ work: () => ({ facts: { ...FACTS, analyzedOnly: true } }) });
      const again = await reframeVideo({ inputPath: clip, analyzeOnly: true }, { ...parts, origins });
      assert.equal(again.analysisCached, false, name);
      assert.ok(seen.launch, `${name}: looks at the video again`);
      assert.equal(existsSync(entry), false, `${name}: the entry is gone`);
    }
  });

  it("accepts everything the analyzer can leave out or mark as unknown", () => {
    const a = makeInterviewAnalysis();
    Object.assign(a, { fps: null, hasAudio: true, speakerChecked: false, out: { w: 1080, h: 1920 }, audio: { hop: 0.04, vad: [], rms: [] } });
    a.shots = [
      { id: 0, start: 0, end: 8.02, cleanTo: 7.9 },
      { id: 1, start: 8.02, end: 16, cleanFrom: 8.2, content: { screen: {}, webcam: { trackId: "s1p1", rect: { x: 0, y: 0, w: 300, h: 200 } } } },
    ];
    Object.assign(a.tracks[0], { shot: 0, id: "s0p1" });
    Object.assign(a.tracks[1], { shot: 1, id: "s1p1", kind: "object" });
    Object.assign(a.tracks[0].frames[0], { faceBox: null, eyes: null, asdScore: null });
    Object.assign(a.tracks[0].frames[1], { personBox: null, eyes: [{ x: 1, y: 2 }, { x: 3, y: 4 }] });
    assert.equal(validateAnalysisObject(a), true);
    assert.equal(validateAnalysisObject({ ...a, tracks: [], audio: undefined }), true);
    assert.ok(planForAgent(a).scenes.length);
  });

  it("never leaks inputPath, scenes, overrides or analysisPath into lab diagnostics", async () => {
    const fakeHome = path.join(dir, "home");
    const labDir = path.join(fakeHome, ".local", "share", "tooldrawer-qa");
    await mkdir(labDir, { recursive: true });
    const canaryInput = path.join(dir, "CANARY_SECRET_INTERVIEW_NAME.mp4");
    await writeFile(canaryInput, "video");
    const canaryAnalysis = path.join(dir, "CANARY_ANALYSIS_FILE.json");
    await writeExternalAnalysis(canaryAnalysis, makeInterviewAnalysis(), await videoSource(canaryInput), { inputPaths: [canaryInput] });

    const runResult = await new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        [
          CLI_BIN, "reframe-video", canaryInput,
          "--analyze-only",
          "--analysis-in", canaryAnalysis,
          "--overrides", JSON.stringify([{ scene: 1, speaker: "CANARY_SPEAKER_ID" }]),
          "--json",
        ],
        {
          env: {
            ...process.env,
            HOME: fakeHome,
            USERPROFILE: fakeHome,
            TOOLDRAWER_CACHE_DIR: path.join(fakeHome, "cache"),
            TOOLDRAWER_DIAGNOSTICS: "lab",
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });
    assert.equal(runResult.code, 2, "invalid speaker exits 2");

    // Also run a valid cached analyze-only call to record a successful diagnostics row
    const okResult = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [
          CLI_BIN, "reframe-video", canaryInput,
          "--analyze-only",
          "--analysis-in", canaryAnalysis,
          "--overrides", JSON.stringify([{ scene: 1, speaker: "right" }]),
          "--json",
        ],
        {
          env: {
            ...process.env,
            HOME: fakeHome,
            USERPROFILE: fakeHome,
            TOOLDRAWER_CACHE_DIR: path.join(fakeHome, "cache"),
            TOOLDRAWER_DIAGNOSTICS: "lab",
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });
    assert.equal(okResult.code, 0, okResult.stderr);

    // The same analysis with another video is refused, and the report still holds no name or hash.
    const otherVideo = path.join(dir, "CANARY_OTHER_VIDEO.mp4");
    await writeFile(otherVideo, "movie");
    const refused = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [CLI_BIN, "reframe-video", otherVideo, "--analyze-only", "--analysis-in", canaryAnalysis, "--json"],
        {
          env: {
            ...process.env,
            HOME: fakeHome,
            USERPROFILE: fakeHome,
            TOOLDRAWER_CACHE_DIR: path.join(fakeHome, "cache"),
            TOOLDRAWER_DIAGNOSTICS: "lab",
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });
    assert.equal(refused.code, 2, refused.stderr);
    assert.match(JSON.parse(refused.stdout).error.message, /made from a different video/);

    const labLog = await readFile(path.join(labDir, "cli-lab.jsonl"), "utf8");
    const rows = labLog.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.length, 3);
    for (const video of [canaryInput, otherVideo]) assert.equal(labLog.includes((await videoSource(video)).sha256), false);
    assert.equal(labLog.includes("CANARY_"), false, "no canary string may appear in diagnostics");
    for (const row of rows) {
      for (const forbidden of ["scenes", "overrides", "analysisPath", "inputPath"]) {
        assert.equal(Object.hasOwn(row, forbidden), false, `diagnostics must not contain ${forbidden}`);
      }
    }
  });
});
