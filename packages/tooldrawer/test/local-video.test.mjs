import test from "node:test";
import assert from "node:assert/strict";
import { chosenPlan, editPlan, localVideo } from "../src/core/local-video.mjs";
import { resultNotice } from "../src/tools/reframe-video.mjs";

const speech = { held: 1, pieces: [
  { start: 0, end: 1, text: "Hello" },
  { start: 1, end: 1.5, filler: true },
  { start: 2, end: 3, pause: true },
] };

test("FFmpeg cuts the same ranges in picture and sound", () => {
  const { graph, facts } = editPlan(speech, 4, true, true);
  assert.deepEqual(facts, { originalDurationSec: 4, held: 1, fillerCuts: 1, pauseCuts: 1 });
  for (const range of ["0:end=1", "1.5:end=2", "3:end=4"]) {
    assert.equal(graph.split("trim=start=" + range + ",").length, 3);
  }
  assert.match(graph, /concat=n=3:v=1:a=1/);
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
    assert.equal(graph.split("trim=start=" + range + ",").length, 3);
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
