import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawerRecovery } from "../src/tools/studio-recovery.js";
import { wordLoadFailure } from "../src/tools/inference.js";
import { checkWhole } from "../src/tools/edit-video/cut-short.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { latestOutcome } from "../src/ui/run-outcome.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { privateError, privateText, stubNeed, withSiteBuild, setupStudio, until } from "./studio-page.mjs";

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
  assert.match(sample.message, /Retry.*sample/);
  assert.equal(sample.browser, true);
  const save = drawerRecovery(privateError({ code: "worker_crashed" }), { ...file, source: "step" });
  assert.match(save.message, /result is still here/);
  assert.doesNotMatch(save.message, /Retry/);
  const damaged = drawerRecovery(privateError({ stage: "model_decode", code: "unsupported_format" }), file);
  assert.match(damaged.message, /model.*Retry.*same file/);
  assert.equal(damaged.action, undefined);
  const unknown = drawerRecovery(privateError({ code: privateText, name: privateText }), file);
  assert.match(unknown.message, /Retry.*same file/);
  assert.doesNotMatch(JSON.stringify([download, sample, save, damaged, unknown]), /orchid-canary|secret.wav|example.com/);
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

for (const [id, reason, formats] of [
  ["cutout", { code: "unsupported_format" }, /JPG.*PNG/],
  ["remove-music", { name: "EncodingError" }, /WAV.*MP3/],
  ["edit-video", { code: "unsupported_format" }, /MP4.*WebM/],
  ["upscale", { code: "too_large" }, /smaller crop.*1,024.*600,000/],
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
    assert.doesNotMatch(JSON.stringify([notice.textContent, events, latestOutcome()]), /orchid-canary|secret.wav|example.com|err_msg/);
    if (reason.name === "EncodingError") {
      assert.equal(retry.hidden, false);
      assert.match(notice.textContent, /Retry.*choose/i);
      retry.click();
      assert.equal(picks, 1);
    } else {
      assert.equal(retry.hidden, true);
      assert.equal(retry.onclick, null);
    }
    assert.equal(calls, 1);
  });
}

for (const [id, code] of [["identify-speakers", "worker_failed"], ["upscale", "worker_crashed"]]) {
  test(id + " retries an interrupted worker with the original file and no private error text", async t => {
    if (id === "upscale") withSiteBuild(t);
    const input = new File([privateText], id === "upscale" ? "orchid-canary.png" : "orchid-canary.wav");
    const attempts = [];
    stubNeed(t, id, async (ctx, [file]) => {
      attempts.push(file);
      if (attempts.length === 1) throw privateError({ stage: "worker", code });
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
    assert.match(notice.textContent, /stopped.*Retry.*same file/);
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
