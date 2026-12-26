// Run offline with node --test tests/stem-quality.test.mjs. No weights or media required.
import assert from "node:assert/strict";
import test from "node:test";
import { probeScnet, scoreStems, stemFixture } from "../scripts/bench/stem-quality.mjs";
import {
  decodePcmWavToStereo44k, encodeStereoWav, parsePcmWavBuffer, stftScnet,
} from "../src/tools/remove-music/core.js";

function checkRoundTrip({ tracks, reconstruction }, floorDb) {
  for (const track of [...Object.values(tracks), reconstruction]) {
    for (const { lagFrames, correlation, snrDb } of [track.left, track.right]) {
      assert.equal(lagFrames, 0);
      assert.ok(correlation > 0.99999);
      assert.ok(snrDb > floorDb, `${snrDb} dB`);
    }
  }
}

test("four stereo probes survive the SCNet spectral layout, padding removal and WAV export", async () => {
  const fixture = stemFixture();
  assert.deepEqual(fixture, stemFixture());
  // Stand in for inference with known spectra, in the model's wire order.
  const stems = await probeScnet(fixture.mix, (input, dims) => {
    assert.deepEqual(dims, [1, 4, 2049, 18]);
    const [, , bins, steps] = dims;
    const plane = bins * steps;
    const data = new Float32Array(16 * plane);
    const { drums, bass, other, vocals } = fixture.reference;
    let offset = 0;
    for (const stem of [drums, bass, other, vocals]) {
      for (const signal of [stem.left, stem.right]) {
        const padded = new Float32Array(17 * 1024);
        padded.set(signal);
        const { re, im } = stftScnet(padded);
        for (let i = 0; i < plane; i++) {
          data[offset++] = re[i];
          data[offset++] = im[i];
        }
      }
    }
    // The complex input planes should sum from the corresponding outputs.
    for (let p = 0; p < 4; p++) {
      for (let i = 0; i < plane; i++) {
        const j = 2 * (Math.floor(p / 2) * plane + i) + p % 2;
        const sum = data[j] + data[j + 4 * plane] + data[j + 8 * plane] + data[j + 12 * plane];
        assert.ok(Math.abs(sum - input[p * plane + i]) < 1e-5);
      }
    }
    return { data, dims: [8, bins, steps, 2] };
  });
  checkRoundTrip(scoreStems(fixture, stems), 120);
  const reopened = {};
  for (const [name, { left, right }] of Object.entries(stems)) {
    const bytes = encodeStereoWav(left, right, fixture.sampleRate);
    const wav = parsePcmWavBuffer(bytes);
    assert.equal(wav.channels, 2);
    assert.equal(wav.sampleRate, fixture.sampleRate);
    assert.equal(wav.frames, fixture.mix.left.length);
    const { mixL, mixR } = decodePcmWavToStereo44k(bytes, wav);
    reopened[name] = { left: mixL, right: mixR };
  }
  checkRoundTrip(scoreStems(fixture, reopened), 55);
});

test("signed sample offsets survive scoring, including opposing stereo shifts", () => {
  const fixture = stemFixture(2381);
  const stems = structuredClone(fixture.reference);
  const { left, right } = stems.drums;
  left.copyWithin(13, 0).fill(0, 0, 13);
  right.copyWithin(0, 7).fill(0, -7);
  const { tracks, reconstruction } = scoreStems(fixture, stems);
  assert.equal(tracks.drums.left.lagFrames, 13);
  assert.equal(tracks.drums.right.lagFrames, -7);
  assert.ok(tracks.drums.left.correlation > 0.99);
  assert.ok(tracks.drums.left.snrDb < 0);
  assert.ok(reconstruction.right.snrDb < 30);
  assert.equal(tracks.bass.left.lagFrames, 0);
});

test("a common delay preserves relative timing but moves the entire reconstruction", () => {
  const fixture = stemFixture();
  const stems = structuredClone(fixture.reference);
  for (const stem of Object.values(stems)) {
    for (const channel of [stem.left, stem.right]) channel.copyWithin(1, 0).fill(0, 0, 1);
  }
  const { tracks, reconstruction } = scoreStems(fixture, stems);
  for (const track of [...Object.values(tracks), reconstruction]) {
    assert.equal(track.left.lagFrames, 1);
    assert.equal(track.right.lagFrames, 1);
  }
  assert.ok(reconstruction.left.snrDb < 30);
});

test("a perfect sum cannot hide a label swap or routing the whole mix to one stem", () => {
  const fixture = stemFixture();
  const { drums, bass, ...rest } = fixture.reference;
  const swapped = scoreStems(fixture, { ...rest, drums: bass, bass: drums });
  assert.ok(swapped.reconstruction.left.snrDb > 120);
  assert.ok(swapped.tracks.bass.left.snrDb < 0);
  assert.ok(swapped.tracks.drums.left.snrDb < 0);
  const silent = { left: new Float32Array(drums.left.length), right: new Float32Array(drums.right.length) };
  const collapsed = scoreStems(fixture, { drums: silent, bass: silent, other: fixture.mix, vocals: silent });
  assert.ok(collapsed.reconstruction.right.snrDb > 120);
  assert.deepEqual(collapsed.tracks.vocals.right, { snrDb: 0, lagFrames: null, correlation: 0 });
});

test("gain and polarity errors hurt reconstruction even when timing is exact", () => {
  const fixture = stemFixture();
  const stems = structuredClone(fixture.reference);
  stems.vocals.left = stems.vocals.left.map(x => -x);
  stems.vocals.right = stems.vocals.right.map(x => x / 2);
  const { tracks, reconstruction } = scoreStems(fixture, stems);
  assert.equal(tracks.vocals.left.lagFrames, 0);
  assert.equal(tracks.vocals.left.correlation, -1);
  assert.ok(Math.abs(tracks.vocals.left.snrDb + 6.0206) < 0.001);
  assert.ok(Math.abs(tracks.vocals.right.snrDb - 6.0206) < 0.001);
  assert.ok(reconstruction.left.snrDb < 10);
  assert.ok(reconstruction.right.snrDb < 20);
});

test("malformed tensors, missing stems, bad lengths and nonfinite samples fail closed", async () => {
  const fixture = stemFixture();
  const stems = structuredClone(fixture.reference);
  await assert.rejects(probeScnet(fixture.mix, () => ({ dims: [4, 2, 2049, 18, 2], data: [] })), /shape/);
  const data = new Float32Array(16 * 2049 * 18);
  data[1] = Infinity;
  await assert.rejects(probeScnet(fixture.mix, () => ({ dims: [8, 2049, 18, 2], data })), /Nonfinite/);
  assert.throws(() => scoreStems(fixture, { ...stems, extra: stems.bass }), /four named/);
  stems.drums.left[100] = NaN;
  assert.throws(() => scoreStems(fixture, stems), /drums left/);
  stems.drums.left = fixture.reference.drums.left.subarray(1);
  assert.throws(() => scoreStems(fixture, stems), /drums left/);
  delete stems.drums;
  assert.throws(() => scoreStems(fixture, stems), /four named/);
});
