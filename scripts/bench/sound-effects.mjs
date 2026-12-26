// Check short sound effects offline. Prints one JSON report per WAV, in input order.
// node scripts/bench/sound-effects.mjs --wav take.wav [--wav other.wav] --seconds 2 [--tolerance-ms 10] [--loop]
// Accepts mono/stereo 16/24-bit PCM or 32-bit float WAV. Add --loop for repeating
// ambience only. Exit 0 for a clean screen, 1 for a failed check, 2 for usage or I/O.
// Listen across several repeats too. These checks cannot establish a seamless loop.
import { readFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "../args.mjs";
import { parseWav } from "../voice-wav.mjs";

// Compare the wrap with ordinary changes in the nearest 10 ms on either side.
// A noisy texture can have very different endpoints without an audible click.
// Also check for a change of level even when both endpoints land close to zero.
function seam(sample, frames, rate) {
  const width = Math.min(Math.floor(frames / 2), Math.round(rate / 100));
  if (width < 3) return { ok: false, reason: "too_short" };
  function edge(start) {
    let power = 0, steps = 0, bends = 0;
    for (let i = start; i < start + width; i++) {
      power += sample(i) ** 2;
      if (i > start) steps += (sample(i) - sample(i - 1)) ** 2;
      if (i > start + 1) bends += (sample(i) - 2 * sample(i - 1) + sample(i - 2)) ** 2;
    }
    return { rms: Math.sqrt(power / width), step: Math.sqrt(steps / (width - 1)), bend: Math.sqrt(bends / (width - 2)) };
  }
  const head = edge(0), tail = edge(frames - width);
  const wrap = sample(0) - sample(frames - 1);
  const jump = Math.abs(wrap);
  const kink = Math.max(Math.abs(wrap - (sample(1) - sample(0))),
    Math.abs(wrap - (sample(frames - 1) - sample(frames - 2))));
  // Screening heuristics, in full-scale units. Floor quiet edges at -60 dBFS.
  const levelDb = Math.abs(20 * Math.log10(Math.max(head.rms, 0.001) / Math.max(tail.rms, 0.001)));
  const jumpLimit = Math.max(0.005, 6 * head.step, 6 * tail.step);
  const kinkLimit = Math.max(0.005, 6 * head.bend, 6 * tail.bend);
  return { jump, jumpLimit, kink, kinkLimit, levelDb, ok: jump <= jumpLimit && kink <= kinkLimit && levelDb <= 6 };
}

function channelStats(sample, frames, rate, loop, rail) {
  let peak = 0, min = Infinity, max = -Infinity;
  let railSamples = 0, overs = 0, run = 0, longestRun = 0, leadingRun = 0;
  for (let i = 0; i < frames; i++) {
    const value = sample(i);
    if (!Number.isFinite(value)) return null;
    min = Math.min(min, value);
    max = Math.max(max, value);
    peak = Math.max(peak, Math.abs(value));
    if (Math.abs(value) > 1) overs++;
    // Some writers scale both polarities by the positive maximum (e.g. ±32767).
    if (Math.abs(value) >= rail) {
      railSamples++;
      longestRun = Math.max(longestRun, ++run);
      if (run === i + 1) leadingRun = run;
    } else run = 0;
  }
  // At playback the last and first saturated samples may form a single run.
  if (loop && run < frames) longestRun = Math.max(longestRun, run + leadingRun);
  // A normalized isolated peak is common. Flag sustained saturation or float overs.
  return { peak, range: max - min, railSamples, longestRun, overs,
    clipping: longestRun >= 3 || overs > 0, seam: loop ? seam(sample, frames, rate) : null };
}

export function inspectEffect(bytes, { seconds, toleranceMs = 10, loop = false }) {
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(toleranceMs) || toleranceMs < 0) {
    throw new RangeError("Expected positive seconds and nonnegative tolerance");
  }
  const { problems, fmt, data, frames, duration_s: duration } = parseWav(bytes);
  if (problems.length) return { ok: false, failed: problems };
  if (!frames) return { ok: false, failed: ["empty"] };
  const { channels, format, bits, sample_rate: rate, block_align: stride } = fmt;
  const float = format === 3 && bits === 32;
  if (channels > 2 || !(float || (format === 1 && [16, 24].includes(bits)))) {
    return { ok: false, failed: ["unsupported_format"] };
  }
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scale = 2 ** (bits - 1);
  const measurements = [];
  for (let c = 0; c < channels; c++) {
    const start = data.start + c * bits / 8;
    const sample = float ? i => view.readFloatLE(start + i * stride)
      : i => view.readIntLE(start + i * stride, bits / 8) / scale;
    const stats = channelStats(sample, frames, rate, loop, float ? 1 : 1 - 1 / scale);
    if (!stats) return { ok: false, failed: ["nonfinite"] };
    measurements.push(stats);
  }
  const failed = [];
  const deltaFrames = frames - Math.round(seconds * rate);
  if (Math.abs(deltaFrames) * 1000 > toleranceMs * rate) failed.push("duration");
  if (measurements.every(m => m.range === 0)) failed.push("silent_or_dc");
  if (measurements.some(m => m.clipping)) failed.push("clipping");
  if (loop && measurements.some(m => !m.seam.ok)) failed.push("loop");
  return { ok: !failed.length, failed, rate, frames, duration, seconds, deltaFrames, toleranceMs, channels: measurements };
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, {
    wav: { type: "string", multiple: true }, seconds: { type: "string" },
    "tolerance-ms": { type: "string" }, loop: { type: "boolean" },
  });
  const seconds = Number(args.seconds), toleranceMs = Number(args["tolerance-ms"] ?? 10);
  if (!args.wav?.length || args.wav.some(path => !path.trim())) refuse("Give at least one --wav file.", import.meta);
  if (!Number.isFinite(seconds) || seconds <= 0) refuse("--seconds must be positive.", import.meta);
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0) refuse("--tolerance-ms must be nonnegative.", import.meta);
  let status = 0;
  for (const [index, path] of args.wav.entries()) {
    let bytes;
    try { bytes = readFileSync(path); } catch {
      console.log(JSON.stringify({ index, ok: false, failed: ["unreadable"] }));
      status = 2;
      continue;
    }
    const report = inspectEffect(bytes, { seconds, toleranceMs, loop: args.loop });
    console.log(JSON.stringify({ index, ...report }));
    if (!report.ok && !status) status = 1;
  }
  process.exitCode = status;
}
