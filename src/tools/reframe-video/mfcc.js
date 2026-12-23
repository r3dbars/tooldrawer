// Sound features for the speaker model: the same numbers as Python's
// python_speech_features.mfcc(audio, 16000, numcep=13, winlen=0.025, winstep=0.01),
// checked to 3e-6. The model learned from 16-bit sample values, so samples must be
// on the -32768..32767 scale, never -1..1.
const N = 512, WIN = 400, HOP = 160, BANDS = 26, HALF = N / 2, EPS = 2 ** -52;
export const CEPS = 13;

const cos = new Float64Array(HALF), sin = new Float64Array(HALF), flip = new Uint16Array(N);
for (let i = 0; i < HALF; i++) {
  cos[i] = Math.cos(2 * Math.PI * i / N);
  sin[i] = Math.sin(2 * Math.PI * i / N);
}
for (let i = 0; i < N; i++) for (let b = 0; b < 9; b++) if (i >> b & 1) flip[i] |= 256 >> b;
const toMel = hz => 2595 * Math.log10(1 + hz / 700), toHz = mel => 700 * (10 ** (mel / 2595) - 1);
const edge = Array.from({ length: BANDS + 2 }, (_, i) => Math.floor((N + 1) * toHz(toMel(8000) * i / (BANDS + 1)) / 16000));
// The cosine transform and its lifter (22) in one table.
const dct = new Float64Array(CEPS * BANDS);
for (let k = 0; k < CEPS; k++) for (let n = 0; n < BANDS; n++) {
  dct[k * BANDS + n] = Math.sqrt((k ? 2 : 1) / BANDS) * Math.cos(Math.PI * k * (2 * n + 1) / (2 * BANDS)) * (1 + 11 * Math.sin(Math.PI * k / 22));
}

export const toInt16 = pcm => Int16Array.from(pcm, x => Math.max(-32768, Math.min(32767, Math.round(x * 32768))));
export const frameCount = samples => samples <= WIN ? 1 : 1 + Math.ceil((samples - WIN) / HOP);

// Returns frames x 13 values, one frame every 10 ms. Asking for more frames than
// the sound has reads silence after its end.
export function mfcc(audio, frames = frameCount(audio.length)) {
  const out = new Float32Array(frames * CEPS), re = new Float64Array(N), im = new Float64Array(N);
  const power = new Float64Array(HALF + 1), bands = new Float64Array(BANDS);
  for (let f = 0; f < frames; f++) {
    re.fill(0);
    im.fill(0);
    for (let i = 0, at = f * HOP; i < WIN && at < audio.length; i++, at++) re[flip[i]] = at ? audio[at] - 0.97 * audio[at - 1] : audio[0];
    for (let size = 2; size <= N; size *= 2) {
      const half = size / 2, step = N / size;
      for (let a = 0; a < N; a += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const p = a + j, q = p + half, r = re[q] * cos[k] + im[q] * sin[k], s = im[q] * cos[k] - re[q] * sin[k];
        re[q] = re[p] - r;
        im[q] = im[p] - s;
        re[p] += r;
        im[p] += s;
      }
    }
    let energy = 0;
    for (let k = 0; k <= HALF; k++) energy += power[k] = (re[k] * re[k] + im[k] * im[k]) / N;
    for (let b = 0; b < BANDS; b++) {
      const lo = edge[b], mid = edge[b + 1], hi = edge[b + 2];
      let sum = 0;
      for (let k = lo; k < mid; k++) sum += power[k] * (k - lo) / (mid - lo);
      for (let k = mid; k < hi; k++) sum += power[k] * (hi - k) / (hi - mid);
      bands[b] = Math.log(sum || EPS);
    }
    out[f * CEPS] = Math.log(energy || EPS);
    for (let c = 1; c < CEPS; c++) {
      let sum = 0;
      for (let b = 0; b < BANDS; b++) sum += dct[c * BANDS + b] * bands[b];
      out[f * CEPS + c] = sum;
    }
  }
  return out;
}
