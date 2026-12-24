import test from "node:test";
import assert from "node:assert/strict";
import { decodePng, upscaleStats, WEB_SCALE } from "../scripts/qa-iphone-six.mjs";
import { cleanCompare, cutoutPicture, detailPicture, encodePng, encodeWav, maskIou, noisyClip, readPcm, rng } from "../scripts/iphone-files-inputs.mjs";
import { HOOKS, MUTATIONS, TOOLS } from "../scripts/qa-iphone-files.mjs";
import { JUDGE, proof } from "../scripts/proof/proofs/iphone-files.mjs";

const fails = checks => checks.filter(c => !c.pass).map(c => c.name);

// A stand-in for speech: a few seconds of voiced, gated tones at 24 kHz.
function speech24k(seconds = 2) {
  const rate = 24000, out = new Float32Array(rate * seconds), r = rng(3);
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, gate = Math.sin(Math.PI * ((t * 3) % 1)) ** 2;
    out[i] = gate * (0.5 * Math.sin(2 * Math.PI * 180 * t) + 0.3 * Math.sin(2 * Math.PI * 360 * t) + 0.1 * Math.sin(2 * Math.PI * 1100 * t)) + 0.01 * (r() - 0.5);
  }
  return out;
}

test("every tool with a chosen file has a flow, a judge and a mutation per check family", () => {
  assert.deepEqual(TOOLS, ["transcribe", "cutout", "clean-audio", "upscale"]);
  assert.deepEqual(Object.keys(JUDGE), TOOLS);
  assert.deepEqual(new Set(Object.values(MUTATIONS).map(m => m.tool)), new Set(TOOLS));
  for (const m of Object.values(MUTATIONS)) assert(HOOKS[m.hook], m.hook);
  // Each hook is a script the page can run.
  for (const h of Object.values(HOOKS)) assert.doesNotThrow(() => new Function("return " + h));
  assert.equal(proof.id, "iphone-files");
  assert.deepEqual(proof.needs, ["iphone", "production", "network"]);
  assert.deepEqual(proof.mutations.map(m => m.env.IPHONE_FILES_MUTATION), Object.keys(MUTATIONS));
});

test("encodePng round-trips through the proof's PNG decoder", () => {
  const pic = detailPicture(23, 11);
  const back = decodePng(encodePng(pic));
  assert.equal(back.width, 23);
  assert.equal(back.height, 11);
  assert.deepEqual([...back.rgba], [...pic.rgba]);
});

test("encodeWav and readPcm round-trip 16-bit mono", () => {
  const x = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 9) * 0.7);
  const { rate, samples } = readPcm(encodeWav(x, 48000));
  assert.equal(rate, 48000);
  assert.equal(samples.length, 480);
  for (let i = 0; i < x.length; i++) assert(Math.abs(samples[i] - x[i]) < 1e-4);
});

test("the cutout picture's mask scores 1 against itself and drops when shifted", () => {
  const pic = cutoutPicture();
  assert.equal(pic.width % 2, 1);
  const alpha = shiftBy => {
    const rgba = new Uint8Array(pic.width * pic.height * 4);
    for (let y = 0; y < pic.height; y++) for (let x = 0; x < pic.width; x++) {
      const sx = x - shiftBy;
      rgba[(y * pic.width + x) * 4 + 3] = sx >= 0 && pic.mask[y * pic.width + sx] ? 255 : 0;
    }
    return { width: pic.width, height: pic.height, rgba };
  };
  const exact = maskIou(alpha(0), pic);
  assert.equal(exact.iou, 1);
  assert.equal(exact.backdrop_kept, 0);
  assert(exact.subject_fraction > 0.1 && exact.subject_fraction < 0.4);
  const shifted = maskIou(alpha(Math.round(pic.width * 0.12)), pic);
  assert(shifted.iou < 0.8, String(shifted.iou));
  assert.equal(maskIou({ width: 3, height: 3, rgba: new Uint8Array(36) }, pic).iou, null);
  // The picture itself has no transparency: every pixel is opaque.
  assert(pic.rgba.every((v, i) => i % 4 !== 3 || v === 255));
});

test("the detail picture is odd-sized and detailed, and a 1 px offset fails the PSNR bar", () => {
  const pic = detailPicture();
  assert.deepEqual([pic.width, pic.height], [211, 157]);
  const big = (dx) => {
    const w = pic.width * WEB_SCALE, h = pic.height * WEB_SCALE, rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = Math.min(pic.width - 1, Math.max(0, Math.floor((x - dx) / WEB_SCALE))), sy = Math.min(pic.height - 1, Math.max(0, Math.floor((y - dx) / WEB_SCALE)));
      rgba.set(pic.rgba.subarray((sy * pic.width + sx) * 4, (sy * pic.width + sx) * 4 + 4), (y * w + x) * 4);
    }
    return { width: w, height: h, rgba };
  };
  const good = upscaleStats(big(0), pic);
  assert.equal(good.psnr_db, 99);
  assert(good.input_stddev >= 20);
  assert(upscaleStats(big(WEB_SCALE), pic).psnr_db < 30);
});

test("cleanCompare finds the noise floor drop and follows the clean speech", () => {
  const clip = noisyClip(speech24k(), { lead: 1, tail: 0.8 });
  assert.equal(clip.rate, 48000);
  assert.equal(clip.speech[0], 48000);
  // A perfect enhancer returns the clean track, 10 ms late.
  const late = new Float32Array(clip.clean.length);
  late.set(clip.clean.subarray(0, clip.clean.length - 480), 480);
  const good = cleanCompare(late, clip);
  assert(Math.abs(good.noise_floor_in_dbfs + 32) < 0.5, String(good.noise_floor_in_dbfs));
  assert(good.noise_floor_out_dbfs < -100);
  assert(good.corr_clean_out > 0.99);
  assert(good.corr_clean_out > good.corr_clean_in);
  assert.equal(good.lag_ms, 10);
  // Passing the noisy input through keeps the floor and gains nothing.
  const same = cleanCompare(clip.noisy, clip);
  assert(Math.abs(same.noise_floor_in_dbfs - same.noise_floor_out_dbfs) < 0.01);
  assert.equal(same.corr_clean_out, same.corr_clean_in);
});

test("the judge passes good rows and fails each mutation's kind of damage", () => {
  const input = { words: 17, seconds: 7, noise_dbfs: -32 };
  const tx = { text: { name_ok: true, wer_file: 0, wer_screen: 0.05 } };
  assert.deepEqual(fails(JUDGE.transcribe(tx, input)), []);
  assert.deepEqual(fails(JUDGE.transcribe({ text: { name_ok: true, wer_file: 0.47, wer_screen: 0.47 } }, input)).length, 2);

  const cut = { image: { width: 641, height: 481, input_width: 641, input_height: 481, iou: 0.99, backdrop_kept: 0.001, subject_lost: 0.002 } };
  assert.deepEqual(fails(JUDGE.cutout(cut)), []);
  assert.equal(fails(JUDGE.cutout({ image: { ...cut.image, iou: 0.62, backdrop_kept: 0.08, subject_lost: 0.25 } })).length, 2);

  const wav = { problems: [], format: 1, bits: 16, sample_rate: 48000 };
  const cmp = { samples: 336000, input_samples: 336000, noise_floor_in_dbfs: -32, noise_floor_out_dbfs: -70, corr_clean_out: 0.98, corr_clean_in: 0.92, lag_ms: 0, speech_in_dbfs: -24, speech_out_dbfs: -25 };
  assert.deepEqual(fails(JUDGE["clean-audio"]({ clean: wav, compare: cmp }, input)), []);
  assert.deepEqual(fails(JUDGE["clean-audio"]({ clean: wav, compare: { ...cmp, noise_floor_out_dbfs: -36 } }, input)), ["clean-audio file: noise floor drops in the noise-only room"]);
  assert(fails(JUDGE["clean-audio"]({ clean: wav, compare: { ...cmp, corr_clean_out: 0.7 } }, input)).includes("clean-audio file: follows the clean speech"));

  const up = { image: { width: 844, height: 628, expected_width: 844, expected_height: 628, name_ok: true, psnr_db: 35, input_stddev: 60 } };
  assert.deepEqual(fails(JUDGE.upscale(up)), []);
  assert.deepEqual(fails(JUDGE.upscale({ image: { ...up.image, height: 470, psnr_db: null } })).length, 2);
  assert.deepEqual(fails(JUDGE.upscale({ image: { ...up.image, psnr_db: 21 } })), ["upscale file: shrunk back, matches the input"]);
});
