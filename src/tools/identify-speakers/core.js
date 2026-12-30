// Pure-JS core for Identify Speakers (Nemotron-3-Diarization ONNX Q4).
// Zero DOM, zero Node-only imports — shared verbatim between the browser worker
// and the Node CLI / local MCP runtime.
import {
  SPEAKER_PALETTE,
  markOverlaps,
  round3,
  summarizeSpeakers,
} from "./format.js";

export {
  CAPTION_MAX_CHARS,
  CAPTION_MAX_LINE,
  CAPTION_MAX_SEC,
  OVERLAP_MIN_SEC,
  SAMPLE_TARGET_SEC,
  SPEAKER_PALETTE,
  alignTranscript,
  applySpeakerEdits,
  attachToCorrected,
  attachTranscript,
  parseTranscript,
  splitTranscriptAtTurns,
  summarizeSpeakers,
} from "./format.js";

export {
  formatClock,
  formatClockTenths,
  formatSpeakers,
  formatSpeakersJson,
  formatSpeakersSrt,
  formatSpeakersTxt,
  formatSpeakersVtt,
  formatSrtTime,
  formatVttTime,
  wrapSubtitleLines,
} from "./export.js";

export const SAMPLE_RATE = 16000;
export const N_FFT = 512;
export const WIN_LEN = 400;
export const HOP = 160;
export const N_MELS = 128;
export const PREEMPH = 0.97;
export const SUBSAMPLE_FACTOR = 8;
export const NUM_SPEAKERS = 8;
export const HIDDEN_DIM = 512;
export const CACHE_LEN = 264;
export const HISTORY_SAMPLES = 320;
export const FRAME_HOP_SEC = HOP / SAMPLE_RATE; // 0.01s (100 Hz)
export const BACKCHANNEL_MIN_SEC = 0.08;
const REASSIGN_MIN_PROB = 0.12;

export const LONG_PROFILE = Object.freeze({
  chunk: 340,
  right: 40,
  fifo: 40,
  update: 300,
});

let melEngine = null;

function makeFFT(n) {
  const half = n >> 1;
  const cos = new Float32Array(half);
  const sin = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    const a = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  const rev = new Uint32Array(n);
  const bits = Math.log2(n) | 0;
  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = r;
  }
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const bins = half + 1;
  return function fftPower(frame, outPow) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < frame.length; i++) re[rev[i]] = frame[i];
    for (let size = 2; size <= n; size <<= 1) {
      const h = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < h; j++) {
          const k = j * step;
          const wr = cos[k];
          const wi = sin[k];
          const tr = wr * re[i + j + h] - wi * im[i + j + h];
          const ti = wr * im[i + j + h] + wi * re[i + j + h];
          re[i + j + h] = re[i + j] - tr;
          im[i + j + h] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
    for (let i = 0; i < bins; i++) outPow[i] = re[i] * re[i] + im[i] * im[i];
  };
}

function getMelEngine() {
  if (melEngine) return melEngine;
  const fftPower = makeFFT(N_FFT);
  const bins = (N_FFT >> 1) + 1;
  const padLeft = (N_FFT - WIN_LEN) >> 1; // 56
  // Symmetric Hann window (periodic=False) centered in 512 samples.
  const win = new Float32Array(N_FFT);
  for (let i = 0; i < WIN_LEN; i++) {
    win[padLeft + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN_LEN - 1));
  }
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27.0;
  const hzToMel = (f) => (f < minLogHz ? f / fSp : minLogMel + Math.log(f / minLogHz) / logStep);
  const melToHz = (m) => (m < minLogMel ? m * fSp : minLogHz * Math.exp(logStep * (m - minLogMel)));
  const melLow = hzToMel(0);
  const melHigh = hzToMel(SAMPLE_RATE / 2);
  const hzPts = new Float64Array(N_MELS + 2);
  for (let i = 0; i < N_MELS + 2; i++) {
    hzPts[i] = melToHz(melLow + ((melHigh - melLow) * i) / (N_MELS + 1));
  }

  const filters = new Array(N_MELS);
  for (let m = 0; m < N_MELS; m++) {
    const idxs = [];
    const wts = [];
    const enorm = 2.0 / (hzPts[m + 2] - hzPts[m]);
    for (let k = 0; k < bins; k++) {
      const f = (k * (SAMPLE_RATE / 2)) / (bins - 1);
      const lo = (f - hzPts[m]) / (hzPts[m + 1] - hzPts[m]);
      const hi = (hzPts[m + 2] - f) / (hzPts[m + 2] - hzPts[m + 1]);
      const w = Math.max(0, Math.min(lo, hi)) * enorm;
      if (w > 0) {
        idxs.push(k);
        wts.push(w);
      }
    }
    filters[m] = { idxs: Int32Array.from(idxs), wts: Float32Array.from(wts) };
  }
  melEngine = { fftPower, win, filters, bins, eps: Math.pow(2, -24) };
  return melEngine;
}

/**
 * Prepare a pre-emphasized PCM window for STFT framing (matches NeMo / torch.stft).
 */
export function prepareWindow(samples, firstFrame, frames) {
  const start = firstFrame * HOP - (N_FFT >> 1);
  const size = (frames - 1) * HOP + N_FFT;
  const win = new Float32Array(size);
  const end = Math.min(samples.length, start + size);
  for (let idx = Math.max(0, start); idx < end; idx++) {
    const prev = idx === 0 ? 0 : samples[idx - 1];
    win[idx - start] = Math.fround(samples[idx] - Math.fround(PREEMPH * prev));
  }
  return win;
}

/**
 * Exact Nemotron-3 128-bin Slaney Log-Mel frontend (matches torch.stft + mel_filters to ~3.7e-9).
 */
export function computeMelChunk(preemphWin, nFrames, validFrames = nFrames) {
  const { fftPower, win, filters, bins, eps } = getMelEngine();
  const out = new Float32Array(nFrames * N_MELS);
  const frame = new Float32Array(N_FFT);
  const pow = new Float32Array(bins);
  const limit = Math.min(nFrames, validFrames);
  for (let t = 0; t < limit; t++) {
    const base = t * HOP;
    for (let i = 0; i < N_FFT; i++) frame[i] = (preemphWin[base + i] ?? 0) * win[i];
    fftPower(frame, pow);
    const row = t * N_MELS;
    for (let m = 0; m < N_MELS; m++) {
      const { idxs, wts } = filters[m];
      let e = 0;
      for (let j = 0; j < idxs.length; j++) e += pow[idxs[j]] * wts[j];
      out[row + m] = Math.log(e + eps);
    }
  }
  return out;
}

// In a recording with no room sound at all the model often takes two voices for one.
// So it hears speech over a faint, fixed room tone, 44 dB below the voices.
// Only the model hears it. What is played and saved never has it.
const ROOM_TONE_POWER = 10 ** (-44 / 10);
const ROOM_TONE_LENGTH = 65521;
const LEVEL_STEP = 320; // 20 ms
let roomTone = null;

function getRoomTone() {
  if (roomTone) return roomTone;
  const tone = new Float32Array(ROOM_TONE_LENGTH);
  let seed = 12345;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const hiss = Float32Array.from(tone, () => random() + random() + random() + random() + random() + random() - 3);
  // Twice round, so the end runs into the start.
  let low = 0;
  let power = 0;
  for (let i = 0; i < 2 * ROOM_TONE_LENGTH; i++) {
    low = low * 0.9753 + hiss[i % ROOM_TONE_LENGTH];
    if (i >= ROOM_TONE_LENGTH) {
      tone[i - ROOM_TONE_LENGTH] = low;
      power += low * low;
    }
  }
  const scale = Math.sqrt(ROOM_TONE_LENGTH / power);
  for (let i = 0; i < ROOM_TONE_LENGTH; i++) tone[i] *= scale;
  return (roomTone = tone);
}

/** The samples as the model hears them. A recording with its own room sound, or no sound, comes back as it is. */
function withRoomTone(state, samples, hist) {
  const levels = [];
  for (let i = hist; i + LEVEL_STEP <= samples.length; i += LEVEL_STEP) {
    let sum = 0;
    for (let j = i; j < i + LEVEL_STEP; j++) sum += samples[j] * samples[j];
    levels.push(sum / LEVEL_STEP);
  }
  if (!levels.length) return samples;
  levels.sort((a, b) => a - b);
  state.voice = Math.max(state.voice ?? 0, levels[Math.floor(levels.length * 0.9)]);
  const missing = state.voice * ROOM_TONE_POWER - levels[Math.floor(levels.length * 0.1)];
  if (!(missing > 0)) return samples;
  const tone = getRoomTone();
  const gain = Math.sqrt(missing);
  const from = (state.heard ?? 0) - hist + ROOM_TONE_LENGTH;
  return Float32Array.from(samples, (value, i) => value + gain * tone[(from + i) % ROOM_TONE_LENGTH]);
}

/**
 * Create a fresh streaming AOSC + FIFO speaker cache state.
 */
export function createDiarizerState(profile = LONG_PROFILE) {
  return {
    context: new Float32Array(0),
    cached: 0,
    saved: [],
    heard: 0, // samples stepped through so far
    voice: 0, // loudest speech so far, as power
    profile,
  };
}

/**
 * Nemotron AOSC (Arrival-Order Speaker Cache) frame selection.
 */
export function selectCacheFrames(probs) {
  const count = probs.length;
  const stride = count + 1;
  const scores = new Float32Array(NUM_SPEAKERS * stride).fill(-Infinity);
  const boost = Math.log(2.0);
  const budget = Math.floor(CACHE_LEN / NUM_SPEAKERS) - 1;

  for (let f = 0; f < count; f++) {
    const comps = new Float32Array(NUM_SPEAKERS);
    let sum = 0;
    for (let s = 0; s < NUM_SPEAKERS; s++) {
      comps[s] = Math.log(Math.max(0.25, 1 - probs[f][s]));
      sum += comps[s];
    }
    for (let s = 0; s < NUM_SPEAKERS; s++) {
      const p = probs[f][s];
      if (p > 0.5) scores[s * stride + f] = Math.log(p) - comps[s] + sum + boost;
    }
  }

  const cmp = (a, b) => (scores[a] === scores[b] ? a - b : scores[b] - scores[a]);
  for (let s = 0; s < NUM_SPEAKERS; s++) {
    const base = s * stride;
    let pos = 0;
    for (let f = 0; f < count; f++) if (scores[base + f] > 0) pos++;
    for (let f = 0; f < count; f++) {
      const idx = base + f;
      if (pos >= Math.floor(budget / 2) && scores[idx] <= 0) scores[idx] = -Infinity;
      else if (f >= CACHE_LEN) scores[idx] += 0.05;
    }
    const order = Array.from({ length: count }, (_, i) => base + i).sort(cmp);
    const weak = Math.min(count, Math.floor((budget * 3) / 2));
    for (let rank = 0; rank < weak; rank++) {
      if (rank < Math.floor((budget * 3) / 4)) scores[order[rank]] += 2 * boost;
      scores[order[rank]] += boost;
    }
    scores[base + count] = Infinity;
  }

  const order = Array.from({ length: scores.length }, (_, i) => i).sort(cmp).slice(0, CACHE_LEN);
  while (order.length < CACHE_LEN) order.push(scores.length);
  for (let i = 0; i < order.length; i++) {
    if (order[i] < scores.length && scores[order[i]] === -Infinity) order[i] = scores.length;
  }
  order.sort((a, b) => a - b);
  return order.map((idx) => (idx === scores.length ? count : idx % stride));
}

function sigmoid(v) {
  const e = Math.exp(-Math.abs(v));
  return (v >= 0 ? 1.0 : e) / (1.0 + e);
}

/**
 * Update the AOSC + FIFO speaker cache after a chunk inference step.
 */
export function updateDiarizerCache(state, allEmbeds, logits, silence, profile = state.profile || LONG_PROFILE) {
  const curSize = state.context.length / HIDDEN_DIM;
  const end = curSize + profile.chunk;
  const fifo = end - state.cached;
  if (fifo <= profile.fifo) {
    const next = new Float32Array(end * HIDDEN_DIM);
    next.set(state.context, 0);
    next.set(allEmbeds.subarray(curSize * HIDDEN_DIM, end * HIDDEN_DIM), curSize * HIDDEN_DIM);
    state.context = next;
    return state;
  }
  const popped = Math.min(fifo, Math.max(profile.update, fifo - profile.fifo));
  const candidates = state.cached + popped;
  if (candidates <= CACHE_LEN) {
    state.context = Float32Array.from(allEmbeds.subarray(0, end * HIDDEN_DIM));
    state.cached = candidates;
    return state;
  }
  const probs = state.saved.slice();
  for (let f = probs.length; f < candidates; f++) {
    const p = new Float32Array(NUM_SPEAKERS);
    for (let sub = 0; sub < SUBSAMPLE_FACTOR; sub++) {
      const off = (f * SUBSAMPLE_FACTOR + sub) * NUM_SPEAKERS;
      for (let s = 0; s < NUM_SPEAKERS; s++) {
        p[s] += sigmoid(logits[off + s]) / SUBSAMPLE_FACTOR;
      }
    }
    probs.push(p);
  }
  const selected = selectCacheFrames(probs);
  state.saved = new Array(CACHE_LEN);
  state.cached = CACHE_LEN;
  const remaining = end - candidates;
  const next = new Float32Array((CACHE_LEN + remaining) * HIDDEN_DIM);
  for (let slot = 0; slot < CACHE_LEN; slot++) {
    const frame = selected[slot];
    const pad = frame === candidates;
    state.saved[slot] = pad ? new Float32Array(NUM_SPEAKERS) : probs[frame];
    next.set(pad ? silence : allEmbeds.subarray(frame * HIDDEN_DIM, (frame + 1) * HIDDEN_DIM), slot * HIDDEN_DIM);
  }
  next.set(allEmbeds.subarray(candidates * HIDDEN_DIM, end * HIDDEN_DIM), CACHE_LEN * HIDDEN_DIM);
  state.context = next;
  return state;
}

/**
 * Run a single chunk of Nemotron-3-Diarization against `runModel`.
 */
export async function stepChunk(state, pcm, offset, runModel) {
  const profile = state.profile || LONG_PROFILE;
  const winFrames = (profile.chunk + profile.right) * SUBSAMPLE_FACTOR;
  const commitFrames = profile.chunk * SUBSAMPLE_FACTOR;
  const wSamp = (winFrames - 1) * HOP + (WIN_LEN >> 1);

  if (offset >= pcm.length) {
    return { nextOffset: pcm.length, commit: 0, frameProbs: new Float32Array(0), done: true };
  }

  const avail = Math.min(pcm.length - offset, wSamp);
  const valid = Math.floor(avail / HOP);
  const frames = Math.min(winFrames, valid + 1);
  const commit = Math.min(commitFrames, valid);
  const keepHistory = valid > commit;

  if (commit <= 0) {
    return { nextOffset: pcm.length, commit: 0, frameProbs: new Float32Array(0), done: true };
  }

  const hist = Math.min(offset, HISTORY_SAMPLES);
  const slice = pcm.subarray(offset - hist, offset + avail);
  const win = prepareWindow(withRoomTone(state, slice, hist), Math.floor(hist / HOP), frames);
  const ctxLen = state.context.length / HIDDEN_DIM;

  const inputFeatures = computeMelChunk(win, frames, valid);
  const chunkEncLen = Math.ceil(frames / SUBSAMPLE_FACTOR);
  const validEncLen = Math.ceil(valid / SUBSAMPLE_FACTOR);
  const totalEnc = ctxLen + chunkEncLen;
  const attentionMask = new BigInt64Array(totalEnc);
  for (let i = 0; i < ctxLen + validEncLen; i++) attentionMask[i] = 1n;

  const { logits, chunkEmbeds, silenceEmbeds } = await runModel({
    inputFeatures,
    frames,
    validFrames: valid,
    cachedEmbeds: state.context,
    ctxLen,
    attentionMask,
    totalEnc,
  });

  const frameProbs = new Float32Array(commit * NUM_SPEAKERS);
  const baseFrame = ctxLen * SUBSAMPLE_FACTOR;
  for (let f = 0; f < commit; f++) {
    const srcOff = (baseFrame + f) * NUM_SPEAKERS;
    const dstOff = f * NUM_SPEAKERS;
    for (let s = 0; s < NUM_SPEAKERS; s++) {
      frameProbs[dstOff + s] = sigmoid(logits[srcOff + s]);
    }
  }

  if (keepHistory) {
    const allEmbeds = new Float32Array((ctxLen + chunkEncLen) * HIDDEN_DIM);
    allEmbeds.set(state.context, 0);
    allEmbeds.set(chunkEmbeds, ctxLen * HIDDEN_DIM);
    updateDiarizerCache(state, allEmbeds, logits, silenceEmbeds, profile);
  }

  const nextOffset = offset + commit * HOP;
  state.heard = (state.heard ?? 0) + commit * HOP;
  return {
    nextOffset,
    commit,
    frameProbs,
    done: nextOffset >= pcm.length || !keepHistory,
  };
}

/**
 * Run full chunked diarization over 16 kHz mono Float32Array PCM.
 */
export async function diarizePcm(pcm, runModel, options = {}) {
  const {
    maxSpeakers = NUM_SPEAKERS,
    minOnSec = 0.25,
    minOffSec = 0.25,
    threshold = 0.5,
    speakerNames = [],
    profile = LONG_PROFILE,
    onProgress,
    signal,
  } = options;

  const durationSec = round3(pcm.length / SAMPLE_RATE);
  if (pcm.length < HOP) {
    onProgress?.(1);
    return { durationSec, speakerCount: 0, speakers: [], turns: [], transcriptAligned: false };
  }

  const state = createDiarizerState(profile);
  const chunks = [];
  let totalFrames = 0;
  let offset = 0;

  while (offset < pcm.length) {
    signal?.throwIfAborted();
    const step = await stepChunk(state, pcm, offset, runModel);
    signal?.throwIfAborted();
    if (step.commit > 0) {
      chunks.push(step.frameProbs);
      totalFrames += step.commit;
    }
    offset = step.nextOffset;
    onProgress?.(Math.min(1, offset / pcm.length));
    if (step.done || step.commit <= 0) break;
  }

  const flatProbs = new Float32Array(totalFrames * NUM_SPEAKERS);
  let write = 0;
  for (const chunk of chunks) {
    flatProbs.set(chunk, write);
    write += chunk.length;
  }

  const extracted = extractTurns(flatProbs, {
    durationSec,
    minOnSec,
    minOffSec,
    threshold,
    maxSpeakers,
    speakerNames,
  });

  return {
    durationSec,
    speakerCount: extracted.speakers.length,
    speakers: extracted.speakers,
    turns: extracted.turns,
    transcriptAligned: false,
  };
}

function normalizeFrameProbs(frameProbs) {
  if (!frameProbs) return { flat: new Float32Array(0), numFrames: 0, numSlots: NUM_SPEAKERS };
  if (Array.isArray(frameProbs)) {
    const numFrames = frameProbs.length;
    if (!numFrames) return { flat: new Float32Array(0), numFrames: 0, numSlots: NUM_SPEAKERS };
    const numSlots = Math.min(NUM_SPEAKERS, frameProbs[0]?.length ?? NUM_SPEAKERS);
    const flat = new Float32Array(numFrames * numSlots);
    for (let t = 0; t < numFrames; t++) {
      const row = frameProbs[t];
      for (let s = 0; s < numSlots; s++) flat[t * numSlots + s] = row[s] ?? 0;
    }
    return { flat, numFrames, numSlots };
  }
  if (frameProbs instanceof Float32Array || ArrayBuffer.isView(frameProbs)) {
    const numSlots = NUM_SPEAKERS;
    const numFrames = Math.floor(frameProbs.length / numSlots);
    return { flat: frameProbs, numFrames, numSlots };
  }
  if (frameProbs.data) {
    const numSlots = frameProbs.speakers ?? NUM_SPEAKERS;
    const numFrames = frameProbs.frames ?? Math.floor(frameProbs.data.length / numSlots);
    return { flat: frameProbs.data, numFrames, numSlots };
  }
  return { flat: new Float32Array(0), numFrames: 0, numSlots: NUM_SPEAKERS };
}

function extractSlotRuns(flat, numFrames, numSlots, slot, { threshold, minOnSec, minOffSec, frameHopSec, durationSec, backchannelMinSec = 0 }) {
  const rawRuns = [];
  for (let t = 0; t < numFrames; t++) {
    if (flat[t * numSlots + slot] > threshold) {
      const last = rawRuns[rawRuns.length - 1];
      if (!last || last.end !== t) rawRuns.push({ begin: t, end: t + 1 });
      else last.end = t + 1;
    }
  }
  const kept = [];
  let totalProb = 0;
  let i = 0;
  while (i < rawRuns.length) {
    const cur = { begin: rawRuns[i].begin, end: rawRuns[i].end };
    i++;
    while (i < rawRuns.length && (rawRuns[i].begin - cur.end) * frameHopSec < minOffSec) {
      cur.end = rawRuns[i].end;
      i++;
    }
    const st = Math.max(0, cur.begin * frameHopSec);
    const en = Math.min(durationSec, cur.end * frameHopSec);
    const dur = en - st;
    let keep = dur >= minOnSec;
    if (!keep && backchannelMinSec > 0 && dur >= backchannelMinSec) {
      for (let f = cur.begin; f < cur.end && f < numFrames && !keep; f++) {
        const off = f * numSlots;
        for (let s = 0; s < numSlots; s++) {
          if (s !== slot && flat[off + s] > threshold) {
            keep = true;
            break;
          }
        }
      }
    }
    if (keep) {
      let sumP = 0;
      let cnt = 0;
      for (let f = cur.begin; f < cur.end && f < numFrames; f++) {
        sumP += flat[f * numSlots + slot];
        cnt++;
      }
      totalProb += sumP;
      kept.push({
        start: round3(st),
        end: round3(Math.max(st, en)),
        durationSec: round3(Math.max(0, en - st)),
        confidence: cnt > 0 ? round3(sumP / cnt) : 1,
      });
    }
  }
  if (!kept.length) return null;
  const totalSec = kept.reduce((acc, item) => acc + (item.end - item.start), 0);
  return {
    rawSlot: slot,
    firstStart: kept[0].start,
    totalSec,
    totalProb,
    turns: kept,
  };
}

/**
 * Extract smoothed, arrival-ordered turns and speaker stats from frame probabilities.
 */
export function extractTurns(frameProbs, options = {}) {
  const {
    minOnSec = 0.25,
    minOffSec = 0.25,
    threshold = 0.5,
    maxSpeakers = NUM_SPEAKERS,
    speakerNames = [],
    frameHopSec = FRAME_HOP_SEC,
  } = options;

  const probInfo = normalizeFrameProbs(frameProbs);
  const { flat, numFrames, numSlots } = probInfo;
  const durationSec = round3(options.durationSec ?? numFrames * frameHopSec);
  const maxSpk = Math.max(1, Math.min(numSlots, Math.floor(maxSpeakers || NUM_SPEAKERS)));
  const runCfg = {
    threshold,
    minOnSec,
    minOffSec,
    frameHopSec,
    durationSec,
    backchannelMinSec: BACKCHANNEL_MIN_SEC,
  };

  const collectSlots = (cfg) => {
    const slotData = [];
    for (let s = 0; s < numSlots; s++) {
      const info = extractSlotRuns(flat, numFrames, numSlots, s, cfg);
      if (info) slotData.push(info);
    }
    return slotData;
  };

  let slotData = collectSlots(runCfg);
  if (!slotData.length && durationSec <= Math.max(1, minOnSec * 4) && minOnSec > BACKCHANNEL_MIN_SEC) {
    slotData = collectSlots({ ...runCfg, minOnSec: BACKCHANNEL_MIN_SEC, backchannelMinSec: 0 });
  }

  // Enforce maxSpeakers by keeping the top speakers by speaking duration / active probability
  // and reassigning dropped-speaker speech frames to the best kept slot instead of deleting them into silence.
  let activeSlots = slotData;
  if (activeSlots.length > maxSpk) {
    const ranked = activeSlots
      .slice()
      .sort(
        (a, b) =>
          b.totalSec - a.totalSec ||
          b.totalProb - a.totalProb ||
          a.firstStart - b.firstStart ||
          a.rawSlot - b.rawSlot,
      );
    const keptSlotIndices = ranked.slice(0, maxSpk).map((s) => s.rawSlot);
    const droppedSlotIndices = ranked.slice(maxSpk).map((s) => s.rawSlot);

    // Precompute the best correlated kept slot for each dropped slot (used when no kept slot >= 0.12 on a frame).
    const fallbackKeptByDropped = new Map();
    for (const d of droppedSlotIndices) {
      const corrSums = new Float64Array(keptSlotIndices.length);
      for (let t = 0; t < numFrames; t++) {
        const off = t * numSlots;
        if (flat[off + d] > threshold) {
          for (let ki = 0; ki < keptSlotIndices.length; ki++) {
            corrSums[ki] += flat[off + keptSlotIndices[ki]];
          }
        }
      }
      let bestKi = 0;
      for (let ki = 1; ki < keptSlotIndices.length; ki++) {
        if (corrSums[ki] > corrSums[bestKi]) bestKi = ki;
      }
      fallbackKeptByDropped.set(d, keptSlotIndices[bestKi]);
    }

    const reassignedFlat = new Float32Array(flat);
    for (let t = 0; t < numFrames; t++) {
      const off = t * numSlots;
      let keptActive = false;
      let bestKeptSlot = keptSlotIndices[0];
      let bestKeptProb = -1;
      for (let ki = 0; ki < keptSlotIndices.length; ki++) {
        const k = keptSlotIndices[ki];
        const p = flat[off + k];
        if (p > threshold) keptActive = true;
        if (p > bestKeptProb) {
          bestKeptProb = p;
          bestKeptSlot = k;
        }
      }
      if (keptActive) continue;

      let bestDroppedSlot = -1;
      let bestDroppedProb = 0;
      for (let di = 0; di < droppedSlotIndices.length; di++) {
        const d = droppedSlotIndices[di];
        const p = flat[off + d];
        if (p > threshold && p > bestDroppedProb) {
          bestDroppedProb = p;
          bestDroppedSlot = d;
        }
      }
      if (bestDroppedSlot < 0) continue;

      const targetSlot =
        bestKeptProb >= REASSIGN_MIN_PROB
          ? bestKeptSlot
          : fallbackKeptByDropped.get(bestDroppedSlot);
      if (targetSlot != null) {
        reassignedFlat[off + targetSlot] = Math.max(reassignedFlat[off + targetSlot], bestDroppedProb);
      }
    }

    activeSlots = [];
    for (const k of keptSlotIndices) {
      const info = extractSlotRuns(reassignedFlat, numFrames, numSlots, k, runCfg);
      if (info) activeSlots.push(info);
    }
  }

  // Renumber in arrival order (earliest first turn).
  activeSlots.sort((a, b) => a.firstStart - b.firstStart || b.totalSec - a.totalSec || a.rawSlot - b.rawSlot);

  const customNames = Array.isArray(speakerNames) ? speakerNames : [];
  const rawSlotById = new Map();
  const speakerMeta = activeSlots.map((slot, idx) => {
    const id = `speaker_${idx + 1}`;
    const custom = typeof customNames[idx] === "string" ? customNames[idx].replace(/\s+/g, " ").trim() : "";
    const label = custom || `Speaker ${idx + 1}`;
    rawSlotById.set(id, slot.rawSlot);
    return {
      id,
      label,
      color: SPEAKER_PALETTE[idx % SPEAKER_PALETTE.length],
      rawSlot: slot.rawSlot,
      turns: slot.turns,
    };
  });

  const turns = [];
  for (const spk of speakerMeta) {
    for (const t of spk.turns) {
      turns.push({
        id: "",
        speakerId: spk.id,
        speaker: spk.label,
        start: t.start,
        end: t.end,
        durationSec: t.durationSec,
        overlap: false,
        confidence: t.confidence,
      });
    }
  }

  turns.sort((a, b) => a.start - b.start || a.end - b.end || a.speakerId.localeCompare(b.speakerId));
  for (let i = 0; i < turns.length; i++) turns[i].id = `turn_${i + 1}`;
  markOverlaps(turns);

  const speakers = summarizeSpeakers(turns, speakerMeta, { probInfo, rawSlotById, frameHopSec });
  return { durationSec, speakerCount: speakers.length, speakers, turns };
}

/**
 * Pure-JS linear resampler to 16 kHz mono (fallback when OfflineAudioContext is unavailable).
 */
export function resamplePcmLinear(pcm, fromRate, toRate = SAMPLE_RATE) {
  if (!pcm?.length || fromRate === toRate) return pcm instanceof Float32Array ? pcm : Float32Array.from(pcm || []);
  const outLen = Math.max(1, Math.round((pcm.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(pcm.length - 1, lo + 1);
    const frac = pos - lo;
    out[i] = pcm[lo] + (pcm[hi] - pcm[lo]) * frac;
  }
  return out;
}
