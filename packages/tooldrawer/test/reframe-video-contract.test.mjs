// How the CLI and the local MCP server call Reframe Video, what counts as a
// finished result, and where its models may come from. Stand-ins replace the
// browser and the network, so this starts no Chrome and says nothing about the
// framing itself.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { findTool } from "../src/catalog.mjs";
import { runCli } from "../src/cli.mjs";
import { receiptFor } from "../src/core/receipt.mjs";
import { prepareReframeModels, reframeCacheStatus, reframeModel, reframeModels } from "../src/core/reframe-assets.mjs";
import { suggestCommand } from "../src/suggest.mjs";
import { checkReframeFacts, insidePage, launchError, pageError, reframeVideo } from "../src/tools/reframe-video.mjs";

const SCENES = [
  { scene: 1, start: 0, end: 4, layout: "follow", speaker: "left", people: [{ id: "s0p1", side: "left", speaking: true }], why: "speaker" },
  { scene: 2, start: 4, end: 8, layout: "split", speaker: null, people: [{ id: "s0p1", side: "left", speaking: true }, { id: "s0p2", side: "right", speaking: true }], why: "crosstalk" },
  { scene: 3, start: 8, end: 12.346, layout: "fit", speaker: null, people: [], why: "no-subject" },
];
const FACTS = { width: 720, height: 1280, originalWidth: 1280, originalHeight: 720, durationSec: 12.34567, shots: 3, speakerCuts: 2, layout: "mixed", wholePictureScenes: 1, scenes: SCENES };
let dir;
before(async () => { dir = await mkdtemp(path.join(tmpdir(), "td-reframe-video-")); });
after(() => rm(dir, { recursive: true, force: true }));
const video = async (name) => {
  const file = path.join(dir, name);
  await writeFile(file, "video");
  return file;
};

// A page that answers like the real one: it hands over an MP4 and says what it did.
// With `analysis` it hands that over first. A function takes the place of that moment.
function parts({ facts = FACTS, failure, launch, analysis } = {}) {
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from([0, 0, 0, 12]), Buffer.from("mdatdata")]);
  const seen = { closed: 0, stopped: 0 };
  const first = typeof analysis === "function" ? analysis : () => JSON.stringify(analysis);
  const downloads = analysis ? [first, () => mp4] : [() => mp4];
  const page = {
    on() {}, exposeFunction: async () => {}, goto: async (url) => { seen.url = url; },
    locator: () => ({ setInputFiles: async (file) => { seen.file = file; } }),
    evaluate: async (fn, given) => {
      if (!given) return undefined;
      seen.options = given.options;
      return failure ? { failure } : { facts, size: mp4.length, hasAnalysis: Boolean(analysis) };
    },
    waitForEvent: async () => ({ path: async () => { const file = path.join(dir, "download"); await writeFile(file, downloads.shift()()); return file; } }),
  };
  const context = { on() {}, route: async () => {}, pages: () => [page], close: async () => { seen.closed++; } };
  return {
    seen, mp4,
    chromium: { launchPersistentContext: async (profile, options) => { Object.assign(seen, { profile, launched: options }); if (launch) throw new Error(launch); return context; } },
    startReframeServer: async (options) => { seen.server = options; return { url: "http://127.0.0.1:1/secret/", close: async () => { seen.stopped++; } }; },
  };
}

describe("reframe-video command", () => {
  it("is one catalog entry that answers to both names", () => {
    assert.equal(findTool("reframe_video"), findTool("reframe-video"));
    assert.equal(findTool("reframe-video").id, "reframe-video");
    assert.equal(suggestCommand("reframe video"), "reframe-video");
  });

  it("refuses bad arguments before it opens a browser", async () => {
    const input = await video("refused.mp4");
    for (const [args, message] of [
      [[], /Missing video file path/],
      [[input, input], /single video file/],
      [[input, "--mode", "wide"], /Unknown mode "wide"/],
      [[input, "--follow"], /Unknown option/],
      [[path.join(dir, "gone.mp4")], /not found/i],
      [[input, "-o", input, "--overwrite"], /./],
    ]) {
      let text = "";
      const code = await runCli(["reframe-video", ...args, "--json"], { stdout: { write: (s) => { text += s; } }, stderr: { write() {} } });
      const { ok, error } = JSON.parse(text);
      assert.deepEqual([code, ok, error.code], [2, false, "invalid_input"], text);
      assert.match(error.message, message);
      assert.ok(error.hint);
    }
  });
});

describe("reframeVideo", () => {
  it("saves the page's MP4 beside the input and reports every promised field", async () => {
    const input = await video("talk.mp4"), browser = parts();
    const result = await reframeVideo({ inputPath: input }, browser);
    assert.equal(result.path, path.join(dir, "talk-vertical.mp4"));
    assert.deepEqual(await readFile(result.path), browser.mp4);
    const { required, properties } = findTool("reframe-video").jsonSchema.output;
    for (const key of required) assert.ok(key in result, key);
    for (const key of Object.keys(result)) assert.ok(key in properties, key);
    assert.equal(result.durationSec, 12.346);
    assert.equal(result.sha256, createHash("sha256").update(browser.mp4).digest("hex"));
    const { seen } = browser;
    assert.deepEqual([seen.file, seen.options, seen.server.mode], [input, { mode: "auto" }, "auto"]);
    assert.deepEqual([seen.profile, seen.launched.channel, seen.launched.headless], ["", "chrome", true]);
    for (const lock of ["--no-proxy-server", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost , EXCLUDE [::1]"]) assert.ok(seen.launched.args.includes(lock), lock);
    assert.deepEqual([seen.closed, seen.stopped], [1, 1], "Chrome and the server are closed");
    assert.equal(await readFile(input, "utf8"), "video", "the original is untouched");
  });

  it("never replaces a file unless asked, and never the input", async () => {
    const input = await video("again.mp4"), out = await video("again-vertical.mp4");
    await assert.rejects(reframeVideo({ inputPath: input }, parts()), /exists/i);
    assert.equal(await readFile(out, "utf8"), "video");
    await assert.rejects(reframeVideo({ inputPath: input, outputPath: input, overwrite: true }, parts()), { code: "invalid_input" });
    assert.equal((await reframeVideo({ inputPath: input, overwrite: true, mode: "fit" }, parts())).path, out);
  });

  it("saves nothing when the page fails, reports nonsense or cannot start, and still cleans up", async () => {
    const input = await video("broken.mp4"), out = path.join(dir, "broken-vertical.mp4");
    const failure = { message: "This video is already upright.", code: "invalid_input", plain: true };
    for (const [options, expected] of [
      [{ failure }, { code: "invalid_input", message: failure.message }],
      [{ facts: { ...FACTS, width: 1280, height: 720 } }, { message: /did not come out right/ }],
      [{ launch: "Chromium distribution 'chrome' is not found at /x" }, { code: "unsupported", hint: /google\.com\/chrome/ }],
    ]) {
      const browser = parts(options);
      await assert.rejects(reframeVideo({ inputPath: input }, browser), expected);
      assert.ok(!existsSync(out), JSON.stringify(expected));
      if (!options.launch) assert.deepEqual([browser.seen.closed, browser.seen.stopped], [1, 1]);
    }
  });

  describe("--analysis-out", () => {
    const analysis = { width: 1920, height: 1080, duration: 4, shots: [{ id: 0, start: 0, end: 4 }], tracks: [] };
    const run = async (name, options, browser = parts({ analysis })) =>
      reframeVideo({ inputPath: await video(`${name}.mp4`), analysisOut: path.join(dir, `${name}.json`), useAnalysisCache: false, ...options }, browser);
    const lose = () => { throw new Error("download.path: canceled"); };
    // Another program takes the name while Chrome works on the video.
    const taken = (name, browser) => ({ ...browser, startReframeServer: async (options) => {
      await writeFile(path.join(dir, `${name}.json`), "not ours");
      return browser.startReframeServer(options);
    } });

    it("saves the analysis, and copies a saved one without a browser", async () => {
      const { analysisPath, warning } = await run("saved");
      assert.deepEqual([analysisPath, warning], [path.join(dir, "saved.json"), undefined]);
      const copy = await run("copy", { inputPath: path.join(dir, "saved.mp4"), mode: "fit", analyzeOnly: true, analysisIn: analysisPath }, {});
      assert.deepEqual(await readFile(copy.analysisPath), await readFile(analysisPath));
    });

    it("is refused when nothing will make an analysis", async () => {
      const browser = parts();
      await assert.rejects(run("fit", { mode: "fit" }, browser), { code: "invalid_input", message: /mode fit/, hint: /--mode auto/ });
      assert.equal(browser.seen.server, undefined, "before any work");
    });

    it("never costs the finished video, and says what is missing", async () => {
      const { analysisPath: analysisIn } = await run("given");
      for (const [name, browser, reason, options] of [
        ["taken", taken("taken", parts({ analysis })), /already exists/],
        ["lost", parts({ analysis: lose }), /Chrome did not hand it over/],
        ["reused", taken("reused", parts()), /already exists/, { analysisIn }],
        ["none", parts(), /no analysis/],
      ]) {
        const result = await run(name, options, browser);
        assert.deepEqual(await readFile(result.path), browser.mp4);
        assert.match(result.warning, /analysis file was not saved/);
        assert.match(result.warning, reason);
        assert.ok(!("analysisPath" in result));
        assert.equal(receiptFor("reframe-video", result).warning, result.warning);
        assert.ok("warning" in findTool("reframe-video").jsonSchema.output.properties);
      }
      assert.equal(await readFile(path.join(dir, "taken.json"), "utf8"), "not ours");
    });

    it("fails a scenes-only run, which has nothing else to keep", async () => {
      const facts = { ...FACTS, analyzedOnly: true };
      await assert.rejects(run("scenes", { analyzeOnly: true }, taken("scenes", parts({ analysis, facts }))), /already exists/);
    });

    it("is not missed when only the cache wanted the analysis, but a stopped job still ends", async () => {
      const cacheOnly = { analysisOut: undefined, useAnalysisCache: true }, browser = parts({ analysis: lose });
      const result = await run("unasked", cacheOnly, browser);
      assert.deepEqual(await readFile(result.path), browser.mp4);
      assert.ok(!("warning" in result));

      const caller = new AbortController(), facts = { ...FACTS, analyzedOnly: true };
      const stopped = parts({ facts, analysis: () => { caller.abort(new Error("stopped by the caller")); return lose(); } });
      await assert.rejects(run("stopped", { ...cacheOnly, analyzeOnly: true, signal: caller.signal }, stopped), /stopped by the caller/);
    });
  });

  it("accepts only facts that can be true", () => {
    assert.deepEqual(Object.keys(checkReframeFacts({ ...FACTS, extra: 1 })), Object.keys({ width: 0, height: 0, originalWidth: 0, originalHeight: 0, durationSec: 0, shots: 0, speakerCuts: 0, layout: 0, wholePictureScenes: 0, scenes: 0 }));
    for (const change of [{ width: 721 }, { height: 0 }, { shots: 0 }, { speakerCuts: -1 }, { wholePictureScenes: 0.5 }, { durationSec: 0 }, { layout: "wide" }, { originalWidth: undefined }, { scenes: [] }, { scenes: undefined }])
      assert.throws(() => checkReframeFacts({ ...FACTS, ...change }), /did not come out right/, JSON.stringify(change));
  });

  it("passes on wording written for people and hides the rest", () => {
    assert.equal(pageError({ message: "This browser cannot save an MP4 video.", code: "not_supported", plain: true }).code, "unsupported");
    assert.equal(pageError({ message: "TypeError: x is undefined", code: "worker_failed" }).message, "Could not reframe this video.");
    const override = pageError({ message: "Override 1: panel 1 needs a split screen.", code: "invalid_input", plain: true, override: true });
    assert.match(override.hint, /analyzeOnly|--analyze-only/);
    assert.doesNotMatch(override.hint, /wide MP4/);
    assert.equal(pageError({ message: "The download stalled.", code: "stalled", plain: true }).code, "network_error");
    assert.match(launchError(Error("Target closed")).message, /could not start/);
  });

  it("keeps the page on its own address", () => {
    const base = "http://127.0.0.1:4000/secret/";
    for (const url of [base, base + "reframe-worker.js", "data:text/plain,x", "blob:http://127.0.0.1:4000/id"]) assert.ok(insidePage(url, base), url);
    for (const url of ["https://example.com/", "http://127.0.0.1:4000/other/", "http://127.0.0.1:4001/secret/", "blob:https://example.com/id"]) assert.ok(!insidePage(url, base), url);
  });
});

describe("Reframe Video's models", () => {
  const body = Buffer.from("a small synthetic model"), hash = (type) => createHash("sha256").update(body).digest(type);
  const origins = { "example-model": { revision: "a".repeat(40), repo: "example/model", files: { "model.onnx": { bytes: body.length, sha256: hash("hex"), parts: [hash("base64")] } } } };
  const url = `https://huggingface.co/example/model/resolve/${"a".repeat(40)}/model.onnx`;

  async function sandbox(t) {
    const cache = await mkdtemp(path.join(dir, "cache-")), saved = process.env.TOOLDRAWER_CACHE_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cache;
    t.after(() => { if (saved === undefined) delete process.env.TOOLDRAWER_CACHE_DIR; else process.env.TOOLDRAWER_CACHE_DIR = saved; });
    return path.join(cache, "reframe-video");
  }

  it("pins six files at their publishers' addresses", async () => {
    const models = await reframeModels();
    assert.equal(models.length, 6);
    for (const { url, sha256, parts, bytes } of models) {
      assert.match(url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
      assert.match(sha256, /^[0-9a-f]{64}$/);
      assert.equal(parts.length, Math.ceil(bytes / (4 * 2 ** 20)));
    }
    // The size the tool tells people about.
    assert.equal(Math.round(models.reduce((sum, model) => sum + model.bytes, 0) / 1e6), 23);
  });

  it("downloads a file once from its pinned address, then works offline", async (t) => {
    const folder = await sandbox(t), urls = [];
    t.mock.method(globalThis, "fetch", async (address) => { urls.push(String(address)); return new Response(body); });
    assert.equal((await reframeCacheStatus({ origins })).ready, false);
    assert.equal((await prepareReframeModels({ origins })).files[0].cached, false);
    assert.equal((await prepareReframeModels({ origins, offline: true })).files[0].cached, true);
    assert.deepEqual(urls, [url]);
    assert.deepEqual(await readdir(folder), [hash("hex") + ".bin"]);
    assert.equal((await reframeCacheStatus({ origins })).ready, true);
  });

  it("refuses altered bytes, asks no other host and keeps nothing", async (t) => {
    const folder = await sandbox(t), urls = [];
    t.mock.method(globalThis, "fetch", async (address) => { urls.push(String(address)); return new Response(Buffer.alloc(body.length)); });
    const [model] = await reframeModels(origins);
    await assert.rejects(reframeModel(model, { waits: [1] }), { code: "network_error", message: /integrity/ });
    assert.deepEqual(urls, [url, url]);
    assert.deepEqual((await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".bin")), []);
  });

  it("offline, a missing or damaged file is an error that names the way out", async (t) => {
    const folder = await sandbox(t), [model] = await reframeModels(origins);
    t.mock.method(globalThis, "fetch", () => assert.fail("no requests offline"));
    const helpful = { code: "network_error", errCode: "offline", hint: /--mode fit/ };
    await assert.rejects(reframeModel(model, { offline: true }), helpful);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, hash("hex") + ".bin"), Buffer.alloc(body.length));
    await assert.rejects(reframeModel(model, { offline: true }), helpful);
  });
});
