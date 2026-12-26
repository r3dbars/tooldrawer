// Whether Chrome can save Edit Video's MP4, and the check before its large
// download. A stand-in replaces the browser, so this needs no Chrome.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../src/cli.mjs";
import { EXIT_CODES, unsupportedError } from "../src/core/errors.mjs";
import { VIDEO_FILES } from "../src/core/video-assets.mjs";
import { supportsNativeVideo } from "../src/core/native-support.mjs";
import { checkVideoSupport } from "../src/core/video-support.mjs";
import origins from "../src/shared/edit-video-origins.json" with { type: "json" };

function browser({ found, launch } = {}) {
  const seen = { closed: 0 };
  const page = { goto: async (url) => { seen.url = url; }, evaluate: async () => found };
  const context = { route: async (match) => { seen.route = match; }, pages: () => [page], close: async () => { seen.closed++; } };
  return { seen, chromium: { launchPersistentContext: async (profile, options) => {
    Object.assign(seen, { profile, options });
    if (launch) throw new Error(launch);
    return context;
  } } };
}

test("asks installed Chrome, with an empty profile and no network, then closes it", async () => {
  const { seen, chromium } = browser({ found: { h264: true, aac: true } });
  assert.deepEqual(await checkVideoSupport({ chromium }), { chrome: "ready", error: null });
  assert.equal(seen.profile, "");
  assert.equal(seen.options.channel, "chrome");
  assert.ok(seen.options.args.includes("--host-resolver-rules=MAP * ~NOTFOUND"));
  assert.equal(seen.route, "**/*", "every request is answered here");
  assert.equal(seen.closed, 1);
});

test("supportsNativeVideo maps each tool to the matching probe bits", () => {
  const none = {};
  const edit = { ffprobe: true, h264: true, aac: true };
  const captions = { ...edit, captions: true };
  const speakers = { ...captions, speakerTracking: true };
  assert.equal(supportsNativeVideo("edit-video", none), false);
  assert.equal(supportsNativeVideo("edit-video", edit), true);
  assert.equal(supportsNativeVideo("add-captions", edit), false);
  assert.equal(supportsNativeVideo("add-captions", captions), true);
  assert.equal(supportsNativeVideo("reframe-video", captions), false);
  assert.equal(supportsNativeVideo("reframe-video", speakers), true);
  assert.equal(supportsNativeVideo("clean-audio", speakers), false);
});

test("cache preparation can use FFmpeg without a caption canvas for editing", async () => {
  const checkNative = async () => ({ ffprobe: true, h264: true, aac: true, captions: false });
  assert.deepEqual(await checkVideoSupport({ tool: "edit-video", checkNative }), { chrome: "skipped", error: null });
});

test("names the missing encoder, whatever the system", async () => {
  for (const [found, says] of [[{ h264: true, aac: false }, /AAC sound/], [{ h264: false, aac: true }, /H\.264 video/]]) {
    const { seen, chromium } = browser({ found });
    const { chrome, error } = await checkVideoSupport({ chromium });
    assert.equal(chrome, "no_mp4");
    assert.equal(error.exitCode, EXIT_CODES.UNSUPPORTED);
    assert.match(error.message, says);
    assert.match(error.hint, /Mac or Windows/);
    assert.equal(seen.closed, 1);
  }
});

test("Reframe can copy compatible AAC sound when the browser can only encode the picture", async () => {
  const { chromium } = browser({ found: { h264: true, aac: false } });
  const edit = await checkVideoSupport({ chromium, tool: "edit-video" });
  assert.equal(edit.error.exitCode, EXIT_CODES.UNSUPPORTED);
  assert.equal(edit.canReframeAac, true);
  assert.match(edit.error.hint, /reframe-video.*AAC/);
  const reframe = await checkVideoSupport({ chromium, tool: "reframe-video" });
  assert.equal(reframe.error, null);
  assert.equal(reframe.canReframeAac, true);
  const noPicture = browser({ found: { h264: false, aac: true } });
  assert.equal((await checkVideoSupport({ chromium: noPicture.chromium, tool: "reframe-video" })).error.exitCode, EXIT_CODES.UNSUPPORTED);
});

test("tells no Chrome from a Chrome that did not start", async () => {
  const missing = await checkVideoSupport(browser({ launch: "Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome" }));
  assert.equal(missing.chrome, "missing");
  assert.match(missing.error.hint, /google\.com\/chrome/);
  const failed = await checkVideoSupport(browser({ launch: "Target closed" }));
  assert.equal(failed.chrome, "failed");
  assert.match(failed.error.message, /could not start/);
  const reframe = await checkVideoSupport({ ...browser({ launch: "Chromium distribution 'chrome' is not found at /x" }), tool: "reframe-video" });
  assert.equal(reframe.chrome, "missing");
  assert.match(`${reframe.error.message} ${reframe.error.hint}`, /Reframe Video.*tooldrawer\.app\/reframe-video/, "the error names the tool that was asked for");
  await assert.rejects(checkVideoSupport({ ...browser(), signal: AbortSignal.abort() }), { name: "AbortError" });
});

// Playwright's own error shapes, taken from a program that hangs and one that quits.
const launchTimeout = (ms) => Object.assign(new Error(`browserType.launchPersistentContext: Timeout ${ms}ms exceeded.`), { name: "TimeoutError" });
const launchExit = (code) => new Error("browserType.launchPersistentContext: Target page, context or browser has been closed\n" +
  `Call log:\n  - [pid=1] <process did exit: exitCode=${code}, signal=null>`);
// Runs a check on a pretend clock for a little over a minute.
async function overAMinute(t, checking) {
  for (let ms = 0; ms < 90_000; ms += 1000) { t.mock.timers.tick(1000); await new Promise(setImmediate); }
  return checking;
}

test("waits as long for Chrome as the video tools do, so a slow first start is not a refusal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = (startMs) => {
    const { chromium } = browser({ found: { h264: true, aac: true } });
    const open = chromium.launchPersistentContext;
    return { launchPersistentContext: (profile, options) => new Promise((resolve, reject) => {
      setTimeout(() => reject(launchTimeout(options.timeout)), options.timeout);
      setTimeout(() => resolve(open(profile, options)), startMs);
    }) };
  };
  assert.equal((await overAMinute(t, checkVideoSupport({ chromium: slow(45_000) }))).chrome, "ready");
  // One that never starts is still a failure, not a pass and not "unsupported".
  const never = await overAMinute(t, checkVideoSupport({ chromium: slow(1e9) }));
  assert.deepEqual([never.chrome, never.reason], ["failed", "start_timeout"]);
  assert.ok(never.error);
});

test("a failed check says which step failed, in fixed words", async () => {
  const quit = await checkVideoSupport({ chromium: { launchPersistentContext: async () => { throw launchExit(3221225781); } } });
  assert.deepEqual([quit.chrome, quit.reason, quit.chromeExit], ["failed", "start_failed", 3221225781]);
  assert.ok(Number.isInteger(quit.ms));
  const { seen, chromium } = browser();
  const open = chromium.launchPersistentContext;
  chromium.launchPersistentContext = async (...args) => ({ ...await open(...args), pages: () => [{ goto: async () => { throw new Error("Target closed"); } }] });
  const page = await checkVideoSupport({ chromium });
  assert.deepEqual([page.chrome, page.reason], ["failed", "page_failed"]);
  assert.match(page.error.message, /opened but did not answer/);
  assert.equal(seen.closed, 1);
});

test("a page that never answers ends the check and closes Chrome", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { seen, chromium } = browser();
  const open = chromium.launchPersistentContext;
  chromium.launchPersistentContext = async (...args) => ({ ...await open(...args), pages: () => [{ goto: async () => {}, evaluate: () => new Promise(() => {}) }] });
  const { chrome, reason } = await overAMinute(t, checkVideoSupport({ chromium }));
  assert.deepEqual([chrome, reason, seen.closed], ["failed", "page_timeout", 1]);
});

test("a missing Linux Chrome leaves no profile and explains the AAC requirement for both tools", async () => {
  const { loadChrome } = await import("../src/core/chrome.mjs");
  for (const tool of ["edit-video", "reframe-video"]) {
    await assert.rejects(loadChrome(tool, "linux", (path) => {
      assert.equal(path, "/opt/google/chrome/chrome");
      return false;
    }), (error) => {
      assert.equal(error.code, "unsupported");
      assert.match(error.message, tool === "edit-video" ? /Remove Fillers & Pauses/ : /Reframe Video/);
      assert.match(error.hint, /Linux.*AAC/);
      assert.match(error.hint, /Mac or Windows/);
      assert.ok(error.hint.includes("https://tooldrawer.app/" + tool));
      return true;
    });
  }
  // A real Linux installation still gets to prove whether it can encode.
  const available = await loadChrome("edit-video", "linux", () => true);
  assert.equal(typeof available.launchPersistentContext, "function");
});

test("cache prepare edit-video asks Chrome before downloading, unless told not to", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "td-video-check-"));
  const saved = { TOOLDRAWER_CACHE_DIR: process.env.TOOLDRAWER_CACHE_DIR, QA_MODEL_DIR: process.env.QA_MODEL_DIR };
  Object.assign(process.env, { TOOLDRAWER_CACHE_DIR: dir, QA_MODEL_DIR: dir });
  // A checkout may hold the real models. Give the first file a hash no cache can have.
  const [key, name] = VIDEO_FILES[0], pin = origins[key].files[name];
  origins[key].files[name] = { ...pin, sha256: "0".repeat(64) };
  t.after(async () => {
    origins[key].files[name] = pin;
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(dir, { recursive: true, force: true });
  });
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  let asked = 0;
  const checkVideo = async () => { asked++; return { chrome: "no_mp4", error: unsupportedError("Cannot save an MP4.", "Use a Mac.") }; };
  const prepare = async (...args) => {
    let text = "";
    const code = await runCli(["cache", "prepare", ...args, "--json"],
      { stdout: { write: (s) => { text += s; } }, stderr: { write() {} }, checkVideo });
    return { code, ...JSON.parse(text) };
  };

  const refused = await prepare("edit-video");
  assert.equal(refused.code, EXIT_CODES.UNSUPPORTED);
  assert.match(refused.error.message, /Nothing was downloaded/);
  assert.match(refused.error.hint, /--skip-check/);
  assert.deepEqual([asked, fetched.mock.callCount()], [1, 0]);

  // Neither of these asks Chrome: one downloads nothing, the other was told not to.
  assert.equal((await prepare("edit-video", "--offline")).code, EXIT_CODES.NETWORK);
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal((await prepare("edit-video", "--skip-check")).code, EXIT_CODES.NETWORK);
  assert.ok(fetched.mock.callCount() > 0, "the download went ahead");

  // Reframe Video asks the same question before its own, smaller download.
  const reframe = await prepare("reframe-video");
  assert.equal(reframe.code, EXIT_CODES.UNSUPPORTED);
  assert.match(reframe.error.message, /Nothing was downloaded/);
  assert.equal(asked, 2);

  // Any tool takes the flag, so a script can use one command for all of them.
  assert.equal((await prepare("clean-audio", "--skip-check")).code, 0);
  assert.equal(asked, 2);
});
