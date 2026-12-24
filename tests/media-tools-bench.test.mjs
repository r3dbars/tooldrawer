// Offline unit tests for Find Video Moments, Identify Speakers and Remove Background Music
// benchmark references, fail-closed missing-fixture checks, scoring math and runner wiring.
// Real model runs use `npm run bench:models -- --run <task>` in Chrome.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  composeDialogue,
  formatMissingFixtures,
  mixSpeechAndMusic,
  planMomentsTimeline,
  scoreDiarizationCase,
  scoreMomentsCase,
  scoreRemoveMusicCase,
  splitCases,
} from "../scripts/bench/tasks/media-tools-refs.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { GROUPS, SHIPPED, TOOL_METRICS } from "../scripts/bench/tool-metrics.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { rankQueryMoments } from "../src/tools/find-moments/core.js";
import { synthesizeMusicBedStereo } from "../src/tools/remove-music/sample.js";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const readJson = (f) => JSON.parse(read(f));
const git = { commit: "abcdef0", dirty: false };

test("reference specs reuse only existing authorized repository assets and mark missing fixtures fail-closed", () => {
  const fm = readJson("scripts/bench/references/find-moments.json");
  const is = readJson("scripts/bench/references/identify-speakers.json");
  const rm = readJson("scripts/bench/references/remove-music.json");

  const fmSplit = splitCases(fm);
  assert.deepEqual(fmSplit.runnable.map((c) => c.name), ["synthetic"]);
  assert.deepEqual(fmSplit.missingFixtures.map((c) => c.name), ["interview"]);
  assert.match(formatMissingFixtures("find-moments", fmSplit.missingFixtures), /find-moments: interview/);
  for (const scene of fmSplit.runnable[0].scenes) {
    assert.ok(existsSync(new URL("../public" + scene.image, import.meta.url)), "missing authorized image " + scene.image);
  }
  assert.throws(() => splitCases({ cases: [{ name: "x", status: "missing_fixture" }] }), /without a blocker/);

  const isSplit = splitCases(is);
  assert.deepEqual(isSplit.missingFixtures, []);
  assert.deepEqual(isSplit.runnable.map((c) => c.name), ["two_speaker", "three_speaker"]);
  for (const c of isSplit.runnable) {
    for (const turn of c.turns) {
      const clipPath = `../public/examples/speech/v1/${turn.clip}.mp3`;
      assert.ok(existsSync(new URL(clipPath, import.meta.url)), "missing authorized speech clip " + turn.clip);
    }
  }

  const rmSplit = splitCases(rm);
  assert.deepEqual(rmSplit.missingFixtures, []);
  assert.deepEqual(rmSplit.runnable.map((c) => c.name), ["0db", "neg3db", "pauses"]);
  for (const c of rmSplit.runnable) {
    for (const seg of c.segments) {
      const clipPath = `../public/examples/speech/v1/${seg.clip}.mp3`;
      assert.ok(existsSync(new URL(clipPath, import.meta.url)), "missing authorized speech clip " + seg.clip);
    }
  }
});

test("find-moments timeline is seeded and scoring uses real rankQueryMoments output", () => {
  const fm = readJson("scripts/bench/references/find-moments.json");
  const syn = splitCases(fm).runnable[0];
  const plan = planMomentsTimeline(syn);
  assert.deepEqual(planMomentsTimeline(syn), plan);
  assert.notDeepEqual(planMomentsTimeline({ ...syn, seed: syn.seed + 1 }).framePlan.map((f) => f.image), plan.framePlan.map((f) => f.image));

  const dim = plan.queries.length;
  const frames = plan.framePlan.map((f) => {
    const emb = new Float32Array(dim);
    emb[f.sceneIndex] = 1;
    return { t: f.t, embedding: emb };
  });

  // Perfect query embeddings recover every target scene at rank 1.
  const perfectRankings = plan.queries.map((q, idx) => {
    const qEmb = new Float32Array(dim);
    qEmb[idx] = 1;
    return rankQueryMoments(frames, qEmb, { top: 6, padSec: 2, minScore: 0.16, durationSec: plan.durationSec, fps: plan.fps, query: q.prompt });
  });
  const good = scoreMomentsCase(plan, { rankings: perfectRankings });
  assert.equal(good.precisionAt1, 1);
  assert.equal(good.precisionAt3, 1);

  // Shifted query embeddings hit wrong scenes and fail the gate.
  const wrongRankings = plan.queries.map((q, idx) => {
    const qEmb = new Float32Array(dim);
    qEmb[(idx + 1) % dim] = 1;
    return rankQueryMoments(frames, qEmb, { top: 6, padSec: 2, minScore: 0.16, durationSec: plan.durationSec, fps: plan.fps, query: q.prompt });
  });
  const bad = scoreMomentsCase(plan, { rankings: wrongRankings });
  assert.equal(bad.precisionAt1, 0);
  assert.equal(bad.precisionAt3, 0);

  // Missing gated case `interview` fails closed in score records even when `synthetic` passes.
  const partialRow = {
    task: "find-moments",
    id: SHIPPED["find-moments"],
    firstMs: 100,
    medianMs: 50,
    coldBytes: 61e6,
    deltaMiB: 200,
    scores: [{ name: "synthetic", seed: syn.seed, ...good }],
  };
  const recs = benchScores(partialRow, { git });
  recs.forEach(validateScore);
  assert.equal(recs.find((r) => r.metric === "precision_at_1.synthetic").verdict, "pass");
  assert.equal(recs.find((r) => r.metric === "precision_at_3.interview").verdict, "fail");
  assert.match(formatScorecard({ results: [partialRow] }), /P@1 \/ P@3 synthetic 100\.0% \/ 100\.0%/);

  // When run.mjs fails closed with row.error for missing fixtures, completed fails and no gate passes.
  const blocked = benchScores({ ...partialRow, error: "Missing required fixture(s) for find-moments: interview" }, { git });
  blocked.forEach(validateScore);
  assert.equal(blocked.find((r) => r.metric === "completed").verdict, "fail");
  assert.ok(blocked.filter((r) => r.threshold && r.metric !== "completed").every((r) => r.verdict === "skip"));
});

test("identify-speakers dialogue composition and 250 ms collar DER behave accurately", () => {
  const sr = 16000;
  const tone = (freq, sec) => Float32Array.from({ length: Math.round(sec * sr) }, (_, i) => 0.3 * Math.sin((2 * Math.PI * freq * i) / sr));
  const spec = { name: "two_speaker", seed: 6101, expectedSpeakers: 2, gapRangeSec: [0.6, 0.8] };
  const utterances = [
    { speaker: 0, pcm: tone(220, 2.0) },
    { speaker: 1, pcm: tone(330, 2.0) },
    { speaker: 0, pcm: tone(220, 2.0) },
    { speaker: 1, pcm: tone(330, 2.0) },
  ];
  const built = composeDialogue(spec, utterances, sr);
  assert.deepEqual(composeDialogue(spec, utterances, sr).reference, built.reference);
  assert.notDeepEqual(composeDialogue({ ...spec, seed: 6199 }, utterances, sr).reference.turns, built.reference.turns);

  // Exact match with permuted speaker labels (speaker_2 <-> 0, speaker_1 <-> 1) gives 0 DER.
  const permuted = {
    speakerCount: 2,
    turns: built.reference.turns.map((t) => ({
      speakerId: t.speaker === 0 ? "speaker_2" : "speaker_1",
      start: t.start + 0.1,
      end: t.end - 0.1,
    })),
  };
  const perfect = scoreDiarizationCase(built.reference, permuted);
  assert.equal(perfect.der250ms, 0);
  assert.equal(perfect.speakerCountError, 0);

  // Collapsing both speakers into one creates speaker confusion and fails the DER gate.
  const collapsed = {
    speakerCount: 1,
    turns: built.reference.turns.map((t) => ({ speakerId: "speaker_1", start: t.start, end: t.end })),
  };
  const confused = scoreDiarizationCase(built.reference, collapsed);
  assert.ok(confused.der250ms > 0.4, "expected high DER when speakers collapse: " + confused.der250ms);
  assert.equal(confused.speakerCountError, 1);

  // Missing all speech produces DER 1.0.
  const empty = scoreDiarizationCase(built.reference, { speakerCount: 0, turns: [] });
  assert.equal(empty.der250ms, 1);
  assert.equal(empty.speakerCountError, 2);

  const row = {
    task: "identify-speakers",
    id: SHIPPED["identify-speakers"],
    firstMs: 500,
    medianMs: 300,
    coldBytes: 75e6,
    deltaMiB: 300,
    scores: [
      { name: "two_speaker", seed: 6101, ...perfect },
      { name: "three_speaker", seed: 6102, ...confused },
    ],
  };
  const recs = benchScores(row, { git });
  recs.forEach(validateScore);
  assert.equal(recs.find((r) => r.metric === "der_250ms.two_speaker").verdict, "pass");
  assert.equal(recs.find((r) => r.metric === "der_250ms.three_speaker").verdict, "fail");
  assert.match(formatScorecard({ results: [row] }), /DER \(250ms\) two_speaker 0\.0% \(err 0\)/);
});

test("remove-music mixture SNR calibration and SI-SDR / pause suppression scoring are exact and fail-closed", () => {
  const sr = 44100;
  const bed = synthesizeMusicBedStereo(sr, 5.0);
  const speech = Float32Array.from({ length: Math.round(1.6 * sr) }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 190 * i) / sr));
  const { input, reference } = mixSpeechAndMusic(
    { name: "0db", seed: 7101, speechToMusicDb: 0 },
    [{ atSec: 1.5, pcm: speech }],
    bed.mixL,
    bed.mixR,
    sr,
  );
  assert.equal(input.mixL.length, bed.mixL.length);
  assert.ok(reference.pauseWindows.length >= 2, "expected lead-in and tail music-only pause windows");

  // Oracle clean voice yields high SI-SDR and high pause music suppression.
  const oracle = scoreRemoveMusicCase(reference, { voiceL: reference.voiceL, voiceR: reference.voiceR });
  assert.ok(oracle.vocalSisdrDb > 50, "expected oracle SI-SDR > 50 dB, got " + oracle.vocalSisdrDb);
  assert.ok(oracle.musicSuppressionDb > 50, "expected oracle suppression > 50 dB, got " + oracle.musicSuppressionDb);

  // Untouched mixture (no separation) gets ~0 dB SI-SDR and 0 dB suppression.
  const passthrough = scoreRemoveMusicCase(reference, { voiceL: input.mixL, voiceR: input.mixR });
  assert.ok(Math.abs(passthrough.vocalSisdrDb) < 0.5, "expected ~0 dB SI-SDR at 0 dB mix, got " + passthrough.vocalSisdrDb);
  assert.ok(Math.abs(passthrough.musicSuppressionDb) < 0.01, "expected 0 dB suppression, got " + passthrough.musicSuppressionDb);

  // Non-finite or mismatched lengths fail closed.
  const corrupt = new Float32Array(reference.voiceL);
  corrupt[100] = NaN;
  assert.throws(() => scoreRemoveMusicCase(reference, { voiceL: corrupt, voiceR: reference.voiceR }), /Non-finite/);
  assert.throws(() => scoreRemoveMusicCase(reference, { voiceL: reference.voiceL.subarray(1), voiceR: reference.voiceR }), /Length mismatch/);

  const row = {
    task: "remove-music",
    id: SHIPPED["remove-music"],
    firstMs: 1200,
    medianMs: 900,
    coldBytes: 39e6,
    deltaMiB: 250,
    scores: [
      { name: "0db", seed: 7101, ...oracle },
      { name: "pauses", seed: 7103, ...passthrough },
    ],
  };
  const recs = benchScores(row, { git });
  recs.forEach(validateScore);
  assert.equal(recs.find((r) => r.metric === "vocal_sisdr_db.0db").verdict, "pass");
  assert.equal(recs.find((r) => r.metric === "music_suppression_db.pauses").verdict, "fail");
  assert.match(formatScorecard({ results: [row] }), /Vocal SI-SDR \/ suppression 0db/);
});

test("runner, fixtures, models and browser wire all three media tools to their real workers and core modules", () => {
  const runSrc = read("scripts/bench/run.mjs");
  const fixturesSrc = read("scripts/bench/fixtures.mjs");
  const modelsSrc = read("scripts/bench/models.mjs");
  const browserSrc = read("scripts/bench/browser.mjs");
  const taskSrc = read("scripts/bench/tasks/media-tools.mjs");

  for (const [task, adapter, workerFile, coreMod] of [
    ["find-moments", "tinyclip-40m-32", "moments-worker.js", "find-moments/core.js"],
    ["identify-speakers", "nemotron-3-diarization", "speakers-worker.js", "identify-speakers/core.js"],
    ["remove-music", "scnet", "music-worker.js", "remove-music/core.js"],
  ]) {
    assert.ok(GROUPS[task]?.[0] === adapter, task + " shipped adapter");
    assert.ok(Object.hasOwn(TOOL_METRICS, task), task + " in TOOL_METRICS");
    assert.ok(fixturesSrc.includes(`"${task}"`), `fixtures.mjs handles ${task}`);
    assert.ok(modelsSrc.includes(`"${adapter}"`), `models.mjs handles ${adapter}`);
    assert.ok(browserSrc.includes(`"${task}"`), `browser.mjs scores ${task}`);
    assert.ok(runSrc.includes(`"${workerFile}"`), `run.mjs checks ${workerFile}`);
    assert.ok(runSrc.includes(`"src/tools/${coreMod}"`), `run.mjs bundles ${coreMod}`);
    assert.ok(taskSrc.includes(workerFile), `media-tools.mjs spawns ${workerFile}`);
    assert.ok(taskSrc.includes(`"/${coreMod}"`), `media-tools.mjs imports /${coreMod}`);
  }
});
