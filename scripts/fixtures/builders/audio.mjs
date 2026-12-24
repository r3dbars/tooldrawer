// Deterministic builders for the Audio fixture domain.
// Reuses cleared synthetic media already committed in public/examples/ — zero new
// TTS or audio-model generation, zero network downloads.
import { readFileSync } from "node:fs";
import { resolveClearedSource } from "../catalog.mjs";
import {
  computeRms,
  decodeAudioMono,
  encodeWavPcm16,
  seededSigned,
} from "../encoders.mjs";

const pcmCache = new Map();

function loadClearedPcm(sourceKey, sampleRate) {
  const cacheKey = `${sourceKey}@${sampleRate}`;
  if (pcmCache.has(cacheKey)) return pcmCache.get(cacheKey);
  const src = resolveClearedSource(sourceKey);
  const pcm = decodeAudioMono(src.absPath, sampleRate);
  pcmCache.set(cacheKey, pcm);
  return pcm;
}

function buildNoisySpeechFixture(entry, snrDb) {
  const rate = 48000;
  const speech = loadClearedPcm("af_heart-radio", rate);
  const lead = Math.round(1.0 * rate);
  const midGap = Math.round(1.6 * rate);
  const tail = Math.round(0.5 * rate);
  const splitAt = Math.round(speech.length * 0.48);
  const firstHalf = speech.subarray(0, splitAt);
  const secondHalf = speech.subarray(splitAt);

  const total = lead + firstHalf.length + midGap + secondHalf.length + tail;
  const clean = new Float32Array(total);
  clean.set(firstHalf, lead);
  clean.set(secondHalf, lead + firstHalf.length + midGap);

  // Calibrate steady broadband + 60 Hz hum noise against active speech RMS.
  const speechRms = computeRms(speech);
  const rand = seededSigned(entry.seed);
  const rawNoise = new Float32Array(total);
  let pink = 0;
  for (let i = 0; i < total; i++) {
    const white = rand();
    pink = 0.96 * pink + 0.04 * white * 4;
    const hum = 0.25 * Math.sin((2 * Math.PI * 60 * i) / rate);
    rawNoise[i] = 0.55 * white + 0.35 * pink + hum;
  }
  const noiseRms = computeRms(rawNoise) || 1;
  const targetNoiseRms = speechRms * Math.pow(10, -snrDb / 20);
  const scale = targetNoiseRms / noiseRms;

  const noisy = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    noisy[i] = Math.max(-0.98, Math.min(0.98, clean[i] + rawNoise[i] * scale));
  }
  return {
    primary: encodeWavPcm16(noisy, rate),
    companions: {
      "ground-truth-clean": encodeWavPcm16(clean, rate),
    },
  };
}

function composeTurns(specs, durationSec, rate = 16000) {
  const total = Math.round(durationSec * rate);
  const pcm = new Float32Array(total);
  const fade = Math.round(0.015 * rate);
  for (const turn of specs) {
    const src = loadClearedPcm(turn.sourceKey, rate);
    const srcStart = Math.max(0, Math.min(src.length, Math.round(turn.fromSec * rate)));
    const wantLen = Math.round((turn.endSec - turn.startSec) * rate);
    const dstStart = Math.round(turn.startSec * rate);
    const n = Math.min(wantLen, src.length - srcStart, total - dstStart);
    for (let i = 0; i < n; i++) {
      const gain = Math.min(1, i / fade, (n - 1 - i) / fade);
      pcm[dstStart + i] = Math.max(-0.98, Math.min(0.98, pcm[dstStart + i] + src[srcStart + i] * gain));
    }
  }
  return pcm;
}

function buildTwoSpeakerFixture(entry) {
  const rate = 16000;
  const specs = [
    { speaker: "speaker_a", voice: "af_heart", sourceKey: "af_heart-draft", fromSec: 2.15, startSec: 0.2, endSec: 3.7 },
    { speaker: "speaker_b", voice: "am_michael", sourceKey: "am_michael-draft", fromSec: 2.65, startSec: 4.0, endSec: 7.4 },
    { speaker: "speaker_a", voice: "af_heart", sourceKey: "af_heart-draft", fromSec: 6.35, startSec: 7.7, endSec: 9.9 },
    { speaker: "speaker_b", voice: "am_michael", sourceKey: "am_michael-draft", fromSec: 10.35, startSec: 10.2, endSec: 13.2 },
  ];
  const pcm = composeTurns(specs, 13.5, rate);
  const truth = {
    fixtureId: entry.id,
    sampleRate: rate,
    durationSec: 13.5,
    speakerCount: 2,
    turns: specs.map(({ speaker, voice, startSec, endSec }) => ({ speaker, voice, startSec, endSec })),
    overlaps: [],
  };
  return {
    primary: encodeWavPcm16(pcm, rate),
    companions: {
      "ground-truth-turns": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildFourSpeakerOverlapFixture(entry) {
  const rate = 16000;
  const specs = [
    { speaker: "speaker_a", voice: "af_heart", sourceKey: "af_heart-draft", fromSec: 0.2, startSec: 0.2, endSec: 4.0 },
    { speaker: "speaker_b", voice: "am_michael", sourceKey: "am_michael-draft", fromSec: 2.5, startSec: 3.4, endSec: 7.2 },
    { speaker: "speaker_c", voice: "bf_emma", sourceKey: "bf_emma-story", fromSec: 0.2, startSec: 7.6, endSec: 11.4 },
    { speaker: "speaker_d", voice: "bm_george", sourceKey: "bm_george-pitch", fromSec: 0.3, startSec: 10.8, endSec: 15.2 },
  ];
  const pcm = composeTurns(specs, 16.0, rate);
  const truth = {
    fixtureId: entry.id,
    sampleRate: rate,
    durationSec: 16.0,
    speakerCount: 4,
    turns: specs.map(({ speaker, voice, startSec, endSec }) => ({ speaker, voice, startSec, endSec })),
    overlaps: entry.expected.overlaps,
  };
  return {
    primary: encodeWavPcm16(pcm, rate),
    companions: {
      "ground-truth-turns": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

// Deterministic stereo musical accompaniment bed (chords + bass + beat) used strictly
// to mix with cleared speech for remove-music stem separation testing.
const CHORDS = [
  { bass: 130.81, notes: [261.63, 329.63, 392.0, 493.88] },
  { bass: 98.0, notes: [246.94, 293.66, 392.0, 440.0] },
  { bass: 110.0, notes: [261.63, 329.63, 392.0, 440.0] },
  { bass: 87.31, notes: [261.63, 329.63, 349.23, 440.0] },
];

function buildMusicBedStereo(sampleRate, durationSec, seed) {
  const n = Math.round(sampleRate * durationSec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const rand = seededSigned(seed);
  const beatSec = 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const chord = CHORDS[Math.floor(t / 2) % CHORDS.length];
    const barPos = t % 2;
    const env = Math.min(1, barPos / 0.035) * Math.exp(-barPos * 0.45);
    let pL = 0, pR = 0;
    for (let k = 0; k < chord.notes.length; k++) {
      const f = chord.notes[k];
      const w = Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t);
      const pan = k % 2 === 0 ? 0.72 : 0.28;
      pL += w * pan;
      pR += w * (1 - pan);
    }
    const halfBar = barPos % 1.0;
    const bass = Math.sin(2 * Math.PI * chord.bass * t) * Math.min(1, halfBar / 0.015) * Math.exp(-halfBar * 2.2) * 0.14;
    const beatPos = t % beatSec;
    const kick = Math.sin(2 * Math.PI * (52 + 95 * Math.exp(-beatPos * 28)) * beatPos) * Math.exp(-beatPos * 14) * 0.16;
    const hat = rand() * Math.exp(-(((t + beatSec * 0.5) % beatSec) * 55)) * 0.05;
    const edge = Math.min(1, t / 0.05, (durationSec - t) / 0.08);
    left[i] = (pL * 0.075 * env + bass + kick + hat * 0.65) * edge;
    right[i] = (pR * 0.075 * env + bass + kick + hat * 0.95) * edge;
  }
  return { left, right };
}

function buildMusicVoiceMixFixture(entry, snrDb) {
  const rate = 44100;
  const durationSec = 8.5;
  const n = Math.round(rate * durationSec);
  const speech = loadClearedPcm("af_heart-radio", rate);
  const voiceL = new Float32Array(n);
  const voiceR = new Float32Array(n);

  const offset = Math.round(0.85 * rate);
  const len = Math.min(speech.length, n - offset - Math.round(0.8 * rate));
  const fade = Math.round(0.03 * rate);
  for (let i = 0; i < len; i++) {
    const env = Math.min(1, i / fade, (len - 1 - i) / fade);
    const v = speech[i] * env;
    voiceL[offset + i] = v;
    voiceR[offset + i] = v;
  }

  const bed = buildMusicBedStereo(rate, durationSec, entry.seed);
  const voiceRms = computeRms(voiceL, offset, offset + len);
  const bedRms = computeRms(bed.left, offset, offset + len) || 1;
  const musicScale = (voiceRms * Math.pow(10, -snrDb / 20)) / bedRms;

  const musicL = new Float32Array(n);
  const musicR = new Float32Array(n);
  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    musicL[i] = Math.max(-0.95, Math.min(0.95, bed.left[i] * musicScale));
    musicR[i] = Math.max(-0.95, Math.min(0.95, bed.right[i] * musicScale));
    mixL[i] = Math.max(-0.98, Math.min(0.98, (voiceL[i] + musicL[i]) * 0.6));
    mixR[i] = Math.max(-0.98, Math.min(0.98, (voiceR[i] + musicR[i]) * 0.6));
  }

  return {
    primary: encodeWavPcm16([mixL, mixR], rate),
    companions: {
      "ground-truth-voice": encodeWavPcm16([voiceL.map((v) => v * 0.6), voiceR.map((v) => v * 0.6)], rate),
      "ground-truth-music": encodeWavPcm16([musicL.map((v) => v * 0.6), musicR.map((v) => v * 0.6)], rate),
    },
  };
}

function buildCorruptWav() {
  const buf = Buffer.alloc(64);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(160036, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(160000, 40);
  return { primary: buf, companions: {} };
}

export function buildAudioFixture(entry) {
  switch (entry.id) {
    case "aud-speech-clean-standard": {
      const pcm = loadClearedPcm("af_heart-radio", 16000);
      return { primary: encodeWavPcm16(pcm, 16000), companions: {} };
    }
    case "aud-speech-podcast-mp3-standard": {
      const src = resolveClearedSource("podcast-mp3");
      return { primary: readFileSync(src.absPath), companions: {} };
    }
    case "aud-clean-noisy-10db-standard":
      return buildNoisySpeechFixture(entry, 10);
    case "aud-clean-noisy-0db-difficult":
      return buildNoisySpeechFixture(entry, 0);
    case "aud-speakers-two-turns-standard":
      return buildTwoSpeakerFixture(entry);
    case "aud-speakers-four-overlap-difficult":
      return buildFourSpeakerOverlapFixture(entry);
    case "aud-music-voice-0db-standard":
      return buildMusicVoiceMixFixture(entry, 0);
    case "aud-music-voice-neg3db-difficult":
      return buildMusicVoiceMixFixture(entry, -3);
    case "aud-street-m4a-difficult": {
      const src = resolveClearedSource("street-m4a");
      return { primary: readFileSync(src.absPath), companions: {} };
    }
    case "aud-silence-only-failure":
      return { primary: encodeWavPcm16(new Float32Array(16000 * 3), 16000), companions: {} };
    case "aud-corrupt-header-failure":
      return buildCorruptWav();
    case "aud-empty-zero-byte-failure":
      return { primary: Buffer.alloc(0), companions: {} };
    case "aud-disguised-text-failure":
      return {
        primary: Buffer.from("Plain text disguised as an MP3 file for negative audio testing.\n", "utf8"),
        companions: {},
      };
    default:
      throw new Error(`No audio builder for ${entry.id}`);
  }
}
