import assert from "node:assert/strict";
import test from "node:test";
import { SCNET_SAMPLE_RATE } from "../src/tools/remove-music/core.js";
import { removeMusicSample } from "../src/tools/remove-music/sample.js";

test("removeMusicSample mixes decoded data when available and falls back cleanly offline", async (t) => {
  // Identical empty buffers isolate the decoded contribution without running either synthesizer.
  const emptyStereo = (rate, seconds) => ({
    mixL: new Float32Array(rate * seconds),
    mixR: new Float32Array(rate * seconds),
  });
  const sources = { musicBed: t.mock.fn(emptyStereo), fallback: t.mock.fn(emptyStereo) };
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
    const speechSamples = new Float32Array(SCNET_SAMPLE_RATE * 2);
    speechSamples[SCNET_SAMPLE_RATE] = 0.5; // Single marker outside the fades.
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
    const speechFile = await removeMusicSample(undefined, sources);
    assert.equal(sources.fallback.mock.callCount(), 1);
    assert.equal(sources.musicBed.mock.callCount(), 1);
    assert.ok(fetchedUrl.endsWith("/examples/speech/v1/af_heart-draft.mp3"));
    const speechBytes = new Uint8Array(await speechFile.arrayBuffer());
    assert.equal(speechBytes.byteLength, 44 + 8 * SCNET_SAMPLE_RATE * 4);
    assert.ok(!Buffer.from(speechBytes).equals(Buffer.from(bytes)), "decoded mix must differ from fallback");
    const marker = 44 + Math.round(1.6 * SCNET_SAMPLE_RATE) * 4;
    const mixed = new DataView(speechBytes.buffer);
    assert.ok(mixed.getInt16(marker, true) > 0);
    assert.equal(mixed.getInt16(marker + 2, true), mixed.getInt16(marker, true));
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.OfflineAudioContext = prevOffline;
  }
});
