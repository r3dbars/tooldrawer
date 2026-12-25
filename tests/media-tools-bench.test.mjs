// Offline unit tests for Find Video Moments, Identify Speakers and Remove Background Music
// benchmark references, fail-closed missing-fixture checks, scoring math and runner wiring.
// Real model runs use `npm run bench:models -- --run <task>` in Chrome.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildSavedStemCase,
  composeDialogue,
  decodeStereoPcm16Wav,
  formatMissingFixtures,
  mixSpeechAndMusic,
  planMomentsTimeline,
  scoreDiarizationCase,
  scoreMomentsCase,
  scoreRemoveMusicCase,
  splitCases,
} from "../scripts/bench/tasks/media-tools-refs.mjs";
import { mediaContentType, resolveLocalBenchMedia } from "../scripts/bench/local-media.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { GROUPS, SHIPPED, TOOL_METRICS } from "../scripts/bench/tool-metrics.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { rankQueryMoments } from "../src/tools/find-moments/core.js";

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
  assert.deepEqual(rmSplit.runnable, []);
  assert.deepEqual(rmSplit.missingFixtures.map((c) => c.name), ["0db", "neg3db", "pauses"]);
  assert.match(formatMissingFixtures("remove-music", rmSplit.missingFixtures), /remove-music: 0db/);
  const rmReady = splitCases(rm, {
    localMedia: { "0db": { ready: true }, neg3db: { ready: true }, pauses: { ready: true } },
  });
  assert.deepEqual(rmReady.missingFixtures, []);
  assert.deepEqual(rmReady.runnable.map((c) => c.name), ["0db", "neg3db", "pauses"]);
  for (const c of rmReady.runnable) {
    assert.equal(c.fixtureSource, "external_local");
    assert.equal(c.fixtureEnv, "TOOLDRAWER_BENCH_MEDIA_DIR");
    assert.ok(Object.keys(c.files || {}).length > 0, `expected pinned files for ${c.name}`);
    for (const [name, meta] of Object.entries(c.files)) {
      assert.match(meta.sha256, /^[a-f0-9]{64}$/, `valid sha256 pin for ${name}`);
      assert.ok(Number.isInteger(meta.bytes) && meta.bytes > 44, `valid byte count for ${name}`);
      assert.ok(typeof meta.provenance === "string" && meta.provenance.length > 10, `provenance for ${name}`);
    }
    for (const seg of c.segments || []) {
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

  // Legacy error rows still fail completion. New runs reject missing media before scoring.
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
  // Orthogonal deterministic unit-test vectors (no music synthesis) verify SNR calibration,
  // pause-window extraction, SI-SDR and suppression scoring, plus saved-stem WAV validation.
  const sr = 10;
  const bedL = new Float32Array(40).fill(0.25);
  const bedR = new Float32Array(40).fill(-0.25);
  const speech = Float32Array.of(0.4, -0.4, -0.4, 0.4);
  const { input, reference } = mixSpeechAndMusic(
    { name: "0db", seed: 7101, speechToMusicDb: 0 },
    [{ atSec: 1.5, pcm: speech }],
    bedL,
    bedR,
    sr,
  );
  assert.equal(input.mixL.length, bedL.length);
  assert.ok(reference.pauseWindows.length >= 2, "expected lead-in and tail music-only pause windows");

  // Oracle clean voice yields high SI-SDR and high pause music suppression.
  const oracle = scoreRemoveMusicCase(reference, { voiceL: reference.voiceL, voiceR: reference.voiceR });
  assert.ok(oracle.vocalSisdrDb > 50, "expected oracle SI-SDR > 50 dB, got " + oracle.vocalSisdrDb);
  assert.ok(oracle.musicSuppressionDb > 50, "expected oracle suppression > 50 dB, got " + oracle.musicSuppressionDb);

  // Untouched mixture (no separation) gets ~0 dB SI-SDR and 0 dB suppression.
  const passthrough = scoreRemoveMusicCase(reference, { voiceL: input.mixL, voiceR: input.mixR });
  assert.ok(Math.abs(passthrough.vocalSisdrDb) < 0.5, "expected ~0 dB SI-SDR at 0 dB mix, got " + passthrough.vocalSisdrDb);
  assert.ok(Math.abs(passthrough.musicSuppressionDb) < 0.01, "expected 0 dB suppression, got " + passthrough.musicSuppressionDb);

  const mix = { left: input.mixL, right: input.mixR, sampleRate: sr };
  const voice = { left: reference.voiceL, right: reference.voiceR, sampleRate: sr };
  const music = { left: reference.musicL, right: reference.musicR, sampleRate: sr };
  const spec = { name: "0db", speechWindowsSec: [[1.5, 1.9]], pauseWindowsSec: [[0.1, 1]] };
  assert.deepEqual(buildSavedStemCase(spec, { mix, voice, music }).input, input);
  assert.throws(() => decodeStereoPcm16Wav(new Uint8Array(10)), /too short/);
  assert.throws(() => buildSavedStemCase({ ...spec, durationSec: 2 }, { mix, voice, music }), /Duration mismatch/);
  assert.throws(() => buildSavedStemCase({ ...spec, pauseWindowsSec: [[0, 9]] }, { mix, voice, music }), /Out-of-bounds/);
  const broken = { ...mix, left: mix.left.map(v => v + 0.2) };
  assert.throws(() => buildSavedStemCase(spec, { mix: broken, voice, music }), /linearity check failed/);

  // Non-finite or mismatched lengths fail closed.
  const corrupt = new Float32Array(reference.voiceL);
  corrupt[10] = NaN;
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

test("bench:models checks all selected media before workers, reports or scores", (t) => {
  // No workers in this checkout. A successful preflight stops at the worker check, offline.
  const cwd = mkdtempSync(join(tmpdir(), "bench-preflight-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const refs = join(cwd, "scripts/bench/references");
  const audio = join(cwd, "release-media"), video = join(cwd, "holdout");
  for (const dir of [refs, audio, video]) mkdirSync(dir, { recursive: true });
  const pin = text => ({ sha256: createHash("sha256").update(text).digest("hex") });
  const external = { fixtureSource: "external_local", blocker: "Set TOOLDRAWER_BENCH_MEDIA_DIR" };
  writeFileSync(join(refs, "find-moments.json"), JSON.stringify({ cases: [
    { name: "synthetic" },
    { ...external, name: "interview", clips: { "0.mp4": pin("first"), "1.mp4": pin("second") } },
  ] }));
  writeFileSync(join(refs, "remove-music.json"), JSON.stringify({ cases: [
    { ...external, name: "0db", files: { "stem.wav": { ...pin("stem"), bytes: 4 } } },
  ] }));
  writeFileSync(join(audio, "stem.wav"), "stem");
  writeFileSync(join(video, "0.mp4"), "first");
  const run = (dirs, ...tasks) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/bench/run.mjs", import.meta.url)),
      "--run", ...tasks, "--shipped", "--repeat", "2"], {
      cwd, encoding: "utf8", timeout: 10000,
      env: { ...process.env, TOOLDRAWER_BENCH_MEDIA_DIR: dirs, TOOLDRAWER_SCORES_DIR: join(cwd, "scores") },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(existsSync(join(cwd, "dist")), false);
    assert.equal(existsSync(join(cwd, "scores")), false);
    return result.stderr;
  };
  const unset = run(undefined, "find-moments");
  assert.match(unset, /find-moments: interview.*TOOLDRAWER_BENCH_MEDIA_DIR/);
  assert.match(unset, /no scores/i);
  const onlyAudio = run(audio, "all");
  assert.match(onlyAudio, /find-moments: interview.*0\.mp4/);
  assert.ok(onlyAudio.includes(`separated by "${delimiter}"`));
  assert.match(run(video, "find-moments"), /Missing cleared fixture 1\.mp4/);
  writeFileSync(join(video, "1.mp4"), "changed");
  assert.match(run(video, "find-moments"), /SHA-256 mismatch for 1\.mp4/);
  writeFileSync(join(video, "1.mp4"), "second");
  const verified = resolveLocalBenchMedia("find-moments", { refDir: refs, env: { TOOLDRAWER_BENCH_MEDIA_DIR: video } });
  assert.match(run(video, "find-moments"), /moments-worker\.js.*not built/);
  assert.match(run(video, "find-moments", "remove-music"), /remove-music: 0db.*stem\.wav/);
  assert.match(run([audio, video].join(delimiter), "find-moments", "remove-music"), /moments-worker\.js.*not built/);
  assert.match(run(undefined, "edit-video"), /worker\.js.*not built/);
  writeFileSync(join(video, "1.mp4"), "replaced after preflight");
  assert.deepEqual(verified.verifiedFiles.get("1.mp4").body, Buffer.from("second"));
});

test("resolveLocalBenchMedia verifies byte length and SHA-256 across search dirs and fails closed", (t) => {
  const dirA = mkdtempSync(join(tmpdir(), "bench-media-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "bench-media-b-"));
  const refDir = mkdtempSync(join(tmpdir(), "bench-refs-"));
  t.after(() => {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
    rmSync(refDir, { recursive: true, force: true });
  });

  const wavBytes = Buffer.from("RIFF0000WAVEfmt test-audio");
  const mp4Bytes = Buffer.from("ftypmp42test-video");
  const sha = (buf) => createHash("sha256").update(buf).digest("hex");
  writeFileSync(join(dirA, "clip.mp4"), mp4Bytes);
  writeFileSync(join(dirB, "stem.wav"), wavBytes);

  writeFileSync(join(refDir, "sample-task.json"), JSON.stringify({
    cases: [
      {
        name: "ok_case",
        fixtureSource: "external_local",
        fixtureEnv: "TEST_MEDIA_DIR",
        blocker: "Set TEST_MEDIA_DIR",
        files: {
          "clip.mp4": { bytes: mp4Bytes.length, sha256: sha(mp4Bytes) },
          "stem.wav": { bytes: wavBytes.length, sha256: sha(wavBytes) },
        },
      },
      {
        name: "missing_case",
        fixtureSource: "external_local",
        fixtureEnv: "TEST_MEDIA_DIR",
        blocker: "Set TEST_MEDIA_DIR",
        files: { "absent.wav": { bytes: 10, sha256: "0".repeat(64) } },
      },
      {
        name: "bad_hash_case",
        fixtureSource: "external_local",
        fixtureEnv: "TEST_MEDIA_DIR",
        blocker: "Set TEST_MEDIA_DIR",
        files: { "stem.wav": { bytes: wavBytes.length, sha256: "f".repeat(64) } },
      },
      {
        name: "bad_bytes_case",
        fixtureSource: "external_local",
        fixtureEnv: "TEST_MEDIA_DIR",
        blocker: "Set TEST_MEDIA_DIR",
        files: { "stem.wav": { bytes: wavBytes.length + 1, sha256: sha(wavBytes) } },
      },
    ],
  }));

  const unset = resolveLocalBenchMedia("sample-task", { env: {}, refDir });
  assert.equal(unset.statusByCase.ok_case.ready, false);
  assert.match(unset.statusByCase.ok_case.error, /Set TEST_MEDIA_DIR/);
  assert.equal(unset.verifiedFiles.size, 0);

  const got = resolveLocalBenchMedia("sample-task", {
    env: { TEST_MEDIA_DIR: `${dirA}${delimiter}${dirB}` },
    refDir,
  });
  assert.equal(got.statusByCase.ok_case.ready, true);
  assert.equal(got.verifiedFiles.get("clip.mp4").contentType, "video/mp4");
  assert.equal(got.verifiedFiles.get("stem.wav").contentType, "audio/wav");
  writeFileSync(join(dirB, "stem.wav"), "replaced after verification");
  assert.deepEqual(got.verifiedFiles.get("stem.wav").body, wavBytes);
  assert.equal(got.statusByCase.missing_case.ready, false);
  assert.match(got.statusByCase.missing_case.error, /Missing cleared fixture absent\.wav/);
  assert.equal(got.statusByCase.bad_hash_case.ready, false);
  assert.match(got.statusByCase.bad_hash_case.error, /SHA-256 mismatch/);
  assert.equal(got.statusByCase.bad_bytes_case.ready, false);
  assert.match(got.statusByCase.bad_bytes_case.error, /Byte length mismatch/);
  assert.equal(mediaContentType("test.wav"), "audio/wav");
  assert.equal(mediaContentType("test.mp4"), "video/mp4");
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
  assert.ok(!taskSrc.includes("synthesizeMusicBedStereo"), "media-tools.mjs must not synthesize music");
  assert.ok(!runSrc.includes("remove-music/sample.js"), "run.mjs must not bundle remove-music/sample.js");
});
