import test from "node:test";
import assert from "node:assert/strict";
import { DEMUCS_CFG, stemWorker } from "../src/tools/split-song.js";
import { songCase, songScore, packStems } from "../scripts/bench/tasks/split-song.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import spec from "../scripts/bench/references/split-song.json" with { type: "json" };

const speech = Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 23));
const fixture = options => songCase({ ...options, durationSec: 0.1 }, speech);

test("Split Song uses the pinned desktop worker and two seeded stereo arrangements", () => {
  assert.equal(DEMUCS_CFG.mode, "4stem");
  assert.ok(DEMUCS_CFG.url.includes(spec.model + "/resolve/" + spec.revision));
  assert.match(stemWorker.toString(), /runDemucs/);
  const [easy, hard] = spec.cases;
  const { input } = fixture(easy);
  assert.deepEqual(input, fixture(easy).input);
  assert.notDeepEqual(input, fixture({ ...easy, seed: hard.seed }).input);
  assert.notDeepEqual(input, fixture({ ...hard, seed: easy.seed }).input);
  assert.notDeepEqual(input.slice(0, speech.length), input.slice(speech.length));
});

test("swapped stems lose separation credit even with a perfect reconstructed mix", () => {
  const { input, reference } = fixture(spec.cases[1]);
  const n = speech.length;
  const pair = k => ({ left: reference.slice(k*n, (k+1)*n), right: reference.slice((k+1)*n, (k+2)*n) });
  const stems = { drums: pair(0), bass: pair(2), other: pair(4), vocals: pair(6) };
  assert.deepEqual(packStems(stems, n), reference);
  const swapped = packStems({ ...stems, drums: stems.bass, bass: stems.drums }, n);
  const result = songScore(reference, swapped, input);
  assert.ok(result.reconstructionDb > 100);
  assert.ok(result.drumsDb < 0 && result.bassDb < 0);
  assert.ok(result.stemDb < songScore(reference, reference, input).stemDb);
  assert.throws(() => packStems(stems, n - 1), /Invalid stem/);
  stems.other.right[42] = NaN;
  assert.throws(() => packStems(stems, n), /Invalid stem other/);
});

test("both tiers emit seeded higher-is-better dB scores on the shipped check", () => {
  const scores = spec.cases.map(c => {
    const { name, seed, input, reference } = fixture(c);
    return { name, seed, ...songScore(reference, reference, input) };
  });
  const records = benchScores({ task: "split-song", id: "htdemucs-fp16", scores });
  for (const { name, seed } of scores) {
    for (const key of ["stem", "reconstruction", "drums", "bass", "other", "vocals"]) {
      const r = records.find(x => x.metric === key + "_snr_db." + name);
      assert.deepEqual([r.check, r.seed, r.unit, r.better, r.value], ["bench.split-song", seed, "db", "higher", 120]);
    }
  }
});
