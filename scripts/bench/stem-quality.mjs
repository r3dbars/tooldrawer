// Offline stereo separation probes. Run with node --test tests/stem-quality.test.mjs.
// Give a separator only fixture.mix, then scoreStems(fixture, itsNamedOutput).
import { rng } from "./quality.mjs";
import { snr } from "./metrics.mjs";
import {
  SCNET_SAMPLE_RATE, istftScnet, packScnetInput, padForEvenFrames, stftScnet,
} from "../../src/tools/remove-music/core.js";

const names = ["drums", "bass", "other", "vocals"];
const channels = ["left", "right"];

function stereo(frames) {
  return { left: new Float32Array(frames), right: new Float32Array(frames) };
}

// Probes for timing and routing, not examples of how real instruments sound.
// A non-hop-aligned length exposes padding leaks. Independent noise makes the
// peak unambiguous even for a small delay on the low-frequency sweep.
export function stemFixture(seed = 1337) {
  const frames = 16381, random = rng(seed);
  const mix = stereo(frames);
  const reference = Object.fromEntries(names.map(name => [name, stereo(frames)]));
  for (const [c, channel] of channels.entries()) {
    for (let i = 0; i < frames; i++) {
      const t = i / SCNET_SAMPLE_RATE;
      const burst = Math.exp(-Math.abs(i - 3800 - c * 237) / 500);
      const probes = [
        0.18 * burst * (2 * random() - 1),
        0.12 * Math.sin(2 * Math.PI * t * (52 + 100 * t) + c),
        0.08 * Math.sin(2 * Math.PI * t * (2800 - 2200 * t) + 2 * c),
        0.1 * Math.sin(2 * Math.PI * t * (210 + 310 * t) + c) * Math.sin(9 * t),
      ];
      for (const [k, name] of names.entries()) {
        const samples = reference[name][channel];
        samples[i] = probes[k] + 0.008 * (2 * random() - 1);
        mix[channel][i] += samples[i];
      }
    }
  }
  return { sampleRate: SCNET_SAMPLE_RATE, mix, reference };
}

// Signed correlation at the strongest absolute peak within +/-64 frames.
// Positive lag means late. Zero padding keeps the energy denominator fixed.
// Near-zero correlation makes the peak location uninformative. Never realign
// or rescale the output before measuring either SNR.
function compare(truth, actual) {
  const snrDb = snr(truth, actual);
  let signal = 0, output = 0;
  for (let i = 0; i < truth.length; i++) {
    signal += truth[i] ** 2;
    output += actual[i] ** 2;
  }
  let lagFrames = null, peak = 0;
  if (output > 0) {
    for (let lag = -64; lag <= 64; lag++) {
      let dot = 0;
      const end = Math.min(truth.length, truth.length - lag);
      for (let i = Math.max(0, -lag); i < end; i++) dot += truth[i] * actual[i + lag];
      if (Math.abs(dot) > Math.abs(peak)) {
        peak = dot;
        lagFrames = lag;
      }
    }
  }
  return { snrDb, lagFrames, correlation: peak ? peak / Math.sqrt(signal * output) : 0 };
}

// Keep every label and channel separate. A swapped pair or a residual stem
// constructed by subtraction can yield an excellent sum and useless solos.
export function scoreStems({ mix, reference }, stems) {
  if (!stems || Object.keys(stems).length !== names.length) throw Error("Expected four named stems");
  const sum = stereo(mix.left.length);
  const tracks = {};
  for (const name of names) {
    tracks[name] = {};
    for (const channel of channels) {
      const samples = stems[name]?.[channel];
      if (!(samples instanceof Float32Array) || samples.length !== sum[channel].length || !samples.every(Number.isFinite)) {
        throw Error(`Invalid ${name} ${channel} samples`);
      }
      tracks[name][channel] = compare(reference[name][channel], samples);
      for (let i = 0; i < samples.length; i++) sum[channel][i] += samples[i];
    }
  }
  const reconstruction = { left: compare(mix.left, sum.left), right: compare(mix.right, sum.right) };
  return { tracks, reconstruction };
}

// Single small probe only. The injected function accepts a packed input and
// returns the raw SCNet tensor. Score all four estimates before any limiting.
export async function probeScnet({ left, right }, infer) {
  const frames = left.length;
  function transform(samples) {
    const padded = new Float32Array(frames + padForEvenFrames(frames));
    padded.set(samples);
    return stftScnet(padded);
  }
  const { data, dims } = packScnetInput(transform(left), transform(right));
  const [, , bins, steps] = dims;
  const out = await infer(data, dims);
  const plane = bins * steps;
  if (out?.dims?.join(",") !== [8, bins, steps, 2].join(",") ||
      !(out.data instanceof Float32Array) || out.data.length !== 16 * plane) {
    throw Error("Unexpected SCNet output shape");
  }
  if (!out.data.every(Number.isFinite)) throw Error("Nonfinite SCNet output");
  const stems = {};
  for (const [k, name] of names.entries()) {
    stems[name] = {};
    for (const [c, channel] of channels.entries()) {
      const re = new Float32Array(plane), im = new Float32Array(plane);
      const base = (2 * k + c) * plane * 2;
      for (let i = 0; i < plane; i++) {
        re[i] = out.data[base + 2 * i];
        im[i] = out.data[base + 2 * i + 1];
      }
      stems[name][channel] = istftScnet(re, im, bins, steps, frames);
    }
  }
  return stems;
}
