// Builds the binary inputs for the parity cases at run time, from the same seeded builders the
// model benchmark uses (scripts/bench/fixtures.mjs and tool-fixtures.mjs). They draw on a canvas
// and decode audio, so they run in Chrome on a virtual loopback origin with no listener, as
// scripts/bench/run.mjs does. The package-only image cases are made with sharp. Nothing is stored
// in Git; every file is written under the run's own folder.
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sharp, wavBytes } from "./media.mjs";
import { SEEDED_CASES, SEED } from "./seeded.mjs";

const ORIGIN = "http://127.0.0.1:1";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

// In-browser recipes: task and case name in the bench fixtures, and how to save the input.
//   png  a canvas or data URL, saved as PNG
//   wav  Float32 PCM at the fixture's rate, saved as 16-bit mono WAV
const BROWSER = {
  transcribe: { task: "transcribe", name: "clean", kind: "wav", rate: 16000 },
  "clean-audio": { task: "clean-audio", name: "10dB", kind: "wav", rate: 48000 },
  cutout: { task: "cutout", name: "striped", kind: "png" },
  upscale: { task: "upscale", name: "text", kind: "png" },
  extract: { task: "ocr", name: "invoice-1", kind: "png" },
};

// A Chrome page on the virtual origin that serves the bench's fixture modules, the examples
// they decode and the parity page builders, and nothing else on that origin.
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
    if (path !== "seeded-page.mjs" && /^(tasks\/)?[a-z0-9-]+\.mjs$/.test(path))
      return route.fulfill({ path: "scripts/bench/" + path, contentType: "text/javascript" });
    if (path === "seeded-page.mjs") return route.fulfill({ path: "scripts/parity/seeded-page.mjs", contentType: "text/javascript" });
    return route.abort();
  });
  await page.goto(ORIGIN);
  return page;
}
const launch = () => chromium.launch({ channel: "chrome", args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });

async function browserInputs(tools) {
  const wanted = tools.filter(t => BROWSER[t]);
  if (!wanted.length) return {};
  const browser = await launch();
  try {
    const page = await inputPage(browser);
    const out = {};
    for (const tool of wanted) {
      const { task, name, kind } = BROWSER[tool];
      const got = await page.evaluate(async ({ task, name, kind }) => {
        const { fixtures } = await import("/fixtures.mjs");
        const c = (await fixtures(task)).find(x => x.name === name);
        if (!c) throw Error("No fixture " + task + "/" + name);
        if (kind === "wav") return { pcm: Array.from(c.input) };
        const url = c.input instanceof HTMLCanvasElement ? c.input.toDataURL("image/png") : c.input;
        return { png: url.split(",")[1] };
      }, { task, name, kind });
      out[tool] = kind === "wav"
        ? wavBytes(Float32Array.from(got.pcm), BROWSER[tool].rate)
        : Buffer.from(got.png, "base64");
    }
    return out;
  } finally {
    await browser.close();
  }
}

// A seeded photo-like JPEG that carries camera EXIF and a GPS position, so Convert Image has
// metadata to strip and Image Info has fields to report. Fictional values only.
async function exifPhoto(seed = 17) {
  const w = 160, h = 120, px = Buffer.alloc(w * h * 3);
  let s = seed;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const i = 3 * (y * w + x), n = (s >>> 24) % 16;
    px[i] = 40 + x + n; px[i + 1] = 80 + (y >> 1) + n; px[i + 2] = 160 - (x >> 1) + n;
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } })
    .withExif({ IFD0: { Make: "Example Camera Co", Model: "Parity One", Software: "parity-fixture" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "45/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "122/1 40/1 0/1" } })
    .jpeg({ quality: 90 }).toBuffer();
}

// Writes each binary input to <dir>/<tool>.<ext> and returns { tool: { path, sha256, bytes } }.
export async function buildInputs(tools, dir) {
  const made = await browserInputs(tools);
  if (tools.includes("convert-image")) made["convert-image"] = await exifPhoto();
  if (tools.includes("image-info")) made["image-info"] = await exifPhoto();
  const out = {};
  for (const [tool, bytes] of Object.entries(made)) {
    const ext = BROWSER[tool]?.kind ?? "jpg";
    const path = join(dir, tool + "." + ext);
    await writeFile(path, bytes);
    out[tool] = { path, sha256: sha(bytes), bytes: bytes.length };
  }
  return out;
}

// Chrome MediaRecorder emits a live WebM with an unknown segment size and no
// duration. Takes needs a finite duration before it can seek. Only accept the
// fixture recorder's Info layout (one-byte size, millisecond timecode scale).
export function timedRecording(bytes, milliseconds) {
  const info = bytes.indexOf(Buffer.from("1549a966", "hex"));
  const size = bytes[info + 4], end = info + 5 + (size & 127);
  if (info < 0 || size < 128 || size + 11 >= 255 ||
      bytes.subarray(info + 5, info + 12).toString("hex") !== "2ad7b1830f4240" ||
      bytes.subarray(end, end + 4).toString("hex") !== "1654ae6b" ||
      !(milliseconds > 0 && Number.isFinite(milliseconds))) throw Error("Unexpected WebM fixture header");
  const duration = Buffer.alloc(11);
  duration.writeUInt16BE(0x4489);
  duration[2] = 0x88;
  duration.writeDoubleBE(milliseconds, 3);
  return Buffer.concat([bytes.subarray(0, info + 4), Buffer.from([size + 11]),
    bytes.subarray(info + 5, end), duration, bytes.subarray(end)]);
}

// The seeded second case of each website-and-panel tool (scripts/parity/seeded.mjs). Writes
// <dir>/<tool>/<file name> for each file and returns { tool: [{ path, sha256, bytes }] }, in the
// order the files are chosen.
export async function buildSeeded(tools, dir) {
  const cases = tools.filter(t => SEEDED_CASES[t]);
  const made = {};
  for (const tool of cases.filter(t => !SEEDED_CASES[t].browser))
    made[tool] = SEEDED_CASES[tool].text(SEED).map(f => ({ name: f.name, bytes: Buffer.from(f.text, "utf8") }));
  const inBrowser = cases.filter(t => SEEDED_CASES[t].browser);
  if (inBrowser.length) {
    const browser = await launch();
    try {
      const page = await inputPage(browser);
      for (const tool of inBrowser) {
        const files = await page.evaluate(async tool => (await import("/seeded-page.mjs")).seededFiles(tool), tool);
        made[tool] = files.map(f => {
          const bytes = Buffer.from(f.b64, "base64");
          return { name: f.name, bytes: tool === "takes" ? timedRecording(bytes, f.durationMs) : bytes };
        });
      }
    } finally {
      await browser.close();
    }
  }
  const out = {};
  for (const [tool, files] of Object.entries(made)) {
    await mkdir(join(dir, tool), { recursive: true });
    out[tool] = [];
    for (const f of files) {
      const path = join(dir, tool, f.name);
      await writeFile(path, f.bytes);
      out[tool].push({ path, sha256: sha(f.bytes), bytes: f.bytes.length });
    }
  }
  return out;
}

export const BINARY_INPUTS = Object.freeze([...Object.keys(BROWSER), "convert-image", "image-info"]);
