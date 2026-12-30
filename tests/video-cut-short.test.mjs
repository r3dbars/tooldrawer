// A copy or download that stopped early must not pass for a shorter video, and
// no whole video may be turned away. Real MP4 and WebM files with stand-in codecs,
// opened the way Remove Fillers & Pauses, Add Captions and Reframe Video open them.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AudioSample, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource, EncodedPacket,
  EncodedVideoPacketSource, Mp4OutputFormat, Output, VideoSample, WebMOutputFormat, registerDecoder, registerEncoder,
} from "mediabunny";
import { run as editRun } from "../src/tools/edit-video/agent.js";
import { cutShort } from "../src/tools/edit-video/cut-short.js";
import { exportVideo, openVideo } from "../src/tools/edit-video/media.js";
import { run as reframeRun } from "../src/tools/reframe-video/agent.js";
import { openVideo as openWide } from "../src/tools/reframe-video/media.js";
import { INCOMPLETE_AUDIO, recordingHeaderProblem, recordingProblem } from "../src/tools/wav-input.js";

const RATE = 48000, BLOCK = 1024, FPS = 25;
test("a large video index cannot force a full read before the file opens", async () => {
  const size = 100_000_000;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(size);
  header.write("moov", 4);
  const reads = [];
  const file = { size, slice(a, b) { reads.push(b - a); return new Blob([header]); } };
  assert.equal(await cutShort(file), false);
  assert.ok(reads.length && Math.max(...reads) <= 65536);
});

const AVC = { codec: "avc1.42c00a", codedWidth: 64, codedHeight: 32, description: Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex")) };
const AAC = { codec: "mp4a.40.2", numberOfChannels: 1, sampleRate: RATE, description: Uint8Array.of(0x11, 0x88) };
const VP9 = { codec: "vp09.00.10.08", codedWidth: 64, codedHeight: 32 }, OPUS = { codec: "opus", numberOfChannels: 1, sampleRate: RATE };
registerDecoder(class extends CustomVideoDecoder {
  static supports() { return true; }
  init() {}
  decode({ timestamp, duration }) { this.onSample(new VideoSample(new Uint8Array(64 * 32 * 4), { format: "RGBA", codedWidth: 64, codedHeight: 32, timestamp, duration })); }
  flush() {}
  close() {}
});
registerDecoder(class extends CustomAudioDecoder {
  static supports() { return true; }
  init() {}
  decode({ timestamp }) { this.onSample(new AudioSample({ data: new Float32Array(BLOCK), format: "f32-planar", numberOfChannels: 1, sampleRate: RATE, timestamp })); }
  flush() {}
  close() {}
});
for (const Base of [CustomVideoEncoder, CustomAudioEncoder]) registerEncoder(class extends Base {
  static supports(codec) { return codec === "avc" || codec === "aac"; }
  init() {}
  encode() { throw new Error("Nothing here should be saved"); }
  flush() {}
  close() {}
});

const even = (seconds, fps = FPS) => Array.from({ length: Math.round(seconds * fps) }, (_, i) => i / fps);
async function video({ times = even(8), seconds = 8, sound = seconds, webm = false, ...format } = {}) {
  const output = new Output({ format: webm ? new WebMOutputFormat(format) : new Mp4OutputFormat(format), target: new BufferTarget() });
  const pictures = new EncodedVideoPacketSource(webm ? "vp9" : "avc"), sounds = sound && new EncodedAudioPacketSource(webm ? "opus" : "aac");
  output.addVideoTrack(pictures);
  if (sounds) output.addAudioTrack(sounds);
  await output.start();
  const nal = new Uint8Array(600).fill(128);
  new DataView(nal.buffer).setUint32(0, 596);
  let n = 0;
  const hear = async until => {
    for (; sounds && n * BLOCK / RATE < Math.min(until, sound); n++)
      await sounds.add(new EncodedPacket(new Uint8Array(90).fill(7), "key", n * BLOCK / RATE, BLOCK / RATE), { decoderConfig: webm ? OPUS : AAC });
  };
  for (const [i, at] of times.entries()) {
    const key = i % FPS === 0, data = nal.slice();
    data[4] = key ? 0x65 : 0x41;
    await hear(at);
    await pictures.add(new EncodedPacket(data, key ? "key" : "delta", at, (times[i + 1] ?? seconds) - at), { decoderConfig: webm ? VP9 : AVC });
  }
  await hear(Infinity);
  await output.finalize();
  return Buffer.from(output.target.buffer);
}
const file = bytes => new File([bytes], "talk.mp4", { type: "video/mp4" });
test("audio tools reject missing sound in an MP4 but can use a complete track when only pictures are missing", async () => {
  const whole = await video({ sound: 3 });
  for (const [fraction, expected] of [[1, null], [0.8, null], [0.2, INCOMPLETE_AUDIO]]) {
    const copy = file(whole.subarray(0, Math.floor(whole.length * fraction)));
    assert.equal(await recordingHeaderProblem(copy), expected, `header, ${fraction}`);
    assert.equal(await recordingProblem(await copy.arrayBuffer()), expected, `full read, ${fraction}`);
    assert.equal(await cutShort(copy), fraction < 1, `video, ${fraction}`);
  }
});

test("WRD-5 a half-copied phone recording, with its index at the end, is called incomplete", async () => {
  const last = await video({ fastStart: false }), first = await video();
  assert.ok(find(last, "moov") > find(last, "mdat") && find(first, "moov") < find(first, "mdat"));
  for (const [whole, name] of [[last, "index last"], [first, "index first"]]) for (const [fraction, expected] of [[1, null], [0.5, INCOMPLETE_AUDIO]]) {
    const bytes = whole.subarray(0, Math.floor(whole.length * fraction));
    const copy = new File([bytes], "memo.m4a", { type: "audio/mp4" });
    assert.equal(await recordingHeaderProblem(copy), expected, `header, ${name}, ${fraction}`);
    assert.equal(await recordingProblem(await copy.arrayBuffer()), expected, `full read, ${name}, ${fraction}`);
  }
});

// `length` in seconds, or what the person reads instead.
const opened = (bytes, open = openVideo) => open(file(bytes)).then(({ input, length }) => (input.dispose(), length), error => error);
const refused = (error, what) => {
  assert.ok(error instanceof Error, `${what}: opened as a ${error} second video`);
  assert.deepEqual([error.plain, error.code], [true, "unsupported_format"], what);
  assert.match(error.message, /^The end of this video is missing\. Copy or download it again/, what);
};
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 0.1, `${what}: ${actual} is not ${expected}`);
const find = (bytes, type, from = 0) => bytes.indexOf(type, from, "latin1") - 4;
const patched = (bytes, change) => (change(bytes = Buffer.from(bytes)), bytes);

test("reserving space does not make a missing compressed sample complete", async () => {
  const whole = await video();
  for (const from of [find(whole, "mdat") + 8, Math.floor(whole.length * 0.7)]) {
    const pending = file(patched(whole, bytes => bytes.fill(0, from)));
    assert.equal(pending.size, whole.length);
    assert.equal(await cutShort(pending), true);
    assert.equal(await recordingHeaderProblem(pending), INCOMPLETE_AUDIO);
    assert.equal(await recordingProblem(await pending.arrayBuffer()), INCOMPLETE_AUDIO);
  }
  const short = await video({ sound: 2 });
  const missingPictures = file(patched(short, bytes => bytes.fill(0, Math.floor(bytes.length * 0.8))));
  assert.equal(await cutShort(missingPictures), true);
  assert.equal(await recordingHeaderProblem(missingPictures), null);
  // Uncompressed silence can be all zeroes. Never apply a compressed-frame check to PCM.
  const pcm = patched(whole, bytes => {
    bytes.write("sowt", bytes.indexOf("mp4a"));
    bytes.fill(0, Math.floor(bytes.length * 0.7));
  });
  assert.equal(await recordingHeaderProblem(file(pcm)), null);
});

const uneven = even(8).filter((_, i) => i % 7 === 0 || i % 50 < 9);
const WHOLE = {
  "index at the front": {},
  "index at the end": { fastStart: false },
  "in fragments": { fastStart: "fragmented", minimumFragmentDuration: 1 },
  "uneven frame rate": { times: uneven },
  "one picture held for eight seconds": { times: [0] },
  "a picture every three seconds": { times: [0, 3, 6] },
  "sound longer than the picture": { times: even(2) },
  "picture longer than the sound": { sound: 2 },
  "a third of a second": { times: even(0.32), seconds: 0.32 },
  "WebM": { webm: true },
  "live WebM": { webm: true, appendOnly: true },
};

test("every kind of whole video still opens at its full length", async () => {
  for (const [name, options] of Object.entries(WHOLE)) {
    const bytes = await video(options);
    near(await opened(bytes), options.seconds ?? 8, name);
    near(await opened(bytes, openWide), options.seconds ?? 8, name + ", reframed");
  }
  near(await opened(await video({ sound: 0 }), openWide), 8, "no sound track, reframed");
  assert.match((await opened(await video({ sound: 0 }))).message, /no sound/, "a muted video keeps its own message");
});

test("a copy that stopped early is refused wherever it stopped", async () => {
  for (const [name, options] of [...Object.entries(WHOLE), ["no sound track", { sound: 0 }]]) {
    const bytes = await video(options), media = name.includes("end") ? 100 : Math.max(find(bytes, "mdat"), bytes.indexOf("1f43b675", "hex")) + 40;
    for (const part of [0.05, 0.31, 0.5, 0.77, 0.96]) {
      const cut = bytes.subarray(0, Math.floor(media + (bytes.length - media) * part));
      // Past the pictures and sound, a WebM only holds an index that nothing here needs.
      if (options.webm && cut.length > bytes.lastIndexOf("1c53bb6b", undefined, "hex") && !options.appendOnly) continue;
      refused(await opened(cut, openWide), `${name}, ${part}, reframed`);
      if (options.sound !== 0) refused(await opened(cut), `${name}, ${part}`);
    }
  }
});

test("one missing byte of the last picture counts, and a missing index entry does not", async () => {
  const bytes = await video();
  assert.equal(find(bytes, "mdat") > find(bytes, "moov"), true, "the index comes first");
  refused(await opened(bytes.subarray(0, -1)), "one byte short");
  const padded = Buffer.concat([bytes, Buffer.from("00001000" + "66726565", "hex"), Buffer.alloc(20)]);
  near(await opened(padded), 8, "only the empty space after the video was cut");
});

test("a cut inside a fragment's own index counts, and one inside a WebM's closing index does not", async () => {
  const bytes = await video({ fastStart: "fragmented", minimumFragmentDuration: 1 });
  refused(await opened(bytes.subarray(0, find(bytes, "moof", find(bytes, "moof") + 8) + 40)), "cut in the second fragment's index");
  const web = await video({ webm: true }), index = web.lastIndexOf("1c53bb6b", undefined, "hex");
  near(await opened(web.subarray(0, index + 20)), 8, "every picture and sound is there");
});

test("lengths that are off, notes and stray bytes never count against a whole video", async () => {
  const bytes = await video(), long = 3600 * 1000;
  const stated = patched(bytes, b => {
    b.writeUInt32BE(long, find(b, "mvhd") + 8 + 16);
    b.writeUInt32BE(long, find(b, "tkhd") + 8 + 20);
    for (let at = find(b, "mdhd"); at >= 0; at = find(b, "mdhd", at + 8)) b.writeUInt32BE(0x7fffffff, at + 8 + 16);
  });
  near(await opened(stated), 8, "an hour stated for eight seconds");
  // A size that runs past the end, but every picture and sound is there.
  const wide = patched(bytes, b => b.writeUInt32BE(b.readUInt32BE(find(b, "mdat")) + 5000, find(b, "mdat")));
  near(await opened(wide), 8, "a wrong total with nothing missing");
  const note = Buffer.concat([Buffer.from("0000001075756964", "hex"), Buffer.alloc(8, 65)]);
  near(await opened(Buffer.concat([bytes, note])), 8, "a note after the video");
  near(await opened(Buffer.concat([bytes, Buffer.from("camera trailer without a box")])), 8, "stray bytes after the video");
  near(await opened(Buffer.concat([await video({ fastStart: false }), Buffer.alloc(3)])), 8, "padding");
});

test("a list of fragments proves a cut that falls exactly between two of them", async () => {
  const made = await video({ fastStart: "fragmented", minimumFragmentDuration: 1 }), first = find(made, "moof");
  // The writer's own list, at the end, names places that move below.
  const bytes = made.subarray(0, find(made, "mfra"));
  const listed = extra => {
    const list = Buffer.alloc(44);
    list.writeUInt32BE(44, 0);
    list.write("sidx", 4, "latin1");
    list.writeUInt32BE(1, 12);
    list.writeUInt32BE(1000, 16);
    list.writeUInt16BE(1, 30);
    list.writeUInt32BE(bytes.length - first + extra, 32);
    return Buffer.concat([bytes.subarray(0, first), list, bytes.subarray(first)]);
  };
  near(await opened(listed(0)), 8, "whole");
  const whole = listed(0), third = find(whole, "moof", find(whole, "moof", find(whole, "moof") + 8) + 8);
  refused(await opened(whole.subarray(0, third)), "two of eight fragments");
});

test("files that are not videos keep their own message, and a file that cannot be read still says so", async () => {
  for (const [name, bytes] of Object.entries({
    text: Buffer.from("This is a shopping list, not a video.\n".repeat(40)), zeros: Buffer.alloc(5000), tiny: Buffer.from("ab"),
    "EBML and nothing else": Buffer.from("1a45dfa3", "hex"), noise: Buffer.from(Array.from({ length: 4000 }, (_, i) => i * 7919 % 251)),
  })) assert.match((await opened(bytes)).message, /could not be opened/, name);
  const gone = Object.assign(file(await video()), { slice() { throw new DOMException("gone", "NotReadableError"); }, stream() { throw new DOMException("gone", "NotReadableError"); } });
  assert.doesNotMatch((await openVideo(gone).then(() => ({ message: "opened" }), error => error)).message, /missing/);
});

test("nothing is saved from a cut copy, and commands and agents get the same words", async () => {
  const cut = (await video()).subarray(0, 60000);
  for (const work of [exportVideo(file(cut), [[0, 1]]), editRun(file(cut)), reframeRun(file(cut), { mode: "fit" })])
    refused(await work.then(() => "saved", error => error), "save");
});
