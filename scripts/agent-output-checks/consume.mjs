// Independent consumers for the small, known fixtures in run.mjs.
// Decode the saved bytes without importing ToolDrawer's readers or relying on receipts.
import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";

export function fingerprint(path, expected) {
  assert.ok(lstatSync(path).isFile(), "Expected a regular file");
  const bytes = readFileSync(path);
  assert.ok(bytes.length, "Empty file");
  const actual = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (expected) {
    assert.equal(actual.bytes, expected.bytes, "Wrong file length");
    assert.equal(actual.sha256, expected.sha256, "Wrong file digest");
  }
  return actual;
}

// A host that follows the resource link must open the same file a client
// using the compact text or structured receipt would open.
export function linkedFile(reply, path) {
  const { content, structuredContent } = reply;
  assert.deepEqual(JSON.parse(content.find(c => c.type === "text").text), structuredContent);
  const links = content.filter(c => c.type === "resource_link");
  assert.equal(links.length, 1, "Expected one saved resource");
  const [link] = links;
  const type = { ".png": "image/png", ".wav": "audio/wav", ".mp4": "video/mp4", ".srt": "application/x-subrip", ".vtt": "text/vtt" };
  assert.equal(link.mimeType, type[extname(path)], "Wrong media type");
  assert.equal(link.name, basename(path));
  assert.equal(link.size, structuredContent.bytes);
  const local = fileURLToPath(link.uri);
  assert.equal(local, path, "Resource points to a different file");
  return local;
}

export function ffmpeg(...args) {
  return execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-xerror", ...args],
    { timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
}

function probe(file) {
  return JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format",
    "-of", "json", file], { timeout: 15000 }));
}

export function tile(file, scale) {
  const side = 7 * scale;
  const [stream] = probe(file).streams;
  assert.deepEqual([stream.codec_name, stream.width, stream.height], ["png", side, side]);
  const pixels = ffmpeg("-i", file, "-pix_fmt", "rgba", "-f", "rawvideo", "-");
  assert.equal(pixels.length, side * side * 4);
  const sample = n => n === 0 ? 0 : n === 6 ? side - 1 : n * scale + Math.floor(scale / 2);
  let outline = 0, center = 255;
  for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
    const i = 4 * (sample(y) * side + sample(x));
    const edge = Math.min(x, y, 6 - x, 6 - y);
    assert.ok(edge === 0 ? pixels[i + 3] < 8 : pixels[i + 3] > 200, "Wrong tile opacity");
    const rgb = pixels.subarray(i, i + 3);
    if (edge === 1) outline = Math.max(outline, ...rgb);
    if (edge > 1) center = Math.min(center, ...rgb);
  }
  assert.ok(center >= 240 && center - outline >= 10, "Lost tile detail");
  return { side, outline, center };
}

// The cut sheet has a clear exterior and interior window, a blue panel and
// a translucent orange panel. Composite in a second application, not sharp.
export function transparency(file, scale) {
  const width = 32 * scale, height = 24 * scale;
  const [track] = probe(file).streams;
  assert.deepEqual([track.codec_name, track.width, track.height, track.pix_fmt], ["png", width, height, "rgba"]);
  const rgba = ffmpeg("-i", file, "-pix_fmt", "rgba", "-f", "rawvideo", "-");
  assert.equal(rgba.length, width * height * 4);
  const composites = [0, 255].map(bg => ffmpeg("-f", "lavfi", "-i",
    "color=" + (bg ? "white" : "black") + ":s=" + width + "x" + height,
    "-i", file, "-filter_complex", "overlay=format=rgb", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"));
  const samples = {};
  for (const [name, x, y, alpha, color] of [
    ["outside", 1, 1, 0], ["hole", 10, 12, 0], ["blue", 6, 6, 255, [32, 96, 208]],
    ["orange", 22, 12, 96, [232, 112, 32]],
  ]) {
    const at = Math.floor((y + 0.5) * scale) * width + Math.floor((x + 0.5) * scale);
    const opacity = rgba[4 * at + 3];
    assert.ok(Math.abs(opacity - alpha) <= 2, "Wrong opacity in " + name);
    const rgb = composites.map((pixels, i) => {
      const sample = [...pixels.subarray(3 * at, 3 * at + 3)];
      assert.equal(sample.length, 3);
      for (const [k, value] of sample.entries()) {
        const expected = (color?.[k] ?? 0) * alpha / 255 + i * (255 - alpha);
        assert.ok(Math.abs(value - expected) <= (alpha && scale > 1 ? 16 : 2), "Wrong composite in " + name);
      }
      return sample;
    });
    samples[name] = { opacity, black: rgb[0], white: rgb[1] };
  }
  // Check the whole silhouette too. Each original pixel covers a square in
  // the enlarged image. A smooth edge can share opacity with its neighbors.
  let error = 0;
  for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
    const clear = x < 4 || x >= 28 || y < 4 || y >= 20 || (x >= 8 && x < 13 && y >= 9 && y < 16);
    const expected = clear ? 0 : x < 16 ? 255 : 96;
    let sum = 0;
    for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) {
      const at = (y * scale + j) * width + x * scale + i;
      const alpha = rgba[4 * at + 3];
      sum += alpha;
      for (let c = 3 * at; c < 3 * at + 3; c++) {
        const difference = composites[1][c] - composites[0][c];
        assert.ok(Math.abs(difference - (255 - alpha)) <= 2, "Composite disagrees with alpha channel");
      }
    }
    const delta = Math.abs(sum / (scale * scale) - expected);
    assert.ok(delta <= (scale === 1 ? 0 : 64), "Wrong transparent shape");
    error += delta;
  }
  samples.meanAlphaError = error / (32 * 24);
  assert.ok(samples.meanAlphaError <= 10, "Too much opacity lost or added");
  return samples;
}

export function audio(file, rate = 48000, channels = 1, seconds) {
  const { streams, format } = probe(file);
  const track = streams.find(s => s.codec_type === "audio");
  assert.ok(track && Math.abs(Number(track.start_time ?? 0)) < 0.03, "Missing or delayed audio");
  assert.deepEqual([Number(track.sample_rate), track.channels], [rate, channels], "Wrong audio rate or channel count");
  if (file.endsWith(".wav")) {
    assert.deepEqual([format.format_name, track.codec_name], ["wav", "pcm_s16le"]);
    const wav = readFileSync(file);
    assert.equal(wav.readUInt32LE(4), wav.length - 8, "Wrong RIFF size");
    assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(wav.readUInt32LE(28), rate * channels * 2, "Wrong WAV byte rate");
    assert.equal(wav.readUInt16LE(32), channels * 2, "Wrong WAV frame size");
    // FFmpeg may put a LIST chunk between fmt and data. Locate the actual
    // payload before checking its size on the source clock, before resampling.
    let at = 12;
    while (at + 8 <= wav.length && wav.toString("ascii", at, at + 4) !== "data") {
      const size = wav.readUInt32LE(at + 4);
      at += 8 + size + (size & 1);
    }
    assert.ok(at + 8 <= wav.length, "Missing WAV data");
    const size = wav.readUInt32LE(at + 4);
    assert.equal(size, wav.length - at - 8, "Wrong WAV data size");
    assert.equal(track.duration_ts * channels * 2, size, "Wrong WAV sample count");
    if (seconds !== undefined) assert.equal(size, seconds * rate * channels * 2, "Wrong WAV duration");
  } else assert.equal(track.codec_name, "aac");
  const bytes = ffmpeg("-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "s16le", "-");
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
}

// Compare both sentences at the same sample offsets. Silence, replacement,
// a truncated tail or an audio shift can all survive a duration-only check.
export function compareAudio(source, result, tolerance = 0) {
  assert.ok(Math.abs(source.length - result.length) <= tolerance && source.length === 7 * 16000, "Wrong audio length");
  return [[0, 3.5], [3.5, 7]].map(([start, end]) => {
    let a = 0, b = 0, dot = 0;
    for (let i = start * 16000; i < end * 16000; i++) {
      const x = source[i], y = result[i] ?? 0;
      a += x * x;
      b += y * y;
      dot += x * y;
    }
    const correlation = dot / Math.sqrt(a * b);
    assert.ok(correlation > 0.8 && b > a * 0.1 && b < a * 4, "Speech content or timing changed");
    return correlation;
  });
}

export function readCues(file) {
  assert.equal(probe(file).format.format_name, file.endsWith(".vtt") ? "webvtt" : "srt");
  // Let an external subtitle consumer decode both cue text and timestamps.
  const bytes = ffmpeg("-i", file, "-map", "0:s:0", "-f", "webvtt", "-");
  const vtt = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  const [header, ...blocks] = vtt.split(/\r?\n\r?\n/);
  assert.equal(header, "WEBVTT");
  const seconds = stamp => stamp.split(":").reduce((n, part) => 60 * n + Number(part), 0);
  return blocks.map(block => {
    const [line, ...words] = block.split(/\r?\n/);
    const [start, end] = line.split(" --> ").map(seconds);
    assert.ok(start >= 0 && end > start && Number.isFinite(end), "Invalid cue time");
    return { start, end, text: words.join(" ") };
  });
}

export function captionPixels(file, cue) {
  const frames = ffmpeg("-i", file, "-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-");
  const size = 320 * 180 * 3;
  assert.equal(frames.length, 48 * size);
  const visible = Array.from({ length: 48 }, (_, i) => frames.subarray(i * size, (i + 1) * size).some(v => v > 180));
  const first = visible.indexOf(true), end = visible.lastIndexOf(true) + 1;
  assert.ok(first > 0 && end < 48 && visible.slice(first, end).every(Boolean), "Missing or interrupted caption");
  assert.ok(Math.abs(first / 24 - cue.start) <= 2 / 24 &&
    Math.abs(end / 24 - cue.end - 0.16) <= 2 / 24, "Wrong caption interval");
  return createHash("sha256").update(frames).digest("hex");
}

export function subtitles(file) {
  // Imports can use other encodings. Transcribe always promises UTF-8 on disk,
  // even if FFmpeg would automatically convert a different encoding for us.
  const bytes = readFileSync(file);
  assert.ok(isUtf8(bytes) && !bytes.includes(0), "Expected UTF-8 subtitles");
  const cues = readCues(file);
  assert.equal(cues.length, 2, "Expected both sentences");
  return cues.map(({ start, end, text: original }, i) => {
    const text = original.toLowerCase().trim().replace(/[.?!,]+$/, "");
    assert.equal(text, ["a red kite flew across the sky", "i could hear the ocean"][i], "Wrong subtitle words");
    assert.ok(start < end && start >= 0.7 && end <= 6.4, "Cue outside speech");
    return { start, end };
  });
}

export function checkTiming(cues, speech, transitions) {
  assert.equal(transitions.length, 4, "Expected two distinct caption intervals");
  assert.ok(cues[0].end < cues[1].start, "Overlapping captions");
  for (const [i, { start, end }] of cues.entries()) {
    // The classic renderer holds the last word for 160 ms. Allow three frames.
    assert.ok(Math.abs(transitions[2 * i] - start) <= 3 / 24 &&
      Math.abs(transitions[2 * i + 1] - end - 0.16) <= 3 / 24, "Caption pixels out of sync");
    const from = i ? 3.5 : 0, to = i ? 7 : 3.5;
    const segment = speech.subarray(from * 16000, to * 16000);
    const loud = n => Math.abs(n) > 600;
    const first = segment.findIndex(loud), last = segment.findLastIndex(loud);
    assert.ok(first >= 0 && Math.abs(start - from - first / 16000) < 0.4 &&
      Math.abs(end - from - last / 16000) < 0.4, "Cue out of sync with speech");
  }
}

export function checkFrame(frame, n) {
  // Four different corners distinguish a wrong turn (including 180°) from
  // reflection or cropping, even if the dimensions and duration are right.
  for (const [x, y, value] of [[10, 10, 48], [169, 10, 112], [10, 309, 176], [169, 309, 240]]) {
    assert.ok(Math.abs(frame[y * 180 + x] - value) <= 10, "Wrong picture orientation");
  }
  assert.equal(frame[10 * 180 + 90] > 180, n >= 84, "Wrong picture timeline");
}

export function soundHash(file) {
  return ffmpeg("-i", file, "-map", "0:a:0", "-c", "copy", "-f", "hash", "-").toString().trim();
}

// A normal average rate and frame count can hide uneven presentation times.
export function checkFrameTimes(frames) {
  assert.equal(frames.length, 7 * 24);
  for (const [n, frame] of frames.entries()) {
    assert.ok(Math.abs(Number(frame.best_effort_timestamp_time) - n / 24) < 0.0001, "Wrong frame presentation time");
  }
}

export function video(file, clean, cues, { rotation = 0, scale = 1, rate = 44100 } = {}) {
  const { streams, format } = probe(file);
  assert.ok(format.format_name.split(",").includes("mp4") && format.tags.major_brand !== "qt  ");
  const track = streams.find(s => s.codec_type === "video");
  const angle = track.side_data_list?.find(d => d.rotation !== undefined)?.rotation ?? 0;
  assert.equal((angle + 360) % 360, (rotation + 360) % 360, "Wrong display rotation");
  const swap = Math.abs(rotation) === 90;
  assert.deepEqual([track.codec_name, track.width, track.height, track.avg_frame_rate, Number(track.start_time)],
    ["h264", (swap ? 320 : 180) * scale, (swap ? 180 : 320) * scale, "24/1", 0]);
  assert.ok(Math.abs(Number(track.duration) - 7) < 0.001, "Wrong picture duration");
  checkFrameTimes(JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", file], { timeout: 15000 })).frames);
  const decoded = audio(file, rate);
  const correlation = compareAudio(clean, decoded, 512); // AAC tail padding
  // Decode every picture once. An fps filter could silently fill dropped frames.
  const frames = ffmpeg("-i", file, "-map", "0:v:0", "-fps_mode", "passthrough", ...(scale === 1 ? [] : ["-vf", "scale=180:320"]),
    "-pix_fmt", "gray", "-f", "rawvideo", "-");
  const size = 180 * 320;
  assert.equal(frames.length, size * 24 * 7);
  const transitions = [];
  let visible = false;
  for (let n = 0; n < 24 * 7; n++) {
    const frame = frames.subarray(n * size, (n + 1) * size);
    checkFrame(frame, n);
    const ink = frame.subarray(180 * 32, size - 180 * 32).filter(value => value > 180).length > 20;
    if (ink !== visible) transitions.push(n / 24);
    visible = ink;
  }
  if (cues) checkTiming(cues, decoded, transitions);
  else assert.deepEqual(transitions, [], "Unexpected overlay on input");
  return { frames: frames.length / size, transitions, correlation, rotation, rate,
    picture: createHash("sha256").update(frames).digest("hex"), audio: soundHash(file) };
}
