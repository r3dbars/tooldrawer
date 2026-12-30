// Real MP4 files with stand-in codecs, for checking what a saved video holds. Every
// picture carries its frame number and every sound sample its own position, so a
// saved file shows exactly which moments it kept and when they play.
import assert from "node:assert/strict";
import {
  AudioSample, BlobSource, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource,
  EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, VideoSample,
  registerDecoder, registerEncoder,
} from "mediabunny";

export const RATE = 48000, FPS = 25;
const BLOCK = 1024, SCALE = 2 ** 23;
const VIDEO = { codec: "avc1.42c00a", codedWidth: 32, codedHeight: 32, description: Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex")) };
const AAC = { codec: "mp4a.40.2", numberOfChannels: 2, sampleRate: RATE, description: Uint8Array.of(0x11, 0x90) };
const OPUS = { codec: "opus", numberOfChannels: 2, sampleRate: RATE, description: Uint8Array.from(Buffer.from("OpusHead\x01\x02\0\0\x80\xbb\0\0\0\0\0", "latin1")) };
const nal = (id, key, pad = 0) => {
  const data = new Uint8Array(8 + pad).fill(128);
  new DataView(data.buffer).setUint32(0, 4 + pad);
  data.set([key ? 0x65 : 0x41, id >> 8, id & 255], 4);
  return data;
};
const idOf = data => data[5] * 256 + data[6];

// What the codecs should do in the current test, and how many decoded samples nobody closed yet.
export const fake = { open: 0 };
export const resetFake = () => { for (const key in fake) if (key !== "open") delete fake[key]; };
export const settle = () => new Promise(done => setTimeout(done, 20));
const track = sample => {
  fake.open++;
  const close = sample.close.bind(sample), clone = sample.clone.bind(sample);
  let closed = false;
  sample.close = () => {
    if (!closed) fake.open--;
    closed = true;
    close();
  };
  sample.clone = () => track(clone());
  return sample;
};
registerDecoder(class extends CustomVideoDecoder {
  static supports(codec) { return codec === "avc" && !fake.noPicture; }
  init() {}
  decode(packet) {
    const id = idOf(packet.data), pixels = new Uint8Array(32 * 32 * 4);
    if (id === fake.breakAt) {
      if (fake.breakOnce) delete fake.breakAt;
      throw new Error("broken picture");
    }
    for (let i = 0; i < pixels.length; i += 4) pixels.set([id >> 8, id & 255, 0, 255], i);
    this.onSample(track(new VideoSample(pixels, { format: "RGBA", codedWidth: 32, codedHeight: 32, timestamp: packet.timestamp, duration: packet.duration })));
  }
  flush() {}
  close() {}
});
registerDecoder(class extends CustomAudioDecoder {
  static supports(codec) { return codec === "aac" || codec === "opus"; }
  init() {}
  // Like a real browser, AAC follows its own count instead of the packet times.
  decode(packet) {
    this.at = this.codec === "aac" ? this.at ?? packet.timestamp : packet.timestamp;
    const data = new Float32Array(packet.data.slice().buffer);
    this.onSample(track(new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: RATE, timestamp: this.at })));
    this.at += BLOCK / RATE;
  }
  flush() { this.at = undefined; }
  close() {}
});
registerEncoder(class extends CustomVideoEncoder {
  static supports(codec, config) { return codec === "avc" && config.bitrate < 5e6; }
  init() {}
  async encode(sample, { keyFrame }) {
    if (fake.onFrame) await fake.onFrame(sample);
    this.onPacket(new EncodedPacket(nal(await numberOn(sample), keyFrame), keyFrame ? "key" : "delta", sample.timestamp, sample.duration), { decoderConfig: { ...VIDEO, codedWidth: sample.codedWidth, codedHeight: sample.codedHeight } });
  }
  flush() {}
  close() {}
});
registerEncoder(class extends CustomAudioEncoder {
  static supports(codec, config) { return codec === "aac" && config.sampleRate === RATE; }
  init() { this.left = []; this.right = []; this.sent = 0; }
  encode(sample) {
    this.from ??= sample.timestamp;
    for (const [c, list] of [this.left, this.right].entries()) {
      const plane = new Float32Array(sample.numberOfFrames);
      sample.copyTo(plane, { planeIndex: c, format: "f32-planar" });
      for (const v of plane) list.push(v);
    }
    while (this.left.length >= BLOCK) this.send();
  }
  send() {
    const data = new Float32Array(2 * BLOCK);
    data.set(this.left.splice(0, BLOCK));
    data.set(this.right.splice(0, BLOCK), BLOCK);
    this.onPacket(new EncodedPacket(new Uint8Array(data.buffer), "key", this.from + this.sent / RATE, BLOCK / RATE), { decoderConfig: AAC });
    this.sent += BLOCK;
  }
  flush() { if (this.left.length) this.send(); }
  close() {}
});

// A canvas that only remembers the number of the last picture drawn on it.
export class NumberedCanvas {
  constructor(width, height) { Object.assign(this, { width, height }); }
  getContext() {
    const canvas = this;
    return { canvas, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {}, drawImage(source) { canvas.number = source.number ?? canvas.number; } };
  }
}
export const drawNumber = function(ctx) { ctx.drawImage({ number: this._data[0] * 256 + this._data[1] }); };
async function numberOn(sample) {
  if (sample._data instanceof NumberedCanvas) return sample._data.number;
  const pixels = new Uint8Array(sample.allocationSize({ format: "RGBA" }));
  await sample.copyTo(pixels, { format: "RGBA" });
  return pixels[0] * 256 + pixels[1];
}

// `skip(n)` is extra silence, in samples, that the file's clock has gained by packet n.
export async function video({ seconds = 8, fps = FPS, frames = Math.round(seconds * fps), skip = () => 0, frameTime = i => i / fps, sound = "aac", picture = true, pad = 0, width = 32, height = 32 } = {}) {
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const pictures = new EncodedVideoPacketSource("avc"), sounds = sound && new EncodedAudioPacketSource(sound);
  if (picture) output.addVideoTrack(pictures);
  if (sound) output.addAudioTrack(sounds);
  await output.start();
  if (picture) for (let i = 0; i < frames; i++)
    await pictures.add(new EncodedPacket(nal(i, i % fps === 0, pad), i % fps ? "delta" : "key", frameTime(i), frameTime(i + 1) - frameTime(i)), { decoderConfig: { ...VIDEO, codedWidth: width, codedHeight: height } });
  if (sound) for (let n = 0; (n * BLOCK + skip(n)) / RATE < seconds; n++) {
    const from = n * BLOCK + skip(n), data = new Float32Array(2 * BLOCK);
    for (let i = 0; i < BLOCK; i++) data[BLOCK + i] = -(data[i] = (from + i + 1) / SCALE);
    await sounds.add(new EncodedPacket(new Uint8Array(data.buffer), "key", from / RATE, BLOCK / RATE), { decoderConfig: sound === "aac" ? AAC : OPUS });
  }
  await output.finalize();
  return new Blob([output.target.buffer], { type: "video/mp4" });
}

// The saved file: which source frame shows from when, and the source position
// (in samples) of the sound at any moment.
export async function read(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  const [picture, sound] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
  const frames = [], heard = [];
  for await (const packet of new EncodedPacketSink(picture).packets()) frames.push({ id: idOf(packet.data), at: packet.timestamp, end: packet.timestamp + packet.duration });
  if (sound) for await (const packet of new EncodedPacketSink(sound).packets()) {
    assert.ok(Math.abs(packet.timestamp * RATE - heard.length) < 1, "sound packets follow each other");
    const pcm = new Float32Array(packet.data.slice().buffer);
    assert.ok(pcm.subarray(BLOCK).every((v, i) => v + pcm[i] === 0), "the right channel mirrors the left");
    heard.push(...pcm.subarray(0, BLOCK));
  }
  const size = [await picture.getDisplayWidth(), await picture.getDisplayHeight()];
  const lengths = [await picture.computeDuration(), ...sound ? [await sound.computeDuration()] : []];
  input.dispose();
  return { frames, size, lengths, soundAt: t => Math.round(heard[Math.round(t * RATE)] * SCALE) - 1, frameAt: t => frames.findLast(f => f.at <= t + 1e-6).id };
}

// A small stand-in for the browser's private storage and its locks, in place until test `t` ends.
// Set `files.full` to make every write fail.
export function privateStorage(t) {
  const files = new Map(), locks = new Map();
  const missing = () => Object.assign(new Error("missing"), { name: "NotFoundError" });
  const handle = name => ({
    getFile: async () => Object.assign(new Blob([files.get(name)]), { lastModified: Date.now() }),
    ...(files.syncHandle && { createSyncAccessHandle: async () => files.syncHandle }),
    async createWritable() {
      let data = new Uint8Array(0);
      return {
        async write({ data: part, position }) {
          if (files.full) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
          if (position + part.length > data.length) {
            const more = new Uint8Array(position + part.length);
            more.set(data);
            data = more;
          }
          data.set(part, position);
        },
        async close() { files.set(name, data); },
        async abort() {},
      };
    },
  });
  const place = {
    async getFileHandle(name) {
      files.set(name, new Uint8Array(0));
      return handle(name);
    },
    async removeEntry(name) { if (!files.delete(name)) throw missing(); },
    async* entries() { for (const name of [...files.keys()]) yield [name, handle(name)]; },
  };
  const navigator = {
    storage: { getDirectory: async () => ({ getDirectoryHandle: async () => place }) },
    locks: {
      async request(name, run) {
        locks.set(name, true);
        await run();
        locks.delete(name);
      },
      query: async () => ({ held: [...locks.keys()].map(name => ({ name })) }),
    },
  };
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true });
  t.after(() => Object.defineProperty(globalThis, "navigator", real));
  return files;
}
