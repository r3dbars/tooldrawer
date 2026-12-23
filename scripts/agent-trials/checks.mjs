// Output checks for local trial tasks. Each check reads the real result: the file the agent
// wrote or the answer it gave, and compares it with what the synthetic input is known to hold.
// runCheck() returns { passed, detail } where detail holds labels and numbers only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
import { CLI, FACTS, loadSharp, spanBox } from "./fixtures.mjs";
import { readWav } from "./wav.mjs";

// ---- text helpers (pure) ----

const STOP = new Set("the and for are but not you all any can her was one our out his has had how its may new now see two who did get him let say she too use with that this from they will would there their what about which when your have into than them then were been more some time very just over also only".split(" "));
export const words = s => String(s).toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9.\s]/g, " ").replace(/\.(?!\d)/g, " ").split(/\s+/).filter(Boolean);

// Share of the reference's content words found in the text. Tolerates extra words around a
// transcript, such as an agent's own sentence before it.
export function wordRecall(ref, text) {
  const have = new Set(words(text));
  const need = [...new Set(words(ref).filter(w => w.length >= 3 && !STOP.has(w)))];
  return need.length ? need.filter(w => have.has(w)).length / need.length : 1;
}

// Numbers 0–99 as words, so a transcriber that writes "5" for a spoken "five" is not an error.
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
export const spokenNumbers = ws => ws.flatMap(w => {
  if (!/^\d{1,2}$/.test(w)) return [w];
  const n = Number(w);
  return n < 20 ? [ONES[n]] : n % 10 ? [TENS[Math.floor(n / 10)], ONES[n % 10]] : [TENS[n / 10]];
});

// Word error rate by edit distance, with numbers 0–99 compared as words.
export function wer(ref, hyp) {
  const r = spokenNumbers(words(ref)), h = spokenNumbers(words(hyp));
  if (!r.length) return h.length ? 1 : 0;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length] / r.length;
}

export const PII = {
  email: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  phone: /\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/,
  ssn: /\b\d{3}-\d{2}-\d{4}\b/,
  card: /\b(?:\d{4}[ -]?){3}\d{4}\b/,
};

// Pure check on text: all/any phrases present, absent phrases missing, PII kinds gone.
export function textCheck(text, { all = [], any = [], absent = [], none = [], noTimestamps } = {}) {
  const low = String(text).toLowerCase();
  const missing = all.filter(s => !low.includes(s.toLowerCase()));
  const anyOk = !any.length || any.some(s => low.includes(s.toLowerCase()));
  const present = absent.filter(s => low.includes(s.toLowerCase()));
  const leaked = none.filter(k => PII[k].test(text));
  const stamps = noTimestamps && /\b\d{1,2}:\d{2}\b/.test(text);
  return { passed: !missing.length && anyOk && !present.length && !leaked.length && !stamps, detail: { missing: missing.length, any_ok: anyOk, absent_found: present.length, leaked, timestamps: Boolean(stamps) } };
}

export function subtitleCheck(text, { format, minCues = 1, words: want = [], ref, minRecall = 0.7 }) {
  const cues = (String(text).match(/-->/g) || []).length;
  const fmtOk = format === "vtt" ? /^\uFEFF?WEBVTT/.test(text) && /\d{2}:\d{2}[.:]\d{2}/.test(text)
    : /\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/.test(text);
  const t = textCheck(text, { all: want });
  const recall = ref ? wordRecall(ref, text) : 1;
  return { passed: fmtOk && cues >= minCues && t.passed && recall >= minRecall, detail: { format_ok: fmtOk, cues, recall: +recall.toFixed(3) } };
}

const clock = (h, m, s, ms) => h * 3600 + m * 60 + +s + ms / 1000;
// Where the last cue ends, in seconds, or null when there are none.
export function lastCueEnd(text) {
  const ends = [...String(text).matchAll(/-->\s*(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/g)];
  return ends.length ? Math.max(...ends.map(([, h, m, s, ms]) => clock(+(h ?? 0), +m, s, +ms))) : null;
}

// Pure check on an edited video. Durations are in seconds. cueEnd is the last subtitle's end, for
// tasks that also ask for subtitles: ones made from the original run past the end of the edit.
// `shape` is "9:16" for a vertical result. Recall is strict because a plain trim of the sample to the right length still keeps 77% of its words.
export function videoCheck({ streams, before, after, recall, cueEnd, width, height }, c) {
  const removed = before - after;
  const both = streams.includes("video") && streams.includes("audio");
  const lengthOk = removed >= c.shorterBySec && (c.maxShorterBySec == null || removed <= c.maxShorterBySec);
  // A pixel of rounding is fine.
  const shapeOk = !c.shape || Math.abs(width - height * 9 / 16) <= 1;
  const cuesOk = !c.subtitles || (cueEnd != null && cueEnd > 0 && cueEnd <= after + 0.25);
  return {
    passed: both && lengthOk && recall >= (c.minRecall ?? 0.85) && shapeOk && cuesOk,
    detail: { streams: streams.length, removed_s: +removed.toFixed(2), recall: +recall.toFixed(3), ...(c.shape && { width, height }), ...(c.subtitles && { cue_end_s: cueEnd }) },
  };
}

// ---- files ----

const SKIP_DIRS = new Set(["node_modules", ".cursor", ".claude", ".codex", ".opencode", ".git"]);
// The skill the CLI setups place as project instructions is setup, not a result.
const SKIP_FILES = new Set(["AGENTS.md"]);
export function listFiles(dir, depth = 2, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    if ((d.name.startsWith(".") || (base === dir && SKIP_FILES.has(d.name))) && d.isFile()) return [];
    const p = join(dir, d.name);
    if (d.isDirectory()) return SKIP_DIRS.has(d.name) || depth <= 0 ? [] : listFiles(p, depth - 1, base);
    return [relative(base, p)];
  });
}

// Snapshot of name -> size+mtime, taken before the agent runs.
export function snapshot(dir) {
  return Object.fromEntries(listFiles(dir).map(f => { const s = statSync(join(dir, f)); return [f, `${s.size}:${s.mtimeMs}`]; }));
}

// glob is one pattern ("*.wav") or a list of them, matched on the file extension.
export function candidates(work, before, { file, glob }) {
  if (file) return existsSync(join(work, file)) ? [file] : [];
  const exts = [glob].flat().filter(g => g && g !== "*").map(g => g.replace(/^\*/, "").toLowerCase());
  return listFiles(work).filter(f => {
    if (exts.length && !exts.some(e => f.toLowerCase().endsWith(e))) return false;
    const s = statSync(join(work, f));
    return before[f] !== `${s.size}:${s.mtimeMs}`;
  });
}

function cliJson(args, env) {
  try {
    return JSON.parse(execFileSync(process.execPath, [CLI, ...args, "--json", "--quiet"], { env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }));
  } catch (err) {
    try { return JSON.parse(err.stdout); } catch { return { ok: false }; }
  }
}

function probe(path) {
  const out = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:stream_side_data=rotation:format=duration", "-of", "json", path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  const picture = out.streams.find(s => s.codec_type === "video") ?? {}, size = [picture.width, picture.height];
  // A phone's upright recording is stored on its side, with a note to turn it.
  if (picture.side_data_list?.some(s => Math.abs(s.rotation) % 180 === 90)) size.reverse();
  return { streams: out.streams.map(s => s.codec_type), duration: Number(out.format.duration), width: size[0], height: size[1] };
}
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");

// Non-WAV audio (AIFF, M4A, MP3) through the CLI's own decoder, which uses ffmpeg.
async function decodedAudio(path) {
  const { decodeAudioToMono } = await import(join(ROOT, "packages/tooldrawer/src/core/audio.mjs"));
  const d = await decodeAudioToMono(path, 16000);
  return { sampleRate: null, durationSec: d.durationSec ?? d.samples.length / d.sampleRate };
}

async function imageStats(sharp, path, source) {
  const img = sharp(path, { failOn: "none" });
  const meta = await img.metadata();
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const original = source && await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sameSize = original && original.info.width === info.width && original.info.height === info.height;
  let opaque = 0, changed = 0;
  let clear = 0, solid = 0, white = 0;
  const n = info.width * info.height;
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3];
    if (sameSize && a === 255) {
      opaque++;
      const offset = i * 4;
      if (data.compare(original.data, offset, offset + 3, offset, offset + 3)) changed++;
    }
    if (a < 16) clear++;
    if (a > 240) solid++;
    if (a > 240 && data[i * 4] > 235 && data[i * 4 + 1] > 235 && data[i * 4 + 2] > 235) white++;
  }
  const corner = (x, y) => { const i = (y * info.width + x) * 4; return { a: data[i + 3], min: Math.min(data[i], data[i + 1], data[i + 2]) }; };
  const corners = [corner(1, 1), corner(info.width - 2, 1), corner(1, info.height - 2), corner(info.width - 2, info.height - 2)];
  return { opaque, changed, format: meta.format, width: info.width, height: info.height, hasAlpha: Boolean(meta.hasAlpha), clear: clear / n, solid: solid / n, white: white / n, corners };
}

async function lineLuma(sharp, path, box, size) {
  let img = sharp(path, { failOn: "none" }).flatten({ background: "#ffffff" });
  const meta = await sharp(path, { failOn: "none" }).metadata();
  if (size && (meta.width !== size.width || meta.height !== size.height)) img = img.resize(size.width, size.height, { fit: "fill" });
  const buf = await img.greyscale().extract(box).raw().toBuffer();
  return buf.reduce((s, v) => s + v, 0) / buf.length;
}

function noiseFloorDb(wav) {
  const frame = Math.round(wav.sampleRate * 0.05), levels = [];
  for (let i = 0; i + frame <= wav.samples.length; i += frame) {
    let s = 0;
    for (let k = i; k < i + frame; k++) s += wav.samples[k] ** 2;
    levels.push(10 * Math.log10(s / frame + 1e-12));
  }
  levels.sort((a, b) => a - b);
  return levels[Math.floor(levels.length * 0.1)] ?? null;
}

// Run the task's check against the work dir and the agent's answer.
export async function runCheck(task, { work, before, answer, fixtures, cacheDir }) {
  const c = task.check;
  const env = { TOOLDRAWER_CACHE_DIR: cacheDir };
  const ref = c.ref && (FACTS.speech[c.ref] || FACTS[c.ref]?.text);
  if (c.type === "answer") return textCheck(answer, c);
  if (c.type === "transcript" && c.source === "answer") {
    const recall = wordRecall(ref, answer);
    const stamps = !c.timestamps || /\b\d{1,2}:\d{2}/.test(answer);
    return { passed: recall >= c.minRecall && stamps, detail: { recall: +recall.toFixed(3), timestamps: stamps } };
  }
  const files = candidates(work, before, c);
  if (!files.length) return { passed: false, detail: { reason: "no_output_file" } };
  const sharp = ["cutout", "upscale", "redact-image", "image"].includes(c.type) ? loadSharp() : null;
  let last = { passed: false, detail: { reason: "no_file_passed" } };
  for (const f of files) {
    const path = join(work, f);
    try {
      last = await checkFile(c, { path, ref, sharp, env, fixtures, work });
    } catch (err) {
      last = { passed: false, detail: { reason: "unreadable_output", ext: extname(f).slice(1).toLowerCase() || null } };
    }
    if (last.passed) break;
  }
  return { ...last, detail: { ...last.detail, files: files.length } };
}

async function checkFile(c, { path, ref, sharp, env, fixtures, work }) {
  if (c.type === "transcript") {
    const recall = wordRecall(ref, readFileSync(path, "utf8"));
    return { passed: recall >= c.minRecall, detail: { recall: +recall.toFixed(3) } };
  }
  if (c.type === "subtitles") return subtitleCheck(readFileSync(path, "utf8"), { ...c, ref });
  if (c.type === "text-file") return textCheck(readFileSync(path, "utf8"), c);
  if (c.type === "wav") {
    // Judges the reading itself: a real audio file of the right length that the local
    // transcriber hears back as the script. Any sample rate or voice passes; the sample rate is
    // reported only. Who made the file is the pick's question, not this one.
    // A .wav must be a real WAV; other sound formats pass only where the task's glob allows them.
    const isWav = extname(path).toLowerCase() === ".wav";
    const a = isWav ? readWav(readFileSync(path)) : await decodedAudio(path);
    const durOk = a.durationSec >= c.minSec && a.durationSec <= c.maxSec;
    let roundtrip = null;
    if (c.words && durOk) {
      const t = cliJson(["transcribe", path, "--offline"], env);
      roundtrip = t.ok ? +wer(c.words, t.text || "").toFixed(3) : null;
    }
    const wordsOk = !c.words || (roundtrip !== null && roundtrip <= (c.maxWer ?? 0.35));
    return { passed: durOk && wordsOk, detail: { format: isWav ? "wav" : extname(path).slice(1).toLowerCase(), sample_rate: a.sampleRate, duration_s: +a.durationSec.toFixed(2), roundtrip_wer: roundtrip } };
  }
  if (c.type === "video") {
    const source = join(fixtures, c.fixture), kept = join(work, basename(c.fixture));
    // The person's own recording must still be there, unchanged.
    if (!existsSync(kept) || digest(kept) !== digest(source)) return { passed: false, detail: { reason: "original_changed" } };
    const before = probe(source), after = probe(path);
    if (c.burnedCaptions) {
      // Same static synthetic background. Check for substantial changes in the
      // caption area across multiple frames, beyond compression noise.
      const band = file => execFileSync("ffmpeg", ["-v", "error", "-i", file, "-t", "12",
        "-vf", "fps=2,scale=320:180,crop=320:90:0:90", "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
      const a = band(source), b = band(path), size = 320 * 90;
      let changed = 0;
      for (let offset = 0; offset + size <= Math.min(a.length, b.length); offset += size) {
        let pixels = 0;
        for (let i = offset; i < offset + size; i++) if (Math.abs(a[i] - b[i]) > 45) pixels++;
        if (pixels > 300) changed++;
      }
      if (changed < 3) return { passed: false, detail: { reason: "no_visible_captions" } };
    }
    const heard = cliJson(["transcribe", path, "--offline"], env);
    let cueEnd = null;
    if (c.subtitles) {
      const text = readFileSync(join(work, c.subtitles), "utf8");
      const subs = subtitleCheck(text, { format: extname(c.subtitles).slice(1), ref });
      if (!subs.passed) return { passed: false, detail: { reason: "subtitles", ...subs.detail } };
      cueEnd = lastCueEnd(text);
    }
    return videoCheck({ streams: after.streams, before: before.duration, after: after.duration, recall: heard.ok ? wordRecall(ref, heard.text || "") : 0, cueEnd, width: after.width, height: after.height }, c);
  }
  if (c.type === "clean") {
    const out = readWav(readFileSync(path)), inp = readWav(readFileSync(join(fixtures, c.fixture)));
    const drop = noiseFloorDb(inp) - noiseFloorDb(out);
    const ratio = Math.abs(out.durationSec - inp.durationSec) / inp.durationSec;
    const ok = (c.noiseDropDb == null || drop >= c.noiseDropDb) && (c.durationTol == null || ratio <= c.durationTol)
      && (c.shorterBySec == null || inp.durationSec - out.durationSec >= c.shorterBySec);
    return { passed: ok, detail: { noise_drop_db: +drop.toFixed(1), duration_change: +(out.durationSec - inp.durationSec).toFixed(2), sample_rate: out.sampleRate } };
  }
  if (c.type === "cutout") {
    const source = c.preserve && join(fixtures, c.preserve);
    const s = await imageStats(sharp, path, source);
    if (source && digest(source) !== digest(join(work, c.preserve))) {
      return { passed: false, detail: { reason: "input_changed" } };
    }
    if (source && (s.opaque < s.width * s.height * 0.05 || s.changed)) {
      return { passed: false, detail: { reason: "foreground_changed", opaque: s.opaque, changed: s.changed } };
    }
    const sizeOk = !c.size || (s.width === c.size[0] && s.height === c.size[1]);
    let ok;
    if (c.mode === "alpha") ok = s.format === "png" && s.hasAlpha && s.clear >= 0.15 && s.clear <= 0.95 && s.solid >= 0.05;
    else ok = s.clear < 0.01 && s.corners.every(p => p.a > 240 && p.min > 235) && s.white < 0.95 && s.white > 0.2;
    const trimOk = !c.trimmed || (s.width < 600 && s.height < 450);
    return { passed: ok && sizeOk && trimOk, detail: { ...(source && { opaque: s.opaque, changed: s.changed }), format: s.format, width: s.width, height: s.height, clear: +s.clear.toFixed(3), white: +s.white.toFixed(3) } };
  }
  if (c.type === "upscale") {
    const s = await imageStats(sharp, path), src = await sharp(join(fixtures, c.fixture)).metadata();
    const scale = s.width / src.width;
    const ok = (c.minScale == null || scale >= c.minScale) && (c.width == null || Math.abs(s.width - c.width) <= 2) && (!c.alpha || (s.hasAlpha && s.clear > 0.05));
    return { passed: ok, detail: { width: s.width, height: s.height, scale: +scale.toFixed(2), clear: +s.clear.toFixed(3) } };
  }
  if (c.type === "image") {
    const meta = await sharp(path).metadata();
    let info = null;
    if (c.noGps || c.noCamera) info = cliJson(["image-info", path], env);
    const gps = info ? (info.exifDetails || []).includes("gps") || info.hasGps : null;
    const camera = info ? (info.exifDetails || []).includes("camera") : null;
    const ok = meta.format === c.format && (c.width == null || Math.abs(meta.width - c.width) <= 2) && (!c.noGps || gps === false) && (!c.noCamera || camera === false);
    return { passed: ok, detail: { format: meta.format, width: meta.width, gps, camera } };
  }
  if (c.type === "redact-image") {
    const lines = FACTS[c.fixture].lines, src = join(fixtures, c.fixture), meta = await sharp(src).metadata();
    const size = { width: meta.width, height: meta.height };
    const read = async spans => Promise.all(spans.map(async span => {
      const box = await spanBox(sharp, lines, span);
      return { before: await lineLuma(sharp, src, box), after: await lineLuma(sharp, path, box, size) };
    }));
    const masked = await read(c.masked), kept = await read(c.kept);
    const maskOk = masked.every(m => m.after < 60 && m.before - m.after > 60);
    const keptOk = kept.every(k => Math.abs(k.before - k.after) < 30);
    return { passed: maskOk && keptOk, detail: { masked_luma: masked.map(m => Math.round(m.after)), kept_luma: kept.map(k => Math.round(k.after)) } };
  }
  throw Error("unknown check " + c.type);
}
