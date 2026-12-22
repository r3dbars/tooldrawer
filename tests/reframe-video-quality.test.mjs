// Reframe Video's framing metrics (scripts/bench/tasks/reframe-video-refs.mjs) and the planner
// they measure, on made-up talks. No model runs, so this says nothing about finding faces or
// speakers in real footage. `npm run bench:models -- --run reframe-video` runs it in Chrome.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { makeTalk, framingScores, reframeVideoQuality } from "../scripts/bench/tasks/reframe-video-refs.mjs";
import { TOOL_METRICS, SHIPPED } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { planVideo, cameraAt } from "../src/tools/reframe-video/planner.js";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const { cases } = JSON.parse(read("scripts/bench/references/reframe-video.json"));
const talks = cases.map(makeTalk), [clean, hard, walk] = talks;
const scoreOf = ({ analysis, truth }) => framingScores(truth, planVideo(analysis), cameraAt);
const row = (scores) => ({ task: "reframe-video", id: SHIPPED["reframe-video"], firstMs: 1, medianMs: 1, coldBytes: 0, deltaMiB: 1, scores });
const records = (scores) => benchScores(row(scores.map((s, i) => ({ name: cases[i].name, seed: cases[i].seed, ...s }))), { git: { commit: "abcdef0", dirty: false } });
const gates = Object.keys(TOOL_METRICS["reframe-video"].thresholds["reframe-video"]);

test("a seed always makes the same talk, and another seed makes a different one", () => {
  assert.equal(new Set(cases.map((c) => c.seed)).size, cases.length);
  assert.deepEqual(makeTalk(cases[1]), hard);
  assert.notDeepEqual(makeTalk({ ...cases[1], seed: 1 }).truth.turns, hard.truth.turns);
  assert.ok(hard.analysis.tracks.some((t) => t.frames.some((f) => !f.faceBox)), "some faces are hidden");
  assert.ok(walk.analysis.tracks[0].frames.every((f) => f.asdScore === null), "one person needs no speaker score");
  const xs = walk.truth.paths[0];
  assert.ok(Math.max(...xs) - Math.min(...xs) > walk.truth.height * 9 / 16, "the walk leaves one crop");
});

test("the planner passes every gate and beats a crop that stays in the middle", () => {
  const scores = talks.map(scoreOf), made = records(scores);
  made.forEach(validateScore);
  assert.ok(made.every((r) => r.tool === "reframe-video" && r.check === "bench.reframe-video"));
  assert.equal(made.find((r) => r.metric === "speaker_shown.hard").seed, cases[1].seed);
  assert.ok(!made.some((r) => r.metric === "cut_late_ms.walk"), "one person has no change of speaker");
  for (const metric of gates) assert.equal(made.find((r) => r.metric === metric)?.verdict, "pass", metric);
  for (const s of scores) assert.ok(s.shown > s.centerShown + 0.5);
  assert.match(formatScorecard({ results: [row(scores.map((s, i) => ({ name: cases[i].name, ...s })))] }), /made-up boxes and scores, no models\) clean 100\.0%/);
  assert.deepEqual(reframeVideoQuality([]), []);
});

test("bad framing fails the gates", () => {
  // The scores name the wrong person, so the crop follows whoever is quiet.
  const wrong = ({ analysis, truth }) => ({ truth, analysis: { ...analysis, tracks: analysis.tracks.map((t) => ({ ...t,
    frames: t.frames.map((f) => ({ ...f, asdScore: f.asdScore === null ? null : 1 - f.asdScore })) })) } });
  const swapped = records([clean, hard, walk].map(wrong).map(scoreOf));
  for (const metric of ["speaker_shown.clean", "speaker_shown.hard", "false_cuts.clean", "false_cuts.hard", "cut_late_ms.clean", "cut_late_ms.hard"])
    assert.equal(swapped.find((r) => r.metric === metric).verdict, "fail", metric);
  // One still crop, and the whole wide picture, follow no one.
  const fixed = (views) => (t) => framingScores(t.truth, { segments: [{ start: 0, targets: [] }] }, () => ({ views }));
  const middle = { kind: "crop", src: { x: 656.25, y: 0, w: 607.5, h: 1080 } }, whole = { kind: "contain", src: { x: 0, y: 0, w: 1920, h: 1080 } };
  for (const view of [middle, whole]) {
    const made = records(talks.map(fixed([view])));
    for (const metric of gates.filter((m) => !m.startsWith("false_cuts"))) assert.equal(made.find((r) => r.metric === metric).verdict, "fail", metric);
  }
});

test("the benchmark runs the panel's own planner and loads no model", () => {
  // planner.js: metric-bar.mjs SHARED cites this file for it.
  const run = read("scripts/bench/run.mjs");
  assert.match(read("src/tools/reframe-video.js"), /planVideo, summarizePlan \} from "\.\/reframe-video\/planner\.js"/);
  assert.ok(read("scripts/bench/tasks/reframe-video.mjs").includes('from "/reframe-video/planner.js"'));
  assert.ok(run.includes('"reframe-video/planner.js": "src/tools/reframe-video/planner.js"'));
  assert.match(run, /const OFFLINE = new Set\(\["reframe-video"\]\)/);
  assert.match(read("scripts/bench/references/reframe-video.json"), /the speaker model are not measured/);
});
