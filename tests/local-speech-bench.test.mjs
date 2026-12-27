import assert from "node:assert/strict";
import { test } from "node:test";
import { classifySpeechRun, percentile, summarizeBucket, TARGETS } from "../scripts/bench/local-speech.mjs";

test("replay is never counted as fresh generation", () => {
  assert.equal(classifySpeechRun({ replay: true, warmSession: true, cachedModel: true }), "replay");
  assert.equal(classifySpeechRun({ replay: false, warmSession: true, cachedModel: true }), "warm_process");
  assert.equal(classifySpeechRun({ replay: false, warmSession: false, cachedModel: true }), "cached_disk");
  assert.equal(classifySpeechRun({ replay: false, warmSession: false, cachedModel: false }), "cold_cache");
});

test("summaries keep median and p95 and leave empty buckets empty", () => {
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 50);
  const empty = summarizeBucket([]);
  assert.deepEqual(empty, {
    samples: 0,
    failures: 0,
    firstAudioMs: { median: null, p95: null },
    wavMs: { median: null, p95: null },
  });
  const filled = summarizeBucket([
    { firstAudioMs: 800, wavMs: 900 },
    { firstAudioMs: 700, wavMs: 850 },
    { firstAudioMs: 900, wavMs: 1100 },
  ]);
  assert.equal(filled.samples, 3);
  assert.ok(filled.firstAudioMs.median <= TARGETS.warm_process.firstAudioMs);
});
