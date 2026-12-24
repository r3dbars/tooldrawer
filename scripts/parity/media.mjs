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

// Per-frame, full-size YUV differences between two H.264 encoders. Only compare
// files after checking their presentation times. An identical picture has infinite PSNR.
export async function framePsnr(a, b) {
  const { stdout } = await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", a, "-i", b,
    "-filter_complex", "[0:v][1:v]psnr=stats_file=-", "-an", "-f", "null", "-"]);
  return [...stdout.matchAll(/psnr_avg:([\d.]+|inf)\b/g)].map(([, db]) => db === "inf" ? Infinity : Number(db));
}

// One moment of a video as gray levels, scaled to `height` rows.
async function grayAt(path, seconds, height) {
  const { stdout } = await exec("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", path, "-frames:v", "1", "-vf", `scale=-2:${height}:flags=area`,
    "-pix_fmt", "gray", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 26 });
  if (!stdout.length || stdout.length % height) throw Error("Could not decode the picture");
  return { width: stdout.length / height, height, gray: stdout };
}

// Where in the wide picture the tall one was cut from: `middle` across the width (0 left, 1 right),
// and how far the two still differ there (mean difference over 255, 0 is identical).
export function cropOf(wide, tall) {
  let best = { middle: null, error: 1 };
  for (let x = 0; x + tall.width <= wide.width; x++) {
    let sum = 0;
    for (let row = 0; row < tall.height; row += 2) for (let i = 0; i < tall.width; i += 2)
      sum += Math.abs(wide.gray[row * wide.width + x + i] - tall.gray[row * tall.width + i]);
    const error = sum / (Math.ceil(tall.height / 2) * Math.ceil(tall.width / 2)) / 255;
    if (error < best.error) best = { middle: (x + tall.width / 2) / wide.width, error };
  }
  return best;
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

// What is wrong with a vertical copy, as sentences. `crops` is cropOf at a few moments. A squeezed
// picture, the whole picture over a blur and a crop of the wrong place all fail.
export function framingProblems(made, original, crops, { width, height, middle: [from, to] }) {
  const out = [], [count, codec, w, h, sound] = made.tracks.split(" ");
  if (count !== "2" || codec !== "h264" || sound !== "aac") out.push(`it is not an H.264 and AAC video (${made.tracks})`);
  if (Number(w) !== width || Number(h) !== height) out.push(`it is ${w}x${h}, not ${width}x${height}`);
  if (Math.abs(made.duration - original.duration) > 0.1) out.push(`it lasts ${made.duration} s and the original ${original.duration} s`);
  if (Math.abs(made.samples.length / HEAR - made.duration) > 0.1 || made.duration - made.times.at(-1) > 0.2 || made.times[0] > 0.05)
    out.push("the picture and the sound do not cover the same time");
  for (const { middle, error } of crops) {
    if (error > 0.03) out.push("the picture is not an undistorted part of the original");
    else if (middle < from || middle > to) out.push(`the framing misses the person (${middle.toFixed(2)} across)`);
  }
  return [...new Set(out)];
}

// The same for what a command or MCP call reports for one person in one scene.
export function reframeReportProblems(json, { input, out, bytes, made, original }) {
  const problems = [], near = (a, b) => Number.isFinite(a) && Math.abs(a - b) <= 0.1;
  const expect = (ok, field) => { if (!ok) problems.push(`the result's ${field} is wrong (${JSON.stringify(json[field])})`); };
  const [size, before] = [made, original].map(video => video.tracks.split(" ").slice(2, 4).map(Number));
  expect(json.tool === "reframe-video", "tool");
  expect(typeof json.inputPath === "string" && resolve(json.inputPath) === resolve(input), "inputPath");
  expect(typeof json.path === "string" && resolve(json.path) === resolve(out), "path");
  expect(json.bytes === bytes.length, "bytes");
  expect(json.sha256 === sha256(bytes), "sha256");
  ["width", "height"].forEach((field, i) => expect(json[field] === size[i], field));
  ["originalWidth", "originalHeight"].forEach((field, i) => expect(json[field] === before[i], field));
  expect(near(json.durationSec, made.duration), "durationSec");
  if (json.analysisCached !== false) problems.push("it reused an earlier analysis, or did not say");
  for (const [field, value] of Object.entries({ shots: 1, speakerCuts: 0, layout: "follow", wholePictureScenes: 0 })) expect(json[field] === value, field);
  return problems;
}

export async function reframedProblems(c, file, inputs, json) {
  const input = join(inputs, c.input.file), [made, original] = [await readVideo(file), await readVideo(input)], crops = [];
  for (const part of [0.05, 0.5, 0.9]) {
    const at = part * original.duration;
    crops.push(cropOf(await grayAt(input, at, 180), await grayAt(file, at, 180)));
  }
  return [...framingProblems(made, original, crops, c.framing),
    ...(json ? reframeReportProblems(json, { input, out: file, bytes: await readFile(file), made, original }) : [])];
}

// The check for each video tool's saved file.
async function captionProblems(c, file, inputs, json) {
  const original = await readVideo(join(inputs, c.input.file)), made = await readVideo(file);
  const problems = [];
  if (made.tracks !== original.tracks || Math.abs(made.duration - original.duration) > 0.1 ||
      made.times.length !== original.times.length) problems.push("Captioning changed the tracks, duration or frame count");
  if (!made.samples.length || made.frames.equals(original.frames)) problems.push("Missing sound or unchanged picture");
  const bytes = await readFile(file);
  if (!json || !(json.wordCount > 0) || json.bytes !== bytes.length || json.sha256 !== sha256(bytes) ||
      !Number.isFinite(json.durationSec) || Math.abs(json.durationSec - made.duration) > 0.1) problems.push("Caption receipt does not describe the saved video");
  return problems;
}

export const savedVideoProblems = (c, ...rest) =>
  (c.tool === "add-captions" ? captionProblems : c.framing ? reframedProblems : editedProblems)(c, ...rest);

// Output sanity checks for Find Video Moments, Identify Speakers and Remove Background Music,
// shared between browser saves (parity.spec.mjs) and package saves (package.mjs).
export async function findMomentsProblems(file, json) {
  const problems = [];
  const bytes = await readFile(file);
  let data;
  try { data = JSON.parse(bytes.toString("utf8")); } catch { return ["saved file is not valid JSON"]; }
  if (data?.tool !== "find-moments") problems.push(`unexpected tool (${JSON.stringify(data?.tool)})`);
  if (data?.mode !== "highlights") problems.push(`unexpected mode (${JSON.stringify(data?.mode)})`);
  if (!(data?.durationSec > 0)) problems.push(`invalid durationSec (${JSON.stringify(data?.durationSec)})`);
  if (!(data?.sampledFrames > 0)) problems.push(`invalid sampledFrames (${JSON.stringify(data?.sampledFrames)})`);
  if (!Array.isArray(data?.moments) || !data.moments.length) problems.push("saved no moments");
  else for (const m of data.moments) {
    if (!Number.isFinite(m.start) || !Number.isFinite(m.end) || m.start < 0 || m.end <= m.start || m.end > data.durationSec + 0.05) {
      problems.push(`moment #${m.rank} has out-of-range bounds (${m.start}-${m.end}s)`);
    }
    if (!Number.isFinite(m.peakSec) || m.peakSec < m.start - 0.05 || m.peakSec > m.end + 0.05) {
      problems.push(`moment #${m.rank} peakSec (${m.peakSec}) lies outside range`);
    }
    if (!Number.isFinite(m.score)) problems.push(`moment #${m.rank} has non-finite score`);
  }
  if (json) {
    if (json.tool !== "find-moments") problems.push(`receipt tool is wrong (${JSON.stringify(json.tool)})`);
    if (json.bytes !== bytes.length) problems.push(`receipt bytes (${json.bytes}) != file bytes (${bytes.length})`);
    if (json.sha256 !== sha256(bytes)) problems.push("receipt sha256 does not match saved file");
    if (json.indexCached !== false) problems.push("it reused an earlier index cache, or did not say");
  }
  return problems;
}

export async function identifySpeakersProblems(file, json) {
  const problems = [];
  const bytes = await readFile(file);
  let data;
  try { data = JSON.parse(bytes.toString("utf8")); } catch { return ["saved file is not valid JSON"]; }
  if (!(data?.durationSec > 0)) problems.push(`invalid durationSec (${JSON.stringify(data?.durationSec)})`);
  if (!Array.isArray(data?.speakers) || !data.speakers.length) problems.push("saved no speakers");
  else if (data.speakerCount !== data.speakers.length) problems.push(`speakerCount (${data.speakerCount}) != speakers.length (${data.speakers.length})`);
  const speakerIds = new Set((data?.speakers ?? []).map(s => s.id));
  if (!Array.isArray(data?.turns) || !data.turns.length) problems.push("saved no turns");
  else for (const t of data.turns) {
    if (!speakerIds.has(t.speakerId)) problems.push(`turn ${t.id} references unknown speaker ${JSON.stringify(t.speakerId)}`);
    if (!Number.isFinite(t.start) || !Number.isFinite(t.end) || t.start < 0 || t.end <= t.start || t.end > data.durationSec + 0.05) {
      problems.push(`turn ${t.id} has out-of-range bounds (${t.start}-${t.end}s)`);
    }
  }
  if (json) {
    if (json.tool !== "identify-speakers") problems.push(`receipt tool is wrong (${JSON.stringify(json.tool)})`);
    if (json.bytes !== bytes.length) problems.push(`receipt bytes (${json.bytes}) != file bytes (${bytes.length})`);
    if (json.sha256 !== sha256(bytes)) problems.push("receipt sha256 does not match saved file");
  }
  return problems;
}

export async function removeMusicProblems(file, json) {
  const problems = [];
  const bytes = await readFile(file);
  let wav;
  try { wav = readWav(bytes); } catch (e) { return ["saved file is not a valid 16-bit WAV: " + e.message]; }
  if (wav.rate !== 44100 || wav.channels !== 2) problems.push(`expected 44100 Hz stereo WAV, got ${wav.rate} Hz ${wav.channels} ch`);
  const duration = wav.samples.length / (wav.rate * wav.channels);
  if (!(duration > 1)) problems.push(`WAV too short (${duration.toFixed(3)} s)`);
  let sumSq = 0;
  for (let i = 0; i < wav.samples.length; i++) sumSq += (wav.samples[i] / 32768) ** 2;
  const rms = wav.samples.length ? Math.sqrt(sumSq / wav.samples.length) : 0;
  if (!(rms > 0.001)) problems.push(`saved WAV is silent (rms=${rms.toFixed(6)})`);
  if (json) {
    if (json.tool !== "remove-music") problems.push(`receipt tool is wrong (${JSON.stringify(json.tool)})`);
    if (json.bytes !== bytes.length) problems.push(`receipt bytes (${json.bytes}) != file bytes (${bytes.length})`);
    if (json.sha256 !== sha256(bytes)) problems.push("receipt sha256 does not match saved file");
    if (json.sampleRate !== 44100 || json.channels !== 2) problems.push(`receipt audio format is wrong (${json.sampleRate} Hz ${json.channels} ch)`);
  }
  return problems;
}
