import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chosenPlan, editPlan, localVideo } from "../src/core/local-video.mjs";
import { nativeSupport } from "../src/core/native-support.mjs";
import { failedStage, trackStages } from "../src/core/stage.mjs";
import { checkVideoSize, probeVideo } from "../src/core/video-input.mjs";
import { addCaptions, editVideo } from "../src/tools/edit-video.mjs";
import { checkAndProbeVideo } from "../src/tools/find-moments-media.mjs";
import { reframeVideo, resultNotice } from "../src/tools/reframe-video.mjs";

const speech = { held: 1, pieces: [
  { start: 0, end: 1, text: "Hello" },
  { start: 1, end: 1.5, filler: true },
  { start: 2, end: 3, pause: true },
] };

test("FFmpeg cuts the same ranges in picture and sound", () => {
  const { graph, facts } = editPlan(speech, 4, true, true);
  assert.deepEqual(facts, { originalDurationSec: 4, held: 1, fillerCuts: 1, pauseCuts: 1 });
  for (const range of ["0:end=1", "1.5:end=2", "3:end=4"]) {
    assert.equal(graph.split("atrim=start=" + range + ",").length, 2);
    const [from, to] = range.split(":end=").map(t => Number(t) * 1e6);
    assert.ok(graph.includes(`gte(pts,${from})*lt(pts,${to})`));
  }
  assert.match(graph, /concat=n=3:v=0:a=1/);
  assert.equal(editPlan(speech, 4, false, true).facts.fillerCuts, 0);
  assert.equal(editPlan(speech, 4, true, false).facts.pauseCuts, 0);
  assert.throws(() => editPlan({ pieces: [{ start: 0, end: 4, pause: true }] }, 4, false, true));
});

test("FFmpeg cuts chosen words in one piece", () => {
  const word = (text, start, end, more) => ({ text, start, end, cutStart: start, cutEnd: end, ...more });
  const analysis = { length: 6, held: 2, pieces: [word("Um", 0.5, 1, { filler: true }), word("so", 2, 2.5), word("sorry", 2.5, 3.5), word("Hello", 4, 5)] };
  const { graph, facts } = chosenPlan(analysis, 6, { removeFillers: false, shortenPauses: false, cuts: [[1, 2]] });
  assert.deepEqual(facts, { fillerCuts: 0, pauseCuts: 0, chosenWords: 2, originalDurationSec: 6, held: 2 });
  assert.match(graph, /start=0:end=2,/);
  assert.match(graph, /start=3\.5:end=6,/);
  assert.match(graph, /concat=n=2:/);
});

test("FFmpeg merges overlapping, unsorted and out-of-bounds cuts", () => {
  const messy = { held: 0, pieces: [
    { start: 3, end: 2, pause: true },
    { start: 1, end: 1.5, filler: true },
    { start: 12, end: 15, pause: true },
    { start: -2, end: -0.5, filler: true },
    { start: 6, end: 6, pause: true },
  ] };
  const ordered = { held: 0, pieces: [
    { start: 1, end: 1.5, filler: true },
    { start: 2, end: 3, pause: true },
  ] };
  assert.equal(editPlan(messy, 4, true, true).graph, editPlan(ordered, 4, true, true).graph);
  const { graph } = editPlan(messy, 4, true, true);
  for (const range of ["0:end=1", "1.5:end=2", "3:end=4"]) {
    assert.equal(graph.split("atrim=start=" + range + ",").length, 2);
    const [from, to] = range.split(":end=").map(t => Number(t) * 1e6);
    assert.ok(graph.includes(`gte(pts,${from})*lt(pts,${to})`));
  }
  assert.equal(editPlan({ pieces: [{ start: -1, end: 0.5, filler: true }] }, 4, true, false).graph,
    editPlan({ pieces: [{ start: 0, end: 0.5, filler: true }] }, 4, true, false).graph);
});


test("a whole-picture fallback never claims to have followed a face", () => {
  const notice = resultNotice({ localFit: true, speakerChecked: false, layout: "fit" });
  assert.equal(notice.speakerChecked, false);
  assert.match(notice.warning, /whole picture/);
  assert.doesNotMatch(notice.warning, /largest face/);
});

test("a machine without FFmpeg gets an actionable unsupported error", async t => {
  const before = process.env.PATH;
  t.after(() => { process.env.PATH = before; });
  process.env.PATH = "";
  await assert.rejects(localVideo({
    inputPath: "example.mp4", signal: new AbortController().signal, tell() {},
  }), error => error.exitCode === 4 && error.code === "unsupported" &&
    /FFmpeg/.test(error.message) && /google\.com\/chrome/.test(error.hint));
});

test("video limits include the boundary and suggest a smaller copy above it", () => {
  const video = { width: 4096, height: 2160 };
  checkVideoSize(video, 300, 5);
  for (const [dimensions, seconds] of [[video, 301], [{ ...video, width: 4097 }, 300]]) {
    assert.throws(() => checkVideoSize(dimensions, seconds, 5), error =>
      error.code === "invalid_input" && /5 minutes/.test(error.message) && /Trim/.test(error.hint));
  }
});

test("bad originals and failed exports give different fixes and keep ffprobe paths private", async t => {
  if (!(await nativeSupport()).ffprobe) return t.skip("needs ffprobe");
  const dir = await mkdtemp(join(tmpdir(), "video-input-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "private clip.mp4");
  await writeFile(path, "damaged video");
  for (const saved of [false, true]) {
    await assert.rejects(trackStages({}, () => probeVideo(path, undefined, saved)), error => {
      assert.equal(failedStage(error), saved ? "output" : "input_read");
      assert.equal(error.exitCode, saved ? 1 : 2);
      assert.match(error.hint, saved ? /saving again/ : /plays from start/);
      assert.doesNotMatch(error.message + error.hint, /private clip|video-input-|Command failed/);
      return true;
    });
  }
  await assert.rejects(probeVideo(path, AbortSignal.abort()), { name: "AbortError" });
});

test("a readable MP4 index cannot make a partial copy reach a video engine", async t => {
  const support = await nativeSupport();
  if (!support.h264 || !support.ffprobe) return t.skip("needs FFmpeg with libx264 and ffprobe");
  const dir = await mkdtemp(join(tmpdir(), "video-input-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "growing.mp4");
  await promisify(execFile)("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x120:d=1",
    "-c:v", "libx264", "-movflags", "+faststart", path]);
  const bytes = await readFile(path);
  assert.equal(Number((await probeVideo(path)).format.duration), 1);
  assert.equal((await checkAndProbeVideo(path)).durationSec, 1);
  const half = Math.floor(bytes.length / 2);
  const before = process.env.PATH;
  t.after(() => { process.env.PATH = before; });
  process.env.PATH = "";
  for (const pending of [bytes.subarray(0, half), Buffer.from(bytes).fill(0, half)]) {
    await writeFile(path, pending);
    for (const run of [editVideo, addCaptions, reframeVideo, () => checkAndProbeVideo(path)]) {
      await assert.rejects(run({ inputPath: path, offline: true }), error =>
        error.code === "invalid_input" && /end of this video/.test(error.message) && /Copy or download/.test(error.hint));
    }
  }
});
