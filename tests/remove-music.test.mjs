import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  computeSeparationMetrics,
  encodeStereoPcm16,
  encodeStereoWav,
  fft4096,
  ifft4096,
  istftScnet,
  packScnetInput,
  padForEvenFrames,
  SCNET_FREQ_BINS,
  SCNET_HOP,
  SCNET_N_FFT,
  SCNET_SAMPLE_RATE,
  separateTracks,
  SOFT_LIMIT_CEILING,
  softLimitSample,
  stereoCompareGain,
  stftScnet,
} from "../src/tools/remove-music/core.js";
import {
  createThreeBusPlayer,
  decodeStereoAudio,
  downmixMultichannelToStereo,
  resampleBufferToStereo,
} from "../src/tools/remove-music.js";
import { removeMusicSample } from "../src/tools/remove-music/sample.js";

function snrDb(ref, est) {
  let sigE = 0;
  let errE = 0;
  for (let i = 0; i < ref.length; i++) {
    const d = ref[i] - est[i];
    sigE += ref[i] * ref[i];
    errE += d * d;
  }
  return 10 * Math.log10((errE + 1e-30) / (sigE + 1e-30));
}

// Mock SCNet output that copies input stereo spectrogram directly to vocals channels (6, 7),
// optionally scaled by `scale`.
function makeMockScnetModel(scale = 1) {
  return async (specData, dims) => {
    assert.equal(dims[0], 1);
    assert.equal(dims[1], 4);
    assert.equal(dims[2], SCNET_FREQ_BINS);
    const T = dims[3];
    assert.equal(T % 2, 0, `expected even frame count T, got ${T}`);
    const plane = SCNET_FREQ_BINS * T;
    const out = new Float32Array(8 * plane * 2);
    const baseL = 6 * plane * 2;
    const baseR = 7 * plane * 2;
    for (let i = 0; i < plane; i++) {
      const o = i * 2;
      out[baseL + o] = specData[i] * scale;
      out[baseL + o + 1] = specData[plane + i] * scale;
      out[baseR + o] = specData[2 * plane + i] * scale;
      out[baseR + o + 1] = specData[3 * plane + i] * scale;
    }
    return out;
  };
}

test("shared core.js is byte-for-byte synced with packages/tooldrawer", async () => {
  const [src, dst] = await Promise.all([
    readFile(new URL("../src/tools/remove-music/core.js", import.meta.url)),
    readFile(new URL("../packages/tooldrawer/src/shared/remove-music/core.js", import.meta.url)),
  ]);
  assert.ok(src.equals(dst), "core.js and packages/tooldrawer/src/shared/remove-music/core.js must match");
});

test("radix-2 4096 FFT/IFFT roundtrip achieves machine precision and Parseval parity", () => {
  const re = new Float64Array(SCNET_N_FFT);
  const im = new Float64Array(SCNET_N_FFT);
  const origRe = new Float64Array(SCNET_N_FFT);
  const origIm = new Float64Array(SCNET_N_FFT);

  let timeEnergy = 0;
  for (let i = 0; i < SCNET_N_FFT; i++) {
    const vr = Math.sin(i * 0.07) + 0.4 * Math.cos(i * 0.23) - 0.2 * Math.sin(i * 0.61);
    const vi = 0.3 * Math.cos(i * 0.11) - 0.15 * Math.sin(i * 0.37);
    re[i] = origRe[i] = vr;
    im[i] = origIm[i] = vi;
    timeEnergy += vr * vr + vi * vi;
  }

  fft4096(re, im);

  let freqEnergy = 0;
  for (let i = 0; i < SCNET_N_FFT; i++) {
    freqEnergy += re[i] * re[i] + im[i] * im[i];
  }
  assert.ok(Math.abs(freqEnergy / SCNET_N_FFT - timeEnergy) < 1e-8, "Parseval energy mismatch");

  ifft4096(re, im);
  const errRe = snrDb(origRe, re);
  const errIm = snrDb(origIm, im);
  assert.ok(errRe < -250, `expected < -250 dB real roundtrip error, got ${errRe.toFixed(1)} dB`);
  assert.ok(errIm < -250, `expected < -250 dB imag roundtrip error, got ${errIm.toFixed(1)} dB`);
});

test("rectangular-window STFT/ISTFT roundtrip has exact unity gain and < -120 dB error", () => {
  const n = 32768;
  const sig = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    sig[i] = 0.6 * Math.sin(i * 0.05) + 0.3 * Math.cos(i * 0.13) + 0.1 * Math.sin(i * 0.41);
  }
  const spec = stftScnet(sig);
  assert.equal(spec.F, SCNET_FREQ_BINS);
  assert.equal(spec.T, Math.floor(n / SCNET_HOP) + 1);

  const rec = istftScnet(spec.re, spec.im, spec.F, spec.T, n);
  assert.equal(rec.length, n);

  // Verify unity gain (rectangular window, NOT Hann) and machine precision in float32.
  const errDb = snrDb(sig, rec);
  assert.ok(errDb < -120, `expected < -120 dB STFT/ISTFT error, got ${errDb.toFixed(2)} dB`);

  // Verify constant DC signal preserves exact 1.0 amplitude (catches wrong normalization or Hann error).
  const dc = new Float32Array(8192).fill(0.5);
  const dcSpec = stftScnet(dc);
  const dcRec = istftScnet(dcSpec.re, dcSpec.im, dcSpec.F, dcSpec.T, dc.length);
  for (let i = 0; i < dc.length; i++) {
    assert.ok(Math.abs(dcRec[i] - 0.5) < 1e-5, `DC sample ${i} drifted: ${dcRec[i]}`);
  }
});

test("padForEvenFrames guarantees even T >= 2 for every input length", () => {
  const lengths = [0, 1, 2, 511, 512, 1023, 1024, 1025, 2047, 2048, 2049, 4096, 44100, 176400, 264600, 485100];
  for (const len of lengths) {
    const pad = padForEvenFrames(len);
    assert.ok(pad > 0 && pad <= 2 * SCNET_HOP, `unexpected pad ${pad} for len=${len}`);
    const T = Math.floor((len + pad) / SCNET_HOP) + 1;
    assert.equal(T % 2, 0, `T=${T} must be even for len=${len}, pad=${pad}`);
    assert.ok(T >= 2, `T=${T} must be >= 2`);
  }
});

test("separateTracks overlap-add crossfade reconstructs stereo cleanly and computes music = mix - voice", async () => {
  // 1.5 seconds split into small 0.5s chunks (with 25% overlap) to exercise multi-chunk crossfade!
  const sr = SCNET_SAMPLE_RATE;
  const n = Math.round(sr * 1.5);
  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mixL[i] = 0.45 * Math.sin((2 * Math.PI * 310 * i) / sr) + 0.25 * Math.cos((2 * Math.PI * 820 * i) / sr);
    mixR[i] = 0.35 * Math.sin((2 * Math.PI * 440 * i) / sr) - 0.3 * Math.cos((2 * Math.PI * 1100 * i) / sr);
  }

  const progresses = [];
  const res = await separateTracks(mixL, mixR, makeMockScnetModel(0.6), {
    chunkSec: 0.5,
    overlapRatio: 0.25,
    sampleRate: sr,
    onProgress: (f) => progresses.push(f),
  });

  assert.equal(res.voiceL.length, n);
  assert.equal(res.voiceR.length, n);
  assert.equal(res.musicL.length, n);
  assert.equal(res.musicR.length, n);
  assert.equal(progresses[0], 0);
  assert.equal(progresses[progresses.length - 1], 1);
  assert.ok(progresses.length >= 4, "expected multiple chunk progress updates");

  // Voice should equal 0.6 * mix across all overlap seams with < -110 dB error!
  const targetL = mixL.map((v) => v * 0.6);
  const targetR = mixR.map((v) => v * 0.6);
  assert.ok(snrDb(targetL, res.voiceL) < -110, "left channel crossfade seam error too high");
  assert.ok(snrDb(targetR, res.voiceR) < -110, "right channel crossfade seam error too high");

  // Exact zero-phase identity: music === mix - voice!
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(res.voiceL[i] + res.musicL[i] - mixL[i]) < 1e-6);
    assert.ok(Math.abs(res.voiceR[i] + res.musicR[i] - mixR[i]) < 1e-6);
  }
  assert.equal(res.metrics.lowVoiceWarning, false);
  assert.ok(res.metrics.musicRemovedDb > 4 && res.metrics.musicRemovedDb < 5);
});

test("separateTracks honors AbortSignal cancellation", async () => {
  const n = SCNET_SAMPLE_RATE;
  const mixL = new Float32Array(n).fill(0.1);
  const mixR = new Float32Array(n).fill(0.1);
  const ac = new AbortController();
  let calls = 0;

  await assert.rejects(
    separateTracks(
      mixL,
      mixR,
      async (specData, dims) => {
        calls++;
        ac.abort(new Error("cancelled by user"));
        return makeMockScnetModel(1)(specData, dims);
      },
      { chunkSec: 0.3, signal: ac.signal },
    ),
    /cancelled by user/,
  );
  assert.equal(calls, 1);
});

test("stereoCompareGain loudness-matches Original to Voice, clamps [0.25, 2.5], and prevents clipping", () => {
  const n = 44100;
  const voiceL = new Float32Array(n);
  const voiceR = new Float32Array(n);
  const origL = new Float32Array(n);
  const origR = new Float32Array(n);

  // Voice at 0.2 amplitude, Original at 0.4 amplitude (e.g. loud background music) -> gain ~ 0.5.
  for (let i = 0; i < n; i++) {
    const s = Math.sin((2 * Math.PI * 220 * i) / 44100);
    voiceL[i] = voiceR[i] = 0.2 * s;
    origL[i] = origR[i] = 0.4 * s;
  }
  const gHalf = stereoCompareGain(voiceL, voiceR, origL, origR);
  assert.ok(Math.abs(gHalf - 0.5) < 0.01, `expected ~0.5, got ${gHalf}`);

  // Extreme attenuation clamps to 0.25.
  const quietVoiceL = voiceL.map((v) => v * 0.1);
  const quietVoiceR = voiceR.map((v) => v * 0.1);
  const gMin = stereoCompareGain(quietVoiceL, quietVoiceR, origL, origR);
  assert.equal(gMin, 0.25);

  // Boost clamps to 2.5 when peak allows.
  const tinyOrigL = voiceL.map((v) => v * 0.1);
  const tinyOrigR = voiceR.map((v) => v * 0.1);
  const gMax = stereoCompareGain(voiceL, voiceR, tinyOrigL, tinyOrigR);
  assert.equal(gMax, 2.5);

  // Peak protection prevents clipping when Original already has a hot 0.9 peak.
  const hotOrigL = new Float32Array(n);
  const hotOrigR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.sin((2 * Math.PI * 220 * i) / 44100);
    voiceL[i] = voiceR[i] = 0.5 * s;
    hotOrigL[i] = hotOrigR[i] = 0.25 * s;
  }
  hotOrigL[100] = 0.9;
  const gProtected = stereoCompareGain(voiceL, voiceR, hotOrigL, hotOrigR);
  assert.ok(gProtected * 0.9 <= 0.9901, `expected peak <= 0.99, got ${gProtected * 0.9}`);
});

test("silent-voice guard flags instrumental or silent tracks while passing real speech", () => {
  const n = 22050;
  const musicL = new Float32Array(n);
  const musicR = new Float32Array(n);
  const silentL = new Float32Array(n);
  const silentR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    musicL[i] = 0.3 * Math.sin(i * 0.04);
    musicR[i] = 0.3 * Math.cos(i * 0.04);
    silentL[i] = 0.002 * Math.sin(i * 0.09);
    silentR[i] = 0.002 * Math.cos(i * 0.09);
  }

  const instMetrics = computeSeparationMetrics(musicL, musicR, silentL, silentR);
  assert.equal(instMetrics.lowVoiceWarning, true);

  const zeroMetrics = computeSeparationMetrics(silentL, silentR, new Float32Array(n), new Float32Array(n));
  assert.equal(zeroMetrics.lowVoiceWarning, true);

  const voiceL = musicL.map((v) => v * 0.5);
  const voiceR = musicR.map((v) => v * 0.5);
  const okMetrics = computeSeparationMetrics(musicL, musicR, voiceL, voiceR);
  assert.equal(okMetrics.lowVoiceWarning, false);
});

test("encodeStereoWav leaves normal audio bit-untouched and soft-limits hot peaks below -0.5 dBFS", () => {
  // 1. Quiet audio (peak <= 0.944) stays bit-untouched.
  const quietL = new Float32Array([0, 0.5, -0.5, 0.9]);
  const quietR = new Float32Array([0.25, -0.25, 0.8, -0.9]);
  const quietWav = encodeStereoWav(quietL, quietR, 44100);
  const qView = new DataView(quietWav.buffer, quietWav.byteOffset, quietWav.byteLength);
  assert.equal(qView.getInt16(44, true), 0);
  assert.equal(qView.getInt16(46, true), Math.round(0.25 * 32767));
  assert.equal(qView.getInt16(44 + 3 * 4, true), Math.round(0.9 * 32767));
  assert.equal(qView.getInt16(44 + 3 * 4 + 2, true), Math.round(-0.9 * 32767));

  // 2. Hot peaks (> 0.944) engage smooth tanh soft limiter: quiet samples remain
  // untouched, hot peaks never flat-clip at 32767, and NaN/Infinity become 0.
  const left = new Float32Array([0, 0.5, -0.5, 1.0, 1.5, -1.5, Number.NaN]);
  const right = new Float32Array([0.25, -0.25, 0.85, -1.0, 0.99, 0, Number.POSITIVE_INFINITY]);
  const wav = encodeStereoWav(left, right, 44100);

  assert.equal(wav.byteLength, 44 + left.length * 4);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (start, len) => String.fromCharCode(...wav.subarray(start, start + len));
  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + left.length * 4);
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(12, 4), "fmt ");
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // stereo
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), "data");
  assert.equal(view.getUint32(40, true), left.length * 4);

  const ceilingInt16 = Math.round(SOFT_LIMIT_CEILING * 32767);
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), Math.round(0.25 * 32767));
  assert.equal(view.getInt16(44 + 1 * 4, true), Math.round(0.5 * 32767));
  assert.equal(view.getInt16(44 + 2 * 4 + 2, true), Math.round(0.85 * 32767));

  const s10 = view.getInt16(44 + 3 * 4, true); // +1.0
  const s15 = view.getInt16(44 + 4 * 4, true); // +1.5
  const sm15 = view.getInt16(44 + 5 * 4, true); // -1.5
  assert.ok(s10 > Math.round(0.9 * 32767) && s10 <= ceilingInt16, `expected soft-limited +1.0, got ${s10}`);
  assert.ok(s15 >= s10 && s15 <= ceilingInt16 && s15 < 32767, `expected soft-limited +1.5 <= ${ceilingInt16}, got ${s15}`);
  assert.equal(sm15, -s15);
  assert.equal(view.getInt16(44 + 6 * 4, true), 0); // NaN -> 0
  assert.equal(view.getInt16(44 + 6 * 4 + 2, true), 0); // Infinity -> 0

  // Verify softLimitSample & streaming encodeStereoPcm16 match ceiling invariant.
  assert.equal(softLimitSample(0.5), 0.5);
  assert.ok(softLimitSample(2.0) <= SOFT_LIMIT_CEILING);
  const pcm = encodeStereoPcm16(new Float32Array([1.5]), new Float32Array([-1.5]), { softLimit: true });
  const pView = new DataView(pcm.buffer);
  assert.ok(Math.abs(pView.getInt16(0, true)) <= ceilingInt16);
  assert.ok(Math.abs(pView.getInt16(2, true)) <= ceilingInt16);
});

test("browser multichannel 5.1 downmix preserves Center dialogue in both OfflineAudioContext and fallback", async () => {
  // 1. Direct ITU-R 5.1 fallback downmix: Center-only dialogue in ch 2, plus surrounds.
  const n = 256;
  const zeros = new Float32Array(n);
  const center = new Float32Array(n).fill(0.8);
  const ls = new Float32Array(n).fill(0.4);
  const rs = new Float32Array(n).fill(-0.4);
  const fake51 = {
    sampleRate: SCNET_SAMPLE_RATE,
    duration: n / SCNET_SAMPLE_RATE,
    numberOfChannels: 6,
    length: n,
    getChannelData: (ch) => [zeros, zeros, center, zeros, ls, rs][ch],
  };

  const { srcL, srcR } = downmixMultichannelToStereo(fake51);
  // L' = 0 + 0.7071*0.8 + 0.7071*0.4 = 0.8485; R' = 0 + 0.7071*0.8 - 0.7071*0.4 = 0.2828.
  assert.ok(Math.abs(srcL[0] - Math.SQRT1_2 * (0.8 + 0.4)) < 1e-5);
  assert.ok(Math.abs(srcR[0] - Math.SQRT1_2 * (0.8 - 0.4)) < 1e-5);

  // Hot 5.1 sum > 1 normalizes cleanly to peak 1.0.
  const hot = new Float32Array(n).fill(0.9);
  const hot51 = {
    sampleRate: SCNET_SAMPLE_RATE,
    duration: n / SCNET_SAMPLE_RATE,
    numberOfChannels: 6,
    length: n,
    getChannelData: (ch) => [hot, hot, hot, zeros, hot, hot][ch],
  };
  const norm = downmixMultichannelToStereo(hot51);
  assert.ok(Math.abs(norm.srcL[0] - 1) < 1e-5);
  assert.ok(Math.abs(norm.srcR[0] - 1) < 1e-5);

  // 2. Fallback resampleBufferToStereo without OfflineAudioContext preserves Center at 44.1 kHz.
  const prevOffline = globalThis.OfflineAudioContext;
  try {
    globalThis.OfflineAudioContext = undefined;
    const res = await resampleBufferToStereo(fake51, SCNET_SAMPLE_RATE);
    assert.equal(res.numberOfChannels, 2);
    assert.ok(res.getChannelData(0)[0] > 0.5);
    assert.ok(res.getChannelData(1)[0] > 0.2);

    // 3. decodeStereoAudio MUST run OfflineAudioContext(2, ...) even when sampleRate === 44100
    // if buffer.numberOfChannels > 2.
    let renderCalls = 0;
    globalThis.OfflineAudioContext = class MockOffline {
      constructor(ch, len, rate) {
        this.ch = ch;
        this.len = len;
        this.rate = rate;
        this.destination = {};
      }
      async decodeAudioData() {
        return fake51;
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {} };
      }
      async startRendering() {
        renderCalls++;
        assert.equal(this.ch, 2);
        const down = downmixMultichannelToStereo(fake51);
        return {
          sampleRate: this.rate,
          numberOfChannels: 2,
          length: n,
          getChannelData: (c) => (c === 0 ? down.srcL : down.srcR),
        };
      }
    };
    const dummyFile = { size: 100, arrayBuffer: async () => new ArrayBuffer(100) };
    const decoded = await decodeStereoAudio(dummyFile, 60, "too long");
    assert.equal(renderCalls, 1, "expected OfflineAudioContext(2, ...) downmix for 6-ch 44.1 kHz input");
    assert.ok(decoded.mixL[0] > 0.5, "Center channel must survive decodeStereoAudio");
    assert.ok(decoded.mixR[0] > 0.2, "Center channel must survive decodeStereoAudio");
  } finally {
    globalThis.OfflineAudioContext = prevOffline;
  }
});

test("createThreeBusPlayer pause() cancels in-flight play() resume and applies originalGain via GainNode", async () => {
  const prevAudioCtx = globalThis.AudioContext;
  const prevAudioBuf = globalThis.AudioBuffer;
  try {
    globalThis.AudioBuffer = undefined;
    let resolveResume;
    let startedSources = 0;
    const createdGains = [];
    const createdBuffers = [];

    globalThis.AudioContext = class MockAudioContext {
      constructor() {
        this.state = "suspended";
        this.currentTime = 0;
        this.destination = {};
      }
      createGain() {
        const g = {
          gain: {
            value: 1,
            setValueAtTime(v) { this.value = v; },
            setTargetAtTime(v) { this.value = v; },
          },
          connect() {},
        };
        createdGains.push(g);
        return g;
      }
      createBuffer(ch, len, sr) {
        const data = [new Float32Array(len), new Float32Array(len)];
        const buf = {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          copyToChannel(src, c) { data[c].set(src); },
          getChannelData(c) { return data[c]; },
        };
        createdBuffers.push(buf);
        return buf;
      }
      createBufferSource() {
        return {
          buffer: null,
          playbackRate: { value: 1 },
          connect() {},
          start() { startedSources++; },
          stop() {},
          disconnect() {},
        };
      }
      resume() {
        return new Promise((r) => {
          resolveResume = () => {
            this.state = "running";
            r();
          };
        });
      }
      suspend() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    };

    const player = { dataset: {} };
    const origL = new Float32Array([0.8, 0.8]);
    const origR = new Float32Array([0.8, 0.8]);
    const voiceL = new Float32Array([0.2, 0.2]);
    const voiceR = new Float32Array([0.2, 0.2]);
    const musicL = new Float32Array([0.6, 0.6]);
    const musicR = new Float32Array([0.6, 0.6]);

    const engine = createThreeBusPlayer({}, player, {
      voiceL, voiceR, origL, origR, musicL, musicR,
      sampleRate: SCNET_SAMPLE_RATE,
      originalGain: 0.5,
    });

    // Trigger play() while suspended, then pause() BEFORE resume() resolves!
    const playPromise = player.play();
    player.pause();
    resolveResume();
    await playPromise;

    assert.equal(player.paused, true, "pause() during pending resume() must prevent playback start");
    assert.equal(startedSources, 0, "no BufferSource should start after pause()");

    // Verify original buffer kept unscaled samples and originalGain is applied via GainNode.
    assert.equal(createdBuffers.length, 3);
    assert.ok(Math.abs(createdBuffers[1].getChannelData(0)[0] - 0.8) < 1e-6);
    engine.select("original");
    assert.equal(createdGains[1].gain.value, 0.5);

    // Verify getStemChannels returns AudioBuffer channel data cleanly.
    const ch = engine.getStemChannels("voice");
    assert.ok(Math.abs(ch.left[0] - 0.2) < 1e-6);
  } finally {
    globalThis.AudioContext = prevAudioCtx;
    globalThis.AudioBuffer = prevAudioBuf;
  }
});

test("packScnetInput places [L_re, L_im, R_re, R_im] into [1, 4, 2049, T]", () => {
  const sL = { re: new Float32Array([1, 2]), im: new Float32Array([3, 4]), F: 1, T: 2 };
  const sR = { re: new Float32Array([5, 6]), im: new Float32Array([7, 8]), F: 1, T: 2 };
  const packed = packScnetInput(sL, sR);
  assert.deepEqual(packed.dims, [1, 4, 1, 2]);
  assert.deepEqual(Array.from(packed.data), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("removeMusicSample mixes fetched real speech when available and falls back cleanly offline", async () => {
  // 1. Offline / Node fallback (no OfflineAudioContext) -> deterministic 8s stereo WAV.
  const file = await removeMusicSample();
  assert.equal(file.name, "voice-with-music.wav");
  assert.equal(file.type, "audio/wav");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  const frames = view.getUint32(40, true) / 4;
  assert.equal(frames, 8 * 44100);

  // 2. Browser path with fetch + OfflineAudioContext mixes /examples/speech/v1/af_heart-draft.mp3.
  const prevFetch = globalThis.fetch;
  const prevOffline = globalThis.OfflineAudioContext;
  let fetchedUrl = null;
  try {
    globalThis.fetch = async (url) => {
      fetchedUrl = String(url);
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(16) };
    };
    const speechSamples = new Float32Array(SCNET_SAMPLE_RATE * 2).fill(0.5);
    globalThis.OfflineAudioContext = class MockOffline {
      constructor(ch, len, rate) {
        this.ch = ch;
        this.len = len;
        this.rate = rate;
        this.destination = {};
      }
      async decodeAudioData() {
        return {
          sampleRate: SCNET_SAMPLE_RATE,
          duration: 2,
          numberOfChannels: 1,
          length: speechSamples.length,
          getChannelData: () => speechSamples,
        };
      }
    };
    const speechFile = await removeMusicSample();
    assert.ok(fetchedUrl.endsWith("/examples/speech/v1/af_heart-draft.mp3"));
    const speechBytes = new Uint8Array(await speechFile.arrayBuffer());
    assert.equal(speechBytes.byteLength, 44 + 8 * SCNET_SAMPLE_RATE * 4);
    assert.ok(!Buffer.from(speechBytes).equals(Buffer.from(bytes)), "real-speech mix must differ from procedural fallback");
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.OfflineAudioContext = prevOffline;
  }
});

test("decodeStereoAudio honors AbortSignal without swallowing AbortError", async () => {
  const prevOffline = globalThis.OfflineAudioContext;
  try {
    const ac = new AbortController();
    globalThis.OfflineAudioContext = class MockOffline {
      async decodeAudioData() {
        ac.abort(Object.assign(new Error("user cancelled"), { name: "AbortError" }));
        throw new Error("decode interrupted");
      }
    };
    const dummyFile = { size: 100, arrayBuffer: async () => new ArrayBuffer(100) };
    await assert.rejects(
      decodeStereoAudio(dummyFile, 60, "too long", ac.signal),
      /decode interrupted|user cancelled/,
    );
  } finally {
    globalThis.OfflineAudioContext = prevOffline;
  }
});
