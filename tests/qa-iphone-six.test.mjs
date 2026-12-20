import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { websiteApps } from "../src/website.js";
import { MUTATIONS, TOOLS, decodePng, wavStats, wer, words, cutoutStats, upscaleStats } from "../scripts/qa-iphone-six.mjs";
import { proof } from "../scripts/proof/proofs/iphone-six.mjs";

function png(width, height, pixel, filter = 0) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const line = Buffer.alloc(1 + width * 4);
    line[0] = filter;
    for (let x = 0; x < width; x++) {
      const px = pixel(x, y);
      for (let c = 0; c < 4; c++) {
        // Sub filter: store the difference from the pixel to the left.
        const left = filter === 1 && x ? pixel(x - 1, y)[c] : 0;
        line[1 + x * 4 + c] = (px[c] - left) & 255;
      }
    }
    rows.push(line);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "ascii");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

function wav(samples, rate = 24000) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("every homepage tool has a flow and a mutation that breaks its output", () => {
  assert.deepEqual(TOOLS, [...Object.keys(websiteApps), "youtube"]);
  assert.deepEqual(Object.values(MUTATIONS).map(m => m.tool).sort(), [...TOOLS].sort());
  assert.deepEqual(new Set(Object.values(MUTATIONS).map(m => m.kind)), new Set(["audio", "image", "text"]));
  assert.deepEqual(proof.needs, ["iphone", "production", "network"]);
  assert.deepEqual(proof.mutations.map(m => m.env.IPHONE_SIX_MUTATION), Object.keys(MUTATIONS));
});

test("decodePng reads RGBA through None and Sub filters", () => {
  const pixel = (x, y) => [x * 40, y * 50, 200, x === 0 ? 0 : 255];
  for (const filter of [0, 1]) {
    const { width, height, rgba } = decodePng(png(4, 3, pixel, filter));
    assert.equal(width, 4);
    assert.equal(height, 3);
    assert.deepEqual([...rgba.subarray((2 * 4 + 3) * 4, (2 * 4 + 3) * 4 + 4)], [120, 100, 200, 255]);
  }
  assert.throws(() => decodePng(Buffer.from("not a png")), /not a PNG/);
});

test("wavStats tells speech with noise from silence and finds the noise floor", () => {
  const rate = 24000, n = rate * 2;
  const noisy = Array.from({ length: n }, (_, i) => (i < n / 2 ? 0.3 * Math.sin(i / 7) : 0) + 0.003 * Math.sin(i * 1.3));
  const s = wavStats(wav(noisy, rate));
  assert.equal(s.sample_rate, rate);
  assert.equal(s.duration_s, 2);
  assert(s.rms_dbfs > -20 && s.peak_dbfs > -12);
  assert(s.noise_floor_dbfs < -45 && s.noise_floor_dbfs > -60);
  assert(s.speech_dbfs > -15);
  const silent = wavStats(wav(new Array(n).fill(0), rate));
  assert.equal(silent.nonzero_fraction, 0);
  assert.equal(silent.silent_window_fraction, 1);
  assert.equal(silent.noise_floor_dbfs, null);
  assert.deepEqual(wavStats(Buffer.from("RIFF")).problems, ["not_riff_wave"]);
});

test("wer counts word edits and ignores case, punctuation and timestamps", () => {
  assert.equal(wer("Ask not what your country can do", "[00:01] ask NOT, what your country can do."), 0);
  assert.equal(wer("one two three four", "one three four"), 0.25);
  assert.equal(wer("one two three four", "one"), 0.75);
  assert.deepEqual(words("Don't stop [01:05] now!"), ["dont", "stop", "now"]);
});

test("cutoutStats separates a clear backdrop from a solid subject", () => {
  const cut = decodePng(png(40, 30, (x, y) => (x > 10 && x < 30 && y > 5 && y < 25 ? [200, 90, 40, 255] : [0, 0, 0, 0])));
  const s = cutoutStats(cut);
  assert.equal(s.transparent_corners, 4);
  assert(s.solid_fraction > 0.2 && s.clear_fraction > 0.5);
  assert.equal(s.backdrop_in_subject, 0);
  assert.deepEqual(s.subject_rgb, [200, 90, 40]);
  const blank = cutoutStats(decodePng(png(40, 30, () => [0, 0, 0, 0])));
  assert.equal(blank.solid_fraction, 0);
  assert.equal(blank.subject_rgb, null);
});

test("upscaleStats checks the 3x size and the shrunk match with the input", () => {
  const input = decodePng(png(8, 6, (x, y) => [x * 30, y * 40, (x * y * 9) & 255, 255]));
  const good = decodePng(png(24, 18, (x, y) => [Math.floor(x / 3) * 30, Math.floor(y / 3) * 40, (Math.floor(x / 3) * Math.floor(y / 3) * 9) & 255, 255]));
  const s = upscaleStats(good, input);
  assert.equal(s.psnr_db, 99);
  assert(s.input_stddev > 20);
  const blank = upscaleStats(decodePng(png(24, 18, () => [0, 0, 0, 0])), input);
  assert(blank.psnr_db < 15);
  assert.equal(upscaleStats(input, input).psnr_db, null);
});
