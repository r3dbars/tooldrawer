// Builds the binary inputs for the parity cases at run time. The short ones come from the same
// seeded builders the model benchmark uses (scripts/bench/fixtures.mjs and tool-fixtures.mjs). They
// draw on a canvas and decode audio, so they run in Chrome on a virtual loopback origin with no
// listener, as scripts/bench/run.mjs does. The recording is made with ffmpeg from the site's own
// voice samples. Nothing is stored in Git; every file is written under the run's own folder.
import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { wavBytes } from "./media.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ORIGIN = "http://127.0.0.1:1";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

// In-browser recipes by file name: task and case name in the bench fixtures. A PNG is saved from a
// canvas or data URL, a WAV from Float32 PCM at the fixture's rate as 16-bit mono.
const BROWSER = {
  "transcribe.wav": { task: "transcribe", name: "clean", rate: 16000 },
  "clean-audio.wav": { task: "clean-audio", name: "10dB", rate: 48000 },
  "cutout.png": { task: "cutout", name: "striped" },
  "upscale.png": { task: "upscale", name: "text" },
};

// A Chrome page on the virtual origin that serves the bench's fixture modules and the examples
// they decode, and nothing else on that origin.
async function inputPage(browser) {
  const page = await browser.newPage();
  await page.route(ORIGIN + "/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Parity inputs</title>" });
    // /verified-import.js imports this shared, side-effect-free reason mapper.
    if (path === "telemetry/fallback.js") return route.fulfill({ path: "src/telemetry/fallback.js" });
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
      const { task, name, rate } = BROWSER[file];
      const got = await page.evaluate(async ({ task, name, rate }) => {
        const { fixtures } = await import("/fixtures.mjs");
        const c = (await fixtures(task)).find(x => x.name === name);
        if (!c) throw Error("No fixture " + task + "/" + name);
        if (rate) return Array.from(c.input);
        const url = c.input instanceof HTMLCanvasElement ? c.input.toDataURL("image/png") : c.input;
        return url.split(",")[1];
      }, { task, name, rate });
      out[file] = rate ? wavBytes(Float32Array.from(got), rate) : Buffer.from(got, "base64");
    }
    return out;
  } finally {
    await browser.close();
  }
}

// Five of the site's voice samples back to back over faint seeded hiss: 63 seconds, stereo, 44.1 kHz.
const RECORDING = ["am_michael-story", "bf_emma-story", "af_heart-draft", "am_adam-draft", "af_bella-story"];
async function recording(path) {
  const speech = RECORDING.map(name => join(ROOT, "public/examples/speech/v1", name + ".mp3"));
  const joined = speech.map((_, i) => `[${i}:a]aresample=44100,aformat=channel_layouts=mono[s${i}]`).join(";");
  await promisify(execFile)("ffmpeg", ["-v", "error", "-y", ...speech.flatMap(file => ["-i", file]),
    "-filter_complex", `${joined};${speech.map((_, i) => `[s${i}]`).join("")}concat=n=${speech.length}:v=0:a=1[speech];` +
      "anoisesrc=color=pink:amplitude=0.02:sample_rate=44100:seed=101[hiss];" +
      "[speech][hiss]amix=inputs=2:duration=first:normalize=0,pan=stereo|c0=c0|c1=0.8*c0",
    "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", "-map_metadata", "-1", "-bitexact", path]);
}

// Writes each input file the cases name to <dir> and returns { file: { path, sha256, bytes } }.
export async function buildInputs(files, dir) {
  const wanted = [...new Set(files)];
  const made = await browserInputs(wanted.filter(file => BROWSER[file]));
  const out = {};
  for (const file of wanted) {
    const path = join(dir, file);
    if (made[file]) await writeFile(path, made[file]);
    else await recording(path);
    const bytes = await readFile(path);
    out[file] = { path, sha256: sha(bytes), bytes: bytes.length };
  }
  return out;
}
