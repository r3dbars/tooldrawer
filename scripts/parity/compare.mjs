// Compares the results one parity case saved on each surface, pairwise, and turns the
// comparisons into score records (check `parity.<tool>`). See docs/parity.md.
//
// Every pair gets `hash_equal` (the saved bytes) and the field differences for its output type.
// `match` is 1 when every field difference is within the pair's limit:
//   - pairs using the same model on the same runtime (web, panel and directory; cli and local-mcp) must agree exactly;
//   - pairs that cross from the browser to Node get the tool's measured TOLERANCES.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { errors } from "../bench/metrics.mjs";
import { score, validateScore } from "../loop/contracts.mjs";
import { framePsnr, readImage, readVideo, readWav, sha256 } from "./media.mjs";
import { checkPhotoPair, inspectPhotos, photosPass, pngDiff } from "./photos.mjs";
import { SAME_RUNTIME, pairsOf } from "./cases.mjs";
import { keepsStereo } from "./stereo.mjs";
import { sameEncoderInput } from "./encoder.mjs";

// Cross-runtime limits, measured from repeated runs (docs/parity.md has the numbers and why each
// is not exact). A field without an entry here must be exact on every pair; null reports the
// field with no limit, for a field that cannot mean the same on both runtimes.
//   wav: pcm_mae (mean |a-b| / full scale), duration_diff_ms, heard_wer (words heard in each)
//   png: pixel_mae (mean |a-b| over RGBA / 255), alpha_iou (alpha >= 128), alpha_mae
//   text: wer, cer
//   video: tracks_equal (codecs, picture size, sample rate, channels), duration_diff_ms, frames_diff,
//     pixel_mae (over every frame, scaled down), pcm_mae, heard_wer; encoder_input_equal for a case with `encoder`
//
// Each limit is the largest value measured in repeated runs at one commit (docs/parity.md, "Measured").
// Every surface is deterministic, so the runs agree exactly and the limit is that value, rounded
// up in its second significant digit: a change that widens the gap fails.
export const TOLERANCES = {
  // The website's CPU voice runs Kokoro through the npm library kokoro-js in WebAssembly; the
  // package runs the same Q8 model in onnxruntime-node. Same tokens, same style vector, but the
  // duration predictor rounds differently, so the take is 125 ms longer in Node and every sample
  // after the first shifted word moves. Samples cannot be compared; the words heard and the length can.
  voice: { duration_diff_ms: 130, pcm_mae: null },
  // The same rounding over 23 seconds: six sentences, with the pauses in the same places.
  "voice+second": { duration_diff_ms: 800, pcm_mae: null },
  // The same RNNoise build (same SHA-256) gets the same samples in Chrome and in Node and still
  // returns slightly different output: at most 24 of 32768, 64.7 dB SNR. Our own code around it
  // (decode, frame scaling, voice mix, rounding) now matches.
  "clean-audio": { pcm_mae: 1.9e-5 },
  // The mono MP3 has faint hiss above 17 kHz, where Chrome and ffmpeg resample differently, and RNNoise
  // magnifies the difference. Measured 3.4347e-5. The resampled length differs by one sample.
  "clean-audio+second": { duration_diff_ms: 0.021, pcm_mae: 3.5e-5 },
  // The website resizes the photo to the model's 1024 square and the mask back with canvas
  // (imageSmoothingQuality high); the package uses sharp (cubic up, its default kernel down).
  // Interior pixels agree; 1.6% of pixels, all on the subject's edge, differ.
  cutout: { pixel_mae: 0.0031, alpha_iou: 0.998, alpha_mae: 0.0014 },
  // The model's RGB tiles are shared code and agree; the smooth 4x base the detail is added to is
  // canvas in the browser and a bicubic sharp affine in Node. 15% of pixels differ, by at most 14.
  upscale: { pixel_mae: 0.0014 },
};

const EXACT = { reference_size_equal: 1, reference_pixels_equal: 1, web_default_equal: 1, pcm_mae: 0, duration_diff_ms: 0, rate_equal: 1, heard_wer: 0, size_equal: 1, pixel_mae: 0, alpha_iou: 1, alpha_mae: 0,
  text_equal: 1, wer: 0, cer: 0, json_equal: 1, count_diff: 0, timing_diff_ms: 0, score_diff: 0,
  tracks_equal: 1, frames_diff: 0, encoder_input_equal: 1, default_export_ok: 1, stereo_ok: 1 };
// The direction a field improves in, and its unit.
const FIELDS = {
  hash_equal: ["bool", "none"],
  default_export_ok: ["bool", "higher"],
  stereo_ok: ["bool", "higher"],
  reference_size_equal: ["bool", "higher"], reference_pixels_equal: ["bool", "higher"], web_default_equal: ["bool", "higher"],
  rate_equal: ["bool", "higher"], duration_diff_ms: ["ms", "lower"], pcm_mae: ["ratio", "lower"], heard_wer: ["ratio", "lower"],
  size_equal: ["bool", "higher"], pixel_mae: ["ratio", "lower"], alpha_iou: ["ratio", "higher"], alpha_mae: ["ratio", "lower"],
  encoder_input_equal: ["bool", "higher"], tracks_equal: ["bool", "higher"], frames_diff: ["count", "lower"],
  text_equal: ["bool", "higher"], wer: ["ratio", "lower"], cer: ["ratio", "lower"],
  json_equal: ["bool", "higher"], count_diff: ["count", "lower"], timing_diff_ms: ["ms", "lower"], score_diff: ["ratio", "lower"],
};
const opFor = better => (better === "higher" ? ">=" : "<=");

// A result file's type from its extension.
const TYPES = { ".wav": "wav", ".png": "png", ".txt": "text", ".json": "json", ".mp4": "video", ".webm": "video" };
// The words of a transcript. The website's TXT puts each part of a long recording in its own
// paragraph after its start time ("[00:24] "); the CLI and local MCP return the words alone.
export const transcriptWords = s => String(s).replace(/^\[(?:\d+:)?\d+:\d{2}\] /gm, "").replace(/\s+/g, " ").trim();

// Reads every surface's saved result for one tool: { surface: { type, bytes, sha } }. A video is
// decoded here too (`video`); one that ffmpeg cannot open is no result.
export async function readResults(dir) {
  const out = {};
  let names = [];
  try { names = await readdir(dir); } catch { return out; }
  for (const name of names) {
    const m = /^(web|panel|directory|cli|local-mcp)(\.(?:wav|png|txt|json|mp4|webm))$/.exec(name);
    if (!m) continue;
    const [, surface, ext] = m;
    const bytes = await readFile(join(dir, name));
    const result = { type: TYPES[ext], bytes, sha: sha256(bytes) };
    if (result.type === "video") {
      result.path = join(dir, name);
      try { result.video = await readVideo(result.path); } catch { continue; }
      result.encoder = await readFile(join(dir, surface + ".encoder.json"), "utf8").then(JSON.parse).catch(() => null);
    } else if (result.type === "json") {
      try { result.json = JSON.parse(bytes.toString("utf8")); } catch { continue; }
    }
    out[surface] = result;
  }
  return out;
}

const meanDiff = (a, b, scale) => {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return n ? sum / n / scale : 1;
};
async function heardWer(a, b, hear) {
  const [x, y] = [transcriptWords(await hear(a)), transcriptWords(await hear(b))];
  return x ? errors(x, y, "word").rate : (y ? 1 : 0);
}

// Canonical semantic payload for structured JSON results so filesystem paths (`source` vs
// `inputPath`/`outputPath`) never mask real semantic differences or falsely break cli:local-mcp.
export function canonicalJson(tool, data) {
  if (!data || typeof data !== "object") return data;
  if (tool === "find-moments") {
    return {
      tool: data.tool ?? null,
      mode: data.mode ?? null,
      query: data.query ?? null,
      durationSec: data.durationSec ?? null,
      sampledFrames: data.sampledFrames ?? null,
      moments: Array.isArray(data.moments) ? data.moments.map(m => ({
        rank: m.rank, start: m.start, end: m.end, peakSec: m.peakSec,
        score: m.score, confidence: m.confidence, reason: m.reason,
        ...(m.query != null ? { query: m.query } : {}),
      })) : [],
      chapters: data.chapters ?? "",
    };
  }
  if (tool === "identify-speakers") {
    return {
      durationSec: data.durationSec ?? null,
      speakerCount: data.speakerCount ?? null,
      transcriptAligned: Boolean(data.transcriptAligned),
      speakers: Array.isArray(data.speakers) ? data.speakers.map(s => ({
        id: s.id, label: s.label, speakingSec: s.speakingSec, share: s.share,
        turnCount: s.turnCount, sampleStartSec: s.sampleStartSec, sampleEndSec: s.sampleEndSec,
      })) : [],
      turns: Array.isArray(data.turns) ? data.turns.map(t => ({
        id: t.id, speakerId: t.speakerId, speaker: t.speaker, start: t.start, end: t.end,
        durationSec: t.durationSec, overlap: Boolean(t.overlap),
        ...(t.text != null ? { text: t.text } : {}),
      })) : [],
    };
  }
  return data;
}

function diffJson(tool, rawA, rawB) {
  const a = canonicalJson(tool, rawA), b = canonicalJson(tool, rawB);
  const f = { json_equal: isDeepStrictEqual(a, b) ? 1 : 0 };
  if (tool === "find-moments") {
    f.duration_diff_ms = Math.abs((a.durationSec ?? 0) - (b.durationSec ?? 0)) * 1000;
    f.count_diff = Math.abs(a.moments.length - b.moments.length);
    const n = Math.min(a.moments.length, b.moments.length);
    let maxTime = 0, maxScore = 0;
    for (let i = 0; i < n; i++) {
      const x = a.moments[i], y = b.moments[i];
      maxTime = Math.max(maxTime, Math.abs(x.start - y.start), Math.abs(x.end - y.end), Math.abs(x.peakSec - y.peakSec));
      maxScore = Math.max(maxScore, Math.abs(x.score - y.score));
    }
    f.timing_diff_ms = Math.round(maxTime * 1000 * 1000) / 1000;
    f.score_diff = Math.round(maxScore * 1e6) / 1e6;
  } else if (tool === "identify-speakers") {
    f.duration_diff_ms = Math.abs((a.durationSec ?? 0) - (b.durationSec ?? 0)) * 1000;
    f.count_diff = Math.abs((a.speakerCount ?? 0) - (b.speakerCount ?? 0)) + Math.abs(a.turns.length - b.turns.length);
    let maxTime = 0;
    for (let i = 0; i < Math.min(a.turns.length, b.turns.length); i++) {
      const x = a.turns[i], y = b.turns[i];
      maxTime = Math.max(maxTime, Math.abs(x.start - y.start), Math.abs(x.end - y.end));
    }
    for (let i = 0; i < Math.min(a.speakers.length, b.speakers.length); i++) {
      const x = a.speakers[i], y = b.speakers[i];
      maxTime = Math.max(maxTime, Math.abs(x.speakingSec - y.speakingSec),
        Math.abs(x.sampleStartSec - y.sampleStartSec), Math.abs(x.sampleEndSec - y.sampleEndSec));
    }
    f.timing_diff_ms = Math.round(maxTime * 1000 * 1000) / 1000;
  }
  return f;
}

// Field differences between two results of the same type. `hear` turns a WAV into words, for
// audio that two engines render with different timing (speech): the words should still agree.
export async function fieldDiff(a, b, { hear, encoder, tool, variant } = {}) {
  const f = { hash_equal: a.sha === b.sha ? 1 : 0 };
  if (variant === "stereo") f.stereo_ok = 0;
  if (a.type !== b.type) return { ...f, size_equal: 0 };
  if (a.type === "wav") {
    const x = readWav(a.bytes), y = readWav(b.bytes);
    if (variant === "stereo") f.stereo_ok = Number(keepsStereo(x) && keepsStereo(y));
    f.rate_equal = x.rate === y.rate && x.channels === y.channels ? 1 : 0;
    f.duration_diff_ms = Math.abs(x.samples.length - y.samples.length) / (x.rate * x.channels) * 1000;
    f.pcm_mae = meanDiff(x.samples, y.samples, 32768);
    if (hear) f.heard_wer = await heardWer(a, b, hear);
  } else if (a.type === "png") {
    Object.assign(f, pngDiff(a.image ?? await readImage(a.bytes), b.image ?? await readImage(b.bytes)));
  } else if (a.type === "video") {
    const x = a.video, y = b.video;
    if (encoder) f.encoder_input_equal = sameEncoderInput(a, b);
    f.tracks_equal = x.tracks === y.tracks ? 1 : 0;
    f.duration_diff_ms = Math.abs(x.duration - y.duration) * 1000;
    f.frames_diff = Math.abs(x.times.length - y.times.length);
    f.pixel_mae = meanDiff(x.frames, y.frames, 255);
    f.pcm_mae = meanDiff(x.samples, y.samples, 32768);
    if (hear) f.heard_wer = await heardWer(a, b, hear);
  } else if (a.type === "text") {
    const x = transcriptWords(a.bytes.toString("utf8")), y = transcriptWords(b.bytes.toString("utf8"));
    f.text_equal = x === y ? 1 : 0;
    f.wer = x ? errors(x, y, "word").rate : (y ? 1 : 0);
    f.cer = x ? errors(x, y, "char").rate : (y ? 1 : 0);
  } else if (a.type === "json") {
    const x = a.json ?? JSON.parse(a.bytes.toString("utf8")), y = b.json ?? JSON.parse(b.bytes.toString("utf8"));
    Object.assign(f, diffJson(tool, x, y));
  }
  return f;
}

// The limit a field has on a pair: exact on the same runtime, else the case's tolerance.
export function limitFor(id, pair, field, tolerances = TOLERANCES) {
  if (field === "hash_equal") return null;
  if (!SAME_RUNTIME.has(pair) && tolerances[id] && field in tolerances[id]) return tolerances[id][field];
  return EXACT[field] ?? null;
}
// One transcription per saved file, however many pairs it is in.
const heardCache = new WeakMap();
const memo = hear => result => {
  if (!heardCache.has(result)) heardCache.set(result, hear(result.video?.wav ?? result.bytes));
  return heardCache.get(result);
};
const within = (value, limit, better) => (better === "higher" ? value >= limit : value <= limit);

// Check the normal browser export against the software reference on the SAME surface.
// Pixel comparison between surfaces remains exact. Different H.264 encoders must keep
// each full-size frame within 1% RMS of full scale (40 dB), with identical audio and timing.
export async function checkDefaultExport(reference, normal, measure = framePsnr) {
  const x = reference?.video, y = normal?.video;
  if (!x || !y) return { ok: false, reason: "missing video" };
  if (!sameEncoderInput(reference, normal, { pixels: false })) return { ok: false, reason: "encoder settings or timing" };
  if (x.tracks !== y.tracks || x.duration !== y.duration || !isDeepStrictEqual(x.times, y.times))
    return { ok: false, reason: "tracks or timing" };
  if (!x.samples.length || !isDeepStrictEqual(x.samples, y.samples)) return { ok: false, reason: "audio" };
  const db = await measure(reference.path, normal.path);
  if (db.length !== x.times.length || !db.length) return { ok: false, reason: "missing frame" };
  const worst = Math.min(...db);
  return { ok: worst >= 40, frames: db.length, worstPsnr: worst === Infinity ? "identical" : worst };
}

// Compares every pair of the surfaces a case expects. A surface that saved nothing makes each of
// its pairs a failure with no value. `hear` is used for cases that set `heard`.
export async function compareCase(c, dir, { hear } = {}) {
  const results = await readResults(dir);
  const photos = c.photo && await inspectPhotos(c, results, dir, TOLERANCES.cutout);
  const defaults = {};
  if (c.softwareReference) {
    const normal = await readResults(join(dir, "default"));
    for (const s of c.surfaces) defaults[s] = await checkDefaultExport(results[s], normal[s]);
  }
  const pairs = [];
  for (const pair of pairsOf(c.surfaces)) {
    const [a, b] = pair.split(":");
    if (!results[a] || !results[b]) { pairs.push({ pair, missing: [a, b].filter(s => !results[s]), fields: {}, match: null }); continue; }
    const heard = c.heard && hear ? memo(hear) : undefined;
    const fields = await fieldDiff(results[a], results[b], { hear: heard, encoder: c.encoder, tool: c.tool, variant: c.variant });
    if (c.softwareReference) fields.default_export_ok = Number(defaults[a].ok && defaults[b].ok);
    const basis = photos && checkPhotoPair(c.tool, photos, a, b, fields);
    const failing = Object.entries(fields).filter(([k, v]) => {
      const limit = limitFor(c.id ?? c.tool, pair, k);
      return limit != null && !within(v, limit, FIELDS[k][1]);
    }).map(([k]) => k);
    pairs.push({ pair, ...(basis && { basis }), fields, failing, match: failing.length ? 0 : 1 });
  }
  return { tool: c.tool, id: c.id ?? c.tool, ...(c.variant && { variant: c.variant }),
    ...(photos && { photos }), ...(c.softwareReference && { defaults }),
    surfaces: c.surfaces, ran: c.surfaces.filter(s => results[s]), pairs };
}

// Score records for one run. git, at, run_id and env come from the runner.
export function parityScores(report, base = {}) {
  const out = [];
  const add = r => out.push(validateScore(score({ ...base, ...r })));
  let matched = 0, mismatched = 0, failed = 0;
  for (const c of report.cases) {
    const check = "parity." + c.tool;
    for (const [name, result] of Object.entries(c.defaults ?? {}))
      add({ check, tool: c.tool, metric: name + ".default_export_ok", value: Number(result.ok),
        unit: "bool", better: "higher", threshold: { op: "==", value: 1 } });
    if (c.photos) add({ check, tool: c.tool, metric: "photo_outputs", value: Number(photosPass(c)),
      unit: "bool", better: "higher", threshold: { op: "==", value: 1 } });
    // Keep existing first-case keys and give every other variant its own metrics.
    const pre = c.variant && c.variant !== "first" ? c.variant + "." : "";
    for (const p of c.pairs) {
      if (p.match == null) {
        failed++;
        add({ check, tool: c.tool, metric: pre + p.pair + ".match", value: null, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } });
        out[out.length - 1] = validateScore({ ...out[out.length - 1], verdict: "fail" });
        continue;
      }
      if (p.match) matched++; else mismatched++;
      add({ check, tool: c.tool, metric: pre + p.pair + ".match", value: p.match, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } });
      for (const [field, value] of Object.entries(p.fields)) {
        const [unit, better] = FIELDS[field];
        const limit = limitFor(c.id, p.pair, field);
        add({ check, tool: c.tool, metric: pre + p.pair + "." + field, value, unit, better,
          ...(limit != null && { threshold: { op: field.endsWith("_equal") ? "==" : opFor(better), value: limit } }) });
      }
    }
    add({ check, tool: c.tool, metric: pre + "surfaces_ran", value: c.ran.length, unit: "count", better: "higher", n: c.surfaces.length,
      threshold: { op: ">=", value: c.surfaces.length } });
  }
  const check = report.partial ? "parity.partial" : "parity";
  const pairs = matched + mismatched + failed;
  add({ check, metric: "pairs_matched", value: matched, unit: "count", better: "higher", n: pairs, threshold: { op: ">=", value: pairs } });
  add({ check, metric: "pairs_mismatched", value: mismatched, unit: "count", better: "lower", n: pairs, threshold: { op: "<=", value: 0 } });
  add({ check, metric: "pairs_failed", value: failed, unit: "count", better: "lower", n: pairs, threshold: { op: "<=", value: 0 } });
  return out;
}
