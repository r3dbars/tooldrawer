// Small readers and writers for the files the surfaces return: 16-bit WAV, PNG and video.
// sharp comes from the tooldrawer package, which the parity run executes anyway. Video is read with
// ffmpeg, a decoder the app does not use, so a file only the browser can open does not pass.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const require = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url));
export const sharp = require("sharp");
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// Float PCM in [-1, 1] to a 16-bit mono WAV, rounded the same way for every case.
export function wavBytes(pcm, rate) {
  const out = Buffer.alloc(44 + pcm.length * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + pcm.length * 2, 4);
  out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), 44 + 2 * i);
  return out;
}

// A PCM WAV's rate, channel count and samples (Int16 values), walking chunks to "data".
export function readWav(bytes) {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") throw Error("Not a WAV file");
  let at = 12, fmt = null;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("ascii", at, at + 4), size = bytes.readUInt32LE(at + 4), start = at + 8;
    if (id === "fmt ") fmt = { format: bytes.readUInt16LE(start), channels: bytes.readUInt16LE(start + 2), rate: bytes.readUInt32LE(start + 4), bits: bytes.readUInt16LE(start + 14) };
    if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw Error("Expected 16-bit PCM");
      const end = Math.min(start + size, bytes.length), samples = new Int16Array((end - start) >> 1);
      for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(start + 2 * i);
      return { rate: fmt.rate, channels: fmt.channels, samples };
    }
    at = start + size + (size & 1);
  }
  throw Error("No data chunk");
}

// Any image sharp reads, as RGBA bytes.
export async function readImage(bytes) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: data };
}

// ---- Video ----
const exec = promisify(execFile);
const HEAR = 16000, WIDE = 160, HIGH = 9, FRAME = WIDE * HIGH * 3;

// A saved video, decoded: its tracks, when each frame shows, every frame as a small RGB picture,
// and the sound as 16 kHz mono (`wav` holds the same sound as a file, for Speech to Text).
export async function readVideo(path) {
  const probe = async (...args) => JSON.parse((await exec("ffprobe", ["-v", "error", "-of", "json", ...args, path], { maxBuffer: 1 << 28 })).stdout);
  const { streams, format } = await probe("-show_entries", "stream=codec_type,codec_name,width,height,sample_rate,channels:format=duration");
  const of = type => streams.filter(s => s.codec_type === type);
  const [video] = of("video"), [audio] = of("audio");
  if (!video || !audio) throw Error("Expected a picture and a sound track");
  const times = (await probe("-select_streams", "v:0", "-show_entries", "frame=pts_time")).frames.map(f => Number(f.pts_time));
  const { stdout: frames } = await exec("ffmpeg", ["-v", "error", "-i", path, "-map", "0:v:0", "-vf", `scale=${WIDE}:${HIGH}:flags=area`,
    "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 30 });
  if (!times.length || frames.length !== times.length * FRAME) throw Error("Could not decode every frame");
  const dir = await mkdtemp(join(tmpdir(), "parity-video-"));
  try {
    // first_pts keeps a sound track that starts late late, instead of moving it to the start.
    await exec("ffmpeg", ["-v", "error", "-i", path, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", String(HEAR), "-c:a", "pcm_s16le", "-bitexact", join(dir, "sound.wav")]);
    const wav = await readFile(join(dir, "sound.wav"));
    return {
      tracks: [streams.length, video.codec_name, video.width, video.height, audio.codec_name, audio.sample_rate, audio.channels].join(" "),
      duration: Number(format.duration), times, frames, wav, samples: readWav(wav).samples,
    };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// The Edit Video input shows its own clock: a light area that grows from CLOCK[0] of the width at
// the start to CLOCK[0] + CLOCK[1] at the end (scripts/parity/inputs.mjs). So each frame of an
// edited copy says which moment of the original it came from, in seconds.
export const CLOCK = Object.freeze([0.05, 0.9]);
export function sourceTimes({ frames, times }, length) {
  const row = 4 * WIDE; // The middle row, whose ends are always light and always dark.
  return times.map((_, n) => {
    const green = i => frames[n * FRAME + 3 * i + 1], light = green(row), dark = green(row + WIDE - 1);
    let sum = 0;
    for (let i = 0; i < WIDE * HIGH; i++) sum += green(i);
    return ((sum / (WIDE * HIGH) - dark) / (light - dark) - CLOCK[0]) / CLOCK[1] * length;
  });
}

// How far (seconds) the edited sound at `at` sits from the original's sound at `from`, and how
// alike the two are there (1 is identical), over 0.3 s of speech and up to 0.2 s either way.
function soundOffset(original, edited, from, at) {
  const n = 0.3 * HEAR, reach = 0.2 * HEAR, a = Math.round(from * HEAR) - n / 2, b = Math.round(at * HEAR) - n / 2;
  let best = { offset: 0, alike: 0 };
  for (let lag = -reach; lag <= reach; lag += 4) {
    let dot = 0, x2 = 1, y2 = 1;
    for (let i = 0; i < n; i++) {
      const x = original[a + i] ?? 0, y = edited[b + lag + i] ?? 0;
      dot += x * y; x2 += x * x; y2 += y * y;
    }
    const alike = dot / Math.sqrt(x2 * y2);
    if (alike > best.alike) best = { offset: lag / HEAR, alike };
  }
  return best;
}

// What is wrong with an edited copy of the Edit Video input, as sentences; none when it is right.
// Surfaces that agree can still agree on a wrong file, so each is held to where the input's parts
// were placed: `gone` and `kept` are spans of the original, `short` is a pause to be shortened.
export function videoProblems(edited, original, { gone, kept, short }) {
  const out = [], { times, duration, samples } = edited, source = sourceTimes(edited, original.samples.length / HEAR);
  const lasts = times.map((t, i) => (times[i + 1] ?? duration) - t);
  const left = ({ start, end }, edge = 0) => source.reduce((sum, t, i) => sum + (t >= start + edge && t <= end - edge ? lasts[i] : 0), 0);
  if (source.some((t, i) => i && t < source[i - 1] - 0.02)) out.push("the picture runs out of order");
  if (Math.abs(samples.length / HEAR - duration) > 0.1 || duration - times.at(-1) > 0.2 || times[0] > 0.05)
    out.push("the picture and the sound do not cover the same time");
  for (const span of gone) if (left(span, 0.1) > 0) out.push(`${span.name} is still in the video`);
  if (left(short) > 0.6) out.push(`the pause still lasts ${left(short).toFixed(2)} s`);
  if (left(short) < 0.1) out.push("the pause left no beat between the words");
  for (const span of kept) {
    if (left(span) < 0.9 * (span.end - span.start)) { out.push(`part of ${span.name} is missing`); continue; }
    const middle = (span.start + span.end) / 2;
    const i = source.reduce((near, t, n) => (Math.abs(t - middle) < Math.abs(source[near] - middle) ? n : near), 0);
    const { offset, alike } = soundOffset(original.samples, samples, source[i], times[i]);
    if (alike < 0.8) out.push(`the sound of ${span.name} does not match the original`);
    else if (Math.abs(offset) > 0.06) out.push(`the sound of ${span.name} is ${Math.round(offset * 1000)} ms off the picture`);
  }
  return out;
}

// The spans videoProblems needs for one case's `edit`, from where the input's parts were placed
// (edit-video.json). The pause to shorten is the one between "days" and the last "um".
export function editSpans(marks, { gone, kept }) {
  const named = names => marks.filter(m => names.includes(m.name));
  return { gone: named(gone), kept: named(kept),
    short: { start: marks.find(m => m.name === "days").end, end: marks.findLast(m => m.name === "um").start } };
}

// What is wrong with the result a command or MCP call reports for its edited video: the paths it was
// given, the file it saved, both lengths and the number of cuts the case expects.
export function reportProblems(json, { input, out, bytes, edited, original, cuts }) {
  const problems = [], near = (a, b, by) => Number.isFinite(a) && Math.abs(a - b) <= by;
  const expect = (ok, field) => { if (!ok) problems.push(`the result's ${field} is wrong (${JSON.stringify(json[field])})`); };
  expect(json.tool === "edit-video", "tool");
  expect(typeof json.inputPath === "string" && resolve(json.inputPath) === resolve(input), "inputPath");
  expect(typeof json.path === "string" && resolve(json.path) === resolve(out), "path");
  expect(json.bytes === bytes.length, "bytes");
  expect(json.sha256 === sha256(bytes), "sha256");
  // AAC pads the end of a file by up to two blocks, so the decoded length can run slightly over.
  expect(near(json.originalDurationSec, original.duration, 0.1), "originalDurationSec");
  expect(near(json.durationSec, edited.duration, 0.1), "durationSec");
  expect(near(json.removedSec, json.originalDurationSec - json.durationSec, 0.02), "removedSec");
  expect(json.fillerCuts === cuts.fillers, "fillerCuts");
  expect(json.pauseCuts === cuts.pauses, "pauseCuts");
  expect(Number.isInteger(json.held) && json.held >= 0, "held");
  return problems;
}

// Both checks on one saved video. `inputs` is the folder that holds the input and its marks. `json`
// is what a command or MCP call returned; a page returns only the file.
export async function editedProblems(c, file, inputs, json) {
  const input = join(inputs, c.input.file), [edited, original] = [await readVideo(file), await readVideo(input)];
  const marks = JSON.parse(await readFile(input.replace(/mp4$/, "json"), "utf8"));
  return [...videoProblems(edited, original, editSpans(marks, c.edit)),
    ...(json ? reportProblems(json, { input, out: file, bytes: await readFile(file), edited, original, cuts: c.edit.cuts }) : [])];
}
