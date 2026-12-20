// Compares the results one parity case saved on each surface, pairwise, and turns the
// comparisons into score records (check `parity.<tool>`). See docs/parity.md.
//
// Every pair gets `hash_equal` (the saved bytes) and the field differences for its output type.
// `match` is 1 when every field difference is within the pair's limit:
//   - pairs on the same runtime (web, panel and directory; cli and local-mcp) must agree exactly;
//   - pairs that cross from the browser to Node get the tool's measured TOLERANCES.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { errors, maskScores } from "../bench/metrics.mjs";
import { score, validateScore } from "../loop/contracts.mjs";
import { readImage, readWav, sha256 } from "./media.mjs";
import { SAME_RUNTIME, pairsOf } from "./cases.mjs";

// Cross-runtime limits, measured from repeated runs (docs/parity.md has the numbers and why each
// is not exact). A field without an entry here must be exact on every pair; null reports the
// field with no limit, for a field that cannot mean the same on both runtimes.
//   wav: pcm_mae (mean |a-b| / full scale), duration_diff_ms, heard_wer (words heard in each)
//   png: pixel_mae (mean |a-b| over RGBA / 255), alpha_iou (alpha >= 128), alpha_mae
//   text: wer, cer
//
// Each limit is the largest value measured in 5 runs at one commit (docs/parity.md, "Measured").
// Every surface is deterministic, so the runs agree exactly and the limit is that value, rounded
// up in its second significant digit: a change that widens the gap fails.
export const TOLERANCES = {
  // The website's CPU voice runs Kokoro in the app's own graph engine (src/tools/kokoro-js); the
  // package runs the same Q8 model in onnxruntime-node. Same tokens, same style vector, but the
  // duration predictor rounds differently, so the take is 125 ms longer in Node and every sample
  // after the first shifted word moves. Samples cannot be compared; the words heard and the length can.
  voice: { duration_diff_ms: 130, pcm_mae: null },
  // The same RNNoise build (same SHA-256) gets the same samples in Chrome and in Node and still
  // returns slightly different output: at most 24 of 32768, 64.7 dB SNR. Our own code around it
  // (decode, frame scaling, voice mix, rounding) now matches.
  "clean-audio": { pcm_mae: 1.9e-5 },
  // The website resizes the photo to the model's 1024 square and the mask back with canvas
  // (imageSmoothingQuality high); the package uses sharp (cubic up, its default kernel down).
  // Interior pixels agree; 1.6% of pixels, all on the subject's edge, differ.
  cutout: { pixel_mae: 0.0031, alpha_iou: 0.998, alpha_mae: 0.0014 },
  // The model's luma tiles are shared code and agree; the smooth 3x base the detail is added to is
  // canvas in the browser and a bicubic sharp affine in Node. 15% of pixels differ, by at most 14.
  upscale: { pixel_mae: 0.0014 },
};

const EXACT = { pcm_mae: 0, duration_diff_ms: 0, rate_equal: 1, heard_wer: 0, size_equal: 1, pixel_mae: 0, alpha_iou: 1, alpha_mae: 0,
  text_equal: 1, wer: 0, cer: 0, fields_equal: 1, field_diff: 0 };
// The direction a field improves in, and its unit.
const FIELDS = {
  hash_equal: ["bool", "none"],
  rate_equal: ["bool", "higher"], duration_diff_ms: ["ms", "lower"], pcm_mae: ["ratio", "lower"], heard_wer: ["ratio", "lower"],
  size_equal: ["bool", "higher"], pixel_mae: ["ratio", "lower"], alpha_iou: ["ratio", "higher"], alpha_mae: ["ratio", "lower"],
  text_equal: ["bool", "higher"], wer: ["ratio", "lower"], cer: ["ratio", "lower"],
  fields_equal: ["bool", "higher"], field_diff: ["count", "lower"],
};
const opFor = better => (better === "higher" ? ">=" : "<=");

// A result file's type from its extension.
const typeOf = ext => ({ ".wav": "wav", ".png": "png", ".gif": "image", ".webp": "image", ".jpg": "image",
  ".txt": "text", ".srt": "text", ".vtt": "text", ".csv": "text", ".json": "json", ".pdf": "pdf", ".zip": "zip" })[ext] ?? "bytes";
export const normText = s => String(s).replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();

// Reads every surface's saved result for one tool: { surface: { type, bytes, sha } }.
export async function readResults(dir) {
  const out = {};
  let names = [];
  try { names = await readdir(dir); } catch { return out; }
  for (const name of names) {
    const m = /^(web|panel|directory|cli|local-mcp)(\.[a-z0-9]+)$/.exec(name);
    if (!m) continue;
    const [, surface, ext] = m;
    // convert-image saves the picture and the reported fields; the fields are compared as well.
    if (ext === ".json" && names.includes(surface + ".png")) { out[surface + "#fields"] = { type: "json", bytes: await readFile(join(dir, name)) }; continue; }
    const bytes = await readFile(join(dir, name));
    out[surface] = { type: typeOf(ext), bytes, sha: sha256(bytes) };
  }
  for (const [k, v] of Object.entries(out)) if (k.endsWith("#fields")) { const s = k.slice(0, -7); if (out[s]) out[s].fields = JSON.parse(v.bytes); delete out[k]; }
  return out;
}

// A PDF without the parts that change on every save: the dates and document ID, which pdf-lib
// also writes inside compressed object streams, so streams are inflated first. The
// cross-reference stream only lists byte offsets, which move whenever a date compresses to a
// different length, so it is dropped with the other offsets and lengths.
export function stablePdf(bytes) {
  const text = bytes.toString("latin1")
    .replace(/\d+ \d+ obj\s*<<(?:(?!endobj)[\s\S])*?\/Type\s*\/XRef[\s\S]*?endobj/g, "")
    .replace(/stream\r?\n([\s\S]*?)\r?\nendstream/g, (all, body) => {
      try { return "stream\n" + inflateSync(Buffer.from(body, "latin1")).toString("latin1") + "\nendstream"; } catch { return all; }
    });
  return text.replace(/\/(CreationDate|ModDate)\s*\([^)]*\)/g, "").replace(/\/ID\s*\[[^\]]*\]/g, "")
    .replace(/\/Length\s+\d+/g, "").replace(/startxref\s+\d+/g, "").replace(/\d{10} \d{5} [nf]/g, "");
}

// The app exports uncompressed batches. Compare every named file, ignoring ZIP
// timestamps and normalizing PDF metadata just as for single-file downloads.
function batch(bytes) {
  const files = new Map();
  let i = 0;
  while (bytes.readUInt32LE(i) === 0x04034b50) {
    if (bytes.readUInt16LE(i + 8) !== 0 || bytes.readUInt16LE(i + 6) & 8) throw Error("Unsupported batch encoding");
    const size = bytes.readUInt32LE(i + 18), n = bytes.readUInt16LE(i + 26);
    const name = bytes.toString("utf8", i + 30, i + 30 + n);
    const start = i + 30 + n + bytes.readUInt16LE(i + 28);
    if (!size || files.has(name) || start + size > bytes.length) throw Error("Invalid batch member");
    const data = bytes.subarray(start, start + size);
    files.set(name, name.endsWith(".pdf") ? stablePdf(data) : sha256(data));
    i = start + size;
  }
  if (!files.size || bytes.readUInt32LE(i) !== 0x02014b50) throw Error("Invalid batch");
  return files;
}

// Field differences between two results of the same type. `hear` turns a WAV into words, for
// audio that two engines render with different timing (speech): the words should still agree.
export async function fieldDiff(a, b, { hear } = {}) {
  const f = { hash_equal: a.sha === b.sha ? 1 : 0 };
  if (a.type !== b.type) return { ...f, size_equal: 0 };
  if (a.type === "wav") {
    const x = readWav(a.bytes), y = readWav(b.bytes);
    f.rate_equal = x.rate === y.rate && x.channels === y.channels ? 1 : 0;
    f.duration_diff_ms = Math.abs(x.samples.length - y.samples.length) / x.rate * 1000;
    const n = Math.min(x.samples.length, y.samples.length);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Math.abs(x.samples[i] - y.samples[i]);
    f.pcm_mae = n ? sum / n / 32768 : 1;
    if (hear) {
      const [x, y] = [normText(await hear(a)), normText(await hear(b))];
      f.heard_wer = x ? errors(x, y, "word").rate : (y ? 1 : 0);
    }
  } else if (a.type === "png" || a.type === "image") {
    const x = await readImage(a.bytes), y = await readImage(b.bytes);
    f.size_equal = x.width === y.width && x.height === y.height ? 1 : 0;
    if (f.size_equal) {
      let sum = 0, varied = false;
      const ax = new Uint8Array(x.width * x.height), ay = new Uint8Array(ax.length);
      for (let i = 0; i < x.rgba.length; i++) sum += Math.abs(x.rgba[i] - y.rgba[i]);
      for (let p = 0; p < ax.length; p++) { ax[p] = x.rgba[4 * p + 3]; ay[p] = y.rgba[4 * p + 3]; varied ||= ax[p] !== 255 || ay[p] !== 255; }
      f.pixel_mae = sum / x.rgba.length / 255;
      // Alpha agreement only means something when a result has transparency (cutouts).
      if (varied) {
        // Two fully transparent results agree; maskScores has no union to divide by.
        const empty = !ax.some(v => v >= 128) && !ay.some(v => v >= 128);
        const m = empty ? { iou: 1, alphaMAE: ax.reduce((s, v, i) => s + Math.abs(v - ay[i]), 0) / (255 * ax.length) } : maskScores(ax, ay);
        f.alpha_iou = m.iou;
        f.alpha_mae = m.alphaMAE;
      }
    }
  } else if (a.type === "text") {
    const x = normText(a.bytes.toString("utf8")), y = normText(b.bytes.toString("utf8"));
    f.text_equal = x === y ? 1 : 0;
    f.wer = x ? errors(x, y, "word").rate : (y ? 1 : 0);
    f.cer = x ? errors(x, y, "char").rate : (y ? 1 : 0);
  } else if (a.type === "pdf") {
    f.text_equal = stablePdf(a.bytes) === stablePdf(b.bytes) ? 1 : 0;
  } else if (a.type === "zip") {
    const x = batch(a.bytes), y = batch(b.bytes);
    f.field_diff = [...new Set([...x.keys(), ...y.keys()])].filter(k => x.get(k) !== y.get(k)).length;
    f.fields_equal = f.field_diff === 0 ? 1 : 0;
  } else if (a.type === "bytes") {
    f.fields_equal = f.hash_equal;
  } else if (a.type === "json") {
    const x = JSON.parse(a.bytes), y = JSON.parse(b.bytes);
    const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])];
    f.field_diff = keys.filter(k => JSON.stringify(x[k]) !== JSON.stringify(y[k])).length;
    f.fields_equal = f.field_diff === 0 ? 1 : 0;
  }
  if (a.fields && b.fields) {
    const keys = [...new Set([...Object.keys(a.fields), ...Object.keys(b.fields)])];
    f.field_diff = keys.filter(k => JSON.stringify(a.fields[k]) !== JSON.stringify(b.fields[k])).length;
    f.fields_equal = f.field_diff === 0 ? 1 : 0;
  }
  return f;
}

// The limit a field has on a pair: exact on the same runtime, else the tool's tolerance.
export function limitFor(tool, pair, field, tolerances = TOLERANCES) {
  if (field === "hash_equal") return null;
  if (!SAME_RUNTIME.has(pair) && tolerances[tool] && field in tolerances[tool]) return tolerances[tool][field];
  return EXACT[field] ?? null;
}
// One transcription per saved file, however many pairs it is in.
const heardCache = new WeakMap();
const memo = hear => result => {
  if (!heardCache.has(result)) heardCache.set(result, hear(result.bytes));
  return heardCache.get(result);
};
const within = (value, limit, better) => (better === "higher" ? value >= limit : value <= limit);

// Compares every pair of the surfaces a case expects. A surface that saved nothing makes each of
// its pairs a failure with no value. `hear` is used for cases that set `heard`.
export async function compareCase(c, dir, { hear } = {}) {
  const results = await readResults(dir);
  const pairs = [];
  for (const pair of pairsOf(c.surfaces)) {
    const [a, b] = pair.split(":");
    if (!results[a] || !results[b]) { pairs.push({ pair, missing: [a, b].filter(s => !results[s]), fields: {}, match: null }); continue; }
    const heard = c.heard && hear ? memo(hear) : undefined;
    const fields = await fieldDiff(results[a], results[b], { hear: heard });
    const failing = Object.entries(fields).filter(([k, v]) => {
      const limit = limitFor(c.tool, pair, k);
      return limit != null && !within(v, limit, FIELDS[k][1]);
    }).map(([k]) => k);
    pairs.push({ pair, fields, failing, match: failing.length ? 0 : 1 });
  }
  return { tool: c.tool, ...(c.id && c.id !== c.tool && { id: c.id }), ...(c.variant && { variant: c.variant }),
    surfaces: c.surfaces, ran: c.surfaces.filter(s => results[s]), pairs };
}

// Score records for one run. git, at, run_id and env come from the runner.
export function parityScores(report, base = {}) {
  const out = [];
  const add = r => out.push(validateScore(score({ ...base, ...r })));
  let matched = 0, mismatched = 0, failed = 0;
  for (const c of report.cases) {
    const check = "parity." + c.tool;
    // A tool's seeded second case keeps its own metrics beside the sample's: seeded.<a>:<b>.<field>.
    const pre = c.variant === "seeded" ? "seeded." : "";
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
        const limit = limitFor(c.tool, p.pair, field);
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
