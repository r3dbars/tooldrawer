// Offline check of an exported Voice WAV. Prints measurements and hashes only:
// no file names, paths or sample values leave this script.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

export const DEFAULTS = Object.freeze({
  floor_db: -50,     // a 10 ms window quieter than this counts as silence
  audible_db: -40,   // the tool reports a take as silent when its peak stays under 0.01
  max_lead_s: 1,
  max_tail_s: 2,
  max_gap_s: 3,
  end_db: -30,       // the last 10 ms must fade below this, or the take was cut off
  clip_run: 3,       // this many full-scale samples (|s| >= 32767) in a row count as clipping
  tolerance_s: 0.05, // allowed duration difference from the input WAV
});

const PCM = 1, FLOAT = 3, EXTENSIBLE = 0xfffe;
const RIFF_ID = 0x46464952, WAVE_ID = 0x45564157, FMT_ID = 0x20746d66, DATA_ID = 0x61746164;
const IS_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const round = (n, d = 4) => {
  if (!Number.isFinite(n)) return null;
  const p = d === 4 ? 10000 : d === 3 ? 1000 : d === 2 ? 100 : 10 ** d;
  return Math.round(n * p) / p;
};
const db = amp => round(20 * Math.log10(amp), 2); // null means digital silence
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// Reads the RIFF chunk list without trusting the 44-byte layout. Never throws on bad input.
export function parseWav(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = buf.length;
  const out = { problems: [] };
  if (len < 12 || buf.readUInt32LE(0) !== RIFF_ID || buf.readUInt32LE(8) !== WAVE_ID) {
    out.problems.push("not_riff_wave");
    return out;
  }
  out.riff_size_ok = buf.readUInt32LE(4) + 8 === len;
  if (!out.riff_size_ok) out.problems.push("riff_size");
  let offset = 12;
  while (offset + 8 <= len) {
    const id = buf.readUInt32LE(offset), size = buf.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + size;
    if (end > len) out.problems.push(id === DATA_ID ? "data_truncated" : "chunk_truncated");
    if (id === FMT_ID && !out.fmt) {
      if (size < 16 || end > len) out.problems.push("fmt_short");
      else {
        let format = buf.readUInt16LE(start);
        if (format === EXTENSIBLE && size >= 40) format = buf.readUInt16LE(start + 24);
        out.fmt = { format, channels: buf.readUInt16LE(start + 2), sample_rate: buf.readUInt32LE(start + 4),
          byte_rate: buf.readUInt32LE(start + 8), block_align: buf.readUInt16LE(start + 12), bits: buf.readUInt16LE(start + 14) };
      }
    } else if (id === DATA_ID && !out.data) {
      out.data = { start, end: end < len ? end : len };
    }
    offset = end + (size & 1);
  }
  if (!out.fmt) out.problems.push("fmt_missing");
  if (!out.data) out.problems.push("data_missing");
  const f = out.fmt;
  if (f) {
    if (f.format !== PCM && f.format !== FLOAT) out.problems.push("not_pcm");
    if (!f.channels || !f.sample_rate || !f.bits || f.bits % 8) out.problems.push("fmt_values");
    else {
      if (f.block_align !== f.channels * f.bits / 8) out.problems.push("block_align");
      if (f.byte_rate !== f.sample_rate * f.block_align) out.problems.push("byte_rate");
    }
  }
  if (f && out.data && f.block_align) {
    const length = out.data.end - out.data.start;
    if (length % f.block_align) out.problems.push("partial_frame");
    out.frames = Math.floor(length / f.block_align);
    out.duration_s = f.sample_rate ? out.frames / f.sample_rate : null;
  }
  if (out.problems.length > 1) out.problems = [...new Set(out.problems)];
  return out;
}

// Levels, silence, clipping and tail of mono 16-bit PCM, in 10 ms windows.
export function analyzePcm16(view, rate, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const n = view.byteLength >> 1, win = Math.max(1, Math.round(rate / 100));
  const floor = 32768 * 10 ** (o.floor_db / 20);
  const clipRun = o.clip_run;
  let peak = 0, sumSq = 0, fullScale = 0, run = 0, clipRuns = 0, longestClip = 0;
  let windows = 0, silentWindows = 0, firstLoud = -1, lastLoud = -1, gap = 0, longestGap = 0;
  let lastWinPeak = 0;

  if (IS_LE && (view.byteOffset & 1) === 0) {
    const samples = new Int16Array(view.buffer, view.byteOffset, n);
    for (let wStart = 0; wStart < n; wStart += win) {
      const wEnd = wStart + win < n ? wStart + win : n;
      let wMin0 = 0, wMax0 = 0, wMin1 = 0, wMax1 = 0;
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      let i = wStart;
      const wEnd4 = wEnd - 3;
      for (; i < wEnd4; i += 4) {
        const s0 = samples[i];
        const s1 = samples[i + 1];
        const s2 = samples[i + 2];
        const s3 = samples[i + 3];
        if (s0 < wMin0) wMin0 = s0;
        if (s0 > wMax0) wMax0 = s0;
        if (s1 < wMin1) wMin1 = s1;
        if (s1 > wMax1) wMax1 = s1;
        if (s2 < wMin0) wMin0 = s2;
        if (s2 > wMax0) wMax0 = s2;
        if (s3 < wMin1) wMin1 = s3;
        if (s3 > wMax1) wMax1 = s3;
        a0 += s0 * s0;
        a1 += s1 * s1;
        a2 += s2 * s2;
        a3 += s3 * s3;
      }
      let wMin = wMin0 < wMin1 ? wMin0 : wMin1;
      let wMax = wMax0 > wMax1 ? wMax0 : wMax1;
      let remSq = 0;
      for (; i < wEnd; i++) {
        const s = samples[i];
        if (s < wMin) wMin = s;
        if (s > wMax) wMax = s;
        remSq += s * s;
      }
      sumSq += (a0 + a1) + (a2 + a3) + remSq;
      if (wMax >= 32767 || wMin <= -32767) {
        // the Voice packer scales by 0x7fff, so its clamp lands on ±32767
        for (let k = wStart; k < wEnd; k++) {
          const s = samples[k];
          if (s >= 32767 || s <= -32767) {
            fullScale++;
            if (++run === clipRun) clipRuns++;
            if (run > longestClip) longestClip = run;
          } else run = 0;
        }
      } else {
        run = 0;
      }
      const winPeak = -wMin > wMax ? -wMin : wMax;
      if (winPeak > peak) peak = winPeak;
      lastWinPeak = winPeak;
      if (winPeak < floor) {
        silentWindows++;
        gap++;
      } else {
        if (firstLoud < 0) firstLoud = windows;
        else if (gap > longestGap) longestGap = gap;
        lastLoud = windows;
        gap = 0;
      }
      windows++;
    }
    let endPeak = 0;
    if (n > 0) {
      if (n % win === 0) {
        endPeak = lastWinPeak;
      } else {
        const tailStart = n > win ? n - win : 0;
        let tMin = 0, tMax = 0;
        for (let i = tailStart; i < n; i++) {
          const s = samples[i];
          if (s < tMin) tMin = s; else if (s > tMax) tMax = s;
        }
        endPeak = -tMin > tMax ? -tMin : tMax;
      }
    }
    const duration = n / rate;
    const lead = firstLoud < 0 ? duration : Math.min(duration, firstLoud * win / rate);
    const tail = lastLoud < 0 ? duration : Math.max(0, duration - (lastLoud + 1) * win / rate);
    return {
      levels: { peak_dbfs: db(peak / 32768), rms_dbfs: n ? db(Math.sqrt(sumSq / n) / 32768) : null,
        silent_fraction: windows ? round(silentWindows / windows) : null },
      silence: { lead_s: round(lead, 3), longest_gap_s: round(longestGap * win / rate, 3) },
      clipping: { full_scale_samples: fullScale, clipped_runs: clipRuns, longest_run: longestClip },
      tail: { tail_s: round(tail, 3), end_peak_dbfs: db(endPeak / 32768) },
    };
  }

  // Fallback for unaligned offsets or big-endian hosts: manual LE int16 decode via Uint8Array.
  const u8 = new Uint8Array(view.buffer, view.byteOffset, n << 1);
  for (let wStart = 0; wStart < n; wStart += win) {
    const wEnd = wStart + win < n ? wStart + win : n;
    let wMin = 0, wMax = 0;
    for (let i = wStart; i < wEnd; i++) {
      const b = i << 1;
      const s = ((u8[b] | (u8[b + 1] << 8)) << 16) >> 16;
      if (s < wMin) wMin = s; else if (s > wMax) wMax = s;
      sumSq += s * s;
    }
    if (wMax >= 32767 || wMin <= -32767) {
      for (let k = wStart; k < wEnd; k++) {
        const b = k << 1;
        const s = ((u8[b] | (u8[b + 1] << 8)) << 16) >> 16;
        if (s >= 32767 || s <= -32767) {
          fullScale++;
          if (++run === clipRun) clipRuns++;
          if (run > longestClip) longestClip = run;
        } else run = 0;
      }
    } else {
      run = 0;
    }
    const winPeak = -wMin > wMax ? -wMin : wMax;
    if (winPeak > peak) peak = winPeak;
    lastWinPeak = winPeak;
    if (winPeak < floor) {
      silentWindows++;
      gap++;
    } else {
      if (firstLoud < 0) firstLoud = windows;
      else if (gap > longestGap) longestGap = gap;
      lastLoud = windows;
      gap = 0;
    }
    windows++;
  }
  const duration = n / rate;
  let endPeak = 0;
  if (n > 0) {
    if (n % win === 0) {
      endPeak = lastWinPeak;
    } else {
      const tailStart = n > win ? n - win : 0;
      for (let i = tailStart; i < n; i++) {
        const b = i << 1;
        const s = ((u8[b] | (u8[b + 1] << 8)) << 16) >> 16;
        const a = s < 0 ? -s : s;
        if (a > endPeak) endPeak = a;
      }
    }
  }
  const lead = firstLoud < 0 ? duration : Math.min(duration, firstLoud * win / rate);
  const tail = lastLoud < 0 ? duration : Math.max(0, duration - (lastLoud + 1) * win / rate);
  return {
    levels: { peak_dbfs: db(peak / 32768), rms_dbfs: n ? db(Math.sqrt(sumSq / n) / 32768) : null,
      silent_fraction: windows ? round(silentWindows / windows) : null },
    silence: { lead_s: round(lead, 3), longest_gap_s: round(longestGap * win / rate, 3) },
    clipping: { full_scale_samples: fullScale, clipped_runs: clipRuns, longest_run: longestClip },
    tail: { tail_s: round(tail, 3), end_peak_dbfs: db(endPeak / 32768) },
  };
}

// Full report for one exported WAV, with an optional input WAV for the duration check.
export function inspectWav(bytes, input, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const wav = parseWav(bytes);
  const f = wav.fmt, checks = {};
  const report = { ok: false, format: null, sha256: { file: sha256(bytes), pcm: null }, checks, failed: [] };
  checks.header = !wav.problems.length;
  if (wav.problems.length) report.problems = wav.problems;
  if (f) report.format = { codec: f.format === PCM ? "pcm_s" + f.bits + "le" : f.format === FLOAT ? "pcm_f" + f.bits + "le" : "other",
    channels: f.channels, sample_rate: f.sample_rate, frames: wav.frames ?? null, duration_s: round(wav.duration_s, 4) };
  checks.tool_format = !!f && f.format === PCM && f.channels === 1 && f.bits === 16;
  if (wav.data) report.sha256.pcm = sha256(bytes.subarray(wav.data.start, wav.data.end));
  if (checks.tool_format && wav.data && f.sample_rate) {
    const length = (wav.data.end - wav.data.start) & ~1;
    const view = new DataView(bytes.buffer, bytes.byteOffset + wav.data.start, length);
    Object.assign(report, analyzePcm16(view, f.sample_rate, o));
    checks.audible = report.levels.peak_dbfs !== null && report.levels.peak_dbfs >= o.audible_db;
    checks.lead = checks.audible && report.silence.lead_s <= o.max_lead_s;
    checks.gaps = checks.audible && report.silence.longest_gap_s <= o.max_gap_s;
    checks.clipping = report.clipping.clipped_runs === 0;
    checks.tail = checks.audible && report.tail.tail_s <= o.max_tail_s;
    checks.clean_end = report.tail.end_peak_dbfs === null || report.tail.end_peak_dbfs <= o.end_db;
  } else {
    for (const k of ["audible", "lead", "gaps", "clipping", "tail", "clean_end"]) checks[k] = false;
  }
  if (input) {
    const ref = parseWav(input);
    const ok = !ref.problems.length && Number.isFinite(ref.duration_s) && Number.isFinite(wav.duration_s);
    report.input = { header: !ref.problems.length, duration_s: round(ref.duration_s, 4),
      sample_rate: ref.fmt?.sample_rate ?? null, diff_s: ok ? round(wav.duration_s - ref.duration_s, 4) : null };
    if (ref.problems.length) report.input.problems = ref.problems;
    checks.duration = ok && Math.abs(wav.duration_s - ref.duration_s) <= o.tolerance_s;
  }
  const failed = Object.keys(checks).filter(k => !checks[k]);
  const { checks: _, failed: __, ...measured } = report;
  return { ...measured, ok: !failed.length, checks, failed };
}

const USAGE = "Usage: node scripts/voice-wav.mjs <exported.wav> [--input <input.wav>] [--tolerance <s>]" +
  " [--max-lead <s>] [--max-tail <s>] [--max-gap <s>] [--floor-db <dB>]";

// Returns the process exit code: 0 all checks pass, 1 a check failed, 2 usage or read error.
export function main(argv, { read = readFileSync, write = s => process.stdout.write(s), fail = s => process.stderr.write(s) } = {}) {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: {
      input: { type: "string" }, tolerance: { type: "string" }, "max-lead": { type: "string" },
      "max-tail": { type: "string" }, "max-gap": { type: "string" }, "floor-db": { type: "string" }, help: { type: "boolean" } } });
  } catch {
    fail(USAGE + "\n");
    return 2;
  }
  if (args.values.help) { write(USAGE + "\n"); return 0; }
  if (args.positionals.length !== 1) { fail(USAGE + "\n"); return 2; }
  const options = {};
  for (const [flag, key] of [["tolerance", "tolerance_s"], ["max-lead", "max_lead_s"], ["max-tail", "max_tail_s"],
    ["max-gap", "max_gap_s"], ["floor-db", "floor_db"]]) {
    if (args.values[flag] === undefined) continue;
    const value = Number(args.values[flag]);
    if (!Number.isFinite(value) || (key !== "floor_db" && value < 0) || (key === "floor_db" && value >= 0)) {
      fail("Invalid --" + flag + "\n");
      return 2;
    }
    options[key] = value;
  }
  const load = (path, label) => {
    try { return read(path); } catch (err) {
      fail("Cannot read " + label + " WAV (" + (typeof err?.code === "string" ? err.code : "error") + ")\n");
      return null;
    }
  };
  const output = load(args.positionals[0], "exported");
  if (!output) return 2;
  const input = args.values.input === undefined ? undefined : load(args.values.input, "input");
  if (input === null) return 2;
  const report = inspectWav(output, input, options);
  write(JSON.stringify(report, null, 2) + "\n");
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
