import assert from "node:assert/strict";
import { test } from "node:test";
import { suiteVideoProbe } from "./suite-video-probe.mjs";
import { videoBlocker } from "../../../tests/local-package/video.mjs";

test("captions, edit and reframe need only one successful probe per stdio suite", async () => {
  let calls = 0;
  const check = async () => {
    calls++;
    return { chrome: "ready", error: null };
  };
  const probe = suiteVideoProbe(check);
  assert.equal(calls, 0);
  for (const tool of ["add_captions", "edit_video", "reframe_video"]) {
    assert.equal((await probe()).chrome, "ready", tool);
  }
  assert.equal(calls, 1);
  await suiteVideoProbe(check)();
  assert.equal(calls, 2);
});

test("timeouts still fail the affected case and leave the next probe independent", async () => {
  const results = [
    { chrome: "failed", reason: "page_timeout", ms: 1234 },
    { chrome: "failed", reason: "start_timeout", ms: 5678 },
    { chrome: "ready" },
  ];
  const probe = suiteVideoProbe(async () => results.shift());
  for (const reason of [/page_timeout after 1234 ms/, /start_timeout after 5678 ms/]) {
    const result = await probe();
    assert.throws(() => videoBlocker(result.chrome, result), reason);
  }
  assert.equal((await probe()).chrome, "ready");
});

test("unsupported results keep their skip reasons without suppressing later checks", async () => {
  const states = ["missing", "no_mp4", "ready"];
  const probe = suiteVideoProbe(async () => ({ chrome: states.shift() }));
  assert.match(videoBlocker((await probe()).chrome).reason, /not installed/);
  assert.match(videoBlocker((await probe()).chrome).reason, /encoder/);
  assert.equal(videoBlocker((await probe()).chrome), null);
});

test("a fresh suite sees launch failures even after another suite passed", async () => {
  const { checkVideoSupport } = await import("../src/core/video-support.mjs");
  let launches = 0, closes = 0;
  const chromium = {
    async launchPersistentContext() {
      launches++;
      if (launches === 2) throw new Error("Chrome process did exit: exitCode=9");
      if (launches === 3) throw new DOMException("Late start", "TimeoutError");
      const page = {
        async goto() {
          if (launches === 4) throw new DOMException("Late page", "TimeoutError");
        },
        evaluate: async () => ({ h264: true, aac: true }),
      };
      return { route: async () => {}, pages: () => [page], close: async () => { closes++; } };
    },
  };
  const check = () => checkVideoSupport({ chromium });
  const first = suiteVideoProbe(check);
  const second = suiteVideoProbe(check);
  assert.equal((await first()).chrome, "ready");
  assert.equal((await first()).chrome, "ready");
  assert.equal(launches, 1);
  for (const reason of ["start_failed", "start_timeout", "page_timeout"]) {
    const result = await second();
    assert.equal(result.chrome, "failed");
    assert.equal(result.reason, reason);
    if (reason === "start_failed") assert.equal(result.chromeExit, 9);
    assert.throws(() => videoBlocker(result.chrome, result), new RegExp(reason));
  }
  assert.equal((await second()).chrome, "ready");
  assert.equal(launches, 5);
  assert.equal(closes, 3);
});
