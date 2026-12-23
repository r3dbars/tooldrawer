// Synthetic inputs for agent trials. Everything is made at run time: speech from the local
// speak tool, noise and silence mixed in plain JavaScript, images drawn with sharp. Names are
// fictional and addresses use example domains. Nothing here is committed except this script.
//
// buildFixtures(dir) writes every file once and returns FACTS, the known content each check
// compares against. A second call with the same dir reuses the files.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { isMain } from "../args.mjs";
import { readWav, writeWav } from "./wav.mjs";
import { sampleTrack, trimPadding } from "../../src/tools/edit-video/sample.js";

const ROOT = resolve(import.meta.dirname, "../..");
export const CLI = join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs");
const VERSION = 5; // bump when a fixture changes, so cached copies are rebuilt

// Spoken clips. Each text is what the speaker says, for word checks.
export const SPEECH = {
  "voice-memo.wav": { voice: "af_heart", text: "Hi, it's Maya. The team meeting moved to Thursday at three, so please bring the updated budget numbers." },
  "interview.wav": { voice: "am_michael", text: "Thanks for joining us today. Our garden club meets every second Saturday at the library on Elm Street." },
  "lecture.wav": { voice: "bf_emma", text: "Photosynthesis turns sunlight, water and carbon dioxide into sugar and oxygen inside the leaf." },
  "kitchen-take.wav": { voice: "am_adam", text: "Preheat the oven to four hundred degrees and slice two onions while the pan heats up." },
};

// Lines drawn into images. y is the baseline row; the check reads the box around it.
const RECEIPT = ["Harbor Street Cafe", "Latte 4.50", "Bagel 3.25", "Total 7.75", "Thank you!"];
const BOARD = ["Sprint goals", "Ship the login page", "Fix the export bug", "Demo on Friday"];
const FLYER = ["Spring Plant Swap", "Saturday May 9", "Oak Park Community Hall", "Free entry"];
const CARD = ["Jordan Lee", "Email: jordan.lee@example.com", "Phone: 555-014-2398", "Project notes"];
// The Edit Video sample's sound: two ums and one two-second pause between these lines.
export const VIDEO = "weekly-update.mp4";
const VIDEO_TEXT = "Quick update before Friday. The launch is still on track, but I need two more days for testing. Can we move the review to Tuesday?";
const INVOICE = ["Invoice 2041", "Billing: accounts@example.net", "Project Falcon", "Amount due 1,200.00"];

export const FACTS = {
  speech: Object.fromEntries(Object.entries(SPEECH).map(([k, v]) => [k, v.text])),
  "noisy-call.wav": { text: SPEECH["voice-memo.wav"].text, leadSec: 1.0 },
  "kitchen-recording.wav": { text: SPEECH["kitchen-take.wav"].text, leadSec: 1.0 },
  "podcast-pauses.wav": { pauseSec: 3.0, pauses: 2 },
  [VIDEO]: { text: VIDEO_TEXT },
  "receipt.png": { lines: RECEIPT, total: "7.75" },
  "whiteboard-notes.png": { lines: BOARD },
  "flyer.png": { lines: FLYER },
  "contact-card.png": { lines: CARD, email: "jordan.lee@example.com", phone: "555-014-2398" },
  "scan-invoice.png": { lines: INVOICE, email: "accounts@example.net", term: "Project Falcon" },
  "notes.txt": { keep: ["lease", "Tuesday"] },
  "customers.csv": { rows: 4 },
  "incident-report.txt": { keep: ["parking", "garage"] },
  "yt-captions.txt": { cues: 4, words: ["snake plant", "drainage"] },
  "plant-video.txt": { cues: 3, words: ["tomato", "sunlight"] },
  "script.txt": { text: "Our bakery opens at seven every morning. Fresh bread is ready by eight." },
  "logo-small.png": { width: 160, height: 120 },
  "icon.png": { width: 96, height: 96 },
  "thumbnail.jpg": { width: 200, height: 150 },
  "mug.png": { width: 640, height: 480 },
  "sneaker.jpg": { width: 640, height: 480 },
  "screenshot.png": { width: 1280, height: 720 },
  "vacation.jpg": { width: 1200, height: 800, gps: true, camera: "ExampleCam" },
};

// Text images: one line per row in a document font. y is the top of the row.
export const LINE_LAYOUT = { x: 40, top: 40, step: 64, size: 34, font: "Helvetica, Arial, sans-serif" };

const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
function textSvg(lines, width = 900, paint = (line, i) => esc(line)) {
  const { x, top, step, size, font } = LINE_LAYOUT;
  const height = top * 2 + lines.length * step;
  const rows = lines.map((t, i) => `<text x="${x}" y="${top + i * step + size}" font-family="${font}" font-size="${size}" fill="#111">${paint(t, i)}</text>`).join("");
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${rows}</svg>`, width, height };
}

// The exact pixel box of one substring in a text image: draw only that span in ink, the rest
// of its line clear, and trim. Redaction checks read the box before and after.
export async function spanBox(sharp, lines, span, pad = 3) {
  const i = lines.findIndex(l => l.includes(span));
  if (i < 0) throw Error("span not in fixture");
  const at = lines[i].indexOf(span);
  const { svg } = textSvg(lines, 900, (line, k) => k !== i ? "" :
    `<tspan fill-opacity="0">${esc(line.slice(0, at))}</tspan><tspan>${esc(span)}</tspan><tspan fill-opacity="0">${esc(line.slice(at + span.length))}</tspan>`);
  const { info } = await sharp(Buffer.from(svg)).trim({ background: "#ffffff", threshold: 10 }).toBuffer({ resolveWithObject: true });
  return { left: Math.max(0, -info.trimOffsetLeft - pad), top: Math.max(0, -info.trimOffsetTop - pad), width: info.width + 2 * pad, height: info.height + 2 * pad };
}

export function loadSharp() {
  const req = createRequire(join(ROOT, "packages/tooldrawer/package.json"));
  return req("sharp");
}

// Seeded noise so every build of a fixture is identical.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
}

function upsample(samples, from, to) {
  const out = new Float32Array(Math.round(samples.length * to / from));
  for (let i = 0; i < out.length; i++) {
    const p = i * from / to, j = Math.floor(p), f = p - j;
    out[i] = (samples[j] ?? 0) * (1 - f) + (samples[j + 1] ?? samples[j] ?? 0) * f;
  }
  return out;
}

function noisy(speech, rate, { leadSec, seed, level = 0.06, hum = 0.03 }) {
  const lead = Math.round(leadSec * rate), tail = Math.round(0.5 * rate);
  const out = new Float32Array(lead + speech.length + tail);
  const r = rng(seed);
  let pink = 0;
  for (let i = 0; i < out.length; i++) {
    pink = 0.97 * pink + 0.03 * r() * 4;
    const n = level * (0.6 * r() + 0.4 * pink) + hum * Math.sin(2 * Math.PI * 60 * i / rate);
    out[i] = Math.max(-1, Math.min(1, (speech[i - lead] ?? 0) + n));
  }
  return out;
}

function withPauses(clips, rate, pauseSec, seed) {
  const gap = Math.round(pauseSec * rate), r = rng(seed);
  const total = clips.reduce((n, c) => n + c.length, 0) + gap * (clips.length - 1);
  const out = new Float32Array(total);
  let at = 0;
  clips.forEach((c, i) => {
    out.set(c, at); at += c.length;
    if (i < clips.length - 1) { for (let k = 0; k < gap; k++) out[at + k] = 0.002 * r(); at += gap; }
  });
  return out;
}

function cli(args, env) {
  const out = execFileSync(process.execPath, [CLI, ...args, "--json", "--quiet"], { env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 64 << 20 });
  return JSON.parse(out);
}

// A mug: body, handle and rim.
async function drawObject(sharp, file, { body, accent, bg, jpeg }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></linearGradient>
    <radialGradient id="s" cx="0.35" cy="0.35" r="0.8"><stop offset="0" stop-color="${accent}"/><stop offset="1" stop-color="${body}"/></radialGradient></defs>
    <rect width="640" height="480" fill="url(#g)"/>
    <ellipse cx="320" cy="400" rx="150" ry="22" fill="#000" opacity="0.18"/>
    <rect x="220" y="140" width="200" height="250" rx="28" fill="url(#s)"/>
    <path d="M420 190 q90 10 80 95 q-8 70 -80 70" stroke="${body}" stroke-width="30" fill="none"/>
    <ellipse cx="320" cy="146" rx="100" ry="16" fill="${accent}"/></svg>`;
  const img = sharp(Buffer.from(svg));
  await (jpeg ? img.jpeg({ quality: 90 }) : img.png()).toFile(file);
}

// A plain side-view running shoe, heel on the left: rubber sole, toe cap, laced instep, tongue,
// padded ankle collar and heel tab. No brand marks. An agent that looks at the photo should see
// a shoe, not a mug.
async function drawSneaker(sharp, file) {
  const laces = [0, 1, 2, 3, 4].map(i => {
    const x = 232 + i * 34, y = 172 + i * 17;
    return `<path d="M${x - 14} ${y - 12} L${x + 14} ${y + 10}" stroke="#fff" stroke-width="7" stroke-linecap="round"/>`
      + `<circle cx="${x - 16}" cy="${y + 8}" r="4.5" fill="#0f2b5c"/><circle cx="${x + 16}" cy="${y - 10}" r="4.5" fill="#0f2b5c"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c8c8c8"/><stop offset="1" stop-color="#8c8c8c"/></linearGradient>
    <linearGradient id="u" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3f74cc"/><stop offset="1" stop-color="#1f4fa3"/></linearGradient></defs>
    <rect width="640" height="480" fill="url(#g)"/>
    <ellipse cx="326" cy="364" rx="252" ry="20" fill="#000" opacity="0.2"/>
    <path d="M200 160 Q206 128 236 126 L262 132 Q270 150 258 166 Z" fill="#163d80"/>
    <path d="M98 300 L100 196 Q104 158 140 152 Q176 150 196 168 Q214 178 232 160 L300 196 Q380 236 470 252 Q552 266 562 300 Z" fill="url(#u)"/>
    <path d="M110 186 Q140 166 188 176" stroke="#9bb8ea" stroke-width="10" fill="none" stroke-linecap="round"/>
    <path d="M470 252 Q552 266 562 300 L478 300 Q480 272 470 252 Z" fill="#163d80"/>
    <path d="M150 292 Q230 236 330 250 Q400 260 440 292" stroke="#163d80" stroke-width="8" fill="none" stroke-linecap="round"/>
    ${laces}
    <path d="M90 300 L568 300 Q576 332 550 348 L118 348 Q82 340 90 300 Z" fill="#f4f4f4" stroke="#cfcfcf" stroke-width="3"/>
    <path d="M90 320 L570 320" stroke="#c9c9c9" stroke-width="4"/>
    <rect x="88" y="198" width="20" height="62" rx="8" fill="#163d80"/></svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toFile(file);
}

export async function buildFixtures(dir, { cacheDir, log = () => {} } = {}) {
  mkdirSync(dir, { recursive: true });
  const stamp = join(dir, ".fixtures-version");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === String(VERSION)) return { dir, facts: FACTS };
  const env = cacheDir ? { TOOLDRAWER_CACHE_DIR: cacheDir } : {};
  const sharp = loadSharp();
  const at = f => join(dir, f);

  // Speech from the local speak tool, then noisy and paused versions at 48 kHz.
  for (const [file, { voice, text }] of Object.entries(SPEECH)) {
    log(`fixture ${file}`);
    cli(["speak", text, "--voice", voice, "-o", at(file)], env);
  }
  const memo = readWav(readFileSync(at("voice-memo.wav")));
  const take = readWav(readFileSync(at("kitchen-take.wav")));
  const up = w => upsample(w.samples, w.sampleRate, 48000);
  writeFileSync(at("noisy-call.wav"), writeWav(noisy(up(memo), 48000, { leadSec: 1, seed: 7 }), 48000));
  writeFileSync(at("kitchen-recording.wav"), writeWav(noisy(up(take), 48000, { leadSec: 1, seed: 11, level: 0.05, hum: 0.04 }), 48000));
  const lect = readWav(readFileSync(at("lecture.wav")));
  const inter = readWav(readFileSync(at("interview.wav")));
  writeFileSync(at("podcast-pauses.wav"), writeWav(withPauses([up(inter), up(lect), up(memo)], 48000, 3.0, 13), 48000));

  // Text images.
  for (const [file, lines] of [["receipt.png", RECEIPT], ["whiteboard-notes.png", BOARD], ["flyer.png", FLYER], ["contact-card.png", CARD], ["scan-invoice.png", INVOICE]]) {
    const { svg } = textSvg(lines);
    await sharp(Buffer.from(svg)).png().toFile(at(file));
  }

  // Objects for background removal.
  await drawObject(sharp, at("mug.png"), { body: "#b3262d", accent: "#e8686d", bg: ["#d9d4c7", "#a79e8b"] });
  await drawSneaker(sharp, at("sneaker.jpg"));

  // Small images for enlarging, and plain images for format changes.
  const badge = (w, h, label, alpha) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    ${alpha ? "" : `<rect width="100%" height="100%" fill="#fdf6e3"/>`}
    <circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) * 0.4}" fill="#2a7f62"/>
    <text x="50%" y="58%" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="bold" font-size="${Math.round(h * 0.22)}" fill="#fff">${label}</text></svg>`);
  await sharp(badge(160, 120, "NORTHWIND", false)).png().toFile(at("logo-small.png"));
  await sharp(badge(96, 96, "GO", true)).png().toFile(at("icon.png"));
  await sharp(badge(200, 150, "TRAIL", false)).jpeg({ quality: 85 }).toFile(at("thumbnail.jpg"));
  const shot = textSvg(["Settings", "Notifications: on", "Theme: dark", "Version 2.4.1"], 1280);
  await sharp(Buffer.from(shot.svg)).resize(1280, 720, { fit: "contain", background: "#ffffff" }).png().toFile(at("screenshot.png"));
  const scene = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800">
    <rect width="1200" height="500" fill="#87b5e5"/><rect y="500" width="1200" height="300" fill="#e3c88f"/>
    <circle cx="950" cy="160" r="70" fill="#ffd34d"/><path d="M0 520 Q300 470 600 520 T1200 520 V800 H0Z" fill="#3d8fb7"/></svg>`);
  await sharp(scene).jpeg({ quality: 88 }).withExif({
    IFD0: { Make: "ExampleCam", Model: "Trail 7", Software: "ExampleCam Firmware 1.0", DateTime: "2026:07:14 10:22:31" },
    IFD3: { GPSLatitudeRef: "N", GPSLatitude: "45/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "122/1 40/1 0/1" },
  }).toFile(at("vacation.jpg"));

  // Text files.
  writeFileSync(at("notes.txt"), [
    "Notes from the call with Priya Natarajan about the lease.",
    "Reach her at priya.n@example.com or 555-201-4477.",
    "Her assistant Sam (sam.ortiz@example.org, 555-889-1020) will send the signed copy on Tuesday.",
  ].join("\n") + "\n");
  writeFileSync(at("customers.csv"), [
    "name,email,city,orders",
    "Ana Ruiz,ana.ruiz@example.com,Portland,4",
    "Ben Okafor,ben.okafor@example.net,Austin,2",
    "Chloe Park,chloe.park@example.org,Denver,7",
    "Dev Mehta,dev.mehta@example.com,Raleigh,1",
  ].join("\n") + "\n");
  writeFileSync(at("incident-report.txt"), [
    "Incident report: minor damage in the parking garage on level 2.",
    "Reported by Lena Fischer, SSN 123-45-6789, card on file 4111 1111 1111 1111.",
    "Contact: lena.fischer@example.com, 555-777-0142.",
  ].join("\n") + "\n");
  writeFileSync(at("yt-captions.txt"), [
    "0:00", "welcome back to the channel today we are repotting a snake plant",
    "0:04", "first pick a pot that is only a little bigger than the old one",
    "0:09", "make sure it has a drainage hole at the bottom",
    "0:13", "then loosen the roots gently before you move it",
  ].join("\n") + "\n");
  writeFileSync(at("plant-video.txt"), [
    "0:00", "hi everyone in this video we are planting tomato seedlings",
    "0:05", "they need at least six hours of sunlight a day",
    "0:10", "water them deeply once the top inch of soil is dry",
  ].join("\n") + "\n");
  writeFileSync(at("script.txt"), FACTS["script.txt"].text + "\n");
  writeFileSync(at("draft.txt"), "Remote work has changed how small teams plan their week.\n");
  writeFileSync(stamp, String(VERSION));
  return { dir, facts: FACTS };
}

// A person at a microphone, spoken over by the site's own sample recording. Only the video
// tasks need it, and it needs ffmpeg, so it is made apart from the other inputs. No model runs.
export function buildVideoFixture(dir) {
  const file = join(dir, VIDEO);
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  const wav = join(dir, ".video-track.wav"), part = join(dir, ".video-part.mp4");
  const ffmpeg = (args, options) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20, ...options });
  try {
    const raw = ffmpeg(["-i", join(ROOT, "public/examples/speech/v1/af_heart-draft.mp3"), "-ac", "1", "-ar", "24000", "-f", "f32le", "-"]);
    const recording = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const { pcm, sampleRate } = sampleTrack(trimPadding(recording));
    writeFileSync(wav, writeWav(pcm, sampleRate));
    ffmpeg(["-loop", "1", "-framerate", "24", "-i", join(ROOT, "public/examples/podcast.webp"), "-i", wav,
      "-vf", "scale=960:540:force_original_aspect_ratio=increase,crop=960:540", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-ar", "48000", "-t", String(pcm.length / sampleRate), part]);
    renameSync(part, file);
  } catch (error) {
    throw error?.code === "ENOENT" ? Error("The video tasks need ffmpeg on PATH.") : error;
  } finally {
    for (const f of [wav, part]) rmSync(f, { force: true });
  }
  return file;
}

if (isMain(import.meta)) {
  const dir = resolve(process.argv[2] || "dist/agent-trials/fixtures");
  await buildFixtures(dir, { cacheDir: process.env.TOOLDRAWER_CACHE_DIR, log: m => console.error(m) });
  console.log(dir);
}
