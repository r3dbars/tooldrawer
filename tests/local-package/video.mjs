// Video helpers for the package verifier: the video both tools get, whether this
// computer can save one, and a reader for the MP4 that comes out. No
// dependencies outside Node's standard library.
import assert from "node:assert/strict";

// Made by make-edit-video.mjs. Someone says "Quick update before Friday. The launch
// is still on track, um, but I need two more days for testing. [2 s] Um, can we move
// the review to Tuesday?"
export const VIDEO = Object.freeze({
  durationSec: 11.137,
  width: 480,
  height: 270,
  frames: 267,
  fillers: 2,
  pauses: 1,
  // The four spoken lines without the ums. A shorter result has lost words.
  speechSec: 6.83,
  words: ["friday", "launch", "track", "days", "testing", "review", "tuesday"],
});

// Trust the installed copy's encoder probe, not an OS or install path.
// A broken probe is a failure, never evidence of unsupported hardware.
// `video` is the rest of that probe's answer, for the log.
export function videoBlocker(chrome, video) {
  if (chrome === "ready") return null;
  if (chrome === "missing") return { fallback: true, reason: "Google Chrome is not installed here", says: /Google Chrome.*https:\/\/www\.google\.com\/chrome/s };
  if (chrome === "no_mp4") return { reason: "Chrome lacks an MP4 encoder", says: /cannot save an MP4.*Mac or Windows/s };
  throw new Error("Could not determine whether Chrome can save video: " + chrome +
    (video?.reason ? ` (${video.reason} after ${video.ms} ms${video.chromeExit === undefined ? "" : `, Chrome exit code ${video.chromeExit}`})` : ""));
}

// ---------------------------------------------------------------- MP4

function boxes(data, start = 0, end = data.length) {
  const found = [];
  for (let at = start; at < end;) {
    assert.ok(at + 8 <= end, "MP4 box header is cut off");
    let size = data.readUInt32BE(at), head = 8;
    if (size === 1) {
      assert.ok(at + 16 <= end, "MP4 box header is cut off");
      size = Number(data.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = end - at;
    const type = data.toString("latin1", at + 4, at + 8);
    assert.ok(size >= head && at + size <= end, `MP4 box ${type} runs past the end`);
    found.push({ type, start: at + head, end: at + size });
    at += size;
  }
  return found;
}

// Reads an unfragmented MP4 into { brand, durationSec, tracks: [{ kind, codec, durationSec, samples, width, height }] },
// after checking that every sample lies inside the file's media data.
export function parseMp4(data) {
  const top = boxes(data);
  const one = (list, type) => {
    const box = list.find((item) => item.type === type);
    assert.ok(box, `MP4 has no ${type} box`);
    return box;
  };
  const inside = (box) => boxes(data, box.start, box.end);
  assert.equal(top[0]?.type, "ftyp", "File does not start like an MP4");
  const media = top.filter((box) => box.type === "mdat");
  assert.ok(media.length, "MP4 has no media data");

  const tracks = inside(one(top, "moov")).filter((box) => box.type === "trak").map((trak) => {
    const mdia = inside(one(inside(trak), "mdia"));
    const mdhd = one(mdia, "mdhd").start, long = data[mdhd] === 1;
    const timescale = data.readUInt32BE(mdhd + (long ? 20 : 12));
    const handler = data.toString("latin1", one(mdia, "hdlr").start + 8, one(mdia, "hdlr").start + 12);
    const kind = { vide: "video", soun: "audio" }[handler] ?? handler;
    const table = inside(one(inside(one(mdia, "minf")), "stbl"));
    const entry = one(table, "stsd").start + 8; // After the version and the entry count.
    const codec = data.toString("latin1", entry + 4, entry + 8);

    let ticks = 0, samples = 0;
    const stts = one(table, "stts").start;
    for (let i = 0, at = stts + 8; i < data.readUInt32BE(stts + 4); i++, at += 8) {
      samples += data.readUInt32BE(at);
      ticks += data.readUInt32BE(at) * data.readUInt32BE(at + 4);
    }

    const stsz = one(table, "stsz").start, fixed = data.readUInt32BE(stsz + 4);
    assert.equal(data.readUInt32BE(stsz + 8), samples, `The ${kind} track's sample tables disagree`);
    const sizeOf = (i) => fixed || data.readUInt32BE(stsz + 12 + i * 4);
    const wide = table.find((box) => box.type === "co64");
    const offsets = (wide ?? one(table, "stco")).start, chunks = data.readUInt32BE(offsets + 4);
    const stsc = one(table, "stsc").start, runs = data.readUInt32BE(stsc + 4);
    let sample = 0;
    for (let chunk = 0, run = 0; chunk < chunks; chunk++) {
      while (run + 1 < runs && data.readUInt32BE(stsc + 8 + (run + 1) * 12) <= chunk + 1) run++;
      let at = wide ? Number(data.readBigUInt64BE(offsets + 8 + chunk * 8)) : data.readUInt32BE(offsets + 8 + chunk * 4);
      const box = media.find((item) => at >= item.start && at < item.end);
      for (let n = data.readUInt32BE(stsc + 8 + run * 12 + 4); n > 0; n--) at += sizeOf(sample++);
      assert.ok(box && at <= box.end, `The ${kind} track points outside the media data`);
    }
    assert.equal(sample, samples, `The ${kind} track is missing samples`);
    return {
      kind, codec, samples, durationSec: ticks / timescale,
      ...(kind === "video" && { width: data.readUInt16BE(entry + 32), height: data.readUInt16BE(entry + 34) }),
    };
  });
  return { brand: data.toString("latin1", top[0].start, top[0].start + 4), durationSec: Math.max(0, ...tracks.map((track) => track.durationSec)), tracks };
}

// Is this the edited fixture? `fillers` and `pauses` say which cuts were asked for.
// Returns the numbers worth keeping in the report.
export function checkEditedVideo(result, bytes, { fillers = true, pauses = true } = {}) {
  assert.equal(result.tool, "edit-video");
  for (const [name, asked, most] of [["fillerCuts", fillers, VIDEO.fillers], ["pauseCuts", pauses, VIDEO.pauses]]) {
    const count = result[name];
    assert.ok(Number.isInteger(count), `${name} is ${count}`);
    if (asked) assert.ok(count >= 1 && count <= most, `Expected 1 to ${most} ${name}, got ${count}`);
    else assert.equal(count, 0, `${name} must be 0 when that edit is off`);
  }
  assert.ok(Number.isInteger(result.held) && result.held >= 0, `held is ${result.held}`);

  const mp4 = parseMp4(bytes);
  assert.deepEqual(mp4.tracks.map((track) => `${track.kind} ${track.codec}`).sort(), ["audio mp4a", "video avc1"], "Expected one H.264 and one AAC track");
  const [video, audio] = ["video", "audio"].map((kind) => mp4.tracks.find((track) => track.kind === kind));
  assert.deepEqual([video.width, video.height], [VIDEO.width, VIDEO.height], "The picture changed size");
  assert.ok(Math.abs(video.durationSec - audio.durationSec) < 0.25, `Picture ${video.durationSec.toFixed(2)} s and sound ${audio.durationSec.toFixed(2)} s end apart`);

  const { originalDurationSec, durationSec, removedSec } = result;
  assert.ok(Math.abs(originalDurationSec - VIDEO.durationSec) < 0.1, `originalDurationSec ${originalDurationSec}, expected ${VIDEO.durationSec}`);
  assert.ok(Math.abs(mp4.durationSec - durationSec) < 0.15, `durationSec ${durationSec}, but the file lasts ${mp4.durationSec.toFixed(3)} s`);
  assert.ok(Math.abs(originalDurationSec - durationSec - removedSec) < 0.01, `removedSec ${removedSec} is not ${originalDurationSec} - ${durationSec}`);
  // One um lasts 0.4 s. The pause lasts 2 s and keeps a beat.
  const least = (fillers ? 0.2 : 0) + (pauses ? 0.8 : 0);
  assert.ok(removedSec >= least, `Only ${removedSec} s removed, expected at least ${least.toFixed(1)} s`);
  assert.ok(durationSec >= VIDEO.speechSec, `${durationSec} s is shorter than the words alone (${VIDEO.speechSec} s)`);
  // The picture must cover the edit, not be a few frames with long gaps.
  const rate = video.samples / video.durationSec;
  assert.ok(rate > VIDEO.frames / VIDEO.durationSec * 0.8, `Only ${rate.toFixed(1)} frames a second`);
  return { durationSec, removedSec, fillerCuts: result.fillerCuts, pauseCuts: result.pauseCuts, held: result.held };
}

// Is this the fixture made vertical? It has one scene and one person, left of the middle. `layout`
// is what the run should have used. Returns the numbers worth keeping in the report.
export function checkReframedVideo(result, bytes, { layout = "follow", times = 1 } = {}) {
  assert.equal(result.tool, "reframe-video");
  const mp4 = parseMp4(bytes);
  assert.deepEqual(mp4.tracks.map((track) => `${track.kind} ${track.codec}`).sort(), ["audio mp4a", "video avc1"], "Expected one H.264 and one AAC track");
  const [video, audio] = ["video", "audio"].map((kind) => mp4.tracks.find((track) => track.kind === kind));
  assert.deepEqual([video.width, video.height], [720, 1280], "The picture is not 720 x 1280");
  assert.deepEqual([result.width, result.height], [video.width, video.height], "The reported size is not the file's");
  assert.deepEqual([result.originalWidth, result.originalHeight], [VIDEO.width, VIDEO.height], "The original's size is wrong");
  assert.ok(Math.abs(video.durationSec - audio.durationSec) < 0.25, `Picture ${video.durationSec.toFixed(2)} s and sound ${audio.durationSec.toFixed(2)} s end apart`);
  // Nothing is cut, so the length and the frames stay.
  for (const seconds of [result.durationSec, mp4.durationSec]) assert.ok(Math.abs(seconds - times * VIDEO.durationSec) < 0.15 * times, `Lasts ${seconds} s, expected ${times * VIDEO.durationSec}`);
  assert.ok(Math.abs(video.samples - times * VIDEO.frames) <= 3 * times, `${video.samples} frames, expected ${times * VIDEO.frames}`);
  assert.equal(result.layout, layout, "The framing is not the expected kind");
  // A clip played over and over jumps where it starts again, so only one play has a known scene count.
  if (times === 1) assert.deepEqual([result.shots, result.speakerCuts, result.wholePictureScenes], [1, 0, layout === "fit" ? 1 : 0], "The scene counts are wrong");
  return { durationSec: result.durationSec, frames: video.samples, layout, width: video.width, height: video.height };
}

// The edit read back by the transcribe tool: every word is there and the ums that were cut are not.
export function checkEditedWords(text, { fillerCuts }) {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  const lost = VIDEO.words.filter((word) => !words.includes(word));
  assert.deepEqual(lost, [], `The edit lost words: ${text}`);
  const ums = words.filter((word) => /^u+[hm]+$/.test(word)).length;
  assert.ok(ums <= VIDEO.fillers - fillerCuts, `${fillerCuts} fillers were cut, yet ${ums} can be heard: ${text}`);
}
