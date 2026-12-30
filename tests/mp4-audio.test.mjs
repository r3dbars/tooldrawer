import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { audioFallback, mp4AudioToAdts } from "../src/tools/mp4-audio.js";
import { mono } from "../src/tools/sound.js";
import { decodeMediaTo16k } from "../src/tools/identify-speakers/player.js";
import { decodeStereoAudio } from "../src/tools/remove-music.js";

// A 2 s QuickTime clip with a video track and mono 16 kHz AAC, like the file an
// iPhone capture screen returns. WebKit's decodeAudioData rejects the .mov
// (EncodingError) but decodes the ADTS stream built here.
const clip = readFileSync(new URL("./fixtures/camera-clip.mov", import.meta.url));

for (const [tool, decode] of [
  ["Clean Up Audio", file => mono(file, 48000)],
  ["Identify Speakers", file => decodeMediaTo16k(file)],
  ["Remove Background Music", file => decodeStereoAudio(file, 60)],
]) {
  test(tool + " only reads again for a possible MP4 audio fallback", async t => {
    const previous = globalThis.OfflineAudioContext;
    t.after(() => {
      if (previous === undefined) delete globalThis.OfflineAudioContext;
      else globalThis.OfflineAudioContext = previous;
    });
    globalThis.OfflineAudioContext = class {
      constructor(channels, frames, rate) { this.rate = rate; }
      async decodeAudioData(data) {
        const first = new Uint8Array(data)[0];
        structuredClone(data, { transfer: [data] });
        if (first !== 0xff) throw new DOMException("Bad container", "EncodingError");
        return { numberOfChannels: 1, sampleRate: this.rate, length: 10, getChannelData: () => new Float32Array(10) };
      }
    };
    for (const bytes of [clip, "RIFF....WAVEbad data", "ID3 corrupt mp3", "bad"]) {
      // The extension may be wrong. Decide from the bytes before the decoder detaches them.
      const file = new File([bytes], "recording.bin");
      const read = t.mock.method(file, "arrayBuffer");
      if (bytes === clip) await decode(file);
      else await assert.rejects(decode(file), { name: "EncodingError" });
      assert.equal(read.mock.callCount(), bytes === clip ? 2 : 1);
    }
  });
}

test("the AAC track of a camera .mov becomes a valid ADTS stream", () => {
  const out = new Uint8Array(mp4AudioToAdts(clip));
  let frames = 0, at = 0;
  while (at < out.length) {
    assert.equal(out[at], 0xff);
    assert.equal(out[at + 1] & 0xf6, 0xf0, "ADTS sync, MPEG-4, layer 0");
    assert.equal((out[at + 2] >> 6) + 1, 2, "AAC LC");
    assert.equal((out[at + 2] >> 2) & 15, 8, "16 kHz rate index");
    assert.equal(((out[at + 2] & 1) << 2) | (out[at + 3] >> 6), 1, "mono");
    const length = ((out[at + 3] & 3) << 11) | (out[at + 4] << 3) | (out[at + 5] >> 5);
    assert.ok(length > 7);
    at += length;
    frames++;
  }
  assert.equal(at, out.length, "frames tile the stream exactly");
  // 2 s at 16 kHz in 1024-sample AAC frames.
  assert.ok(frames >= 31 && frames <= 34, `frame count ${frames}`);
});

test("one AAC packet must contain audio and fit in its size table", () => {
  const tiny = Buffer.from(clip);
  const sound = tiny.indexOf("soun");
  const table = tiny.indexOf("stsz", sound);
  assert.ok(sound > 0 && table > sound);
  assert.equal(tiny.readUInt32BE(table + 8), 0);
  tiny.writeUInt32BE(1, table + 12);
  const size = tiny.readUInt32BE(table + 16);
  assert.ok(size > 0);
  assert.equal(audioFallback(tiny).byteLength, size + 7);
  for (const bad of [0, 8185]) {
    tiny.writeUInt32BE(bad, table + 16);
    assert.equal(audioFallback(tiny), null);
  }
  tiny.writeUInt32BE(size, table + 16);
  tiny.writeUInt32BE(20, table - 4);
  assert.equal(audioFallback(tiny), null);
});

test("files without an AAC track return null", () => {
  assert.equal(mp4AudioToAdts(new Uint8Array(64)), null);
  assert.equal(mp4AudioToAdts(readFileSync(new URL("../public/examples/jfk.wav", import.meta.url))), null);
  assert.equal(mp4AudioToAdts(clip.subarray(0, 200)), null);
});

test("only a known video with no audio track gets the missing sound hint", () => {
  const onlyVideo = Buffer.from(clip);
  const audioTrack = onlyVideo.lastIndexOf("trak", onlyVideo.indexOf("soun"));
  assert.ok(audioTrack > 0);
  onlyVideo.write("free", audioTrack);
  assert.equal(mp4AudioToAdts(onlyVideo), null);
  assert.throws(() => audioFallback(onlyVideo), { name: "EncodingError", message: /no audio track/i });
  assert.deepEqual(audioFallback(clip), mp4AudioToAdts(clip));
  const broken = Buffer.from(clip);
  broken.write("free", broken.lastIndexOf("hdlr", broken.indexOf("soun")));
  const unsupported = Buffer.from(clip);
  const codec = unsupported.indexOf("mp4a");
  assert.ok(codec > 0);
  unsupported.write("alac", codec);
  for (const file of [broken, unsupported, clip.subarray(0, 200), new Uint8Array(0)]) {
    assert.equal(audioFallback(file), null);
  }
});
