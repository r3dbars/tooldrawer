// The website's tools on a physical iPhone in Safari, against production.
//
//   QA_IPHONE_UDID=<paired id> node scripts/qa-iphone-six.mjs > receipt.json
//
// Each tool runs from its own page with its built-in sample, the way a person would: a trusted tap, a wait for the result, then the tool's own
// Save. The saved file is caught in the page before iOS shows a download sheet and measured
// here: decoded PCM, PNG pixels, transcript words, video tracks. The receipt holds labels and numbers only:
// no device name or id, no transcript text, no media. scripts/proof/proofs/iphone-six.mjs
// judges the numbers.
//
// Env: QA_IPHONE_UDID (required), QA_SAFARIDRIVER_URL (use a running driver; otherwise one
// is started on QA_SAFARIDRIVER_PORT, default 51963, and stopped afterwards),
// IPHONE_SIX_ONLY=voice,cutout (a subset), IPHONE_SIX_MUTATION=<id> (break one tool's output
// in the page, see MUTATIONS), IPHONE_SIX_OUT=<dir> (also keep the saved files there),
// QA_RUN (the audit run id, else a new one).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "./args.mjs";
import { sampleTrack, trimPadding } from "../src/tools/edit-video/sample.js";
import { websiteApps } from "../src/website.js";
import { currentQaRun } from "./loop/qa-run.mjs";
import { parseWav } from "./voice-wav.mjs";
import { momentsFromList } from "./parity/moments-list.mjs";
import { CandidateMismatch, bindPhone, verifyBuild } from "./iphone-target.mjs";
import { ORIGIN, openSession, productionRelease, startDriver } from "./iphone-safari.mjs";

export const TOOLS = Object.keys(websiteApps);

// Fixed synthetic inputs and the words each result must contain.
export const VOICE_TEXT = "The orange drawer slides open. A calm voice reads this short line, then the kettle starts to sing.";
export const JFK_WORDS = "and so my fellow americans ask not what your country can do for you ask what you can do for your country";
// What the Edit Video sample says once its two "ums" are gone.
export const VIDEO_WORDS = "Quick update before Friday. The launch is still on track, but I need two more days for testing. Can we move the review to Tuesday?";
const VIDEO_SPEECH = new URL("../public/examples/speech/v1/af_heart-draft.mp3", import.meta.url);
const SAMPLE_IMAGE = "/art/drawer.webp", SAMPLE_BACKDROP = "#c8dce7", UPSCALE_INPUT_WIDTH = 256;

// Breaks applied inside the page before the tool runs. Production cannot be patched, so each
// one corrupts what the tool produces; the output checks must then fail.
export const MUTATIONS = {
  "voice-silent-wav": { tool: "voice", kind: "audio", describe: "Text to Speech writes its WAV with every sample zeroed" },
  "clean-audio-silent-wav": { tool: "clean-audio", kind: "audio", describe: "Clean Up Audio writes its WAVs with every sample zeroed" },
  "cutout-blank-png": { tool: "cutout", kind: "image", describe: "Background Remover encodes a blank canvas instead of the cutout" },
  "upscale-blank-png": { tool: "upscale", kind: "image", describe: "Image Upscaler encodes blank canvases instead of the picture" },
  "transcribe-truncated-text": { tool: "transcribe", kind: "text", describe: "Speech to Text keeps only the first word of each result from its model" },
  "add-captions-original-save": { tool: "add-captions", kind: "video", describe: "Add Captions saves the original video with no text on the picture" },
  "edit-video-unedited-save": { tool: "edit-video", kind: "video", describe: "Edit Video saves the original video under the edited name, with every um and pause still in it" },
  "reframe-video-original-save": { tool: "reframe-video", kind: "video", describe: "Reframe Video saves the original wide video under the vertical name" },
  "find-moments-empty-list": { tool: "find-moments", kind: "text", describe: "Find Video Moments drops its ranked moments before saving" },
  "identify-speakers-empty-json": { tool: "identify-speakers", kind: "text", describe: "Identify Speakers drops speaker turn names before saving" },
  "remove-music-silent-wav": { tool: "remove-music", kind: "audio", describe: "Remove Background Music writes its voice WAV with every sample zeroed" },
};

export const HOOKS = {
  // Zero the PCM of every WAV the page encodes (the 44-byte header stays valid).
  audio: `(() => {
    const B = window.Blob;
    window.Blob = class extends B {
      constructor(parts = [], opts) {
        if (opts && /^audio\\/wav/.test(opts.type || "") && parts[0] instanceof ArrayBuffer && parts[0].byteLength === 44)
          parts = [parts[0], ...parts.slice(1).map(p => new Uint8Array(p.byteLength ?? p.size ?? 0))];
        super(parts, opts);
      }
    };
  })()`,
  // Encode a blank canvas of the same size whenever the page encodes a canvas.
  image: `(() => {
    const blank = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    for (const name of ["toBlob", "toDataURL"]) {
      const f = HTMLCanvasElement.prototype[name];
      HTMLCanvasElement.prototype[name] = function (...a) { return f.apply(blank(this.width, this.height), a); };
    }
    if (self.OffscreenCanvas) {
      const f = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function (...a) { return f.apply(new OffscreenCanvas(this.width, this.height), a); };
    }
  })()`,
  // Keep only the first word of every string a model worker returns.
  text: `(() => {
    const cut = v => typeof v === "string" ? (v.trim().split(/\\s+/)[0] || "") : Array.isArray(v) ? v.map(cut)
      : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
    const wrap = fn => typeof fn !== "function" ? fn : function (e) {
      return fn.call(this, new MessageEvent("message", { data: cut(e.data) }));
    };
    const d = Object.getOwnPropertyDescriptor(Worker.prototype, "onmessage")
      || Object.getOwnPropertyDescriptor(EventTarget.prototype, "onmessage");
    if (d) Object.defineProperty(Worker.prototype, "onmessage", { configurable: true, get: d.get,
      set(fn) { d.set.call(this, wrap(fn)); } });
    const add = Worker.prototype.addEventListener;
    Worker.prototype.addEventListener = function (type, fn, o) { return add.call(this, type, type === "message" ? wrap(fn) : fn, o); };
  })()`,
  // Hand the save the video that was opened instead of the new one. The file is a sound MP4 with
  // the right name, so only a check of what was cut, or of the picture, can catch it. The opened video is a
  // File and the finished one a plain Blob (sample.js, media.js).
  video: `(() => {
    const make = URL.createObjectURL;
    let opened = null;
    URL.createObjectURL = function (blob) {
      if (/^video\\//.test(blob && blob.type || "")) {
        if (blob instanceof File) opened = blob;
        else if (opened) blob = new Blob([opened], { type: opened.type });
      }
      return make.call(URL, blob);
    };
  })()`,
};

// Installed on every tool page before the first tap. Catches each Save without the iOS
// download sheet and checks that every report the page sends carries the audit mark.
export const CAPTURE = qaRun => `(() => {
  if (window.__six) return;
  const six = window.__six = { saves: [], reports: { batches: 0, events: 0, unmarked: 0, accepted: 0 } };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download || !this.href.startsWith("blob:")) return click.call(this);
    const entry = { name: this.download, pending: true };
    six.saves.push(entry);
    fetch(this.href).then(r => r.blob()).then(b => Object.assign(entry, { blob: b, type: b.type, size: b.size, pending: false }),
      e => Object.assign(entry, { error: String(e && e.message || e), pending: false }));
  };
  const send = window.fetch.bind(window);
  window.fetch = async (url, options) => {
    if (url !== "/api/events") return send(url, options);
    const events = JSON.parse(options.body);
    six.reports.batches++;
    six.reports.events += events.length;
    const unmarked = events.filter(e => e.probe !== "audit" || e.qa_run !== ${JSON.stringify(qaRun)}).length;
    // Never let an unmarked report reach the collector from an automated run.
    if (unmarked) { six.reports.unmarked += unmarked; throw Error("unmarked report held back"); }
    const res = await send(url, { ...options, headers: { ...options.headers, "X-ToolDrawer-Probe": "audit",
      "X-ToolDrawer-QA-Run": ${JSON.stringify(qaRun)} } });
    if (res.status === 202) six.reports.accepted += Number(res.headers.get("X-Accepted-Events")) || 0;
    return res;
  };
})()`;

// ---- Measurements on the saved files. Pure functions, unit tested.

// 8-bit, non-interlaced PNG to RGBA.
export function decodePng(buf) {
  if (buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw Error("not a PNG");
  let off = 8, width, height, depth, type, interlace, palette, trns;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), kind = buf.toString("ascii", off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") [width, height, depth, type, interlace] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9], data[12]];
    else if (kind === "PLTE") palette = data;
    else if (kind === "tRNS") trns = data;
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    off += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (depth !== 8 || interlace || !channels) throw Error("unsupported PNG (depth " + depth + ", type " + type + ")");
  const raw = inflateSync(Buffer.concat(idat)), stride = width * channels, rgba = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0, b = prev[i], c = i >= channels ? prev[i - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      cur[i] = (line[i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, s = x * channels;
      if (type === 6) rgba.set(cur.subarray(s, s + 4), o);
      else if (type === 2) { rgba.set(cur.subarray(s, s + 3), o); rgba[o + 3] = 255; }
      else if (type === 0 || type === 4) { rgba.fill(cur[s], o, o + 3); rgba[o + 3] = type === 4 ? cur[s + 1] : 255; }
      else { const k = cur[s]; rgba.set(palette.subarray(k * 3, k * 3 + 3), o); rgba[o + 3] = trns && k < trns.length ? trns[k] : 255; }
    }
    [prev, cur] = [cur, prev];
  }
  return { width, height, rgba };
}

const dbfs = x => x > 0 ? Math.round(2000 * Math.log10(x)) / 100 : -120;
const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;

// Header, length and levels of a 16-bit PCM WAV, in 20 ms windows. Windows of digital silence
// (padding, a gate) are counted apart; among the rest, the noise floor is the 10th percentile
// level and the speech level the 95th.
export function wavStats(buf) {
  const w = parseWav(buf);
  const out = { problems: w.problems, format: w.fmt?.format ?? null, channels: w.fmt?.channels ?? null,
    sample_rate: w.fmt?.sample_rate ?? null, bits: w.fmt?.bits ?? null, duration_s: w.duration_s == null ? null : Math.round(w.duration_s * 1000) / 1000 };
  if (w.problems.length || w.fmt.bits !== 16 || w.fmt.format !== 1) return out;
  const n = (w.data.end - w.data.start) >> 1, ch = w.fmt.channels, win = Math.max(1, Math.round(w.fmt.sample_rate / 50)) * ch;
  let peak = 0, sum = 0, nonzero = 0;
  const levels = [];
  for (let s = 0; s < n; s += win) {
    let ws = 0, k = 0;
    for (let i = s; i < Math.min(n, s + win); i++, k++) {
      const v = buf.readInt16LE(w.data.start + 2 * i) / 32768, a = Math.abs(v);
      if (a > peak) peak = a;
      if (v) nonzero++;
      ws += v * v;
    }
    sum += ws;
    if (k === win) levels.push(Math.sqrt(ws / k));
  }
  const live = levels.filter(x => x > 1e-5).sort((a, b) => a - b);
  return { ...out, samples: n, nonzero_fraction: n ? Math.round(nonzero / n * 1e4) / 1e4 : 0,
    silent_window_fraction: levels.length ? Math.round((1 - live.length / levels.length) * 1e4) / 1e4 : 1,
    peak_dbfs: dbfs(peak), rms_dbfs: dbfs(Math.sqrt(sum / Math.max(1, n))),
    noise_floor_dbfs: live.length ? dbfs(pct(live, 0.1)) : null, speech_dbfs: live.length ? dbfs(pct(live, 0.95)) : null };
}

export const words = s => String(s || "").toLowerCase().replace(/\[\d+:\d+(:\d+)?\]/g, " ").replace(/[^a-z0-9' ]+/g, " ")
  .replace(/'/g, "").split(/\s+/).filter(Boolean);

// Word error rate of `hyp` against `ref`: word edits over reference length.
export function wer(ref, hyp) {
  const r = words(ref), h = words(hyp);
  let row = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    row = next;
  }
  return r.length ? Math.round(row[h.length] / r.length * 1e4) / 1e4 : 1;
}

// Transparency of a cutout: corners, how much is clear or solid, and whether the solid part
// still holds the backdrop color.
export function cutoutStats({ width, height, rgba }, backdrop = [0xc8, 0xdc, 0xe7]) {
  const a = (x, y) => rgba[(y * width + x) * 4 + 3];
  const corners = [a(2, 2), a(width - 3, 2), a(2, height - 3), a(width - 3, height - 3)];
  let clear = 0, solid = 0, partial = 0, backdropLike = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const al = rgba[i + 3];
    if (al < 16) clear++;
    else if (al > 240) {
      solid++;
      r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
      if (Math.abs(rgba[i] - backdrop[0]) + Math.abs(rgba[i + 1] - backdrop[1]) + Math.abs(rgba[i + 2] - backdrop[2]) < 24) backdropLike++;
    } else partial++;
  }
  const px = width * height, f = x => Math.round(x * 1e4) / 1e4;
  return { width, height, transparent_corners: corners.filter(v => v < 16).length,
    clear_fraction: f(clear / px), solid_fraction: f(solid / px), edge_fraction: f(partial / px),
    backdrop_in_subject: f(solid ? backdropLike / solid : 1),
    subject_rgb: solid ? [r, g, b].map(v => Math.round(v / solid)) : null };
}

// Box-shrink the enlarged image and compare it with the input: PSNR over RGB. These runs use the
// website, which enlarges 4x. Chat panels and the CLI use the same 4x model.
export const WEB_SCALE = 4;
export function upscaleStats(out, input, scale = WEB_SCALE) {
  const res = { width: out.width, height: out.height, input_width: input.width, input_height: input.height,
    expected_width: input.width * scale, expected_height: input.height * scale };
  if (out.width !== res.expected_width || out.height !== res.expected_height) return { ...res, psnr_db: null };
  let se = 0, n = 0, spread = 0;
  for (let y = 0; y < input.height; y++) for (let x = 0; x < input.width; x++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) s += out.rgba[((y * scale + dy) * out.width + x * scale + dx) * 4 + c];
    const d = s / (scale * scale) - input.rgba[(y * input.width + x) * 4 + c];
    se += d * d;
    n++;
  }
  // The input must have detail of its own, or a flat match would prove nothing.
  let mean = 0;
  for (let i = 0; i < input.rgba.length; i += 4) mean += input.rgba[i + 1];
  mean /= input.width * input.height;
  for (let i = 0; i < input.rgba.length; i += 4) spread += (input.rgba[i + 1] - mean) ** 2;
  const mse = se / n;
  return { ...res, psnr_db: mse ? Math.round(1000 * 10 * Math.log10(255 * 255 / mse)) / 1000 : 99,
    input_stddev: Math.round(Math.sqrt(spread / (input.width * input.height)) * 100) / 100 };
}

// Samples of a mono 16-bit WAV as floats.
function wavSamples(buf) {
  const w = parseWav(buf);
  if (w.problems.length || w.fmt.bits !== 16 || w.fmt.format !== 1 || w.fmt.channels !== 1) throw Error("expected a mono 16-bit WAV");
  return Float32Array.from({ length: (w.data.end - w.data.start) >> 1 }, (_, i) => buf.readInt16LE(w.data.start + 2 * i) / 32768);
}

// The sound of any file macOS can read, as a mono 24 kHz WAV. afconvert ships with the Mac that
// drives the phone, so the saved video is decoded by something other than the page that made it.
const VIDEO_RATE = 24000;
export function decodeSound(bytes, ext) {
  const dir = mkdtempSync(join(tmpdir(), "iphone-six-"));
  try {
    const from = join(dir, "in." + ext), to = join(dir, "out.wav");
    writeFileSync(from, bytes);
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@" + VIDEO_RATE, "-c", "1", from, to], { stdio: "pipe", timeout: 60000 });
    return readFileSync(to);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The Edit Video sample as the page builds it: { pcm, marks }, with the true place of each line
// and each "um".
export const videoSample = () => sampleTrack(trimPadding(wavSamples(decodeSound(readFileSync(fileURLToPath(VIDEO_SPEECH)), "mp3"))));

// How closely `clip` can be found anywhere in `sound`: 1 is the same waveform at any level.
// Both are averaged down to 4 kHz first, which keeps the voice and the search short. The windows
// overlap, so a clip that lands between two of those samples still matches.
function bestMatch(sound, clip) {
  const small = pcm => Float32Array.from({ length: Math.max(0, Math.floor(pcm.length / 6) - 1) }, (_, i) => {
    let sum = 0;
    for (let j = 0; j < 12; j++) sum += pcm[i * 6 + j];
    return sum / 12;
  });
  const hay = small(sound), needle = small(clip), n = needle.length;
  let own = 0, power = 0, best = 0;
  for (let i = 0; i < n; i++) { own += needle[i] ** 2; power += (hay[i] ?? 0) ** 2; }
  for (let at = 0; at + n <= hay.length; at++) {
    if (power > 1e-6 && own > 1e-6) {
      let dot = 0;
      for (let i = 0; i < n; i++) dot += hay[at + i] * needle[i];
      best = Math.max(best, dot / Math.sqrt(own * power));
    }
    power += (hay[at + n] ?? 0) ** 2 - hay[at] ** 2;
  }
  return Math.round(best * 1000) / 1000;
}

// What is left of the sample in an edited recording: the least complete spoken line, the most
// complete "um", and the longest quiet stretch between the first and last sound.
export function editStats(sound, { pcm, marks }) {
  const lines = [], ums = [];
  for (const { name, start, end } of marks)
    (name === "um" ? ums : lines).push(bestMatch(sound, pcm.subarray(Math.round(start * VIDEO_RATE), Math.round(end * VIDEO_RATE))));
  const win = VIDEO_RATE / 50;
  let last = -1, quiet = 0;
  for (let i = 0; i + win <= sound.length; i += win) {
    let sum = 0;
    for (let j = i; j < i + win; j++) sum += sound[j] ** 2;
    if (Math.sqrt(sum / win) < 0.005) continue;
    if (last >= 0) quiet = Math.max(quiet, (i - last) / VIDEO_RATE - 0.02);
    last = i;
  }
  const f = x => Math.round(x * 1000) / 1000;
  return { duration_s: f(sound.length / VIDEO_RATE), original_s: f(pcm.length / VIDEO_RATE),
    weakest_line: Math.min(...lines), strongest_um: Math.max(...ums), longest_quiet_s: f(quiet) };
}

// Tracks of a saved MP4 or WebM, read from the file without decoding it.
export async function videoTracks(bytes) {
  const { BufferSource, Input, MATROSKA, MP4, QTFF, WEBM } = await import("mediabunny");
  const input = new Input({ source: new BufferSource(bytes), formats: [MP4, QTFF, MATROSKA, WEBM] });
  try {
    const [video, audio] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
    const f = x => Math.round(x * 1000) / 1000;
    return { mp4: bytes.toString("latin1", 4, 8) === "ftyp", video: video && await video.getCodec(), audio: audio && await audio.getCodec(),
      width: video ? await video.getCodedWidth() : null, height: video ? await video.getCodedHeight() : null,
      frames: video ? (await video.computePacketStats()).packetCount : 0,
      video_s: video ? f(await video.computeDuration()) : null, audio_s: audio ? f(await audio.computeDuration()) : null };
  } finally {
    input.dispose();
  }
}

// The Reframe Video sample is drawn (src/tools/reframe-video/sample.js): someone in teal on the
// left, someone in amber on the right. The shirt says who a picture shows.
const SHIRTS = [[47, 143, 131], [217, 150, 43]];
export function whoIsShown({ teal, amber }) {
  const left = teal > 0.03, right = amber > 0.03;
  return left && right ? "both" : left ? "left" : right ? "right" : "nobody";
}
// When to look at the saved sample. The flow gives the first scene, up to 3.44 s, to the person on
// the right. At 6.8 s the person on the left speaks, and after 7.92 s only the right one is there.
export const REFRAME_LOOKS = [[1, "right"], [6.8, "left"], [9, "right"]];

// ---- The phone run.

export const ms = t => Math.round(performance.now() - t);

export async function runTools(env = process.env, target) {
  const only = env.IPHONE_SIX_ONLY ? env.IPHONE_SIX_ONLY.split(",").filter(Boolean) : null;
  const mutation = env.IPHONE_SIX_MUTATION ? MUTATIONS[env.IPHONE_SIX_MUTATION] : null;
  if (env.IPHONE_SIX_MUTATION && !mutation) throw Error("Unknown IPHONE_SIX_MUTATION " + env.IPHONE_SIX_MUTATION);
  for (const t of only || []) if (!TOOLS.includes(t)) throw Error("Unknown tool " + t);
  const tools = mutation ? [mutation.tool] : only || TOOLS;
  const outDir = env.IPHONE_SIX_OUT;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const qaRun = currentQaRun(env);
  const receipt = { v: 1, origin: target?.origin ?? ORIGIN, ...(target ? { private_candidate: target } : {}), qa_run: qaRun, mutation: env.IPHONE_SIX_MUTATION || null,
    release_before: target ? await verifyBuild(target, qaRun) : await productionRelease(), tools: {} };
  const driver = env.QA_SAFARIDRIVER_URL ? { url: env.QA_SAFARIDRIVER_URL, stop() {} }
    : await startDriver(Number(env.QA_SAFARIDRIVER_PORT) || 51963);
  let s;
  try {
    s = await openSession(driver.url, env.QA_IPHONE_UDID);
    bindPhone(s, target, qaRun);
    const caps = s.capabilities;
    receipt.device = { physical: caps["safari:useSimulator"] === false && String(caps.platformName).toLowerCase() === "ios",
      kind: caps["safari:deviceType"] || null, ios: caps["safari:platformVersion"] || null, safari: caps.browserVersion || null };
    receipt.audit = await auditMark(s, qaRun);
    for (const tool of tools) {
      const row = receipt.tools[tool] = { ok: false, step: "open", ms: null, backend: null };
      try {
        await FLOWS[tool]({ s, row, qaRun, outDir, hook: mutation?.tool === tool ? HOOKS[mutation.kind] : null });
        await s.verifyPage?.(tool);
        row.ok = true;
        row.step = "done";
      } catch (e) {
        if (e instanceof CandidateMismatch) throw e;
        row.error = String(e?.message || e).split("\n")[0].slice(0, 300);
        if (target) row.error = row.error.replaceAll(env.QA_IPHONE_UDID, "[device]");
        // A tab that crashed or a session that died: start a fresh one for the next tool.
        if (/session|disconnected|target window/i.test(row.error)) {
          await s.close();
          s = await openSession(driver.url, env.QA_IPHONE_UDID);
          bindPhone(s, target, qaRun);
          receipt.audit.reopened = (receipt.audit.reopened || 0) + 1;
          await auditMark(s, qaRun, false);
        }
      }
      try { row.reports = await s.js("return window.__six && window.__six.reports"); } catch {}
    }
  } finally {
    await s?.close();
    driver.stop();
  }
  receipt.release_after = target ? await verifyBuild(target, qaRun) : await productionRelease();
  return receipt;
}

// Mark the tab as an audit probe for this QA run and opt in to detailed reports, unless the
// browser signals GPC or Do Not Track, which the run respects.
export async function auditMark(s, qaRun, optIn = true) {
  // The old /privacy address rewrites itself to /support#privacy on load.
  const privacy = s.target ? s.target.origin + "/support" : ORIGIN + "/privacy";
  await s.navigate(privacy + "?td_probe=audit&td_qa_run=" + qaRun);
  // The page stores the mark from its own script, which can run just after navigation returns.
  await s.until(`sessionStorage.getItem("td-qa-run") === ${JSON.stringify(qaRun)}`, 10000).catch(() => {});
  const state = await s.js(`return { marked: sessionStorage.getItem("td-probe") === "audit" && sessionStorage.getItem("td-qa-run") === ${JSON.stringify(qaRun)},
    iphone: /iPhone/.test(navigator.userAgent) && navigator.maxTouchPoints > 0,
    opt_out: !!navigator.globalPrivacyControl || navigator.doNotTrack === "1" || window.doNotTrack === "1" }`);
  if (s.target && (!state.marked || !state.iphone)) throw Error("Missing iPhone audit mark");
  let detailed = "off";
  if (state.opt_out) detailed = "off (GPC or Do Not Track)";
  else if (optIn) {
    if (s.target) await s.js('if (document.querySelector("#basic-choice")?.checked) document.querySelector("#usage-choice:not(:checked)")?.click()');
    else await s.js('document.querySelector("#usage-choice")?.click()');
    await s.until('localStorage.getItem("td-metrics-v1") === "on"', 10000).then(() => { detailed = "on"; }, () => {});
  }
  return { ...state, detailed };
}

export async function openTool(s, tool, qaRun, hook) {
  await s.navigate((s.target?.origin ?? ORIGIN) + "/" + tool + "?td_probe=audit&td_qa_run=" + qaRun);
  await s.until(`document.readyState === "complete" && document.querySelector('main[data-panel="${tool}"]:not([hidden])')`, 60000);
  await s.js("return " + CAPTURE(qaRun));
  await s.verifyPage?.(tool);
  if (hook) await s.js("return " + hook);
}

// Tap the visible button in the tool whose text starts with `label`.
export async function tapButton(s, tool, label, timeoutMs = 20000) {
  const find = `[...document.querySelectorAll('main[data-panel="${tool}"] button')].find(b => b.getClientRects().length && !b.disabled
    && b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
  await s.until(find, timeoutMs, 500);
  await s.js(`document.querySelectorAll("[data-six]").forEach(e => e.removeAttribute("data-six")); (${find}).setAttribute("data-six", "1")`);
  await s.click('[data-six="1"]');
}

// Wait for the n-th save, then copy its bytes out of the page in slices.
export async function takeSave(s, n, timeoutMs) {
  await s.until(`window.__six.saves.length > ${n} && !window.__six.saves[${n}].pending`, timeoutMs, 500);
  const meta = await s.js(`const e = window.__six.saves[${n}]; return { name: e.name, type: e.type, size: e.size, error: e.error }`);
  if (meta.error) throw Error("save failed: " + meta.error);
  const parts = [], CHUNK = 786432;
  for (let at = 0; at < meta.size; at += CHUNK) {
    const b64 = await s.jsAsync(`const r = new FileReader();
      r.onload = () => done(String(r.result).split(",")[1] || "");
      r.readAsDataURL(window.__six.saves[${n}].blob.slice(arguments[0], arguments[0] + arguments[1]));`, [at, CHUNK]);
    parts.push(Buffer.from(b64, "base64"));
  }
  const bytes = Buffer.concat(parts);
  if (bytes.length !== meta.size) throw Error("save copied " + bytes.length + " of " + meta.size + " bytes");
  return { ...meta, bytes };
}

export function keep(outDir, tool, file) {
  if (!outDir) return null;
  const path = join(outDir, tool + "-" + file.name.replace(/[^\w.-]+/g, "_"));
  writeFileSync(path, file.bytes);
  return path;
}

// "1:05" to 65.
const clockSeconds = text => String(text).trim().split(":").reduce((sum, n) => sum * 60 + Number(n), 0);

export const backend = s => s.js('return document.querySelector("[data-backend]")?.dataset.backend || null');
export const COLD = 6 * 60000; // first use downloads the model over the phone's network
// Edit Video downloads about 580 MB, then reads the words on the phone's processor.
export const VIDEO_COLD = 15 * 60000, VIDEO_SAVE = 3 * 60000;

export const FLOWS = {
  async voice({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "voice", qaRun, hook);
    row.step = "edit text";
    await s.until('document.querySelector("#v-editBtn") && document.querySelector("#v-wavBtn")', 30000);
    await s.js(`const edit = document.querySelector("#v-editBtn"), editor = document.querySelector("#v-editor");
      edit.click(); editor.value = arguments[0]; editor.dispatchEvent(new Event("input", { bubbles: true })); edit.click();`, [VOICE_TEXT]);
    row.step = "save WAV";
    const t = performance.now();
    await s.click("#v-wavBtn");
    const file = await takeSave(s, 0, COLD);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "voice", file);
    row.wav = wavStats(file.bytes);
    row.words = words(VOICE_TEXT).length;
  },

  async transcribe({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "transcribe", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await s.click("#tx-sampleBtn");
    row.step = "transcript";
    await s.until('!document.querySelector("#tx-result").hidden && !document.querySelector("#tx-txtBtn").disabled && document.querySelector("#tx-output").textContent.trim()', COLD, 500);
    row.ms = ms(t);
    row.backend = await backend(s);
    const shown = await s.js('return document.querySelector("#tx-output").textContent');
    row.step = "save TXT";
    await s.click("#tx-txtBtn");
    const file = await takeSave(s, 0, 60000);
    row.step = "measure";
    row.file = keep(outDir, "transcribe", file);
    const text = file.bytes.toString("utf8");
    row.text = { name_ok: /-transcript\.txt$/.test(file.name), words: words(text).length,
      wer_file: wer(JFK_WORDS, text), wer_screen: wer(JFK_WORDS, shown) };
  },

  async cutout({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "cutout", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "cutout", "Try a sample");
    row.step = "result";
    await tapButton(s, "cutout", "Save transparent PNG", COLD);
    row.step = "save PNG";
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "cutout", file);
    const input = await s.jsAsync(`fetch(${JSON.stringify(SAMPLE_IMAGE)}).then(r => r.blob()).then(createImageBitmap)
      .then(b => done({ width: b.width, height: b.height }), e => done({ error: String(e) }))`);
    row.image = { ...cutoutStats(decodePng(file.bytes)), input_width: input.width, input_height: input.height };
  },

  async "clean-audio"({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "clean-audio", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "clean-audio", "Try a sample");
    row.step = "result";
    await tapButton(s, "clean-audio", "Save clean WAV", COLD);
    row.step = "save clean WAV";
    const clean = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    // The original has no Save key. Read what plays after the tap: both
    // versions side by side, the original second.
    row.step = "original WAV";
    await tapButton(s, "clean-audio", "Original");
    // The key is pressed before the player holds the preview with both versions.
    await s.until(`document.querySelector('main[data-panel="clean-audio"] [aria-label="Compare recordings"] button').ariaPressed === "true"`, 60000, 250);
    const player = `document.querySelector('main[data-panel="clean-audio"] .playback audio')`;
    const channels = () => s.jsAsync(`const a = ${player};
      if (a.currentSrc !== a.src) done(0);
      else fetch(a.src).then(r => r.arrayBuffer()).then(wav => done(new Uint16Array(wav, 22, 1)[0]), () => done(0))`);
    for (let end = Date.now() + 60000; await channels() !== 2; await new Promise(r => setTimeout(r, 250)))
      if (Date.now() > end) throw Error("the preview never held both versions");
    const original = { name: "original.wav", bytes: Buffer.from(await s.jsAsync(`
      fetch(${player}.src).then(r => r.arrayBuffer()).then(wav => {
        const both = new Int16Array(wav, 44), count = new Uint16Array(wav, 22, 1)[0], one = new Int16Array(22 + both.length / count);
        one.set(new Int16Array(wav, 0, 22));
        for (let i = 22; i < one.length; i++) one[i] = both[count * (i - 22) + count - 1];
        const head = new DataView(one.buffer);
        head.setUint32(4, one.byteLength - 8, true);
        head.setUint16(22, 1, true);
        head.setUint32(28, head.getUint32(24, true) * 2, true);
        head.setUint16(32, 2, true);
        head.setUint32(40, one.byteLength - 44, true);
        const r = new FileReader();
        r.onload = () => done(String(r.result).split(",")[1]);
        r.readAsDataURL(new Blob([one]));
      })`), "base64") };
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "clean-audio", clean);
    keep(outDir, "clean-audio", original);
    row.clean = wavStats(clean.bytes);
    row.original = wavStats(original.bytes);
  },

  async upscale({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "upscale", qaRun, hook);
    // The sample is the drawer art drawn 256 px wide on the backdrop color, as the page does.
    row.step = "reference";
    const ref = await s.jsAsync(`fetch(${JSON.stringify(SAMPLE_IMAGE)}).then(r => r.blob()).then(createImageBitmap).then(pic => {
        const c = document.createElement("canvas");
        c.width = ${UPSCALE_INPUT_WIDTH};
        c.height = Math.max(1, Math.round(pic.height * c.width / pic.width));
        const g = c.getContext("2d");
        g.fillStyle = ${JSON.stringify(SAMPLE_BACKDROP)};
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(pic, 0, 0, c.width, c.height);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let s = "";
        for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
        done({ width: c.width, height: c.height, rgba: btoa(s) });
      }, e => done({ error: String(e) }))`);
    if (ref.error) throw Error("reference image: " + ref.error);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "upscale", "Try a sample");
    row.step = "result";
    await tapButton(s, "upscale", "Save PNG", COLD);
    row.step = "save PNG";
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "upscale", file);
    row.image = { name_ok: /-upscaled\.png$/.test(file.name),
      ...upscaleStats(decodePng(file.bytes), { width: ref.width, height: ref.height, rgba: Buffer.from(ref.rgba, "base64") }) };
  },

  async "add-captions"({ s, row, qaRun, outDir, hook }) {
    const id = "add-captions";
    await openTool(s, id, qaRun, hook);
    const t = performance.now();
    row.step = "sample";
    await tapButton(s, id, "Try a sample");
    await s.until('document.querySelector(".cc-grid") && !document.querySelector(".cc").closest(".output").inert', VIDEO_COLD, 1000);
    row.ready_ms = ms(t);
    await tapButton(s, id, "Highlight");
    row.step = "save video";
    await tapButton(s, id, "Save video");
    const file = await takeSave(s, 0, VIDEO_SAVE);
    row.ms = ms(t);
    row.backend = await backend(s);
    row.file = keep(outDir, id, file);
    row.video = { name_ok: /-captioned\.mp4$/.test(file.name), ...await videoTracks(file.bytes) };
    row.step = "reopen";
    row.gold = await s.jsAsync(`const v = document.createElement("video"), url = URL.createObjectURL(window.__six.saves[0].blob);
      v.playsInline = v.muted = true;
      v.onerror = () => { URL.revokeObjectURL(url); done(0); };
      v.onloadedmetadata = () => { v.currentTime = 1.12; };
      v.onseeked = () => {
        const c = document.createElement("canvas"), g = c.getContext("2d");
        c.width = 270; c.height = 480;
        g.drawImage(v, 0, 0, 270, 480);
        const p = g.getImageData(0, 270, 270, 150).data;
        let n = 0;
        for (let i = 0; i < p.length; i += 4) if (p[i] > 210 && p[i+1] > 190 && p[i+2] < 125) n++;
        URL.revokeObjectURL(url);
        done(n);
      };
      v.src = url;`);
  },

  async "edit-video"({ s, row, qaRun, outDir, hook }) {
    const main = 'main[data-panel="edit-video"]', play = main + " .ev-player .round";
    const $ = (sel, rest = "") => `document.querySelector(${JSON.stringify(main + " " + sel)})${rest}`;
    await openTool(s, "edit-video", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "edit-video", "Try a sample");
    row.step = "transcript";
    // Stop waiting as soon as the panel gives up, or the page reloads because the phone ran out of memory.
    const found = $(".ev-text", '?.querySelector("[data-i]")'), says = $(".activity .readout", '?.textContent.trim() || ""');
    const stopped = `([...document.querySelectorAll(${JSON.stringify(main + " .activity button")})]
      .some(b => b.textContent.trim() === "Retry" && b.getClientRects().length) || /can.t edit video/.test(${says}))`;
    await s.until(`!window.__six || ${found} || ${stopped}`, VIDEO_COLD, 1000);
    const state = await s.js(`return { reloaded: !window.__six, ready: !!(${found}), says: ${says} }`);
    if (state.reloaded) throw Error("the page reloaded during the analysis");
    if (!state.ready) throw Error("the panel stopped: " + state.says.slice(0, 180));
    row.ready_ms = ms(t);
    await s.until(`!${$(".output", ".inert")}`, 10000);
    const count = () => s.js(`const n = q => document.querySelectorAll(${JSON.stringify(main)} + " .ev-text " + q).length;
      return { fillers: n(".filler"), cut_fillers: n(".filler.cut"), cut_pauses: n(".pause.cut"), cut_words: n("[data-i].cut:not(.filler):not(.pause)") }`);
    const shown = await s.js(`return [...document.querySelectorAll(${JSON.stringify(main + " .ev-text [data-i]:not(.pause):not(.filler)")})].map(e => e.textContent).join(" ")`);
    row.text = { words: words(shown).length, wer_screen: wer(VIDEO_WORDS, shown) };
    row.step = "remove fillers";
    await tapButton(s, "edit-video", "Remove fillers");
    row.after_fillers = await count();
    row.step = "shorten pauses";
    await tapButton(s, "edit-video", "Shorten pauses");
    row.after_pauses = await count();
    // Play the edit through to its end, as a person checking the cuts would.
    row.step = "preview";
    const label = `document.querySelector(${JSON.stringify(play)})?.getAttribute("aria-label")`;
    await s.click(play);
    await s.until(label + ' === "Pause"', 20000);
    await s.until(label + ' === "Play"', 60000);
    const clock = await s.js(`return ${$(".ev-player .timecode", ".textContent")}`);
    row.preview = { at_s: clockSeconds(clock.split("/")[0]), total_s: clockSeconds(clock.split("/")[1]) };
    row.step = "save video";
    await tapButton(s, "edit-video", "Save video");
    const file = await takeSave(s, 0, VIDEO_SAVE);
    row.ms = ms(t);
    await s.until(`/ is \\d+:\\d\\d(?:\\.\\d)? long\\.$/.test(${$(".ev-note", ".textContent")})`, 20000);
    const savedDuration = (await s.js(`return ${$(".ev-note", ".textContent")}`)).match(/ is (\d+:\d\d(?:\.\d)?) long\.$/)[1];
    row.shown_s = clockSeconds(savedDuration);
    row.shown_tenths = savedDuration.includes(".");
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "edit-video", file);
    row.video = { name_ok: /-edited\.mp4$/.test(file.name), ...await videoTracks(file.bytes) };
    row.sound = editStats(wavSamples(decodeSound(file.bytes, "mp4")), videoSample());
    // The phone reopens the saved file. The spread of gray levels is 0 for a blank picture.
    row.step = "reopen";
    row.picture = await s.jsAsync(`const v = document.createElement("video"), url = URL.createObjectURL(window.__six.saves[0].blob);
      const end = value => { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); done(value); };
      v.muted = v.playsInline = true;
      v.preload = "auto";
      v.onerror = () => end({ error: "the saved video does not open" });
      v.onloadedmetadata = () => { v.currentTime = v.duration / 2; };
      v.onseeked = () => setTimeout(() => {
        const c = document.createElement("canvas"), g = c.getContext("2d");
        c.width = c.height = 64;
        g.drawImage(v, 0, 0, 64, 64);
        const px = g.getImageData(0, 0, 64, 64).data, gray = [];
        for (let i = 0; i < px.length; i += 4) gray.push((px[i] + px[i + 1] + px[i + 2]) / 3);
        const mean = gray.reduce((a, b) => a + b) / gray.length;
        end({ contrast: Math.round(Math.sqrt(gray.reduce((a, b) => a + (b - mean) ** 2, 0) / gray.length) * 10) / 10 });
      }, 300);
      v.src = url;
      v.load();`, [], 30000);
    if (row.picture.error) throw Error(row.picture.error);
  },

  // The sample opens without the models: its scenes were found ahead of time. This checks the
  // framing, the encoder and the save on the phone, not how well the phone finds people.
  async "reframe-video"({ s, row, qaRun, outDir, hook }) {
    const main = 'main[data-panel="reframe-video"]', play = main + " .td-keys button";
    const $ = (sel, rest = "") => `document.querySelector(${JSON.stringify(main + " " + sel)})${rest}`;
    await openTool(s, "reframe-video", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "reframe-video", "Try a sample");
    row.step = "preview ready";
    const says = $(".activity .readout", '?.textContent.trim() || ""');
    const stopped = `([...document.querySelectorAll(${JSON.stringify(main + " .activity button")})]
      .some(b => b.textContent.trim() === "Retry" && b.getClientRects().length) || /can.t save/.test(${says}))`;
    await s.until(`!window.__six || ${$(".rf")} || ${stopped}`, 2 * 60000, 500);
    const state = await s.js(`return { reloaded: !window.__six, ready: !!${$(".rf")}, says: ${says} }`);
    if (state.reloaded) throw Error("the page reloaded while the sample was opening");
    if (!state.ready) throw Error("the panel stopped: " + state.says.slice(0, 180));
    row.ready_ms = ms(t);
    await s.until(`!${$(".output", ".inert")}`, 10000);
    // Follow the other person in the first scene, as someone correcting the choice would.
    row.step = "pick a face";
    await tapButton(s, "reframe-video", "Framing");
    const face = main + ' .rf-people [aria-label="Follow the person on the right"]';
    await s.until(`document.querySelector(${JSON.stringify(face)})`, 20000);
    await s.click(face);
    row.picked = await s.js(`return ${$(".rf-note", ".textContent")} === "Section 1 now follows the person on the right."`);
    await tapButton(s, "reframe-video", "Preview");
    row.step = "preview";
    const label = `document.querySelector(${JSON.stringify(play)})?.getAttribute("aria-label")`;
    await s.click(play);
    await s.until(label + ' === "Pause"', 20000);
    await s.until(label + ' === "Play"', 60000);
    const clock = await s.js(`return ${$(".timecode", ".textContent")}`);
    row.preview = { at_s: clockSeconds(clock.split("/")[0]), total_s: clockSeconds(clock.split("/")[1]) };
    row.step = "save video";
    await tapButton(s, "reframe-video", "Save video");
    const file = await takeSave(s, 0, VIDEO_SAVE);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "reframe-video", file);
    row.video = { name_ok: /-vertical\.mp4$/.test(file.name), ...await videoTracks(file.bytes) };
    row.sound = wavStats(decodeSound(file.bytes, "mp4"));
    // The phone reopens the saved file and looks for the shirts.
    row.step = "reopen";
    const seen = await s.jsAsync(`const v = document.createElement("video"), url = URL.createObjectURL(window.__six.saves[0].blob);
      const [times, shirts] = arguments, looks = [], shares = [];
      const end = value => { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); done(value); };
      v.muted = v.playsInline = true;
      v.preload = "auto";
      v.onerror = () => end({ error: "the saved video does not open" });
      v.onloadedmetadata = () => { v.currentTime = times[0]; };
      v.onseeked = () => setTimeout(() => {
        const c = document.createElement("canvas"), g = c.getContext("2d");
        c.width = 90;
        c.height = 160;
        g.drawImage(v, 0, 0, 90, 160);
        const px = g.getImageData(0, 0, 90, 160).data, near = shirts.map(() => 0);
        for (let i = 0; i < px.length; i += 4) shirts.forEach((s, n) => { if (Math.hypot(px[i] - s[0], px[i + 1] - s[1], px[i + 2] - s[2]) < 40) near[n]++; });
        looks.push({ t: times[looks.length], teal: near[0] * 4 / px.length, amber: near[1] * 4 / px.length });
        if (looks.length < times.length) v.currentTime = times[looks.length];
        else end({ looks });
      }, 300);
      v.src = url;
      v.load();`, [REFRAME_LOOKS.map(([t]) => t), SHIRTS], 60000);
    if (seen.error) throw Error(seen.error);
    row.shows = Object.fromEntries(seen.looks.map(look => [look.t, whoIsShown(look)]));
  },

  async "find-moments"({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "find-moments", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "find-moments", "Try a sample");
    await tapButton(s, "find-moments", "Save list", COLD);
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.backend = await backend(s);
    row.file = keep(outDir, "find-moments", file);
    row.list = { count: momentsFromList(file.bytes).length };
  },

  async "identify-speakers"({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "identify-speakers", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "identify-speakers", "Try a sample");
    await tapButton(s, "identify-speakers", "Save JSON", COLD);
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.backend = await backend(s);
    row.file = keep(outDir, "identify-speakers", file);
    const parsed = JSON.parse(file.bytes.toString("utf8"));
    row.json = { ok: Array.isArray(parsed.turns), speakers: parsed.speakers?.length ?? 0, turns: parsed.turns?.length ?? 0 };
  },

  async "remove-music"({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "remove-music", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "remove-music", "Try a sample");
    await tapButton(s, "remove-music", "Save voice WAV", COLD);
    const voice = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.backend = await backend(s);
    row.file = keep(outDir, "remove-music", voice);
    row.voice = wavStats(voice.bytes);
  },
};

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  runTools().then(r => console.log(JSON.stringify(r, null, 2)), e => {
    console.error(String(e?.message || e).split("\n")[0]);
    process.exitCode = 1;
  });
}
