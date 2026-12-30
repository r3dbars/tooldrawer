// The Edit Video runner with a stand-in for Chrome and for the local server:
// what it refuses, what it saves, and that nothing is left open. Real edits in
// Chrome are checked separately.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { networkError } from "../src/core/errors.mjs";
import { errorCode } from "../src/core/reasons.mjs";
import { checkFacts, saveMp4 } from "../src/core/video-output.mjs";
import { addCaptions, editVideo, insidePage, launchError, pageError } from "../src/tools/edit-video.mjs";

const BASE = "http://127.0.0.1:4100/secret/";
const FACTS = { originalDurationSec: 12.34567, durationSec: 10, removedSec: 2.34567, fillerCuts: 2, pauseCuts: 1, held: 0 };
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(3 * 2 ** 20, 7)]);
const never = () => new Promise(() => {});

let dir, clip;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "td-edit-video-"));
  clip = path.join(dir, "update.mov");
  await writeFile(clip, "a video");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

// A browser and a server that record what happens to them.
function stage({ edit, made = MP4, size = made.length, launch, serve, serverError = null, download, limitMs } = {}) {
  const seen = { closed: 0, serverClosed: 0 }, heard = {}, bound = {};
  const page = {
    on: (name, fn) => { heard[name] = fn; },
    exposeFunction: async (name, fn) => { bound[name] = fn; },
    goto: async (url) => { seen.url = url; },
    locator: () => ({ setInputFiles: async (file) => { seen.input = file; } }),
    evaluate: async (_fn, options) => {
      if (!options) return;
      seen.options = options;
      return edit ? edit({ heard, bound }) : { facts: FACTS, size };
    },
    waitForEvent: async () => ({
      path: download ?? (async () => {
        const file = path.join(dir, "download.tmp");
        await writeFile(file, made);
        return file;
      }),
    }),
  };
  const context = {
    on: (name, fn) => { heard[name] = fn; },
    route: async (_match, fn) => { seen.route = fn; },
    pages: () => [page],
    close: async () => { seen.closed++; heard.close?.(); },
  };
  return {
    seen,
    parts: {
      limitMs,
      chromium: { launchPersistentContext: async (profile, options) => {
        Object.assign(seen, { profile, launch: options });
        return launch ? launch(context) : context;
      } },
      startVideoServer: async (options) => {
        seen.server = options;
        if (serve) await serve(options);
        return { url: BASE, close: async () => { seen.serverClosed++; }, error: () => serverError };
      },
    },
  };
}

describe("cuts an agent chose", () => {
  const word = (text, start, end, more) => ({ text, start, end, cutStart: start, cutEnd: end, ...more });
  const analysis = { length: 9, held: 0, pieces: [
    word("Um,", 0.2, 0.6, { filler: true }), word("the", 0.8, 1), word("cattle.", 1, 1.6), word("", 1.8, 3, { pause: true }),
    word("Sorry,", 3.2, 3.6), word("the", 4, 4.2), word("kettle", 4.2, 4.8), word("boils.", 4.8, 5.4),
  ] };
  const listing = () => stage({ edit: async () => ({ facts: { analysis } }) });
  let cache;
  beforeEach(() => { cache = process.env.TOOLDRAWER_CACHE_DIR; process.env.TOOLDRAWER_CACHE_DIR = path.join(dir, "cache"); });
  afterEach(() => { if (cache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR; else process.env.TOOLDRAWER_CACHE_DIR = cache; });

  it("says it is listing words when no video is made", async () => {
    const heard = async (options) => {
      const said = [];
      const { parts } = stage({ edit: async ({ bound }) => {
        for (const at of [0.01, 0.3, 0.97]) await bound.tooldrawerProgress(at);
        return { facts: { analysis } };
      } });
      await editVideo({ inputPath: clip, onProgress: ({ message }) => said.push(message), ...options }, parts).catch(() => {});
      return said;
    };
    const listed = await heard({ analyzeOnly: true });
    assert.ok(listed.includes("Listing the words") && !listed.includes("Making the new video"), listed.join());
    assert.ok((await heard({ overwrite: true })).includes("Making the new video"));
  });

  it("numbers every word and pause, saves no video and answers the second time at once", async () => {
    const { seen, parts } = listing();
    const first = await editVideo({ inputPath: clip, analyzeOnly: true }, parts);
    assert.deepEqual(first, {
      tool: "edit-video", inputPath: clip, analyzedOnly: true, analysisCached: false, originalDurationSec: 9, wordCount: 7,
      transcript: "[0:00] 1:Um,(filler) 2:the 3:cattle. 4:(1.2s pause)\n[0:03] 5:Sorry, 6:the 7:kettle 8:boils.",
    });
    assert.equal(seen.options.edits.analyzeOnly, true);
    assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith(".mp4")), []);
    const again = listing();
    assert.deepEqual(await editVideo({ inputPath: clip, analyzeOnly: true }, again.parts), { ...first, analysisCached: true });
    assert.equal(again.seen.url, undefined, "Chrome stays closed");
  });

  it("cuts by those numbers and repeats the words that went", async () => {
    await editVideo({ inputPath: clip, analyzeOnly: true }, listing().parts);
    const { seen, parts } = stage({ edit: async () => ({ facts: { ...FACTS, chosenWords: 3 }, size: MP4.length }) });
    const result = await editVideo({ inputPath: clip, cuts: [{ from: 2, to: 5 }, { from: 4 }] }, parts);
    assert.equal(result.chosenWords, 3);
    assert.deepEqual(result.chosenCuts, [{ from: 2, to: 5, text: "the cattle. Sorry," }, { from: 4, to: 4, text: "(pause)" }]);
    assert.deepEqual(seen.options.edits, { removeFillers: true, shortenPauses: true, analysis, cuts: [[1, 4], [3, 3]] });
  });

  it("refuses cuts it cannot place, before opening anything", async () => {
    const { seen, parts } = stage(), refused = (options, message) => assert.rejects(editVideo({ inputPath: clip, ...options }, parts), message);
    await refused({ cuts: [{ from: 1 }] }, /have no numbers yet/);
    await editVideo({ inputPath: clip, analyzeOnly: true }, listing().parts);
    await refused({ cuts: [{ from: 9 }] }, /no number 9 in this video\. The last one is 8/);
    await refused({ cuts: [{ from: 1, to: 8 }] }, /leave nothing/);
    for (const cuts of [[{ from: 0 }], [{ from: 3, to: 2 }], [{ from: 1.5 }], [{ to: 4 }], [null]]) await refused({ cuts }, /needs a from number/);
    await refused({ cuts: "1-2" }, /cuts must be a list/);
    await refused({ cuts: [{ from: 1 }], analyzeOnly: true }, /saves no video/);
    // The same name with other footage in it: the old numbers would cut the wrong words.
    await writeFile(clip, "another video");
    await refused({ cuts: [{ from: 1 }] }, /the file changed/);
    assert.equal(seen.url, undefined);
  });
});

describe("edit video", () => {
  it("saves a checked MP4 beside the input and closes everything", async () => {
    const { seen, parts } = stage({ edit: async ({ bound }) => {
      await bound.tooldrawerProgress(0.5);
      return { facts: { ...FACTS, extra: "dropped" }, size: MP4.length };
    } });
    const events = [];
    const result = await editVideo({ inputPath: clip, offline: true, onProgress: (event) => events.push(event) }, parts);
    const saved = path.join(dir, "update-edited.mp4");
    assert.deepEqual(result, {
      tool: "edit-video", inputPath: clip, path: saved,
      originalDurationSec: 12.346, durationSec: 10, removedSec: 2.346, fillerCuts: 2, pauseCuts: 1, held: 0,
      bytes: MP4.length, sha256: createHash("sha256").update(MP4).digest("hex"),
    });
    assert.deepEqual(await readFile(saved), MP4);
    assert.equal(seen.input, clip);
    assert.deepEqual(seen.options, { agent: `${BASE}agent.js`, edits: { removeFillers: true, shortenPauses: true } });
    assert.equal(seen.server.offline, true);
    assert.deepEqual([seen.closed, seen.serverClosed], [1, 1]);
    assert.ok(events.some(({ stage, progress }) => stage === "edit" && progress === 0.5));
    assert.equal(events.at(-1).progress, 1);
  });

  it("opens installed Chrome with its own empty profile and no way out", async () => {
    const { seen, parts } = stage();
    await editVideo({ inputPath: clip }, parts);
    assert.equal(seen.profile, "");
    const { channel, headless, serviceWorkers, args } = seen.launch;
    assert.deepEqual({ channel, headless, serviceWorkers }, { channel: "chrome", headless: true, serviceWorkers: "block" });
    assert.ok(args.includes("--mute-audio"));
    for (const lock of ["--no-proxy-server", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost , EXCLUDE [::1]"]) assert.ok(args.includes(lock), lock);
    const asked = async (url) => {
      let answer;
      await seen.route({ request: () => ({ url: () => url }), continue: async () => { answer = "sent"; }, abort: async () => { answer = "blocked"; } });
      return answer;
    };
    assert.equal(await asked(`${BASE}worker.js`), "sent");
    assert.equal(await asked("https://example.com/"), "blocked");
    assert.equal(await asked("http://127.0.0.1:4100/elsewhere"), "blocked");
    assert.equal(insidePage("blob:http://127.0.0.1:4100/1-2", BASE), true);
    assert.equal(insidePage("blob:http://127.0.0.1:41000/1-2", BASE), false);
  });

  it("refuses bad options and output paths before opening anything", async () => {
    const { seen, parts } = stage();
    const taken = path.join(dir, "taken.mp4"), hard = path.join(dir, "hard.mp4"), soft = path.join(dir, "soft.mp4");
    await writeFile(taken, "kept");
    await link(clip, hard);
    await symlink(clip, soft);
    for (const [options, message] of [
      [{ removeFillers: "false" }, /removeFillers must be true or false/],
      [{ shortenPauses: 1 }, /shortenPauses must be true or false/],
      [{ overwrite: "yes" }, /overwrite must be true or false/],
      [{ offline: null }, /offline must be true or false/],
      [{ removeFillers: false, shortenPauses: false }, /Nothing to edit/],
      [{ outputPath: path.join(dir, "out.mov") }, /saves MP4 files, not MOV/],
      [{ outputPath: taken }, /already exists/],
      [{ outputPath: hard, overwrite: true }, /is the input file/],
      [{ outputPath: soft, overwrite: true }, /is the input file/],
      [{ inputPath: path.join(dir, "gone.mp4") }, /File not found/],
    ]) await assert.rejects(editVideo({ inputPath: clip, ...options }, parts), (error) => error.code === "invalid_input" && message.test(error.message));
    assert.equal(seen.launch, undefined);
    assert.equal(await readFile(taken, "utf8"), "kept");
    assert.equal(await readFile(clip, "utf8"), "a video");
  });

  it("stops at any step, closes everything and saves nothing", async () => {
    const steps = {
      launch: (abort) => ({ launch: async (context) => { abort(); await null; return context; } }),
      server: (abort) => ({ serve: ({ signal }) => new Promise((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason)); abort(); }) }),
      edit: (abort) => ({ edit: () => { abort(); return never(); } }),
      download: (abort) => ({ download: () => { abort(); return never(); } }),
    };
    for (const [name, step] of Object.entries(steps)) {
      const controller = new AbortController();
      const { seen, parts } = stage(step(() => controller.abort()));
      await assert.rejects(editVideo({ inputPath: clip, signal: controller.signal }, parts), { name: "AbortError" }, name);
      assert.equal(seen.closed, 1, name);
      assert.equal(seen.serverClosed, ["edit", "download"].includes(name) ? 1 : 0, name);
    }
    assert.deepEqual((await readdir(dir)).sort(), ["update.mov"]);
    const { seen, parts } = stage();
    await assert.rejects(editVideo({ inputPath: clip, signal: AbortSignal.abort() }, parts), { name: "AbortError" });
    assert.equal(seen.launch, undefined);
  });

  it("releases the queue during a delayed launch and closes Chrome when it appears", async () => {
    let finish;
    const { seen, parts } = stage({ launch: context => new Promise(resolve => { finish = () => resolve(context); }) });
    await assert.rejects(editVideo({ inputPath: clip }, { ...parts, limitMs: 50, closeMs: 15 }), /too long/);
    assert.equal(seen.closed, 0);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(seen.closed, 1);
    assert.equal(seen.server, undefined);
  });

  it("stops the server even if Chrome hangs on close", async () => {
    const { seen, parts } = stage({
      launch: context => ({ ...context, close: never }),
      edit: never,
    });
    await assert.rejects(editVideo({ inputPath: clip }, { ...parts, limitMs: 50, closeMs: 15 }), /too long/);
    assert.equal(seen.serverClosed, 1);
  });

  it("ends when Chrome goes away or the time runs out", async () => {
    for (const event of ["close", "crash"]) {
      const { seen, parts } = stage({ edit: ({ heard }) => { heard[event](); return never(); } });
      await assert.rejects(editVideo({ inputPath: clip }, parts), /Chrome stopped before/);
      assert.deepEqual([seen.closed, seen.serverClosed], [1, 1]);
    }
    const { seen, parts } = stage({ edit: never, limitMs: 20 });
    await assert.rejects(editVideo({ inputPath: clip }, parts), (error) => errorCode(error) === "timeout" && /too long/.test(error.message));
    assert.deepEqual([seen.closed, seen.serverClosed], [1, 1]);
  });

  it("explains a missing Chrome without starting a download", async () => {
    const { seen, parts } = stage({ launch: () => { throw new Error("browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at /Applications\nRun \"npx playwright install chrome\""); } });
    await assert.rejects(editVideo({ inputPath: clip }, parts), (error) =>
      error.code === "unsupported" && /needs Google Chrome/.test(error.message) && !/playwright/.test(error.message + error.hint));
    assert.equal(seen.server, undefined);
    assert.match(launchError(new Error("Timeout 60000ms exceeded")).message, /could not start/);
  });

  it("reports a model failure first, unless the video is the problem", async () => {
    const serverError = networkError("Failed to download the speech model.");
    const failing = (failure) => stage({ serverError, edit: () => ({ failure }) }).parts;
    await assert.rejects(editVideo({ inputPath: clip }, failing({ plain: true, message: "Could not finish checking the sound.", code: "worker_failed" })), serverError);
    await assert.rejects(editVideo({ inputPath: clip }, failing({ plain: true, message: "This video has no sound.", code: "empty_input" })),
      { code: "invalid_input", message: "This video has no sound." });
    const silent = { plain: true, message: "This video has no sound, so there are no words to edit.", code: "empty_input" };
    assert.equal(pageError(silent).message, silent.message);
    assert.equal(pageError(silent, "add-captions").message, "This video has no sound, so there are no words to caption.");
    assert.equal(pageError({ message: "x is undefined", code: "TypeError" }).message, "Could not edit this video.");
    assert.equal(pageError({ plain: true, message: "No MP4 here.", code: "not_supported" }).code, "unsupported");
    assert.equal(errorCode(pageError({ plain: true, message: "Out of memory.", code: "out_of_memory" })), "out_of_memory");
  });

  it("keeps the old file when the new one is not whole", async () => {
    const out = path.join(dir, "out.mp4");
    await writeFile(out, "kept");
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64)]);
    for (const broken of [{ size: MP4.length + 1 }, { made: Buffer.alloc(0) }, { made: webm }]) {
      await assert.rejects(editVideo({ inputPath: clip, outputPath: out, overwrite: true }, stage(broken).parts), /did not come out right/);
    }
    const controller = new AbortController(), from = path.join(dir, "from.tmp");
    await writeFile(from, MP4);
    const saving = saveMp4(from, out, { expectedBytes: MP4.length, overwrite: true, signal: controller.signal });
    controller.abort();
    await assert.rejects(saving, { name: "AbortError" });
    assert.equal(await readFile(out, "utf8"), "kept");
    assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith(".")), []);
    await editVideo({ inputPath: clip, outputPath: out, overwrite: true }, stage().parts);
    assert.deepEqual(await readFile(out), MP4);
  });

  it("does not pass on numbers that cannot be true", () => {
    for (const wrong of [{ durationSec: 0 }, { durationSec: NaN }, { removedSec: -1 }, { held: 1.5 }, { fillerCuts: undefined }]) {
      assert.throws(() => checkFacts({ ...FACTS, ...wrong }), /did not come out right/);
    }
    assert.throws(() => checkFacts(undefined), /did not come out right/);
  });

  it("caches Chrome caption word timings across re-style runs and honors cache: false", async (t) => {
    const cacheDir = path.join(dir, "cache");
    const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;
    t.after(() => {
      if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
      else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
    });
    const WORDS = [{ text: "Good", start: 0.05, end: 0.45 }, { text: "morning!", start: 0.45, end: 0.9 }];

    // First run: cache miss -> asks Chrome to return words, persists them, omits words from short result.
    const first = stage({
      edit: () => ({ facts: { wordCount: 2, durationSec: 1, width: 180, height: 320, analysisCached: false, words: WORDS }, size: MP4.length }),
    });
    const r1 = await addCaptions({ inputPath: clip, outputPath: path.join(dir, "c1.mp4") }, first.parts);
    assert.equal(first.seen.options.edits.captions.cachedTimings, undefined);
    assert.equal(first.seen.options.edits.captions.returnWords, true);
    assert.equal(r1.engine, "chrome");
    assert.equal(r1.width, 180);
    assert.equal(r1.height, 320);
    assert.equal(r1.analysisCached, false);
    assert.equal(r1.words, undefined);

    // Second run: cache hit -> passes cachedTimings to Chrome without redoing transcription.
    const second = stage({
      edit: () => ({ facts: { wordCount: 2, durationSec: 1, width: 180, height: 320, analysisCached: true, words: WORDS }, size: MP4.length }),
    });
    const r2 = await addCaptions({ inputPath: clip, style: "karaoke", outputPath: path.join(dir, "c2.mp4") }, second.parts);
    assert.deepEqual(second.seen.options.edits.captions.cachedTimings, WORDS);
    assert.equal(r2.engine, "chrome");
    assert.equal(r2.analysisCached, true);

    // Third run with cache: false -> bypasses cache completely.
    const third = stage({
      edit: () => ({ facts: { wordCount: 2, durationSec: 1, width: 180, height: 320, analysisCached: false }, size: MP4.length }),
    });
    const r3 = await addCaptions({ inputPath: clip, cache: false, outputPath: path.join(dir, "c3.mp4") }, third.parts);
    assert.equal(third.seen.options.edits.captions.cachedTimings, undefined);
    assert.equal(third.seen.options.edits.captions.returnWords, undefined);
    assert.equal(r3.analysisCached, false);
  });
});
