// Pure-JS SCNet audio DSP core shared by the browser worker and Node CLI.
// Implements radix-2 4096 FFT/IFFT, rectangular-window STFT/ISTFT matching
// rostrumstudios/scnet, chunked overlap-add separation, stereo loudness
// matching for A/B/C preview, and stereo 16-bit PCM WAV encoding.

export const SCNET_SAMPLE_RATE = 44100;
export const SCNET_N_FFT = 4096;
export const SCNET_HOP = 1024;
export const SCNET_FREQ_BINS = (SCNET_N_FFT >> 1) + 1; // 2049
export const SCNET_NORM = 1 / Math.sqrt(SCNET_N_FFT); // 1 / 64
export const SCNET_INV_NORM = Math.sqrt(SCNET_N_FFT); // 64
export const SOFT_LIMIT_CEILING = 0.944; // -0.5 dBFS
export const SOFT_LIMIT_KNEE = 0.88; // C1-continuous tanh knee starts here (~ -1.1 dBFS)

// Smooth C1-continuous soft peak limiter. Samples within [-SOFT_LIMIT_KNEE, SOFT_LIMIT_KNEE]
// are bit-untouched; hot peaks smoothly saturate below SOFT_LIMIT_CEILING (-0.5 dBFS)
// so 16-bit PCM exports never flat-clip at 0.0 dBFS.
export function softLimitSample(x) {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= SOFT_LIMIT_KNEE) return x;
  const headroom = SOFT_LIMIT_CEILING - SOFT_LIMIT_KNEE;
  const limited = SOFT_LIMIT_KNEE + headroom * Math.tanh((ax - SOFT_LIMIT_KNEE) / headroom);
  return x < 0 ? -limited : limited;
}

function buildRadix2Tables(n) {
  const bitrev = new Uint16Array(n);
  const bits = Math.round(Math.log2(n));
  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitrev[i] = r;
  }
  // Stage twiddles packed at offset `half` for each butterfly stage len = 2 * half.
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = (-2 * Math.PI) / len;
    for (let j = 0; j < half; j++) {
      const ang = step * j;
      cos[half + j] = Math.cos(ang);
      sin[half + j] = Math.sin(ang);
    }
  }
  return { n, bitrev, cos, sin };
}

const FFT_4096 = buildRadix2Tables(SCNET_N_FFT);

function runRadix2(re, im, tables, inverse) {
  const { n, bitrev, cos, sin } = tables;
  for (let i = 0; i < n; i++) {
    const j = bitrev[i];
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  if (!inverse) {
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const a = i + j;
          const b = a + half;
          const wRe = cos[half + j];
          const wIm = sin[half + j];
          const rb = re[b];
          const ib = im[b];
          const vRe = rb * wRe - ib * wIm;
          const vIm = rb * wIm + ib * wRe;
          re[b] = re[a] - vRe;
          im[b] = im[a] - vIm;
          re[a] += vRe;
          im[a] += vIm;
        }
      }
    }
  } else {
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const a = i + j;
          const b = a + half;
          const wRe = cos[half + j];
          const wIm = -sin[half + j];
          const rb = re[b];
          const ib = im[b];
          const vRe = rb * wRe - ib * wIm;
          const vIm = rb * wIm + ib * wRe;
          re[b] = re[a] - vRe;
          im[b] = im[a] - vIm;
          re[a] += vRe;
          im[a] += vIm;
        }
      }
    }
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

export function fft4096(re, im) {
  runRadix2(re, im, FFT_4096, false);
}

export function ifft4096(re, im) {
  runRadix2(re, im, FFT_4096, true);
}

export function reflectPad(x, pad) {
  const len = x.length;
  const out = new Float64Array(len + 2 * pad);
  if (len === 0) return out;
  if (len === 1) {
    const v = Number.isFinite(x[0]) ? x[0] : 0;
    out.fill(v);
    return out;
  }
  for (let i = 0; i < pad; i++) {
    const v = x[Math.min(len - 1, i + 1)];
    out[pad - 1 - i] = Number.isFinite(v) ? v : 0;
  }
  for (let i = 0; i < len; i++) {
    const v = x[i];
    out[pad + i] = Number.isFinite(v) ? v : 0;
  }
  for (let i = 0; i < pad; i++) {
    const v = x[Math.max(0, len - 2 - i)];
    out[pad + len + i] = Number.isFinite(v) ? v : 0;
  }
  return out;
}

// Pad length so T = floor((len + pad) / 1024) + 1 is even (required by SCNet).
export function padForEvenFrames(len) {
  const hop = SCNET_HOP;
  let pad = hop - (len % hop);
  if (Math.floor((len + pad) / hop) % 2 === 0) pad += hop;
  return pad;
}

// SCNet STFT: center reflect-pad 2048, hop 1024, rectangular window (all 1s),
// normalized by 1 / 64. Output layout is [f * T + t].
export function stftScnet(signal) {
  const nFft = SCNET_N_FFT;
  const hop = SCNET_HOP;
  const pad = nFft >> 1;
  const sig = reflectPad(signal, pad);
  const T = Math.floor((sig.length - nFft) / hop) + 1;
  const F = SCNET_FREQ_BINS;
  const reOut = new Float32Array(F * T);
  const imOut = new Float32Array(F * T);
  const bufRe = new Float64Array(nFft);
  const bufIm = new Float64Array(nFft);
  const scale = SCNET_NORM;

  for (let t = 0; t < T; t++) {
    const start = t * hop;
    for (let i = 0; i < nFft; i++) {
      bufRe[i] = sig[start + i];
      bufIm[i] = 0;
    }
    fft4096(bufRe, bufIm);
    for (let f = 0; f < F; f++) {
      reOut[f * T + t] = bufRe[f] * scale;
      imOut[f * T + t] = bufIm[f] * scale;
    }
  }
  return { re: reOut, im: imOut, F, T };
}

// SCNet ISTFT: multiply by 64, Hermitian mirror, 4096 IFFT, rectangular-window
// overlap-add normalized by wSum, slice [2048 .. 2048 + outLen).
export function istftScnet(re, im, F, T, outLen) {
  const nFft = SCNET_N_FFT;
  const hop = SCNET_HOP;
  const pad = nFft >> 1;
  const totalLen = nFft + (T - 1) * hop;
  const y = new Float64Array(totalLen);
  const wSum = new Float64Array(totalLen);
  const bufRe = new Float64Array(nFft);
  const bufIm = new Float64Array(nFft);
  const scale = SCNET_INV_NORM;
  const mirrorEnd = nFft - F + 1;

  for (let t = 0; t < T; t++) {
    for (let f = 0; f < F; f++) {
      bufRe[f] = re[f * T + t] * scale;
      bufIm[f] = im[f * T + t] * scale;
    }
    for (let f = 1; f < mirrorEnd; f++) {
      bufRe[nFft - f] = bufRe[f];
      bufIm[nFft - f] = -bufIm[f];
    }
    ifft4096(bufRe, bufIm);
    const start = t * hop;
    for (let i = 0; i < nFft; i++) {
      y[start + i] += bufRe[i];
      wSum[start + i] += 1;
    }
  }

  const finalLen = outLen ?? Math.max(0, totalLen - 2 * pad);
  const res = new Float32Array(finalLen);
  for (let i = 0; i < finalLen; i++) {
    const idx = i + pad;
    res[i] = idx < totalLen && wSum[idx] > 1e-8 ? y[idx] / wSum[idx] : 0;
  }
  return res;
}

// Pack stereo STFT planes into SCNet input tensor [1, 4, 2049, T]:
// [L_re, L_im, R_re, R_im].
export function packScnetInput(sL, sR) {
  const plane = sL.F * sL.T;
  const data = new Float32Array(4 * plane);
  data.set(sL.re, 0);
  data.set(sL.im, plane);
  data.set(sR.re, 2 * plane);
  data.set(sR.im, 3 * plane);
  return { data, dims: [1, 4, sL.F, sL.T] };
}

// Unpack SCNet output [8, 2049, T, 2] vocals channels (6, 7).
export function unpackScnetVocals(outputData, F, T) {
  const plane = F * T;
  const reL = new Float32Array(plane);
  const imL = new Float32Array(plane);
  const reR = new Float32Array(plane);
  const imR = new Float32Array(plane);
  const baseL = 6 * plane * 2;
  const baseR = 7 * plane * 2;
  for (let i = 0; i < plane; i++) {
    const o = i * 2;
    reL[i] = outputData[baseL + o];
    imL[i] = outputData[baseL + o + 1];
    reR[i] = outputData[baseR + o];
    imR[i] = outputData[baseR + o + 1];
  }
  return { reL, imL, reR, imR };
}

export function finalizeSeparationMetrics({
  totalFrames,
  mixEnergy,
  voiceEnergy,
  voicePeak,
  sampleRate = SCNET_SAMPLE_RATE,
}) {
  const durationSec = totalFrames / sampleRate;
  if (totalFrames <= 0) {
    return {
      durationSec: 0,
      musicRemovedDb: 0,
      voiceRatio: 0,
      voicePeak: 0,
      voiceRms: 0,
      lowVoiceWarning: true,
    };
  }
  const mixRms = Math.sqrt(mixEnergy / (2 * totalFrames));
  const voiceRms = Math.sqrt(voiceEnergy / (2 * totalFrames));
  const voiceRatio = mixRms > 1e-9 ? Math.min(1, voiceRms / mixRms) : 0;
  const rawDb = mixEnergy > 1e-12
    ? 10 * Math.log10((mixEnergy + 1e-12) / (voiceEnergy + 1e-12))
    : 0;
  const musicRemovedDb = Number(Math.max(0, rawDb).toFixed(2));
  const lowVoiceWarning =
    voicePeak < 0.005 ||
    voiceRms < 0.001 ||
    (mixRms > 0.005 && voiceRatio < 0.08);
  return {
    durationSec: Number(durationSec.toFixed(3)),
    musicRemovedDb,
    voiceRatio: Number(voiceRatio.toFixed(4)),
    voicePeak: Number(voicePeak.toFixed(5)),
    voiceRms: Number(voiceRms.toFixed(5)),
    lowVoiceWarning,
  };
}

export function computeSeparationMetrics(mixL, mixR, voiceL, voiceR, sampleRate = SCNET_SAMPLE_RATE) {
  const n = Math.min(mixL.length, mixR.length, voiceL.length, voiceR.length);
  if (n === 0) {
    return finalizeSeparationMetrics({ totalFrames: 0, mixEnergy: 0, voiceEnergy: 0, voicePeak: 0, sampleRate });
  }
  let mixEnergy = 0;
  let voiceEnergy = 0;
  let voicePeak = 0;
  for (let i = 0; i < n; i++) {
    const ml = Number.isFinite(mixL[i]) ? mixL[i] : 0;
    const mr = Number.isFinite(mixR[i]) ? mixR[i] : 0;
    const vl = Number.isFinite(voiceL[i]) ? voiceL[i] : 0;
    const vr = Number.isFinite(voiceR[i]) ? voiceR[i] : 0;
    mixEnergy += ml * ml + mr * mr;
    voiceEnergy += vl * vl + vr * vr;
    const p = Math.max(Math.abs(vl), Math.abs(vr));
    if (p > voicePeak) voicePeak = p;
  }
  return finalizeSeparationMetrics({ totalFrames: n, mixEnergy, voiceEnergy, voicePeak, sampleRate });
}

// Run chunked SCNet separation with linear overlap-add crossfade.
// `runModelChunk(specFloat32Array, dims)` must return either a Float32Array
// or an object with `.data` containing the [8, 2049, T, 2] SCNet output.
export async function separateTracks(
  mixL,
  mixR,
  runModelChunk,
  {
    chunkSec = 6,
    overlapRatio = 0.25,
    sampleRate = SCNET_SAMPLE_RATE,
    onProgress,
    signal,
  } = {},
) {
  signal?.throwIfAborted();
  const n = Math.min(mixL.length, mixR.length);
  if (n === 0) {
    const empty = new Float32Array(0);
    onProgress?.(1);
    return {
      voiceL: empty,
      voiceR: new Float32Array(0),
      musicL: new Float32Array(0),
      musicR: new Float32Array(0),
      metrics: computeSeparationMetrics(empty, empty, empty, empty, sampleRate),
    };
  }

  const segSamples = Math.max(SCNET_N_FFT, Math.round(chunkSec * sampleRate));
  const overlap = Math.min(Math.floor(segSamples * overlapRatio), segSamples - SCNET_HOP);
  const stride = Math.max(SCNET_HOP, segSamples - overlap);

  const starts = [];
  for (let start = 0; start < n; start += stride) {
    starts.push(start);
    if (start + segSamples >= n) break;
  }
  const totalChunks = starts.length;

  const voiceL = new Float32Array(n);
  const voiceR = new Float32Array(n);
  const wAcc = new Float32Array(n);

  onProgress?.(0);
  for (let idx = 0; idx < totalChunks; idx++) {
    signal?.throwIfAborted();
    const start = starts[idx];
    const end = Math.min(n, start + segSamples);
    const actualLen = end - start;
    const pad = padForEvenFrames(actualLen);
    const padLen = actualLen + pad;

    const cL = new Float32Array(padLen);
    const cR = new Float32Array(padLen);
    cL.set(mixL.subarray(start, end), 0);
    cR.set(mixR.subarray(start, end), 0);

    const sL = stftScnet(cL);
    const sR = stftScnet(cR);
    const { data: specData, dims } = packScnetInput(sL, sR);

    const out = await runModelChunk(specData, dims);
    signal?.throwIfAborted();
    const y = out?.data ?? out;
    const { reL, imL, reR, imR } = unpackScnetVocals(y, sL.F, sL.T);

    const vL = istftScnet(reL, imL, sL.F, sL.T, padLen);
    const vR = istftScnet(reR, imR, sR.F, sR.T, padLen);

    const isFirst = idx === 0;
    const isLast = idx === totalChunks - 1;
    const fadeLen = Math.min(overlap, actualLen);

    for (let i = 0; i < actualLen; i++) {
      let w = 1;
      if (!isFirst && fadeLen > 0 && i < fadeLen) {
        w = i / fadeLen;
      }
      if (!isLast && fadeLen > 0 && i >= actualLen - fadeLen) {
        w = Math.min(w, (actualLen - 1 - i) / fadeLen);
      }
      const sl = Number.isFinite(vL[i]) ? vL[i] : 0;
      const sr = Number.isFinite(vR[i]) ? vR[i] : 0;
      voiceL[start + i] += sl * w;
      voiceR[start + i] += sr * w;
      wAcc[start + i] += w;
    }
    onProgress?.((idx + 1) / totalChunks);
  }

  const musicL = new Float32Array(n);
  const musicR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const inv = wAcc[i] > 1e-8 ? 1 / wAcc[i] : 1;
    const vl = voiceL[i] * inv;
    const vr = voiceR[i] * inv;
    voiceL[i] = vl;
    voiceR[i] = vr;
    const ml = Number.isFinite(mixL[i]) ? mixL[i] : 0;
    const mr = Number.isFinite(mixR[i]) ? mixR[i] : 0;
    musicL[i] = ml - vl;
    musicR[i] = mr - vr;
  }

  const metrics = computeSeparationMetrics(mixL, mixR, voiceL, voiceR, sampleRate);
  return { voiceL, voiceR, musicL, musicR, metrics };
}

// Match Original preview loudness to Voice-only across active voiced frames so
// A/B/C comparison does not jump louder when flipping back to Original.
// Clamped to [0.25, 2.5] with peak protection so previews never clip; exported
// WAVs stay untouched.
export function stereoCompareGain(voiceL, voiceR, origL, origR, sampleRate = SCNET_SAMPLE_RATE) {
  const n = Math.min(voiceL?.length || 0, voiceR?.length || 0, origL?.length || 0, origR?.length || 0);
  if (!n) return 1;
  const frameSize = Math.max(1, Math.round(sampleRate * 0.02));
  let origPeak = 0;
  for (let i = 0; i < n; i++) {
    const al = Math.abs(origL[i]);
    const ar = Math.abs(origR[i]);
    if (Number.isFinite(al) && al > origPeak) origPeak = al;
    if (Number.isFinite(ar) && ar > origPeak) origPeak = ar;
  }

  const measure = (rmsFloor) => {
    let voicePower = 0;
    let origPower = 0;
    let count = 0;
    for (let start = 0; start < n; start += frameSize) {
      const end = Math.min(start + frameSize, n);
      const len = end - start;
      let fv = 0;
      let fo = 0;
      for (let i = start; i < end; i++) {
        const vl = voiceL[i];
        const vr = voiceR[i];
        const ol = origL[i];
        const or = origR[i];
        if (!Number.isFinite(vl) || !Number.isFinite(vr) || !Number.isFinite(ol) || !Number.isFinite(or)) continue;
        fv += vl * vl + vr * vr;
        fo += ol * ol + or * or;
      }
      if (Math.sqrt(fv / (2 * len)) < rmsFloor) continue;
      voicePower += fv;
      origPower += fo;
      count += len;
    }
    return { voicePower, origPower, count };
  };

  let stats = measure(0.01);
  if (!stats.count) stats = measure(0.002);
  if (!stats.count || stats.origPower <= 0 || stats.voicePower <= 0) return 1;

  const ratio = Math.sqrt(stats.voicePower / stats.origPower);
  const clamped = Math.max(0.25, Math.min(2.5, ratio));
  const peakCeiling = origPeak > 0 ? (clamped > 1 || origPeak > 1 ? 0.99 / origPeak : 1) : 2.5;
  return Math.min(clamped, peakCeiling);
}

// 44-byte RIFF/WAVE header for 16-bit PCM stereo audio.
export function buildStereoWavHeader(dataBytes, sampleRate = SCNET_SAMPLE_RATE) {
  const out = new Uint8Array(44);
  const view = new DataView(out.buffer);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, (36 + dataBytes) >>> 0, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true); // byte rate
  view.setUint16(32, 4, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes >>> 0, true);
  return out;
}

// Quantize a stereo Float32 pair into interleaved 16-bit little-endian PCM bytes.
// When `softLimit` is true, applies C1-continuous soft peak limiting above
// SOFT_LIMIT_KNEE toward SOFT_LIMIT_CEILING (-0.5 dBFS) while leaving normal
// audio below the knee bit-untouched.
export function encodeStereoPcm16(left, right, { softLimit = true } = {}) {
  const n = Math.min(left.length, right.length);
  const out = new Uint8Array(n * 4);
  const view = new DataView(out.buffer);
  let off = 0;
  for (let i = 0; i < n; i++) {
    const rawL = left[i];
    const rawR = right[i];
    const l = softLimit
      ? softLimitSample(rawL)
      : (Number.isFinite(rawL) ? Math.max(-1, Math.min(1, rawL)) : 0);
    const r = softLimit
      ? softLimitSample(rawR)
      : (Number.isFinite(rawR) ? Math.max(-1, Math.min(1, rawR)) : 0);
    view.setInt16(off, Math.round(l * 32767), true);
    view.setInt16(off + 2, Math.round(r * 32767), true);
    off += 4;
  }
  return out;
}

// 16-bit PCM stereo WAV encoder returning Uint8Array (Browser & Node).
// Audio whose peak stays at or below SOFT_LIMIT_CEILING (-0.5 dBFS) is encoded
// bit-untouched; hot signals above -0.5 dBFS engage the smooth tanh soft limiter
// so peaks never flat-clip at 0.0 dBFS.
export function encodeStereoWav(left, right, sampleRate = SCNET_SAMPLE_RATE) {
  const n = Math.min(left.length, right.length);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const al = Math.abs(left[i]);
    const ar = Math.abs(right[i]);
    if (Number.isFinite(al) && al > peak) peak = al;
    if (Number.isFinite(ar) && ar > peak) peak = ar;
  }
  const useSoftLimit = peak > SOFT_LIMIT_CEILING;
  const dataBytes = n * 4;
  const out = new Uint8Array(44 + dataBytes);
  out.set(buildStereoWavHeader(dataBytes, sampleRate), 0);
  const view = new DataView(out.buffer);
  let off = 44;
  for (let i = 0; i < n; i++) {
    const rawL = left[i];
    const rawR = right[i];
    const l = useSoftLimit
      ? softLimitSample(rawL)
      : (Number.isFinite(rawL) ? Math.max(-1, Math.min(1, rawL)) : 0);
    const r = useSoftLimit
      ? softLimitSample(rawR)
      : (Number.isFinite(rawR) ? Math.max(-1, Math.min(1, rawR)) : 0);
    view.setInt16(off, Math.round(l * 32767), true);
    view.setInt16(off + 2, Math.round(r * 32767), true);
    off += 4;
  }
  return out;
}
