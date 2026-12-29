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
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { findTool } from "../src/catalog.mjs";
import { runCli } from "../src/cli.mjs";
import { prepareReframeModels, reframeCacheStatus, reframeModel, reframeModels } from "../src/core/reframe-assets.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { suggestCommand } from "../src/suggest.mjs";
import { checkReframeFacts, insidePage, launchError, pageError, reframeVideo, resultNotice } from "../src/tools/reframe-video.mjs";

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
function parts({ facts = FACTS, failure, launch } = {}) {
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from([0, 0, 0, 12]), Buffer.from("mdatdata")]);
  const seen = { closed: 0, stopped: 0 };
  const page = {
    on() {}, exposeFunction: async () => {}, goto: async (url) => { seen.url = url; },
    locator: () => ({ setInputFiles: async (file) => { seen.file = file; } }),
    evaluate: async (fn, given) => {
      if (!given) return undefined;
      seen.options = given.options;
      return failure ? { failure } : { facts, size: mp4.length };
    },
    waitForEvent: async () => ({ path: async () => { const file = path.join(dir, "download"); await writeFile(file, mp4); return file; } }),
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

  it("documents every reframe-video warning path in catalog and CLI schema and aligns with resultNotice()", async () => {
    let stdout = "";
    const code = await runCli(["schema", "reframe-video"], {
      stdout: { write: (chunk) => { stdout += chunk; } },
      stderr: { write() {} },
    });
    assert.equal(code, 0);
    const cliSchema = JSON.parse(stdout);
    const catalogWarning = findTool("reframe-video").jsonSchema.output.properties.warning;
    assert.deepEqual(cliSchema.output.properties.warning, catalogWarning);
    assert.equal(catalogWarning?.type, "string");
    const desc = catalogWarning.description;
    assert.match(desc, /speaker check failed/i);
    assert.match(desc, /largest face/i);
    assert.match(desc, /whole picture/i);
    assert.match(desc, /picture froze/i);
    assert.doesNotMatch(desc, /--analysis-out/);

    const props = findTool("reframe-video").jsonSchema.output.properties;
    const cases = [
      {
        input: { speakerChecked: false, speakerCheckedTo: 120, fallbacks: [{ from: "speaker_check", to: "largest_face", reason: "speaker_check_failed" }] },
        match: /largest face/i,
      },
      { input: { frozenSeconds: 1.5 }, match: /still picture/i },
      {
        input: { speakerChecked: false, speakerCheckedTo: 45, fallbacks: [{ from: "speaker_check", to: "largest_face", reason: "speaker_check_failed" }], frozenSeconds: 0.8 },
        match: /largest face.*still picture/i,
      },
      { input: { layout: "fit", speakerChecked: false, localFit: true }, match: /whole picture/i },
    ];
    for (const { input, match } of cases) {
      const notice = resultNotice(input);
      assert.match(notice.warning, match);
      for (const [key, value] of Object.entries(notice)) {
        assert.equal(props[key]?.type, Array.isArray(value) ? "array" : typeof value, key);
      }
    }
  });

  it("refuses analyzeOnly with an output path and invalid mode without Chrome", async () => {
    const input = await video("plan.mp4");
    await assert.rejects(
      reframeVideo({ inputPath: input, analyzeOnly: true, outputPath: path.join(dir, "out.mp4") }),
      /Cannot combine outputPath with analyzeOnly/,
    );
    await assert.rejects(reframeVideo({ inputPath: input, mode: "wide" }), /mode must be auto, split or fit/);
    await assert.rejects(reframeVideo({ inputPath: input, size: 480 }), /size must be 720 or 1080/);
    await assert.rejects(reframeVideo({ inputPath: input, analyzeOnly: "yes" }), /analyzeOnly must be true or false/);
  });

  it("refuses bad arguments before it opens a browser", async () => {
    const input = await video("refused.mp4");
    for (const [args, message] of [
      [[], /Missing video file path/],
      [[input, input], /takes one file at a time/],
      [[input, "--mode", "wide"], /Unknown mode "wide"/],
      [[input, "--follow"], /reframe-video has no option --follow\./],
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
    assert.match(seen.profile, new RegExp(`tooldrawer-reframe-chrome-${process.pid}-\\w+[\\\\/]profile$`));
    assert.ok(!existsSync(path.dirname(seen.profile)), "Chrome's temporary folder is gone");
    assert.deepEqual([seen.launched.channel, seen.launched.headless], ["chrome", true]);
    assert.ok(seen.launched.args.some((arg) => arg.startsWith("--host-resolver-rules=MAP * ~NOTFOUND")), "Chrome cannot look up another host");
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

  it("accepts only facts that can be true", () => {
    assert.deepEqual(Object.keys(checkReframeFacts({ ...FACTS, extra: 1 })), Object.keys({ width: 0, height: 0, originalWidth: 0, originalHeight: 0, durationSec: 0, shots: 0, speakerCuts: 0, layout: 0, wholePictureScenes: 0, scenes: 0 }));
    for (const change of [{ width: 721 }, { height: 0 }, { shots: 0 }, { speakerCuts: -1 }, { wholePictureScenes: 0.5 }, { durationSec: 0 }, { layout: "wide" }, { originalWidth: undefined }, { scenes: [] }, { scenes: undefined }])
      assert.throws(() => checkReframeFacts({ ...FACTS, ...change }), /did not come out right/, JSON.stringify(change));
  });

  it("says when it could not find out who speaks or read all of the video, in a receipt and over MCP", async () => {
    const input = await video("panel.mp4"), browser = parts({ facts: { ...FACTS, frozenSeconds: 1.2345, speakerChecked: false, speakerCheckedTo: 760.04 } });
    const result = await reframeVideo({ inputPath: input }, browser);
    const { properties } = findTool("reframe-video").jsonSchema.output;
    assert.deepEqual(Object.keys(result).filter((key) => !(key in properties)), []);
    const [server, client] = InMemoryTransport.createLinkedPair(), agent = new Client({ name: "reframe-test", version: "1.0.0" });
    await Promise.all([createMcpServer({ jobs: { run: async () => result, stop() {} } }).connect(server), agent.connect(client)]);
    try {
      for (const full of [false, true]) {
        const { structuredContent: said, content } = await agent.callTool({ name: "reframe_video", arguments: { inputPath: input, full } });
        assert.equal(said.speakerChecked, false);
        assert.match(said.warning, /use start and end/i);
        if (full) assert.ok(said.scenes.every(s => s.scene === null));
        for (const key of ["speakerChecked", "speakerCheckedTo", "fallbacks", "frozenSeconds", "warning"]) {
          assert.equal(properties[key]?.type, Array.isArray(said[key]) ? "array" : typeof said[key], key);
        }
        assert.equal(said.speakerCheckedTo, 760.04);
        assert.deepEqual(said.fallbacks, [{ from: "speaker_check", to: "largest_face", reason: "speaker_check_failed" }]);
        assert.equal(said.frozenSeconds, 1.23);
        assert.match(said.warning, /after 12:40, .*largest face.*run it again.*about 1\.2 s of the new video shows a still picture/);
        assert.deepEqual(JSON.parse(content[0].text), said);
        assert.equal("scenes" in said, full);
      }
    } finally {
      await agent.close();
    }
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
    await assert.rejects(reframeModel(model, { waits: [1] }), { code: "network_error", message: /^The model for this tool could not be downloaded\.$/ });
    assert.deepEqual(urls, [url, url]);
    assert.deepEqual((await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".bin")), []);
  });

  it("asks a busy host again after the wait it names, and keeps no old leftovers", async (t) => {
    const folder = await sandbox(t), [model] = await reframeModels(origins), { mkdir, utimes } = await import("node:fs/promises");
    await mkdir(folder, { recursive: true });
    const part = (digit) => path.join(folder, `.download-${digit.repeat(64)}.part`), old = new Date(Date.now() - 8 * 86_400_000);
    for (const digit of ["1", "2"]) await writeFile(part(digit), "a part");
    await utimes(part("1"), old, old);
    await writeFile(path.join(folder, "notes.part"), "not ours");
    await utimes(path.join(folder, "notes.part"), old, old);
    const at = [];
    t.mock.method(globalThis, "fetch", async () => {
      at.push(performance.now());
      if (at.length === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
      return at.length < 4 ? new Response(null, { status: [408, 425][at.length - 2] }) : new Response(body);
    });
    assert.deepEqual((await reframeModel(model, { waits: [1, 1, 1] })).bytes, body);
    assert.equal(at.length, 4);
    assert.ok(at[1] - at[0] >= 950, "the host asked for a second");
    assert.ok(at[3] - at[1] < 900, "the others named no wait");
    assert.deepEqual([part("1"), part("2"), path.join(folder, "notes.part")].map(existsSync), [false, true, true]);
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
