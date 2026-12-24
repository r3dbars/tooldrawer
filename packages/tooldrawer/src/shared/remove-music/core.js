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
// Shared chunk length across desktop browser, phone, chat panels, CLI and MCP
// so every surface places overlap seams identically while staying within phone RAM bounds.
export const SCNET_DEFAULT_CHUNK_SEC = 4;
export const SCNET_OVERLAP_RATIO = 0.25;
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

export function scnetChunkLayout(
  chunkSec = SCNET_DEFAULT_CHUNK_SEC,
  overlapRatio = SCNET_OVERLAP_RATIO,
  sampleRate = SCNET_SAMPLE_RATE,
) {
  const segSamples = Math.max(SCNET_N_FFT, Math.round(chunkSec * sampleRate));
  const clampedOverlap = Math.max(0, Math.min(0.5, overlapRatio));
  const overlap = Math.min(Math.floor(segSamples * clampedOverlap), segSamples - SCNET_HOP);
  const stride = Math.max(SCNET_HOP, segSamples - overlap);
  return { segSamples, overlap, stride };
}

// Stateful linear overlap-add crossfader shared by both in-memory separateTracks()
// and streaming Node CLI/MCP so chunk seams are bit-identical across every surface
// without allocating a full-length weight accumulator.
export function createOverlapAddState(overlap) {
  const tailL = new Float32Array(overlap);
  const tailR = new Float32Array(overlap);
  const tailW = new Float32Array(overlap);
  let hasTail = false;

  return {
    blend(vL, vR, actualLen, stride, isLast, outL, outR) {
      const emitLen = isLast ? actualLen : stride;
      const fadeLen = Math.min(overlap, actualLen);
      for (let i = 0; i < emitLen; i++) {
        const sl = Number.isFinite(vL[i]) ? vL[i] : 0;
        const sr = Number.isFinite(vR[i]) ? vR[i] : 0;
        if (hasTail && fadeLen > 0 && i < fadeLen) {
          const wIn = fadeLen > 1 ? i / fadeLen : 0.5;
          const totW = tailW[i] + wIn;
          const inv = totW > 1e-8 ? 1 / totW : 1;
          outL[i] = (tailL[i] + sl * wIn) * inv;
          outR[i] = (tailR[i] + sr * wIn) * inv;
        } else {
          outL[i] = sl;
          outR[i] = sr;
        }
      }
      if (!isLast && overlap > 0) {
        for (let j = 0; j < overlap; j++) {
          const i = stride + j;
          const wOut = overlap > 1 ? (overlap - 1 - j) / overlap : 0.5;
          const sl = Number.isFinite(vL[i]) ? vL[i] : 0;
          const sr = Number.isFinite(vR[i]) ? vR[i] : 0;
          tailL[j] = sl * wOut;
          tailR[j] = sr * wOut;
          tailW[j] = wOut;
        }
        hasTail = true;
      } else {
        hasTail = false;
      }
      return emitLen;
    },
  };
}

export const MAX_RESAMPLE_FILTER_FLOATS = 1_000_000;

function gcd(a, b) {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a || 1;
}

function sincFilterSpec(fromRate, toRate) {
  const g = gcd(fromRate, toRate);
  const up = toRate / g;
  const down = fromRate / g;
  const cutoff = 0.95 * Math.min(1, toRate / fromRate);
  const half = Math.ceil(32 / cutoff);
  const taps = 2 * half;
  const phases = Math.min(up, 1024);
  return { up, down, cutoff, half, taps, phases, floats: taps * (phases + 1) };
}

export function sincFilterFloatCount(fromRate, toRate) {
  if (!Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0) {
    return Infinity;
  }
  if (fromRate === toRate) return 0;
  return sincFilterSpec(fromRate, toRate).floats;
}

export function resampledLength(frames, fromRate, toRate) {
  if (frames <= 0) return 0;
  if (fromRate === toRate) return frames;
  const g = gcd(fromRate, toRate);
  return Math.max(1, Math.round((frames * (toRate / g)) / (fromRate / g)));
}

// Streaming Blackman-windowed-sinc resampler shared by Browser and Node so
// non-44.1 kHz WAV inputs decode to the exact same frame count and samples.
// Writes directly into preallocated Float32Arrays (no per-sample JS Array.push),
// supports sharing the filter bank across stereo channels, and enforces a
// filter-table float cap so extreme sample-rate ratios stay memory-bounded.
export function createSincResampler(
  fromRate,
  toRate,
  { maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS, filters: sharedFilters } = {},
) {
  if (fromRate === toRate) {
    return {
      taps: 0,
      filters: null,
      push(block) {
        return block || new Float32Array(0);
      },
      pushInto(block, dst, dstOffset = 0) {
        if (!block || block.length === 0) return 0;
        const take = Math.min(block.length, Math.max(0, dst.length - dstOffset));
        if (take > 0) dst.set(take === block.length ? block : block.subarray(0, take), dstOffset);
        return take;
      },
      flush() {
        return new Float32Array(0);
      },
      flushInto() {
        return 0;
      },
    };
  }
  const { up, down, cutoff, half, taps, phases, floats } = sincFilterSpec(fromRate, toRate);
  if (floats > maxFilterFloats) {
    throw Object.assign(
      new RangeError(`Sinc filter table (${floats} floats) exceeds cap (${maxFilterFloats}).`),
      { code: "too_large" },
    );
  }
  const filters = sharedFilters && sharedFilters.length === phases + 1
    ? sharedFilters
    : Array.from({ length: phases + 1 }, () => null);

  const filterFor = (phase) => {
    const filter = new Float32Array(taps);
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      const t = j - half + 1 - phase / phases;
      const x = Math.PI * cutoff * t;
      const w = (Math.PI * t) / half;
      const win = Math.abs(t) < half ? 0.42 + 0.5 * Math.cos(w) + 0.08 * Math.cos(2 * w) : 0;
      filter[j] = (x ? Math.sin(x) / x : 1) * win;
      sum += filter[j];
    }
    for (let j = 0; j < taps; j++) filter[j] /= sum;
    return filter;
  };

  let inputBuf = new Float32Array(half);
  let heldLen = half;
  let base = -half;
  let read = 0;
  let made = 0;

  const convolve = (block, last, dst, dstOffset) => {
    const padTail = last ? half + 1 : 0;
    const inputLen = heldLen + block.length + padTail;
    if (inputBuf.length < inputLen) {
      const nextBuf = new Float32Array(inputLen);
      nextBuf.set(inputBuf.subarray(0, heldLen), 0);
      inputBuf = nextBuf;
    }
    if (block.length > 0) inputBuf.set(block, heldLen);
    if (padTail > 0) inputBuf.fill(0, heldLen + block.length, inputLen);
    read += block.length;
    const total = read > 0 ? Math.max(1, Math.round((read * up) / down)) : 0;

    let endMade;
    if (last) {
      endMade = total;
    } else if (read <= half) {
      endMade = made;
    } else {
      endMade = Math.ceil(((read - half) * up) / down);
      while (endMade > made && Math.floor(((endMade - 1) * down) / up) + half >= read) endMade--;
      while (Math.floor((endMade * down) / up) + half < read) endMade++;
    }
    const count = Math.max(0, endMade - made);
    const out = dst || new Float32Array(count);
    const maxWrite = dst ? Math.min(count, Math.max(0, dst.length - dstOffset)) : count;
    const input = inputBuf;

    for (let i = 0; i < maxWrite; i++) {
      const position = made * down;
      const whole = Math.floor(position / up);
      const phase = Math.round(((position % up) * phases) / up);
      const filter = (filters[phase] ??= filterFor(phase));
      const start = whole - half + 1 - base;
      let v = 0;
      for (let j = 0; j < taps; j++) v += input[start + j] * filter[j];
      out[dstOffset + i] = v;
      made++;
    }
    if (maxWrite < count) made += count - maxWrite;

    const keep = Math.max(0, Math.floor((made * down) / up) - half + 1 - base);
    const nextHeld = Math.max(0, inputLen - keep);
    if (nextHeld > 0 && keep > 0) input.copyWithin(0, keep, inputLen);
    heldLen = nextHeld;
    base += keep;
    return dst ? maxWrite : out;
  };

  return {
    taps,
    filters,
    push(block) {
      if (!block || block.length === 0) return new Float32Array(0);
      return convolve(block, false, null, 0);
    },
    pushInto(block, dst, dstOffset = 0) {
      if (!block || block.length === 0) return 0;
      return convolve(block, false, dst, dstOffset);
    },
    flush() {
      return read > 0 ? convolve(new Float32Array(0), true, null, 0) : new Float32Array(0);
    },
    flushInto(dst, dstOffset = 0) {
      return read > 0 ? convolve(new Float32Array(0), true, dst, dstOffset) : 0;
    },
  };
}

export function resampleMonoFloat32(
  src,
  fromRate,
  toRate,
  blockFrames = 65536,
  { maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS } = {},
) {
  if (src.length === 0) return new Float32Array(0);
  if (fromRate === toRate) return new Float32Array(src);
  const outLen = resampledLength(src.length, fromRate, toRate);
  const out = new Float32Array(outLen);
  const resampler = createSincResampler(fromRate, toRate, { maxFilterFloats });
  let written = 0;
  for (let off = 0; off < src.length; off += blockFrames) {
    written += resampler.pushInto(src.subarray(off, Math.min(src.length, off + blockFrames)), out, written);
  }
  written += resampler.flushInto(out, written);
  return written === outLen ? out : out.subarray(0, written);
}

function readInt24LE(view, at) {
  const v = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);
  return v >= 0x800000 ? v - 0x1000000 : v;
}

export function wavSampleReader(isFloat, bits) {
  if (isFloat) {
    if (bits === 32) return (view, at) => view.getFloat32(at, true) || 0;
    if (bits === 64) return (view, at) => view.getFloat64(at, true) || 0;
    return null;
  }
  if (bits === 8) return (view, at) => (view.getUint8(at) - 128) / 128;
  if (bits === 16) return (view, at) => view.getInt16(at, true) / 32768;
  if (bits === 24) return (view, at) => readInt24LE(view, at) / 8388608;
  if (bits === 32) return (view, at) => view.getInt32(at, true) / 2147483648;
  return null;
}

export function readPcmWavFrames(view, reader, wav, startFrame, count, dstL, dstR, dstOffset = 0) {
  const { channels, sampleBytes, frameBytes, dataStart } = wav;
  for (let f = 0; f < count; f++) {
    const base = dataStart + (startFrame + f) * frameBytes;
    const c0 = reader(view, base);
    const l = Number.isFinite(c0) ? Math.max(-1, Math.min(1, c0)) : 0;
    dstL[dstOffset + f] = l;
    if (dstR) {
      if (channels === 1) {
        dstR[dstOffset + f] = l;
      } else {
        const c1 = reader(view, base + sampleBytes);
        dstR[dstOffset + f] = Number.isFinite(c1) ? Math.max(-1, Math.min(1, c1)) : 0;
      }
    }
  }
}

// Inspect an in-memory buffer for an uncompressed 1-2 channel PCM/IEEE-float WAV.
// Returns null for non-WAV, compressed WAV, or multichannel (>2ch) inputs so the
// browser falls back to Web Audio decoding.
export function parsePcmWavBuffer(input) {
  const view = ArrayBuffer.isView(input)
    ? new DataView(input.buffer, input.byteOffset, input.byteLength)
    : input instanceof ArrayBuffer
      ? new DataView(input)
      : null;
  if (!view || view.byteLength < 12) return null;
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return null; // RIFF / WAVE

  let fmt = null;
  let data = null;
  for (let offset = 12; offset + 8 <= view.byteLength; ) {
    const id = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const available = view.byteLength - start;
    if (id === 0x666d7420) { // "fmt "
      if (available < 16 || length < 16) return null;
      let encoding = view.getUint16(start, true);
      const channels = view.getUint16(start + 2, true);
      const sampleRate = view.getUint32(start + 4, true);
      const blockAlign = view.getUint16(start + 12, true);
      const bits = view.getUint16(start + 14, true);
      if (encoding === 0xfffe) {
        if (available < 40 || length < 40) return null;
        encoding = view.getUint16(start + 24, true);
      }
      fmt = { encoding, channels, sampleRate, blockAlign, bits };
    } else if (id === 0x64617461) { // "data"
      data = { start, bytes: Math.min(length, available), stated: length };
    }
    if (length === 0xffffffff) break;
    offset = start + length + (length & 1);
  }

  if (!fmt || !data) return null;
  if (fmt.channels < 1 || fmt.channels > 2 || fmt.sampleRate < 1 || fmt.sampleRate > 768000) return null;
  const isPcm = fmt.encoding === 1 && (fmt.bits === 8 || fmt.bits === 16 || fmt.bits === 24 || fmt.bits === 32);
  const isFloat = fmt.encoding === 3 && (fmt.bits === 32 || fmt.bits === 64);
  if (!isPcm && !isFloat) return null;

  const sampleBytes = fmt.bits / 8;
  const frameBytes = Math.max(fmt.blockAlign, sampleBytes * fmt.channels, 1);
  const knownLength = data.stated < 0xfffff000 && !(data.stated >= 0x7ffff000 && data.stated <= 0x80000000);
  if (knownLength && Math.floor(data.bytes / frameBytes) < Math.floor(data.stated / frameBytes)) {
    return { incomplete: true };
  }
  const frames = Math.floor(data.bytes / frameBytes);
  return {
    channels: fmt.channels,
    sampleRate: fmt.sampleRate,
    bits: fmt.bits,
    isFloat,
    sampleBytes,
    frameBytes,
    dataStart: data.start,
    frames,
  };
}

// Decode a parsed 1-2ch uncompressed WAV buffer directly to stereo Float32 at
// `targetRate`, using the shared streaming sinc resampler in bounded blocks.
export function decodePcmWavToStereo44k(
  input,
  wav,
  {
    targetRate = SCNET_SAMPLE_RATE,
    blockFrames = 65536,
    maxFilterFloats = MAX_RESAMPLE_FILTER_FLOATS,
  } = {},
) {
  const view = ArrayBuffer.isView(input)
    ? new DataView(input.buffer, input.byteOffset, input.byteLength)
    : new DataView(input);
  const reader = wavSampleReader(wav.isFloat, wav.bits);
  if (!reader) throw new Error(`Unsupported WAV sample format (float=${wav.isFloat}, bits=${wav.bits}).`);

  const { channels, sampleRate, frames } = wav;
  if (frames <= 0) {
    return { mixL: new Float32Array(0), mixR: new Float32Array(0), sampleRate: targetRate };
  }
  if (sampleRate === targetRate) {
    const mixL = new Float32Array(frames);
    const mixR = new Float32Array(frames);
    readPcmWavFrames(view, reader, wav, 0, frames, mixL, mixR, 0);
    return { mixL, mixR, sampleRate: targetRate };
  }

  const resL = createSincResampler(sampleRate, targetRate, { maxFilterFloats });
  const resR = channels === 1
    ? null
    : createSincResampler(sampleRate, targetRate, { maxFilterFloats, filters: resL.filters });
  const outLen = resampledLength(frames, sampleRate, targetRate);
  const mixL = new Float32Array(outLen);
  const mixR = channels === 1 ? null : new Float32Array(outLen);
  const blkL = new Float32Array(Math.min(blockFrames, frames));
  const blkR = channels === 1 ? null : new Float32Array(Math.min(blockFrames, frames));

  let writtenL = 0;
  let writtenR = 0;
  for (let done = 0; done < frames; ) {
    const count = Math.min(blockFrames, frames - done);
    readPcmWavFrames(view, reader, wav, done, count, blkL, blkR, 0);
    writtenL += resL.pushInto(count === blkL.length ? blkL : blkL.subarray(0, count), mixL, writtenL);
    if (resR && blkR && mixR) {
      writtenR += resR.pushInto(count === blkR.length ? blkR : blkR.subarray(0, count), mixR, writtenR);
    }
    done += count;
  }

  writtenL += resL.flushInto(mixL, writtenL);
  if (resR && mixR) {
    writtenR += resR.flushInto(mixR, writtenR);
  }

  const finalL = writtenL === outLen ? mixL : mixL.subarray(0, writtenL);
  const finalR = mixR
    ? (writtenR === outLen ? mixR : mixR.subarray(0, writtenR))
    : new Float32Array(finalL);
  return { mixL: finalL, mixR: finalR, sampleRate: targetRate };
}

// Run chunked SCNet separation with linear overlap-add crossfade.
// `runModelChunk(specFloat32Array, dims)` must return either a Float32Array
// or an object with `.data` containing the [8, 2049, T, 2] SCNet output.
export async function separateTracks(
  mixL,
  mixR,
  runModelChunk,
  {
    chunkSec = SCNET_DEFAULT_CHUNK_SEC,
    overlapRatio = SCNET_OVERLAP_RATIO,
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

  const { segSamples, overlap, stride } = scnetChunkLayout(chunkSec, overlapRatio, sampleRate);

  const starts = [];
  for (let start = 0; start < n; start += stride) {
    starts.push(start);
    if (start + segSamples >= n) break;
  }
  const totalChunks = starts.length;

  const voiceL = new Float32Array(n);
  const voiceR = new Float32Array(n);
  const blender = createOverlapAddState(overlap);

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

    const isLast = idx === totalChunks - 1;
    const emitLen = isLast ? actualLen : stride;
    blender.blend(
      vL,
      vR,
      actualLen,
      stride,
      isLast,
      voiceL.subarray(start, start + emitLen),
      voiceR.subarray(start, start + emitLen),
    );
    onProgress?.((idx + 1) / totalChunks);
  }

  const musicL = new Float32Array(n);
  const musicR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const ml = Number.isFinite(mixL[i]) ? mixL[i] : 0;
    const mr = Number.isFinite(mixR[i]) ? mixR[i] : 0;
    musicL[i] = ml - voiceL[i];
    musicR[i] = mr - voiceR[i];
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

function writeStereoPcm16(view, byteOffset, left, right, n, softLimit) {
  let off = byteOffset;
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
}

// Quantize a stereo Float32 pair into interleaved 16-bit little-endian PCM bytes.
// When `softLimit` is true, applies C1-continuous soft peak limiting above
// SOFT_LIMIT_KNEE toward SOFT_LIMIT_CEILING (-0.5 dBFS) while leaving normal
// audio below the knee bit-untouched.
export function encodeStereoPcm16(left, right, { softLimit = true } = {}) {
  const n = Math.min(left.length, right.length);
  const out = new Uint8Array(n * 4);
  const view = new DataView(out.buffer);
  writeStereoPcm16(view, 0, left, right, n, softLimit);
  return out;
}

// 16-bit PCM stereo WAV encoder returning Uint8Array (Browser & Node).
// Uses the exact same stateless sample-by-sample soft limiter as streaming
// encodeStereoPcm16 so browser and streaming CLI/MCP exports match identically:
// samples within [-SOFT_LIMIT_KNEE, SOFT_LIMIT_KNEE] (~ -1.1 dBFS) stay
// bit-untouched while hot peaks smoothly saturate below SOFT_LIMIT_CEILING (-0.5 dBFS).
export function encodeStereoWav(left, right, sampleRate = SCNET_SAMPLE_RATE, { softLimit = true } = {}) {
  const n = Math.min(left.length, right.length);
  const dataBytes = n * 4;
  const out = new Uint8Array(44 + dataBytes);
  out.set(buildStereoWavHeader(dataBytes, sampleRate), 0);
  const view = new DataView(out.buffer);
  writeStereoPcm16(view, 44, left, right, n, softLimit);
  return out;
}
