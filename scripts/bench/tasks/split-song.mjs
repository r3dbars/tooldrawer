import { rng } from "../quality.mjs";

const ids = ["drums", "bass", "other", "vocals"];
const rate = 44100;
const sine = cycles => Math.sin(2 * Math.PI * cycles);

// Planar stereo keeps hashing binary. Each source occupies two consecutive planes.
export function songCase({ name, seed, durationSec, crowded }, speech) {
  const random = rng(seed), frames = Math.round(durationSec * rate);
  const input = new Float32Array(2 * frames), reference = new Float32Array(4 * input.length);
  const beat = crowded ? 0.32 : 0.5;
  const roots = Array.from({ length: Math.ceil(durationSec / beat) }, () =>
    [55, 65.41, 73.42, 82.41][Math.floor(random() * 4)]);
  for (let i = 0; i < frames; i++) {
    const t = i / rate, k = Math.floor(t / beat), u = t - k * beat, f = roots[k];
    const noise = 2 * random() - 1;
    const drums = 0.24 * Math.exp(-18 * u) * sine(52 * u + 2 * (1 - Math.exp(-45 * u)))
      + (k % 2 ? 0.17 : 0.07) * noise * Math.exp(-35 * (u % (beat / 2)));
    const env = Math.min(1, u * 160, (beat - u) * 80);
    const bass = 0.15 * env * (sine(f * u) + 0.25 * sine(2 * f * u));
    // The crowded arrangement masks the quieter lead and doubles the bass in the chords.
    const chord = 0.07 * env * (sine(4 * f * u) + sine(6 * f * u) +
      (crowded ? sine(f * u) + sine(2 * f * u) : 0));
    const vocal = (crowded ? 0.14 : 0.48) * (speech[i] ?? 0);
    for (let c = 0; c < 2; c++) {
      const j = i + c * frames;
      reference[j] = drums;
      reference[input.length + j] = bass;
      reference[2 * input.length + j] = chord * (c ? 0.7 : 1);
      reference[3 * input.length + j] = vocal;
      input[j] = drums + bass + reference[2 * input.length + j] + vocal;
    }
  }
  return { name, seed, input, reference };
}

export async function songCases(decode) {
  const { cases } = await (await fetch("/references/split-song.json")).json();
  const speech = await decode("/examples/speech/v1/af_heart-story.mp3", rate);
  return cases.map(spec => songCase(spec, speech));
}

export function packStems(stems, frames) {
  const out = new Float32Array(8 * frames);
  for (const [k, id] of ids.entries()) {
    for (const [c, channel] of ["left", "right"].entries()) {
      const samples = stems[id]?.[channel];
      if (samples?.length !== frames || !samples.every(Number.isFinite)) throw Error("Invalid stem " + id);
      out.set(samples, (2 * k + c) * frames);
    }
  }
  return out;
}

export function songAdapter({ source, cfg }) {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const worker = new Worker(url, { type: "module" });
  URL.revokeObjectURL(url);
  return input => new Promise((resolve, reject) => {
    const frames = input.length / 2;
    worker.onerror = event => reject(Error(event.message));
    worker.onmessage = ({ data }) => {
      if (data.error || data.fail) return reject(Error(data.error || data.fail.message));
      if (!data.stems) return;
      try { resolve(packStems(data.stems, frames)); } catch (error) { reject(error); }
    };
    const left = input.slice(0, frames), right = input.slice(frames);
    worker.postMessage({ cfg, left, right }, [left.buffer, right.buffer]);
  });
}

// Gain-sensitive SNR. Swapping or collapsing stems can preserve the mix perfectly.
function snr(truth, estimate) {
  let power = 0, error = 0;
  for (let i = 0; i < truth.length; i++) {
    power += truth[i] ** 2;
    error += (truth[i] - estimate[i]) ** 2;
  }
  if (!(power > 0) || !Number.isFinite(error)) throw Error("Invalid song signal");
  return 10 * Math.log10(power / Math.max(error, power * 1e-12));
}

export function songScore(reference, out, input) {
  const n = input.length, mix = new Float32Array(n);
  const scores = {};
  let sum = 0;
  for (const [k, id] of ids.entries()) {
    const stem = out.subarray(k * n, (k + 1) * n);
    for (let i = 0; i < n; i++) mix[i] += stem[i];
    scores[id + "Db"] = snr(reference.subarray(k * n, (k + 1) * n), stem);
    sum += scores[id + "Db"];
  }
  return { ...scores, stemDb: sum / ids.length, reconstructionDb: snr(input, mix) };
}
