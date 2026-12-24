// Builds a two-speaker alternating voice WAV sample in-browser for "Try a sample".
// Primary path composes clean alternating turns from the two neural speech voices
// already served at /examples/speech/v1/ (same source as Reframe Video's sample,
// zero extra asset weight). Falls back to a pure-JS formant-synthesized two-speaker
// WAV if the network or browser decoder is unavailable.
import { assetBase } from "../asset-base.js";
import { encodeWav } from "../encode-wav.js";
import { mixMono, resampleMono } from "../mono.js";
import { SAMPLE_RATE, resamplePcmLinear } from "./core.js";

const SPEECH_BASE = "/examples/speech/v1/";
const VOICE_FILES = {
  a: "af_heart-draft.mp3",
  b: "am_michael-draft.mp3",
};

// Alternating turn slices in seconds from af_heart-draft.mp3 (12.85s) and
// am_michael-draft.mp3 (14.97s), matching sentence boundaries in timing.json.
const CONVERSATION_TURNS = [
  { voice: "a", at: 0.2, from: 2.15, to: 5.65 },
  { voice: "b", at: 4.0, from: 2.65, to: 6.05 },
  { voice: "a", at: 7.7, from: 6.35, to: 8.55 },
  { voice: "b", at: 10.2, from: 10.35, to: 13.35 },
];
const SAMPLE_DURATION_SEC = 13.5;

function toInt16Pcm(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(s * 32767);
  }
  return out;
}

/**
 * Pure-JS fallback synthesizer: generates a 12.5-second 16 kHz WAV with two
 * contrasting formant-filtered voice profiles (low baritone vs high soprano)
 * alternating in realistic speech phrases.
 */
export function synthesizeTwoSpeakerPcm(sampleRate = SAMPLE_RATE) {
  const totalSamples = Math.round(12.5 * sampleRate);
  const pcm = new Float32Array(totalSamples);

  const speakers = {
    low: {
      f0: 112,
      formants: [
        [520, 70, 1.0],
        [1190, 95, 0.55],
        [2390, 130, 0.25],
      ],
      syllableHz: 3.6,
    },
    high: {
      f0: 238,
      formants: [
        [740, 85, 1.0],
        [1820, 115, 0.6],
        [2950, 150, 0.28],
      ],
      syllableHz: 4.4,
    },
  };

  const phrases = [
    { who: "low", start: 0.3, end: 3.1 },
    { who: "high", start: 3.6, end: 6.4 },
    { who: "low", start: 6.9, end: 9.4 },
    { who: "high", start: 9.9, end: 12.2 },
  ];

  // Deterministic pseudo-random breath noise for glottal realism.
  let seed = 0x51a7c3d1;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0xffffffff - 0.5;
  };

  for (const phrase of phrases) {
    const cfg = speakers[phrase.who];
    const startIdx = Math.floor(phrase.start * sampleRate);
    const endIdx = Math.min(totalSamples, Math.floor(phrase.end * sampleRate));
    const len = endIdx - startIdx;
    const fade = Math.round(0.04 * sampleRate);

    // Three second-order biquad resonators in parallel per speaker voice.
    const resonators = cfg.formants.map(([freq, bw, gain]) => {
      const r = Math.exp((-Math.PI * bw) / sampleRate);
      const a1 = -2 * r * Math.cos((2 * Math.PI * freq) / sampleRate);
      const a2 = r * r;
      const b0 = (1 - r) * gain;
      return { b0, a1, a2, y1: 0, y2: 0 };
    });

    let phase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const phrasePos = i / len;
      // Gentle intonation contour + vibrato.
      const f0 = cfg.f0 * (1 + 0.09 * Math.sin(2 * Math.PI * 0.7 * t) - 0.08 * phrasePos);
      phase = (phase + f0 / sampleRate) % 1;
      // Sawtooth-like glottal pulse with soft harmonics + slight aspiration.
      const glottal = (2 * phase - 1) * 0.65 + Math.sin(2 * Math.PI * phase) * 0.25 + rand() * 0.06;

      // Syllable amplitude envelope with brief consonant dips.
      const syl = Math.max(0, 0.55 + 0.45 * Math.sin(2 * Math.PI * cfg.syllableHz * t - 0.6));
      const edge = Math.min(1, i / fade, (len - i) / fade);
      const env = edge * Math.pow(syl, 0.7);

      let out = 0;
      for (const res of resonators) {
        const y = res.b0 * glottal - res.a1 * res.y1 - res.a2 * res.y2;
        res.y2 = res.y1;
        res.y1 = y;
        out += y;
      }
      pcm[startIdx + i] += Math.tanh(out * 1.4) * env * 0.42;
    }
  }
  return pcm;
}

/**
 * Stitch two 16 kHz mono voice arrays into a clean 4-turn alternating conversation.
 */
export function composeTwoSpeakerConversation(voiceA, voiceB, sampleRate = SAMPLE_RATE) {
  const voices = { a: voiceA, b: voiceB };
  const totalSamples = Math.round(SAMPLE_DURATION_SEC * sampleRate);
  const pcm = new Float32Array(totalSamples);
  const fade = Math.round(0.015 * sampleRate);

  for (const turn of CONVERSATION_TURNS) {
    const src = voices[turn.voice];
    if (!src?.length) continue;
    const srcStart = Math.max(0, Math.min(src.length, Math.round(turn.from * sampleRate)));
    const srcEnd = Math.max(srcStart, Math.min(src.length, Math.round(turn.to * sampleRate)));
    const dstStart = Math.round(turn.at * sampleRate);
    const n = Math.min(srcEnd - srcStart, totalSamples - dstStart);
    for (let i = 0; i < n; i++) {
      const gain = Math.min(1, i / fade, (n - 1 - i) / fade);
      pcm[dstStart + i] += src[srcStart + i] * gain;
    }
  }
  return pcm;
}

async function decodeTo16kMono(arrayBuffer, signal) {
  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  let audioCtx;
  if (typeof OfflineCtx === "function") {
    audioCtx = new OfflineCtx(1, 1, SAMPLE_RATE);
  } else if (typeof AudioCtx === "function") {
    try {
      audioCtx = new AudioCtx({ sampleRate: SAMPLE_RATE });
    } catch {
      audioCtx = new AudioCtx();
    }
  } else {
    throw new Error("Web Audio unavailable");
  }
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    signal?.throwIfAborted();
    const mono = mixMono(decoded);
    if (decoded.sampleRate === SAMPLE_RATE) return mono;
    if (typeof OfflineCtx === "function") {
      const rendered = await resampleMono(mono, decoded.sampleRate, SAMPLE_RATE);
      return rendered.getChannelData(0);
    }
    return resamplePcmLinear(mono, decoded.sampleRate, SAMPLE_RATE);
  } finally {
    await audioCtx.close?.().catch(() => {});
  }
}

async function buildConversationFromVoices(signal) {
  const fetchVoice = async (name) => {
    const res = await fetch(assetBase + SPEECH_BASE + name, { signal });
    if (!res.ok) throw Object.assign(new Error("Sample voice unavailable"), { status: res.status });
    return decodeTo16kMono(await res.arrayBuffer(), signal);
  };
  const [voiceA, voiceB] = await Promise.all([
    fetchVoice(VOICE_FILES.a),
    fetchVoice(VOICE_FILES.b),
  ]);
  signal?.throwIfAborted();
  return composeTwoSpeakerConversation(voiceA, voiceB, SAMPLE_RATE);
}

/**
 * Generates a 2-speaker alternating voice WAV sample File for "Try a sample".
 */
export async function identifySpeakersSample(ctx) {
  const signal = ctx?.signal;
  signal?.throwIfAborted();
  let pcm;
  try {
    pcm = await buildConversationFromVoices(signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    pcm = synthesizeTwoSpeakerPcm(SAMPLE_RATE);
  }
  signal?.throwIfAborted();
  const blob = encodeWav([toInt16Pcm(pcm)], SAMPLE_RATE, 1);
  return new File([blob], "two-speakers-sample.wav", { type: "audio/wav" });
}
