import assert from "node:assert/strict";
import test from "node:test";
import { SCNET_SAMPLE_RATE } from "../src/tools/remove-music/core.js";
import { removeMusicSample, synthesizeSampleStereo } from "../src/tools/remove-music/sample.js";

test("the offline voice sustains each syllable and leaves the pauses clear", () => {
  const rate = SCNET_SAMPLE_RATE;
  const silence = () => ({ mixL: new Float32Array(rate * 3), mixR: new Float32Array(rate * 3) });
  const { mixL, mixR } = synthesizeSampleStereo(rate, 3, silence);
  for (const channel of [mixL, mixR]) {
    assert.ok(channel.subarray(Math.round(0.82 * rate), Math.round(0.92 * rate)).some(v => Math.abs(v) > 0.01));
    assert.ok(channel.subarray(Math.round(2.7 * rate)).every(v => v === 0));
  }
});

test("removeMusicSample mixes decoded data when available and falls back cleanly offline", async (t) => {
  // Both paths start with the same stereo marker before speech. Neither runs a synthesizer.
  const leadFrame = Math.round(0.1 * SCNET_SAMPLE_RATE);
  const lastSpeechFrame = Math.round(6.9 * SCNET_SAMPLE_RATE) - 1;
  const markedStereo = (rate, seconds) => {
    const mixL = new Float32Array(rate * seconds);
    const mixR = new Float32Array(rate * seconds);
    mixL[leadFrame] = 0.25;
    mixR[leadFrame] = -0.25;
    mixL[lastSpeechFrame] = mixL[lastSpeechFrame + 1] = 0.25;
    return { mixL, mixR };
  };
  const sources = { musicBed: t.mock.fn(markedStereo), fallback: t.mock.fn(markedStereo) };
  const file = await removeMusicSample(undefined, sources);
  assert.equal(sources.fallback.mock.callCount(), 1);
  assert.equal(sources.musicBed.mock.callCount(), 0);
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
    const speechSamples = new Float32Array(SCNET_SAMPLE_RATE * 9);
    speechSamples[SCNET_SAMPLE_RATE] = 0.5;
    speechSamples[Math.round(5.75 * SCNET_SAMPLE_RATE)] = 0.5; // End of "testing".
    speechSamples[Math.round(6.8 * SCNET_SAMPLE_RATE)] = 0.5; // Start of the next question.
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
          duration: 9,
          numberOfChannels: 1,
          length: speechSamples.length,
          getChannelData: () => speechSamples,
        };
      }
    };
    const speechFile = await removeMusicSample(undefined, sources);
    assert.equal(sources.fallback.mock.callCount(), 1);
    assert.equal(sources.musicBed.mock.callCount(), 1);
    assert.ok(fetchedUrl.endsWith("/examples/speech/v1/af_heart-draft.mp3"));
    const speechBytes = new Uint8Array(await speechFile.arrayBuffer());
    assert.equal(speechBytes.byteLength, 44 + 8 * SCNET_SAMPLE_RATE * 4);
    assert.ok(!Buffer.from(speechBytes).equals(Buffer.from(bytes)), "decoded mix must differ from fallback");
    const marker = 44 + Math.round(1.6 * SCNET_SAMPLE_RATE) * 4;
    const mixed = new DataView(speechBytes.buffer);
    const lead = 44 + leadFrame * 4;
    assert.equal(mixed.getInt16(lead, true), 8192);
    assert.equal(mixed.getInt16(lead + 2, true), -8192);
    assert.ok(Math.abs(mixed.getInt16(marker, true) / 32768 - 0.62) < 0.01, "speech peak should be near 0.62");
    assert.equal(mixed.getInt16(marker + 2, true), mixed.getInt16(marker, true));
    const at = seconds => mixed.getInt16(44 + Math.round((0.6 + seconds) * SCNET_SAMPLE_RATE) * 4, true);
    assert.ok(at(5.75) > 0, "keep the last word of the second sentence");
    assert.equal(at(6.8), 0, "leave the music alone after the second sentence");
    assert.equal(mixed.getInt16(44 + lastSpeechFrame * 4, true), at(6.3), "no gain step at the end of the fade");
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.OfflineAudioContext = prevOffline;
  }
});
