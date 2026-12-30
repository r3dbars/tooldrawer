// Builds the binary inputs for the parity cases at run time. The short ones come from the same
// seeded builders the model benchmark uses (scripts/bench/fixtures.mjs and tool-fixtures.mjs). They
// draw on a canvas and decode audio, so they run in Chrome on a virtual loopback origin with no
// listener, as scripts/bench/run.mjs does. The recording and the video are made with ffmpeg from the
// site's own voice samples. The text PNG is fixed, so a change of system fonts
// cannot change the pixels we compare with the released upscalers.
import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CLOCK, readWav, wavBytes } from "./media.mjs";
import { stereoCleanup } from "./stereo.mjs";
import { sampleTrack, trimPadding } from "../../src/tools/edit-video/sample.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ORIGIN = "http://127.0.0.1:1";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

// In-browser recipes by file name: task and case name in the bench fixtures. A PNG is saved from a
// canvas or data URL, a WAV from Float32 PCM at the fixture's rate as 16-bit mono.
const BROWSER = {
  "transcribe.wav": { task: "transcribe", name: "clean", rate: 16000 },
  "clean-audio.wav": { task: "cleanup", name: "10dB", rate: 48000 },
  "clean-audio-stereo.wav": { task: "cleanup", name: "10dB", rate: 48000, stereo: true },
  "cutout.png": { task: "cutout", name: "striped" },
};

// A Chrome page on the virtual origin that serves the bench's fixture modules and the examples
// they decode, and nothing else on that origin.
async function inputPage(browser) {
  const page = await browser.newPage();
  await page.route(ORIGIN + "/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Parity inputs</title>" });
    if (path === "story.mp4") return route.fulfill({ path: "public/examples/story.mp4" });
    if (/^examples\/speech\/v1\/[a-z0-9_-]+\.mp3$/.test(path)) return route.fulfill({ path: "public/" + path });
    if (/^references\/[a-z0-9-]+\.json$/.test(path)) return route.fulfill({ path: "scripts/bench/" + path });
    // Fixture builders share the panels’ pure modules and import task-specific generators.
    if (/^[a-z0-9-]+\.js$/.test(path) || path === "model-files.json")
      return route.fulfill({ path: "src/tools/" + path });
    if (/^(tasks\/)?[a-z0-9-]+\.mjs$/.test(path))
      return route.fulfill({ path: "scripts/bench/" + path, contentType: "text/javascript" });
    return route.abort();
  });
  await page.goto(ORIGIN);
  return page;
}

async function browserInputs(files) {
  if (!files.length) return {};
  const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
  try {
    const page = await inputPage(browser);
    const out = {};
    for (const file of files) {
      const { task, name, rate, stereo } = BROWSER[file];
      const got = await page.evaluate(async ({ task, name, rate }) => {
        const { fixtures } = await import("/fixtures.mjs");
        const c = (await fixtures(task)).find(x => x.name === name);
        if (!c) throw Error("No fixture " + task + "/" + name);
        if (rate) return Array.from(c.input);
        const url = c.input instanceof HTMLCanvasElement ? c.input.toDataURL("image/png") : c.input;
        return url.split(",")[1];
      }, { task, name, rate });
      if (stereo) out[file] = stereoCleanup(Float32Array.from(got));
      else out[file] = rate ? wavBytes(Float32Array.from(got), rate) : Buffer.from(got, "base64");
    }
    return out;
  } finally {
    await browser.close();
  }
}

// Five of the site's voice samples back to back over faint seeded hiss: 63 seconds, 44.1 kHz, stereo
// or, for Clean Up Audio, mono: the website keeps stereo and the package saves one channel.
const RECORDING = ["am_michael-story", "bf_emma-story", "af_heart-draft", "am_adam-draft", "af_bella-story"];
const recording = pan => async path => {
  const speech = RECORDING.map(name => join(ROOT, "public/examples/speech/v1", name + ".mp3"));
  const joined = speech.map((_, i) => `[${i}:a]aresample=44100,aformat=channel_layouts=mono[s${i}]`).join(";");
  await promisify(execFile)("ffmpeg", ["-v", "error", "-y", ...speech.flatMap(file => ["-i", file]),
    "-filter_complex", `${joined};${speech.map((_, i) => `[s${i}]`).join("")}concat=n=${speech.length}:v=0:a=1[speech];` +
      "anoisesrc=color=pink:amplitude=0.02:sample_rate=44100:seed=101[hiss];" +
      "[speech][hiss]amix=inputs=2:duration=first:normalize=0,pan=" + pan,
    "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", "-map_metadata", "-1", "-bitexact", path]);
};

// The spoken track of Edit Video's own sample (two "ums", a two-second pause) over a picture that
// shows the time: see CLOCK in media.mjs. The colors are close together, so the change across the
// pause is not taken for a new scene. Where each part was placed goes in edit-video.json.
async function talkingVideo(path) {
  const { stdout } = await promisify(execFile)("ffmpeg", ["-v", "error", "-i", join(ROOT, "public/examples/speech/v1/af_heart-draft.mp3"),
    "-ac", "1", "-ar", "24000", "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 1 << 26 });
  const { pcm, sampleRate, marks } = sampleTrack(trimPadding(new Float32Array(new Uint8Array(stdout).buffer)));
  const sound = path.replace(/mp4$/, "wav"), length = pcm.length / sampleRate, size = "s=640x360:r=30:d=" + length;
  await writeFile(sound, wavBytes(pcm, sampleRate));
  await writeFile(path.replace(/mp4$/, "json"), JSON.stringify(marks));
  await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x305070:" + size, "-f", "lavfi", "-i", "color=c=0xa0b0a0:" + size,
    "-i", sound, "-filter_complex", `[0][1]overlay=x='W*(${CLOCK[0]}+${CLOCK[1]}*t/${length})-w':eval=frame:format=yuv420[v]`,
    "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    "-map_metadata", "-1", "-bitexact", path]);
}

// One person at a microphone, left of the middle of a wide picture (the site's own illustration),
// with the same spoken track. The picture stands still, so any moment shows the framing.
async function wideTalk(path) {
  const sound = join(ROOT, "public/examples/speech/v1/af_heart-draft.mp3");
  await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-loop", "1", "-framerate", "30", "-i", join(ROOT, "public/examples/podcast.webp"), "-i", sound,
    "-vf", "scale=640:360:force_original_aspect_ratio=increase,crop=640:360", "-map", "0:v", "-map", "1:a", "-shortest", "-t", "8",
    "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    "-map_metadata", "-1", "-bitexact", path]);
}
// Three distinct visual scenes (3 seconds each) with real speech so Find Video Moments sees
// genuine visual novelty, scene shifts and audio energy rather than a static still image.
async function multiSceneVideo(path) {
  const pics = ["daisy.png", "macaw.webp", "podcast.webp"].map(name => join(ROOT, "public/examples", name));
  const sound = join(ROOT, "public/examples/speech/v1/af_heart-draft.mp3");
  const filter = pics.map((_, i) => `[${i}:v]scale=640:360:force_original_aspect_ratio=increase,crop=640:360,setsar=1,fps=15[v${i}]`).join(";") +
    ";[v0][v1][v2]concat=n=3:v=1:a=0[v]";
  await promisify(execFile)("ffmpeg", ["-v", "error", "-y",
    ...pics.flatMap(pic => ["-loop", "1", "-t", "3", "-framerate", "15", "-i", pic]),
    "-i", sound, "-filter_complex", filter,
    "-map", "[v]", "-map", "3:a", "-t", "9",
    "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    "-map_metadata", "-1", "-bitexact", path]);
}

// Pinned saved authorized inputs that stay outside Git. Missing or altered files fail closed
// rather than synthesizing music at parity run time.
export const PINNED_EXTERNAL_INPUTS = Object.freeze({
  "remove-music.wav": Object.freeze({
    env: "TOOLDRAWER_PARITY_MEDIA_DIR",
    fallbackEnv: "TOOLDRAWER_BENCH_MEDIA_DIR",
    filename: "remove-music-44k.wav",
    bytes: 882044,
    sha256: "a8b1d70e307c88e16c4d482d8ef22691c63bb892d60047d27390108b57f40c92",
    sampleRate: 44100,
    channels: 2,
    provenance: "Saved 5s 44.1 kHz stereo WAV outside Git (cleared public/examples/speech/v1/af_heart-draft.mp3 over stereo bed; see docs/parity.md).",
  }),
});

const SAFE_EXTERNAL_NAME = /^[a-zA-Z0-9._-]+\.(?:wav|mp4|webm|mov|png)$/;

function parseSearchDirs(raw) {
  return String(raw || "")
    .split(delimiter)
    .map(d => d.trim())
    .filter(Boolean)
    .map(d => resolve(d));
}

export async function resolvePinnedExternalInput(file, { env = process.env } = {}) {
  const spec = PINNED_EXTERNAL_INPUTS[file];
  if (!spec) throw Error(`No pinned external parity input declared for ${file}`);
  if (!SAFE_EXTERNAL_NAME.test(spec.filename) || spec.filename.includes("..")) {
    throw Error(`Unsafe external parity filename ${spec.filename} for ${file}`);
  }
  const envNames = [spec.env, ...(spec.fallbackEnv ? [spec.fallbackEnv] : [])];
  const dirs = envNames.flatMap(name => parseSearchDirs(env[name]));
  if (!dirs.length) {
    throw Error(`Missing required external parity fixture for ${file}: set ${envNames.join(" or ")} to a directory containing ${spec.filename} (sha256 ${spec.sha256}).`);
  }
  const sourcePath = dirs.map(d => join(d, spec.filename)).find(p => existsSync(p));
  if (!sourcePath) {
    throw Error(`Missing pinned parity fixture ${spec.filename} for ${file} in ${envNames.join(" / ")} (expected sha256 ${spec.sha256}).`);
  }
  const bytes = await readFile(sourcePath);
  if (bytes.length !== spec.bytes) {
    throw Error(`Byte length mismatch for parity fixture ${spec.filename}: expected ${spec.bytes}, got ${bytes.length}.`);
  }
  const actualSha = sha(bytes);
  if (actualSha !== spec.sha256) {
    throw Error(`SHA-256 mismatch for parity fixture ${spec.filename}: expected ${spec.sha256}, got ${actualSha}.`);
  }
  if (spec.sampleRate || spec.channels) {
    const wav = readWav(bytes);
    if ((spec.sampleRate && wav.rate !== spec.sampleRate) || (spec.channels && wav.channels !== spec.channels)) {
      throw Error(`WAV format mismatch for parity fixture ${spec.filename}: expected ${spec.sampleRate} Hz ${spec.channels} ch, got ${wav.rate} Hz ${wav.channels} ch.`);
    }
  }
  return { sourcePath, bytes, sha256: actualSha, bytesLength: bytes.length, provenance: spec.provenance };
}

const FFMPEG = {
  "recording.mp3": recording("stereo|c0=c0|c1=0.8*c0"),
  "recording-mono.mp3": recording("mono|c0=0.9*c0"),
  "edit-video.mp4": talkingVideo,
  "reframe-video.mp4": wideTalk,
  "find-moments.mp4": multiSceneVideo,
};

// Writes each input file the cases name to <dir> and returns { file: { path, sha256, bytes } }.
export async function buildInputs(files, dir, { env = process.env } = {}) {
  const wanted = [...new Set(files)];
  const made = await browserInputs(wanted.filter(file => BROWSER[file]));
  const out = {};
  for (const file of wanted) {
    const path = join(dir, file);
    if (file === "upscale.png") await writeFile(path, await readFile(new URL("./upscale-text.png", import.meta.url)));
    else if (Object.hasOwn(PINNED_EXTERNAL_INPUTS, file)) {
      const resolved = await resolvePinnedExternalInput(file, { env });
      await writeFile(path, resolved.bytes);
      out[file] = { path, sha256: resolved.sha256, bytes: resolved.bytesLength };
      continue;
    } else if (made[file]) await writeFile(path, made[file]);
    else await FFMPEG[file](path);
    const bytes = await readFile(path);
    out[file] = { path, sha256: sha(bytes), bytes: bytes.length };
  }
  return out;
}
