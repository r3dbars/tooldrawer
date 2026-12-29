// Judges sound and number files whose bytes differ a little between a browser, Node and an
// independent reference. wav-close compares 16-bit PCM samples, json-close compares every
// number in the same structure. The words and keys in a JSON file must match exactly.
//
// The limits are fixed here, not in a trial's files, so a trial cannot loosen its own test.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Scorer name to the file type it reads. */
export const CLOSE = Object.freeze({ "wav-close": ".wav", "json-close": ".json" });
export const isCloseScorer = mode => Object.hasOwn(CLOSE, mode ?? "");
const LEAST_DB = 20;       // the error is at most a tenth of the signal
const MOST_OFF = 0.01;     // any single number in a JSON result

function wav(path) {
  const b = readFileSync(path), parts = {};
  assert(b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE", "Expected a WAV file");
  for (let at = 12; at + 8 <= b.length;) {
    const size = b.readUInt32LE(at + 4);
    parts[b.toString("latin1", at, at + 4)] = b.subarray(at + 8, at + 8 + size);
    at += 8 + size + size % 2;
  }
  const format = parts["fmt "], data = parts.data;
  // 1 is plain PCM. 65534 is the extensible header some writers use for the same samples.
  assert(format?.length >= 16 && [1, 65534].includes(format.readUInt16LE(0)) && format.readUInt16LE(14) === 16 && data?.length, "Expected 16-bit PCM samples");
  return { shape: `${format.readUInt16LE(2)} channels at ${format.readUInt32LE(4)} Hz`,
    values: Float64Array.from({ length: data.length >> 1 }, (_, i) => data.readInt16LE(i * 2) / 32768) };
}

function json(path) {
  const values = [];
  const shape = JSON.stringify(JSON.parse(readFileSync(path, "utf8")), (_, v) => typeof v === "number" ? (values.push(v), "#") : v);
  assert(values.length, "json-close needs numbers. Use an exact reference for text alone");
  return { shape, values };
}

export function closeScore(mode, [expected, source, off, ...outputs]) {
  assert(isCloseScorer(mode) && outputs.length, "Unknown scorer or missing output");
  const read = mode === "wav-close" ? wav : json, truth = read(expected.path);
  const score = file => {
    const got = read(file.path);
    if (got.shape !== truth.shape || got.values.length !== truth.values.length) return { decibels: -99, largest: null, pass: false };
    let error = 0, signal = 0, largest = 0;
    truth.values.forEach((want, i) => {
      const gap = got.values[i] - want;
      error += gap * gap;
      signal += want * want;
      largest = Math.max(largest, Math.abs(gap));
    });
    const decibels = signal ? Math.min(99, 10 * Math.log10(signal / (error || 1e-30))) : error ? -99 : 99;
    return { decibels, largest, pass: mode === "wav-close" ? decibels >= LEAST_DB : largest <= MOST_OFF };
  };
  let control;
  // A disabled model may save a file this reader cannot open. That is a miss, not a pass.
  try { control = score(off); } catch (error) { control = { decibels: -99, largest: null, pass: false, note: error.message }; }
  assert(!control.pass, "Model-off result also passes");
  const scores = outputs.map(file => {
    assert.notEqual(file.sha256, source.sha256, "Pass-through");
    assert.notEqual(file.sha256, off.sha256, "Copied model-off result");
    const result = score(file);
    assert(result.pass, "Missed independent reference " + JSON.stringify(result));
    return { ...result, digest: file.sha256 };
  });
  const truthDigest = createHash("sha256").update(truth.shape).update(Buffer.from(Float64Array.from(truth.values).buffer)).digest("hex");
  return { mode, input: source.sha256, truth: truthDigest, controls: [control], scores };
}
