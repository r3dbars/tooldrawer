// Small fixtures only. Keep one edit-distance row so a bad transcript cannot allocate a matrix.
export function errors(reference, actual, unit = "word") {
  // Spoken numerals in the fixture must score the same as ASR's digit formatting.
  const words = text => (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .map(token => token === "12" ? "twelve" : token === "3" ? "three" : token);
  const tokens = text => unit === "word"
    ? words(text)
    : [...text.trim().replace(/\s+/g, " ")];
  const a = tokens(reference), b = tokens(actual);
  if (!a.length) throw Error("Empty reference");
  const row = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (const token of b) {
    let prev = row[0]++;
    for (let i = 1; i <= a.length; i++) {
      const next = row[i];
      row[i] = Math.min(prev + Number(a[i - 1] !== token), next + 1, row[i - 1] + 1);
      prev = next;
    }
  }
  return { edits: row.at(-1), count: a.length, rate: row.at(-1) / a.length };
}

export function maskScores(reference, actual) {
  if (reference.length !== actual.length || !reference.length) throw Error("Mask size mismatch");
  let intersection = 0, union = 0, error = 0;
  for (let i = 0; i < reference.length; i++) {
    const a = reference[i] >= 128, b = actual[i] >= 128;
    intersection += Number(a && b);
    union += Number(a || b);
    error += Math.abs(reference[i] - actual[i]);
  }
  if (!union) throw Error("Empty mask pair");
  return { iou: intersection / union, alphaMAE: error / (255 * reference.length) };
}

export function audioStats(samples, rate) {
  let energy = 0, peak = 0, clipped = 0;
  for (const v of samples) {
    energy += v * v;
    peak = Math.max(peak, Math.abs(v));
    if (Math.abs(v) >= 1) clipped++;
  }
  if (!Number.isFinite(energy) || !energy) throw Error("Invalid or silent audio");
  return { seconds: samples.length / rate, peak, rms: Math.sqrt(energy / samples.length), clipped: clipped / samples.length };
}

export function snr(clean, output) {
  if (clean.length !== output.length) throw Error("Audio size mismatch");
  let signal = 0, residual = 0;
  for (let i = 0; i < clean.length; i++) {
    signal += clean[i] ** 2;
    residual += (clean[i] - output[i]) ** 2;
  }
  if (!signal || !Number.isFinite(residual)) throw Error("Invalid audio pair");
  return 10 * Math.log10(signal / Math.max(residual, Number.EPSILON));
}

export function noisy(clean, db) {
  let seed = 73, energy = 0;
  const noise = clean.map(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  });
  for (const sample of noise) energy += sample ** 2;
  const scale = audioStats(clean, 48000).rms * Math.sqrt(clean.length / energy) * 10 ** (-db / 20);
  return clean.map((v, i) => v + scale * noise[i]);
}

// Keep raw SNR and separately test residual frame latency after ToolDrawer's one-frame flush.
// Compare every lag over the same reference window. Never fit level or warp the signal.
export function cleanupScores(clean, input, output, frame = 480) {
  const inputDb = snr(clean, input), outputDb = snr(clean, output);
  if (clean.length <= 2 * frame) throw Error("Too short for alignment");
  const ref = clean.subarray(0, clean.length - 2 * frame);
  let alignedDb = -Infinity, lagSamples = 0;
  for (let lag = 0; lag <= 2 * frame; lag += frame) {
    const db = snr(ref, output.subarray(lag, lag + ref.length));
    if (db > alignedDb) {
      lagSamples = lag;
      alignedDb = db;
    }
  }
  const alignedGainDb = alignedDb - snr(ref, input.subarray(0, ref.length));
  return { inputDb, outputDb, gainDb: outputDb - inputDb, lagSamples, alignedDb, alignedGainDb };
}
