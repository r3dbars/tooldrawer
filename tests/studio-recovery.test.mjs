import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawerRecovery, unreadFile } from "../src/tools/studio-recovery.js";
import { INCOMPLETE_WAV } from "../src/tools/wav-input.js";
import { DOWNLOADS_DOWN } from "../src/tools/check-text.js";
import { NO_AUDIO_TRACK } from "../src/tools/mp4-audio.js";
import { wordLoadFailure } from "../src/tools/inference.js";
import { checkWhole } from "../src/tools/edit-video/cut-short.js";
import { raster } from "../src/tools/local-vision.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { latestOutcome } from "../src/ui/run-outcome.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { privateError, privateText, stubNeed, withSiteBuild, setupStudio, until } from "./studio-page.mjs";

test("an incomplete picture offers one way back to the picker without echoing unreviewed text", async () => {
  for (const [kind, bytes] of [
    ["JPEG", [255, 216, 255, 224, 0, 16]],
    ["PNG", [137, 80, 78, 71, 13, 10, 26, 10]],
    ["GIF", [71, 73, 70, 56, 57, 97]],
    ["WebP", [82, 73, 70, 70, 128, 0, 0, 0, 87, 69, 66, 80]],
  ]) {
    const incomplete = new File([Uint8Array.from(bytes)], "partial.bin");
    await assert.rejects(raster(incomplete), error => {
      for (const id of ["cutout", "upscale"]) {
        const file = { id, noun: "photo", source: "file" };
        assert.deepEqual(drawerRecovery(error, file), {
          message: `This ${kind} is incomplete. If it is still copying or downloading, wait for it to finish, then choose it again.`,
          action: "pick", stage: "input_decode",
        });
        const unexpected = new DOMException(error.message + privateText, "EncodingError");
        assert.match(drawerRecovery(unexpected, file).message, /^Could not open this photo\./);
      }
      return true;
    });
  }
});

test("a missing track or partial recording gives one instruction for the picker", () => {
  for (const id of ["clean-audio", "remove-music", "identify-speakers"]) {
    for (const message of [INCOMPLETE_WAV, NO_AUDIO_TRACK]) {
      const failure = new DOMException(message, "EncodingError");
      const recovery = drawerRecovery(failure, { id, noun: "recording", source: "file" });
      assert.equal(recovery.action, "pick");
      assert.equal(recovery.stage, "input_decode");
      assert.match(recovery.message, message === INCOMPLETE_WAV ? /incomplete.*complete recording/ : /no audio track.*video with sound/);
      assert.equal(drawerRecovery(failure, { id, noun: "recording", source: "sample" }).action, "refresh_sample");
    }
  }
});

test("a file with a video's name that cannot be read is called damaged, and any other kind is told what to choose", () => {
  const said = (fileName, message = "This file could not be opened. Try an MP4, MOV or WebM video.") =>
    drawerRecovery({ code: "unsupported_format", message }, { id: "reframe-video", noun: "video", source: "file", videoTool: true, fileName }).message;
  for (const name of ["clip.mp4", "clip.MOV", "clip.m4v", "clip.webm"]) assert.equal(said(name), name + " is damaged or not really a video. Try another copy.");
  assert.match(said("a-very-long-name-for-a-holiday-video.mp4"), /^a-very-long-nam….*\.mp4 is damaged/);
  assert.equal(said("clip.avi"), "Could not open clip.avi. Choose an MP4, MOV or WebM file.");
  // A healthy video in a format this browser cannot play is not damaged.
  assert.equal(said("clip.mp4", "This browser cannot play this video. Try an MP4, MOV or WebM file."), "Could not open clip.mp4. This browser may not support its format. Try another MP4 copy.");
  assert.equal(said("clip.mp4", "This browser cannot read the picture in this video. Try an MP4 copy."), "This browser cannot read the picture in this video. Try an MP4 copy.");
});

test("only reviewed copy survives an error, including a truncated video and model failure", async () => {
  const file = { id: "edit-video", noun: "video", source: "file", videoTool: true };
  // An MP4 mdat box declares more bytes than this copy contains.
  const clip = new File([Uint8Array.of(0, 0, 0, 255), "mdat", privateText], "orchid-canary.mp4");
  await assert.rejects(checkWhole(clip), error => {
    const advice = drawerRecovery(error, file);
    assert.match(advice.message, /end of this video is missing.*download it again/);
    assert.equal(advice.action, "replace");
    error.message += " " + privateText;
    assert.match(drawerRecovery(error, file).message, /Choose an MP4/);
    return true;
  });
  const model = privateError({ message: "stalled " + privateText, stage: "model_fetch", code: "fetch_failed" });
  await wordLoadFailure(model);
  const download = drawerRecovery(model, file);
  assert.match(download.message, /Check your connection.*fetch_failed/);
  const sample = drawerRecovery(privateError({ code: "worker_failed" }), { ...file, source: "sample" });
  assert.match(sample.message, /stopped.*Run the sample again/);
  assert.equal(sample.browser, true);
  const save = drawerRecovery(privateError({ code: "worker_crashed" }), { ...file, source: "step" });
  assert.match(save.message, /result is still here/);
  assert.doesNotMatch(save.message, /Retry/);
  const spoiled = { code: "decode_failed", message: "Part of this video is damaged, so it can't be saved. Try another copy." };
  assert.equal(drawerRecovery(spoiled, { ...file, source: "step" }).message, spoiled.message);
  const damaged = drawerRecovery(privateError({ stage: "model_decode", code: "unsupported_format" }), file);
  assert.match(damaged.message, /model.*Run it again.*same file/);
  assert.equal(damaged.action, undefined);
  const unknown = drawerRecovery(privateError({ code: privateText, name: privateText }), file);
  assert.match(unknown.message, /Run it again.*same file/);
  assert.doesNotMatch(JSON.stringify([download, sample, save, damaged, unknown]), /orchid-canary|secret.wav|example.com/);
});

test("a stopped worker offers the browser as well as Retry in the tools a chat app can block", () => {
  for (const id of ["identify-speakers", "remove-music"]) for (const source of ["file", "sample"]) {
    const { message, browser } = drawerRecovery({ code: "worker_failed", stage: "worker" }, { id, noun: "recording", source });
    assert.match(message, /stopped.*again/);
    assert.equal(browser, true, id);
  }
});

test("distinguishes a missing audio track from quiet speech without echoing unknown text", () => {
  const file = { id: "add-captions", noun: "video", source: "file", videoTool: true };
  const message = "This video has no sound, so there are no words to edit.";
  const advice = text => drawerRecovery({ code: "empty_input", message: text }, file);
  assert.equal(advice(message).message, "This video has no sound. Choose one where someone is talking.");
  assert.equal(drawerRecovery({ code: "unsupported_format", message: "Choose one video at a time." }, file).message, "Choose one video at a time.");
  assert.equal(drawerRecovery({ code: "empty_input", message }, { ...file, id: "edit-video" }).message,
    "This video has no audio track. Choose a video with speech.");
  assert.equal(advice(message).action, "replace");
  assert.match(advice(message + privateText).message, /^No speech found/);
  assert.ok(!advice(message + privateText).message.includes(privateText));
});

test("a server that answers 500 or above is our problem, and a lost connection keeps its own advice", async () => {
  for (const { id } of DRAWERS) {
    const options = { id, noun: "file", source: "file" };
    for (const message of ["Model download failed with HTTP 503", "Runtime download failed"])
      assert.equal(drawerRecovery(Object.assign(new Error(message), { status: 503, code: "fetch_failed", stage: "model_fetch" }), options).message, DOWNLOADS_DOWN);
    const failed = { code: "fetch_failed", stage: "model_fetch" };
    assert.match(drawerRecovery(failed, options).message, /Check your connection/);
    for (const status of [404, 410]) {
      const missing = drawerRecovery({ ...failed, status }, options);
      assert.match(missing.message, /model file is unavailable.*later/);
      assert.equal(missing.action, undefined);
      assert.equal(drawerRecovery({ status, sample: true }, { ...options, source: "sample" }).action, "refresh_sample");
    }
    assert.match(drawerRecovery({ status: 503, sample: true }, options).message, /^The sample couldn/);
  }
  const photo = Object.assign(new Error("Model download failed with HTTP 500"), { status: 500 });
  await wordLoadFailure(photo);
  assert.match(drawerRecovery(photo, { id: "cutout", noun: "photo", source: "file" }).message, /^ToolDrawer’s downloads aren’t working right now\./);
});

test("offline startup asks for reconnection, while a crash keeps its own recovery", t => {
  const options = { id: "remove-music", source: "file" };
  const worker = { stage: "worker", code: "worker_failed", importFailed: true };
  const model = { stage: "model_fetch", code: "fetch_failed" };
  const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
  t.after(() => online ? Object.defineProperty(navigator, "onLine", online) : delete navigator.onLine);
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  for (const error of [worker, model, { code: "offline" }]) {
    assert.match(drawerRecovery(error, options).message, /offline.*Reconnect.*again/);
  }
  assert.match(drawerRecovery({ ...model, status: 404 }, options).message, /unavailable/);
  assert.match(drawerRecovery({ stage: "worker", code: "worker_crashed" }, options).message, /Close other tabs/);
  assert.match(drawerRecovery(worker, { ...options, source: "step" }).message, /result is still here/);
  const sample = drawerRecovery(worker, { ...options, source: "sample" });
  assert.equal(sample.browser, true);
  assert.match(sample.message, /sample again/);
});

test("empty selections give the card a failed outcome without starting the tool", async t => {
  let calls = 0;
  stubNeed(t, "upscale", async () => { calls++; });
  const { drawer, notice, retry } = setupStudio(t, DRAWERS.find(tool => tool.id === "upscale"));
  t.after(() => drawer.dispose());
  const rows = [];
  t.after(onDiagnostic(row => rows.push(row)));
  drawer.acceptFiles([new File([], "orchid-canary.png")]);
  assert.equal(calls, 0);
  assert.equal(notice.textContent, "This file is empty. Choose another copy.");
  assert.equal(retry.hidden, true);
  assert.ok(rows.some(row => row.event === "error" && row.fields.err_code === "empty_input"));
  assert.equal(latestOutcome()?.err_code, "empty_input");
  assert.equal(latestOutcome()?.stage, "read");
  assert.doesNotMatch(JSON.stringify([rows, latestOutcome()]), /orchid-canary/);
});

// Trying the same file again fails the same way, so the panel must say what else to do.
// The sentence is read from the tool too: rewording one there would drop it here.
for (const [id, source, instruction] of [
  ["clean-audio", "long-clean.js", "Not enough temporary space. Try a shorter recording or a regular browser window."],
  ["clean-audio", "long-clean.js", "The sample rate changed. Try a WAV copy."],
  ["clean-audio", "long-clean.js", "No readable audio. Try a WAV copy."],
  ["cutout", "local-vision.js", "Could not allocate image memory. Try a smaller image."],
  ["cutout", "local-vision.js", "Could not create the cutout image. Try a smaller photo or retry."],
  ["remove-music", "remove-music.js", "This browser cannot decode audio files."],
  ["identify-speakers", "identify-speakers/player.js", "This browser cannot decode audio locally."],
]) {
  test(id + " keeps its own instruction: " + instruction, async t => {
    assert.ok(readFileSync(new URL("../src/tools/" + source, import.meta.url), "utf8").includes(JSON.stringify(instruction)));
    stubNeed(t, id, async () => { throw new Error(instruction); });
    const { drawer, notice, body } = setupStudio(t, DRAWERS.find(tool => tool.id === id));
    t.after(() => drawer.dispose());
    drawer.acceptFiles([new File(["synthetic"], "sample.bin")]);
    await until(() => !body.inert);
    assert.equal(notice.textContent, instruction);
  });
}

test("every video tool says a video is too long in the same words", () => {
  for (const id of ["edit-video", "add-captions", "reframe-video", "find-moments"]) {
    const { message, action } = drawerRecovery({ code: "too_large", message: "private" }, { id, noun: "video", source: "file", videoTool: true });
    assert.equal(message, "This video is over 30 minutes. Trim it, or choose a shorter one.", id);
    assert.equal(action, "replace");
  }
});

for (const [id, reason, formats] of [
  ["cutout", { code: "unsupported_format" }, /JPG.*PNG/],
  ["remove-music", { name: "EncodingError" }, /WAV.*MP3/],
  ["edit-video", { code: "unsupported_format" }, /MP4.*WebM/],
  ["upscale", { code: "too_large" }, /^orchid-canary\.bin is already large\. Crop it to the part you want/],
]) {
  test(id + " shows safe file guidance and never reprocesses unreadable bytes", async t => {
    let calls = 0, picks = 0;
    stubNeed(t, id, async () => { calls++; throw privateError(reason); });
    const { drawer, studio, notice, retry, body, face } = setupStudio(t, DRAWERS.find(tool => tool.id === id));
    t.after(() => drawer.dispose());
    const events = [];
    t.after(onDiagnostic(row => events.push(row)));
    studio.querySelector("input").click = () => { picks++; };
    drawer.acceptFiles([new File([privateText], "orchid-canary.bin")]);
    await until(() => !body.inert);
    assert.match(notice.textContent, formats);
    assert.equal(body.children.length, 0);
    assert.equal(face.hidden, false);
    assert.ok(events.some(row => row.event === "error"));
    if (reason.name === "EncodingError" || reason.code === "unsupported_format") {
      assert.equal(latestOutcome()?.stage, "decode");
      assert.ok(events.some(row => row.event === "run_finished" && row.fields.stage === "decode"));
    }
    // The panel names the person's own file. Nothing that leaves the page may.
    assert.match(notice.textContent, /orchid-canary\.bin/);
    assert.doesNotMatch(notice.textContent, /secret.wav|example.com/);
    assert.doesNotMatch(JSON.stringify([events, latestOutcome()]), /orchid-canary|secret.wav|example.com|err_msg/);
    // The first screen has the one key that opens the picker.
    assert.equal(retry.hidden, true);
    studio.querySelector(".pick").click();
    assert.equal(picks, 1);
    assert.equal(calls, 1);
  });
}

// A tool can report a file that is gone as a wrong format or a failed download.
for (const [id, reason] of [
  ["remove-music", { name: "EncodingError" }], ["edit-video", { code: "unsupported_format" }], ["add-captions", { code: "unsupported_format" }],
  ["reframe-video", { code: "unsupported_format" }], ["find-moments", { stage: "worker", code: "worker_failed" }],
  ["cutout", { code: "decode_failed" }], ["upscale", { stage: "model_fetch", code: "fetch_failed" }],
]) test(id + " asks for a moved or deleted file again and never offers to retry it", async t => {
  let calls = 0, picks = 0;
  stubNeed(t, id, async () => { calls++; throw privateError(reason); });
  const { drawer, studio, notice, retry, body } = setupStudio(t, DRAWERS.find(tool => tool.id === id));
  t.after(() => drawer.dispose());
  const events = [];
  t.after(onDiagnostic(row => events.push(row)));
  studio.querySelector("input").click = () => { picks++; };
  const file = new File(["synthetic"], "maple.bin");
  file.slice = () => ({ arrayBuffer: async () => { throw new DOMException(privateText, "NotFoundError"); } });
  drawer.acceptFiles([file]);
  await until(() => !body.inert);
  assert.match(notice.textContent, /^Could not read maple\.bin\. Choose it again\./);
  assert.equal(retry.hidden, true);
  studio.querySelector(".pick").click();
  assert.deepEqual([calls, picks], [1, 1]);
  assert.ok(events.some(row => row.event === "error" && row.action === "input_read"));
  assert.doesNotMatch(JSON.stringify([events, latestOutcome()]), /maple|orchid-canary/);
});

test("a file that still opens, or is slow to answer, keeps the tool's own explanation", async () => {
  const good = new File(["synthetic"], "maple.bin"), gone = { slice() { throw new DOMException("", "NotReadableError"); } };
  assert.equal(await unreadFile([]), null);
  assert.equal(await unreadFile([good]), null);
  assert.equal((await unreadFile([good, gone])).name, "NotReadableError");
  assert.equal(await unreadFile([{ slice: () => ({ arrayBuffer: () => new Promise(() => {}) }) }], 5), null);
});

for (const [id, failure, advice] of [
  ["identify-speakers", { stage: "worker", code: "worker_failed" }, /stopped.*again.*same file/],
  ["upscale", { stage: "worker", code: "worker_crashed" }, /stopped.*again.*same file/],
  ["remove-music", { stage: "worker", code: "worker_failed", importFailed: true }, /Could not load this tool.*again.*same file/],
  ["identify-speakers", { stage: "model_fetch", code: "fetch_failed", status: 404 }, /model file is unavailable/],
]) {
  test(id + " retries " + failure.code + " with the original file and no private error text", async t => {
    if (id === "upscale") withSiteBuild(t);
    const input = new File([privateText], id === "upscale" ? "orchid-canary.png" : "orchid-canary.wav");
    const attempts = [];
    stubNeed(t, id, async (ctx, [file]) => {
      attempts.push(file);
      if (attempts.length === 1) throw privateError(failure);
      const result = document.createElement("p");
      result.textContent = "Review ready";
      ctx.show(result);
    });
    const { drawer, body, retry, notice } = setupStudio(t, DRAWERS.find(tool => tool.id === id));
    t.after(() => drawer.dispose());
    const events = [];
    t.after(onDiagnostic(row => events.push(row)));
    drawer.acceptFiles([input]);
    await until(() => !body.inert);
    assert.match(notice.textContent, advice);
    const code = failure.status ? "http_404" : failure.code;
    assert.equal(retry.hidden, false);
    assert.equal(latestOutcome().err_code, code);
    assert.equal(events.find(row => row.event === "error").fields.err_code, code);
    assert.doesNotMatch(JSON.stringify([notice.textContent, events, latestOutcome()]), /orchid-canary|secret.wav|example.com|err_msg/);
    retry.click();
    await until(() => !body.inert);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1], input);
    assert.equal(body.firstChild.textContent, "Review ready");
    assert.equal(retry.hidden, true);
    assert.equal(notice.textContent, "");
    const starts = events.filter(row => row.event === "run_started");
    assert.equal(starts[1].fields.retry_of, starts[0].fields.run);
    assert.doesNotMatch(JSON.stringify(events), /orchid-canary|secret.wav|example.com|err_msg/);
  });
}

test("a photo that is too big says its size, and a long file name is shortened", () => {
  const photo = { id: "upscale", noun: "photo", source: "file", fileName: "big.jpg" };
  const error = { code: "too_large", pixels: [5000, 4000], message: "private" };
  assert.equal(drawerRecovery(error, photo).message,
    "big.jpg is already large (5,000 × 4,000 px). Crop it to the part you want, then choose it again.");
  assert.match(drawerRecovery(error, { ...photo, fileName: "" }).message, /^This photo is already large \(5,000/);
  assert.match(drawerRecovery({ code: "decode_failed" }, { ...photo, fileName: "a".repeat(60) + ".png" }).message,
    /^Could not open a{15}…a{6}\.png\. Try a JPG/);
});

for (const id of ["edit-video", "cutout"]) {
  test(`${id} returns lost focus to the file chooser when a rejected first file has no Retry`, async t => {
    stubNeed(t, id, async () => { throw privateError({ code: "unsupported_format" }); });
    const { drawer, body, retry, face } = setupStudio(t, DRAWERS.find(tool => tool.id === id));
    t.after(() => drawer.dispose());
    const choose = face.querySelector(".pick"), other = document.createElement("button");
    for (const [foreground, active, expected] of [
      [false, document.body, document.body],
      [true, other, other],
      [true, document.body, choose],
    ]) {
      document.hasFocus = () => foreground;
      drawer.acceptFiles([new File(["bad"], "harbor.mp4")]);
      document.activeElement = active;
      await until(() => !body.inert);
      assert.equal(retry.hidden, true);
      assert.equal(face.hidden, false);
      assert.ok(document.activeElement === expected);
    }
  });
}

test("Cancel scrolls an offscreen keyboard Retry into view", t => {
  stubNeed(t, "upscale", ctx => new Promise((_, reject) => {
    ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
  }));
  const { drawer, studio, retry } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const previous = globalThis.innerHeight;
  globalThis.innerHeight = 220;
  t.after(() => {
    if (previous === undefined) delete globalThis.innerHeight;
    else globalThis.innerHeight = previous;
  });
  const scroll = t.mock.fn();
  retry.matches = selector => selector === ":focus-visible";
  retry.getBoundingClientRect = () => ({ top: 210, bottom: 254 });
  retry.scrollIntoView = scroll;
  drawer.acceptFiles([new File(["1"], "photo.png")]);
  const cancel = studio.querySelectorAll("button").find(b => b.textContent === "Cancel");
  cancel.focus();
  cancel.click();
  assert.equal(document.activeElement, retry);
  assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [[{ block: "nearest" }]]);
});
