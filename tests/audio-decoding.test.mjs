// Recording intake before the browser sends samples to a model.
import assert from "node:assert/strict";
import test from "node:test";
import { wavHeader } from "../src/tools/encode-wav.js";
import { SAMPLE_RATE } from "../src/tools/identify-speakers/core.js";
import { decodeMediaTo16k, runIdentifySpeakers } from "../src/tools/identify-speakers.js";
import { decodeStereoAudio, downmixMultichannelToStereo, resampleBufferToStereo } from "../src/tools/remove-music.js";
import { mixRecording } from "../src/tools/stereo-pair.js";
import { onDiagnostic } from "../src/ui/metrics.js";

function restoreDecoder(t) {
  const previous = globalThis.OfflineAudioContext;
  t.after(() => {
    if (previous === undefined) delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext = previous;
  });
}

test("Identify Speakers refuses ambiguous pairs before reading audio or transcript data", async () => {
  const ctx = { signal: new AbortController().signal, status() {} };
  let reads = 0;
  const read = () => { reads++; throw new Error("unexpected read"); };
  const audio = { name: "clip.wav", arrayBuffer: read };
  const text = { name: "clip.srt", text: read };
  for (const files of [[audio, audio], [text, audio, text], [audio, text, audio]]) {
    await assert.rejects(runIdentifySpeakers(ctx, files), { code: "unsupported_format", message: /Choose one recording.*one transcript/ });
    assert.equal(reads, 0);
  }
});

test("Identify Speakers rejects a truncated WAV before Web Audio can turn it into a shorter recording", async t => {
  restoreDecoder(t);
  let decodes = 0;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      decodes++;
      return { sampleRate: SAMPLE_RATE, numberOfChannels: 1, length: 4, getChannelData: () => new Float32Array(4) };
    }
  };
  const file = new File([wavHeader(32, SAMPLE_RATE, 2), new Uint8Array(16)], "interrupted.wav");
  await assert.rejects(decodeMediaTo16k(file), { name: "EncodingError", message: /WAV file is incomplete/ });
  assert.equal(decodes, 0);
});

test("a polarity-reversed copy of the mic does not cancel speaker audio at native or resampled rates", async () => {
  for (const rate of [SAMPLE_RATE, 48000]) {
    const voice = Int16Array.from({ length: rate }, (_, i) => Math.round(16000 * Math.sin(i / 26)));
    const stereo = new Int16Array(2 * voice.length);
    for (let i = 0; i < voice.length; i++) {
      stereo[2 * i] = voice[i];
      stereo[2 * i + 1] = -voice[i];
    }
    const decode = (samples, channels) => decodeMediaTo16k(new File([wavHeader(samples.byteLength, rate, channels), samples], "pair.wav"));
    const actual = await decode(stereo, 2);
    assert.ok(actual.some(v => v > 0.2));
    assert.deepEqual(actual, await decode(voice, 1));
    stereo[stereo.length - 1] = 2000;
    const ordinary = await decode(stereo, 2);
    assert.ok(ordinary.subarray(0, 8000).every(v => v === 0), "inspect the whole recording before using just one channel");
  }
});

test("invalid floating point samples cannot poison speaker features or erase the other channel", async () => {
  for (const rate of [SAMPLE_RATE, 48000]) {
    for (const ArrayType of [Float32Array, Float64Array]) {
      const samples = new ArrayType(960);
      const frameBytes = 2 * ArrayType.BYTES_PER_ELEMENT;
      const header = new DataView(wavHeader(samples.byteLength, rate, 2));
      header.setUint16(20, 3, true);
      header.setUint32(28, rate * frameBytes, true);
      header.setUint16(32, frameBytes, true);
      header.setUint16(34, ArrayType.BYTES_PER_ELEMENT * 8, true);
      samples.set([0, 0.25, 0, -0.25, 0, 0.125, 0, 0], 200);
      const decode = () => decodeMediaTo16k(new File([header, samples], "float.wav"));
      const expected = await decode();
      assert.ok(expected.some(sample => sample !== 0));
      samples.set([Infinity, 0.25, -Infinity, -0.25, NaN, 0.125, Infinity, -Infinity], 200);
      const actual = await decode();
      assert.ok(actual.every(Number.isFinite));
      assert.deepEqual(actual, expected);
    }
  }
});

test("one damaged channel cannot silence the whole recording or erase a good channel at the same instant", async () => {
  for (const count of [3, 4, 5, 6, 7, 8]) {
    const mix = async bad => {
      const channels = Array.from({ length: count }, () => new Float32Array(5));
      channels[0].fill(0.2);
      channels[1].fill(-0.1);
      channels[2].set(bad);
      const buffer = { length: 5, numberOfChannels: count, getChannelData: c => channels[c] };
      const stereo = downmixMultichannelToStereo(buffer);
      const mono = await mixRecording(buffer, async () => {});
      return { ...stereo, mono };
    };
    const expected = await mix([0, 0, 0, 0, 0.25]);
    const got = await mix([NaN, Infinity, -Infinity, 0, 0.25]);
    assert.ok(expected.srcL.every(x => x > 0));
    assert.deepEqual(got, expected, count + " channels");
  }
});

test("quad and 5.1 mixing isolate damaged samples before Web Audio can spread them", async t => {
  restoreDecoder(t);
  const rendered = [];
  globalThis.OfflineAudioContext = class {
    createBufferSource() { return this.source = { connect() {}, start() {} }; }
    async startRendering() {
      const input = this.source.buffer;
      const channels = Array.from({ length: input.numberOfChannels }, (_, c) => input.getChannelData(c).slice());
      rendered.push(channels);
      const pair = downmixMultichannelToStereo(input);
      return { ...input, numberOfChannels: 2, getChannelData: c => c === 0 ? pair.srcL : pair.srcR };
    }
  };
  for (const count of [4, 6]) {
    const buffer = () => {
      const channels = Array.from({ length: count }, () => new Float32Array(4));
      channels[0].fill(0.25);
      channels[1].fill(-0.125);
      channels[2].set([Infinity, -Infinity, NaN, 0.25]);
      return { sampleRate: 44100, numberOfChannels: count, length: 4, getChannelData: c => channels[c] };
    };
    for (const target of [44100, 48000]) {
      const mix = await resampleBufferToStereo(buffer(), target, { maxFilterFloats: 0 });
      assert.deepEqual([...rendered.pop()[2]], [0, 0, 0, 0.25]);
      assert.deepEqual([...mix.getChannelData(0).slice(0, 3)], [0.25, 0.25, 0.25]);
      assert.deepEqual([...mix.getChannelData(1).slice(0, 3)], [-0.125, -0.125, -0.125]);
      assert.ok(mix.getChannelData(0)[3] > 0.25);
    }
    const controller = new AbortController();
    await assert.rejects(resampleBufferToStereo(buffer(), 44100, {
      signal: controller.signal, yieldIntervalMs: 0, yieldTask: async () => controller.abort(),
    }), { name: "AbortError" });
    assert.equal(rendered.length, 0);
  }
});

test("a missing or empty music input requires new bytes and never records the browser's message", async t => {
  restoreDecoder(t);
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { length: 0, duration: 0, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array() };
    }
  };
  const events = [];
  t.after(onDiagnostic(row => events.push(row)));
  const unreadable = { async arrayBuffer() { throw new DOMException("Missing canary-payload", "NotReadableError"); } };
  await assert.rejects(decodeStereoAudio(unreadable, 60), { name: "EncodingError" });
  assert.ok(events.some(row => row.action === "input_read" && row.fields.err_name === "NotReadableError"));
  assert.doesNotMatch(JSON.stringify(events), /canary-payload|err_msg/);
  await assert.rejects(decodeStereoAudio(new File(["empty"], "test.wav"), 60), { name: "EncodingError" });
});

test("stereo conversion keeps dialogue and surrounds when Web Audio would only copy the front pair", async t => {
  restoreDecoder(t);
  // Web Audio has no speaker mixing rules for these channel counts. Its
  // discrete conversion to stereo keeps channels 0 and 1 only.
  globalThis.OfflineAudioContext = class {
    createBufferSource() { return this.source = { connect() {}, start() {} }; }
    createBuffer(count, length, sampleRate) {
      const channels = Array.from({ length: count }, () => new Float32Array(length));
      return {
        numberOfChannels: count, length, sampleRate,
        getChannelData: ch => channels[ch],
        copyToChannel: (samples, ch) => channels[ch].set(samples),
      };
    }
    async startRendering() {
      return { ...this.source.buffer, numberOfChannels: 2 };
    }
  };
  for (const count of [3, 5, 7, 8]) {
    const channels = Array.from({ length: count }, () => new Float32Array(count));
    for (let i = 0; i < count; i++) channels[i][i] = 0.5;
    const buffer = { numberOfChannels: count, sampleRate: 44100, length: count, getChannelData: ch => channels[ch] };
    for (const target of [44100, 48000]) {
      const stereo = await resampleBufferToStereo(buffer, target, { maxFilterFloats: 0 });
      const left = stereo.getChannelData(0), right = stereo.getChannelData(1);
      assert.ok(left[2] > 0.3 && right[2] > 0.3, count + " channels lost the center");
      if (count === 5) assert.ok(left[3] > 0 && right[4] > 0);
      if (count >= 7) assert.equal(left[3] + right[3], 0, "omit LFE");
      if (count === 7) assert.ok(left[4] > 0 && right[4] > 0 && left[5] > 0 && right[6] > 0);
      if (count === 8) assert.ok(left[4] > 0 && right[5] > 0 && left[6] > 0 && right[7] > 0);
    }
  }
});
