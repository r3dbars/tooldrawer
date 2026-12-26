// Builds an ~8 s stereo 44.1 kHz WAV sample for "Try a sample": mixes real
// speech from /examples/speech/v1/af_heart-draft.mp3 over a stereo musical bed
// in the browser, falling back cleanly to procedural formant speech when
// offline or in unit tests without fetch/OfflineAudioContext.
import { assetBase } from "../asset-base.js";
import { encodeStereoWav, SCNET_SAMPLE_RATE } from "./core.js";

const SAMPLE_DURATION_SEC = 8;
const SPEECH_SAMPLE_PATH = "/examples/speech/v1/af_heart-draft.mp3";
// Stop after "two more days for testing", before the next question.
const SPEECH_END_SEC = (50400 + 100800) / 24000; // First two sentences in v1/timing.json.
const SPEECH_OFFSET_SEC = 0.6;
const SPEECH_FADE_SEC = 0.05;

// Simple 2-pole resonant bandpass filter (formant) step.
function makeResonator(freq, bandwidth, sr) {
  const r = Math.exp((-Math.PI * bandwidth) / sr);
  const a1 = -2 * r * Math.cos((2 * Math.PI * freq) / sr);
  const a2 = r * r;
  const gain = (1 - r) * Math.sqrt(1 - 2 * r * Math.cos((4 * Math.PI * freq) / sr) + r * r);
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = gain * x - a1 * y1 - a2 * y2;
    y2 = y1;
    y1 = y;
    return y;
  };
}

// Deterministic PRNG for hi-hat/consonant air noise so the sample is identical on every run.
function makeRng(seed = 0x517cc1b7) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

// Speech-like phrases with natural pauses so the background music is unmistakable
// between phrases and drops away cleanly in Voice only.
const SYLLABLES = [
  // Phrase 1 (0.75s - 2.65s)
  { t: 0.75, d: 0.24, f0: 148, f1: 700, f2: 1220, f3: 2600 },
  { t: 1.04, d: 0.20, f0: 162, f1: 420, f2: 2050, f3: 2800 },
  { t: 1.30, d: 0.26, f0: 155, f1: 560, f2: 1480, f3: 2520 },
  { t: 1.62, d: 0.22, f0: 140, f1: 740, f2: 1180, f3: 2640 },
  { t: 1.92, d: 0.28, f0: 168, f1: 480, f2: 1860, f3: 2740 },
  { t: 2.28, d: 0.34, f0: 132, f1: 620, f2: 1300, f3: 2500 },
  // Pause (2.65s - 3.60s: music only)
  // Phrase 2 (3.60s - 5.45s)
  { t: 3.60, d: 0.22, f0: 152, f1: 520, f2: 1750, f3: 2680 },
  { t: 3.88, d: 0.26, f0: 172, f1: 690, f2: 1260, f3: 2580 },
  { t: 4.20, d: 0.20, f0: 160, f1: 380, f2: 2150, f3: 2860 },
  { t: 4.46, d: 0.28, f0: 146, f1: 640, f2: 1350, f3: 2540 },
  { t: 4.80, d: 0.24, f0: 158, f1: 500, f2: 1650, f3: 2700 },
  { t: 5.10, d: 0.32, f0: 128, f1: 720, f2: 1160, f3: 2520 },
  // Pause (5.45s - 6.30s: music only)
  // Phrase 3 (6.30s - 7.55s)
  { t: 6.30, d: 0.24, f0: 154, f1: 660, f2: 1320, f3: 2600 },
  { t: 6.60, d: 0.22, f0: 166, f1: 450, f2: 1960, f3: 2780 },
  { t: 6.88, d: 0.26, f0: 150, f1: 590, f2: 1460, f3: 2560 },
  { t: 7.20, d: 0.34, f0: 126, f1: 680, f2: 1200, f3: 2480 },
];

// Four 2-second bars: Cmaj7 -> G6 -> Am7 -> Fmaj7 (wide stereo accompaniment).
const CHORDS = [
  { bass: 130.81, notes: [261.63, 329.63, 392.0, 493.88] },
  { bass: 98.0, notes: [246.94, 293.66, 392.0, 440.0] },
  { bass: 110.0, notes: [261.63, 329.63, 392.0, 440.0] },
  { bass: 87.31, notes: [261.63, 329.63, 349.23, 440.0] },
];

export function synthesizeMusicBedStereo(sampleRate = SCNET_SAMPLE_RATE, durationSec = SAMPLE_DURATION_SEC) {
  const n = Math.round(sampleRate * durationSec);
  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  const rng = makeRng();

  // Stereo musical bed: electric-piano chords + bass + kick/hi-hat beat at 120 BPM.
  const beatSec = 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const barIdx = Math.floor(t / 2) % CHORDS.length;
    const barPos = t % 2;
    const chord = CHORDS[barIdx];

    // Smooth chord envelope with gentle attack and sustain decay.
    const chordEnv = Math.min(1, barPos / 0.035) * Math.exp(-barPos * 0.45);
    let padL = 0;
    let padR = 0;
    for (let k = 0; k < chord.notes.length; k++) {
      const f = chord.notes[k];
      const wave = Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t) + 0.08 * Math.sin(6 * Math.PI * f * t);
      const pan = k % 2 === 0 ? 0.72 : 0.28;
      padL += wave * pan;
      padR += wave * (1 - pan);
    }
    padL *= 0.075 * chordEnv;
    padR *= 0.075 * chordEnv;

    // Rhythmic bass note on beats 1 and 3 of each bar.
    const halfBarPos = barPos % 1.0;
    const bassEnv = Math.min(1, halfBarPos / 0.015) * Math.exp(-halfBarPos * 2.2);
    const bass = (Math.sin(2 * Math.PI * chord.bass * t) + 0.35 * Math.sin(4 * Math.PI * chord.bass * t)) * 0.14 * bassEnv;

    // Soft kick on every beat (0.5 s) and crisp hi-hat on off-beats.
    const beatPos = t % beatSec;
    const kickFreq = 52 + 95 * Math.exp(-beatPos * 28);
    const kick = Math.sin(2 * Math.PI * kickFreq * beatPos) * Math.exp(-beatPos * 14) * 0.16;

    const hatPos = (t + beatSec * 0.5) % beatSec;
    const hatEnv = Math.exp(-hatPos * 55);
    const hat = rng() * hatEnv * 0.055;

    // Gentle fade in/out at edges.
    const edge = Math.min(1, t / 0.05, (durationSec - t) / 0.08);
    mixL[i] = (padL + bass + kick + hat * 0.65) * edge;
    mixR[i] = (padR + bass + kick + hat * 0.95) * edge;
  }

  return { mixL, mixR, sampleRate };
}

export function synthesizeSampleStereo(sampleRate = SCNET_SAMPLE_RATE, durationSec = SAMPLE_DURATION_SEC, musicBed = synthesizeMusicBedStereo) {
  const { mixL, mixR } = musicBed(sampleRate, durationSec);
  const n = mixL.length;
  const rng = makeRng(0x27d4eb2d);

  // Centered speech-like formant syllables layered over the music.
  for (const syl of SYLLABLES) {
    const start = Math.floor(syl.t * sampleRate);
    const len = Math.min(n - start, Math.floor(syl.d * sampleRate));
    if (len <= 0) continue;
    const r1 = makeResonator(syl.f1, 75, sampleRate);
    const r2 = makeResonator(syl.f2, 110, sampleRate);
    const r3 = makeResonator(syl.f3, 150, sampleRate);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const u = i / len;
      // Natural pitch fall + slight vibrato.
      const f0 = syl.f0 * (1 + 0.05 * Math.sin(Math.PI * u) - 0.07 * u);
      phase = (phase + f0 / sampleRate) % 1;
      // Rich glottal-like sawtooth/pulse excitation + light breathiness.
      const glottal = (2 * phase - 1) - 0.5 * Math.sin(2 * Math.PI * phase) + 0.08 * rng();
      const env = Math.sin(Math.PI * 0.5 * Math.min(1, u / 0.14, (1 - u) / 0.2));
      const shaped = (0.55 * r1(glottal) + 0.35 * r2(glottal) + 0.18 * r3(glottal)) * env * 0.65;
      const idx = start + i;
      mixL[idx] = Math.max(-0.98, Math.min(0.98, mixL[idx] + shaped));
      mixR[idx] = Math.max(-0.98, Math.min(0.98, mixR[idx] + shaped));
    }
  }

  return { mixL, mixR, sampleRate };
}

async function tryLoadSpeechMono(sampleRate, maxSec, signal) {
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (typeof fetch !== "function" || typeof Offline !== "function") return null;
  try {
    const res = await fetch(assetBase + SPEECH_SAMPLE_PATH, { signal });
    if (!res?.ok) return null;
    const bytes = await res.arrayBuffer();
    signal?.throwIfAborted();
    const decoded = await new Offline(1, 1, sampleRate).decodeAudioData(bytes);
    signal?.throwIfAborted();
    const speechSec = Math.min(decoded.duration, maxSec);
    const targetLen = Math.max(1, Math.round(speechSec * sampleRate));
    if (decoded.sampleRate === sampleRate && decoded.numberOfChannels === 1) {
      return decoded.getChannelData(0).subarray(0, targetLen);
    }
    const offline = new Offline(1, targetLen, sampleRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    signal?.throwIfAborted();
    return rendered.getChannelData(0).subarray(0, targetLen);
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

export async function removeMusicSample(ctx, {
  musicBed = synthesizeMusicBedStereo,
  fallback = synthesizeSampleStereo,
} = {}) {
  ctx?.signal?.throwIfAborted();
  const speech = await tryLoadSpeechMono(SCNET_SAMPLE_RATE, SPEECH_END_SEC, ctx?.signal);
  ctx?.signal?.throwIfAborted();

  let mixL;
  let mixR;
  if (speech && speech.length > 0) {
    const bed = musicBed(SCNET_SAMPLE_RATE, SAMPLE_DURATION_SEC);
    mixL = bed.mixL;
    mixR = bed.mixR;
    // Normalize real speech peak to ~0.62 so voice and stereo music sit naturally together.
    let speechPeak = 0;
    for (let i = 0; i < speech.length; i++) {
      const a = Math.abs(speech[i]);
      if (Number.isFinite(a) && a > speechPeak) speechPeak = a;
    }
    const voiceGain = speechPeak > 1e-4 ? 0.62 / speechPeak : 0;
    const start = Math.round(SPEECH_OFFSET_SEC * SCNET_SAMPLE_RATE);
    const len = Math.min(speech.length, mixL.length - start);
    const fade = Math.min(Math.round(SPEECH_FADE_SEC * SCNET_SAMPLE_RATE), Math.floor(len / 4));
    for (let i = 0; i < len; i++) {
      let env = 1;
      if (fade > 0 && i < fade) env = i / fade;
      else if (fade > 0 && i >= len - fade) env = (len - 1 - i) / fade;
      const v = (Number.isFinite(speech[i]) ? speech[i] : 0) * voiceGain * env;
      const idx = start + i;
      // Ease the background level down and back up with the voice.
      const bedGain = 1 - 0.15 * env;
      mixL[idx] = Math.max(-0.94, Math.min(0.94, mixL[idx] * bedGain + v));
      mixR[idx] = Math.max(-0.94, Math.min(0.94, mixR[idx] * bedGain + v));
    }
  } else {
    ({ mixL, mixR } = fallback(SCNET_SAMPLE_RATE, SAMPLE_DURATION_SEC));
  }

  ctx?.signal?.throwIfAborted();
  const wav = encodeStereoWav(mixL, mixR, SCNET_SAMPLE_RATE);
  return new File([wav], "voice-with-music.wav", { type: "audio/wav" });
}
