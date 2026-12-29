import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeWav } from "../src/tools/encode-wav.js";
import { inspectWav, main, parseWav } from "../scripts/voice-wav.mjs";

const RATE = 24000;
const SCRIPT = fileURLToPath(new URL("../scripts/voice-wav.mjs", import.meta.url));

// Mono int16 PCM from [seconds, amplitude] segments, with 5 ms fades so tones end cleanly.
function speech(segments, rate = RATE) {
  const total = segments.reduce((n, [s]) => n + Math.round(s * rate), 0);
  const pcm = new Int16Array(total), fade = Math.round(rate / 200);
  let at = 0;
  for (const [seconds, amp] of segments) {
    const n = Math.round(seconds * rate);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / fade, (n - 1 - i) / fade);
      pcm[at + i] = Math.round(Math.sin(2 * Math.PI * 220 * i / rate) * amp * env * 32767);
    }
    at += n;
  }
  return pcm;
}

// The same bytes the Voice tool downloads.
const exported = async (pcm, rate = RATE) =>
  Buffer.from(await encodeWav([new Uint8Array(pcm.buffer)], rate).arrayBuffer());

// Hand-built RIFF for inputs and malformed files.
function riff({ format = 1, extensible = false, channels = 1, rate = RATE, bits = 16, data = Buffer.alloc(0), before = [] }) {
  const fmt = Buffer.alloc(extensible ? 40 : 16), align = channels * bits / 8;
  fmt.writeUInt16LE(extensible ? 0xfffe : format, 0);
  if (extensible) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(bits, 18);
    fmt.writeUInt16LE(format, 24);
  }
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * align, 8);
  fmt.writeUInt16LE(align, 12);
  fmt.writeUInt16LE(bits, 14);
  const chunk = (id, body, size = body.length) => {
    const head = Buffer.alloc(8);
    head.write(id, 0, "latin1");
    head.writeUInt32LE(size, 4);
    return Buffer.concat([head, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  };
  const body = Buffer.concat([Buffer.from("WAVE"), chunk("fmt ", fmt), ...before.map(([id, b]) => chunk(id, b)),
    chunk("data", data)]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

const voiced = speech([[0.2, 0], [1.5, 0.5], [0.4, 0], [1, 0.4], [0.3, 0]]);

test("a clean tool export passes with exact format, hashes and timings", async () => {
  const wav = await exported(voiced);
  const report = inspectWav(wav);
  assert.equal(report.ok, true, report.failed.join());
  assert.deepEqual(report.format, { codec: "pcm_s16le", channels: 1, sample_rate: RATE, frames: voiced.length,
    duration_s: 3.4 });
  assert.equal(report.sha256.file, createHash("sha256").update(wav).digest("hex"));
  assert.equal(report.sha256.pcm, createHash("sha256").update(new Uint8Array(voiced.buffer)).digest("hex"));
  assert.equal(report.silence.lead_s, 0.2);
  assert.ok(Math.abs(report.silence.longest_gap_s - 0.4) <= 0.02);
  assert.ok(Math.abs(report.tail.tail_s - 0.3) <= 0.02);
  assert.ok(report.levels.peak_dbfs > -7 && report.levels.peak_dbfs < -5);
  assert.equal(report.clipping.full_scale_samples, 0);
  assert.equal(report.tail.end_peak_dbfs, null);
  assert.equal(JSON.stringify(inspectWav(wav)), JSON.stringify(report), "report is deterministic");
});

test("reports measurements only, never sample values", async () => {
  const report = inspectWav(await exported(voiced), riff({ data: Buffer.alloc(4) }));
  const walk = (value, path) => {
    if (Array.isArray(value)) {
      assert.ok(["failed", "problems", "input.problems"].includes(path), path);
      for (const v of value) assert.equal(typeof v, "string");
    } else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, path ? path + "." + k : k);
    } else assert.ok(value === null || ["number", "string", "boolean"].includes(typeof value), path);
  };
  walk(report, "");
  assert.ok(JSON.stringify(report).length < 2000);
});

test("silence, late starts, long gaps and long tails fail", async () => {
  const fails = async (pcm, ...names) => {
    const report = inspectWav(await exported(pcm));
    assert.equal(report.ok, false);
    for (const name of names) assert.ok(report.failed.includes(name), name + " in " + report.failed);
    return report;
  };
  const silent = await fails(new Int16Array(RATE), "audible", "lead", "gaps", "tail");
  assert.equal(silent.levels.peak_dbfs, null);
  assert.equal(silent.levels.silent_fraction, 1);
  await fails(speech([[2, 0.001]]), "audible");
  await fails(speech([[1.5, 0], [1, 0.5]]), "lead");
  assert.equal((await fails(speech([[1, 0.5], [3.5, 0], [1, 0.5]]), "gaps")).silence.longest_gap_s, 3.5);
  await fails(speech([[1, 0.5], [2.5, 0]]), "tail");
  const options = { max_lead_s: 2, max_gap_s: 4, max_tail_s: 3 };
  for (const pcm of [speech([[1.5, 0], [1, 0.5], [0.1, 0]]), speech([[1, 0.5], [3.5, 0], [1, 0.5], [0.1, 0]]),
    speech([[1, 0.5], [2.5, 0]])])
    assert.equal(inspectWav(await exported(pcm), undefined, options).ok, true);
});

test("clipping needs consecutive full-scale samples, and cut-off endings fail", async () => {
  const pcm = speech([[0.1, 0], [1, 0.5], [0.2, 0]]);
  pcm[5000] = 32767;
  pcm[6000] = -32768;
  const isolated = inspectWav(await exported(pcm));
  assert.equal(isolated.ok, true);
  assert.equal(isolated.clipping.full_scale_samples, 2);
  pcm.fill(32767, 8000, 8010);
  pcm.fill(-32768, 9000, 9003);
  const clipped = inspectWav(await exported(pcm));
  assert.deepEqual(clipped.failed, ["clipping"]);
  assert.deepEqual(clipped.clipping, { full_scale_samples: 15, clipped_runs: 2, longest_run: 10 });

  const cut = speech([[0.1, 0], [1, 0.5]]);
  for (let i = cut.length - 240; i < cut.length; i++) cut[i] = 12000;
  const report = inspectWav(await exported(cut));
  assert.deepEqual(report.failed, ["clean_end"]);
  assert.ok(report.tail.end_peak_dbfs > -10);
});

test("header damage is named and blocks analysis", async () => {
  const wav = await exported(voiced);
  const problems = bytes => inspectWav(bytes).problems ?? [];

  assert.deepEqual(problems(Buffer.from("not a wav at all")), ["not_riff_wave"]);
  assert.deepEqual(problems(Buffer.alloc(0)), ["not_riff_wave"]);
  assert.deepEqual(problems(wav.subarray(0, 20)), ["riff_size", "chunk_truncated", "fmt_short", "fmt_missing", "data_missing"]);
  assert.deepEqual(problems(wav.subarray(0, wav.length - 1)), ["riff_size", "data_truncated", "partial_frame"]);
  assert.deepEqual(problems(Buffer.concat([wav, Buffer.alloc(2)])), ["riff_size"]);
  const badRate = Buffer.from(wav);
  badRate.writeUInt32LE(RATE, 28);
  assert.deepEqual(problems(badRate), ["byte_rate"]);
  const odd = riff({ data: Buffer.alloc(3) });
  assert.deepEqual(problems(odd), ["partial_frame"]);

  const truncated = inspectWav(wav.subarray(0, wav.length - 1));
  assert.equal(truncated.ok, false);
  assert.equal(truncated.checks.header, false);
  assert.equal(truncated.format.frames, voiced.length - 1);

  const garbage = inspectWav(Buffer.from("RIFF\x04\x00\x00\x00WAVE", "latin1"));
  assert.deepEqual(garbage.problems, ["fmt_missing", "data_missing"]);
  assert.equal(garbage.format, null);
  assert.equal(garbage.sha256.pcm, null);
  assert.equal(garbage.checks.audible, false);
});

test("extra chunks are skipped, but only mono 16-bit PCM is the tool format", async () => {
  const data = Buffer.from(voiced.buffer);
  const listed = riff({ data, before: [["LIST", Buffer.from("INFOx")], ["junk", Buffer.alloc(6)]] });
  const parsed = parseWav(listed);
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.frames, voiced.length);
  const report = inspectWav(listed);
  assert.equal(report.ok, true);
  assert.equal(report.sha256.pcm, inspectWav(await exported(voiced)).sha256.pcm);

  const stereo = inspectWav(riff({ channels: 2, data }));
  assert.equal(stereo.checks.header, true);
  assert.equal(stereo.checks.tool_format, false);
  assert.equal(stereo.format.duration_s, 1.7);
  assert.equal(stereo.levels, undefined);
  const float = inspectWav(riff({ format: 3, bits: 32, data: Buffer.alloc(RATE * 4) }));
  assert.equal(float.format.codec, "pcm_f32le");
  assert.deepEqual(float.failed, ["tool_format", "audible", "lead", "gaps", "clipping", "tail", "clean_end"]);
  assert.deepEqual(inspectWav(riff({ format: 85, data })).problems, ["not_pcm"]);
});

test("duration is compared with any PCM input WAV", async () => {
  const wav = await exported(voiced);
  const seconds = voiced.length / RATE;
  const float48k = riff({ format: 3, channels: 2, rate: 48000, bits: 32, data: Buffer.alloc(Math.round(seconds * 48000) * 8) });
  const same = inspectWav(wav, float48k);
  assert.equal(same.ok, true);
  assert.deepEqual(same.input, { header: true, duration_s: 3.4, sample_rate: 48000, diff_s: 0 });

  const short = riff({ rate: 44100, data: Buffer.alloc(Math.round((seconds - 0.1) * 44100) * 2) });
  const report = inspectWav(wav, short);
  assert.deepEqual(report.failed, ["duration"]);
  assert.equal(report.input.diff_s, 0.1);
  assert.equal(inspectWav(wav, short, { tolerance_s: 0.15 }).ok, true);

  const broken = inspectWav(wav, Buffer.from("nope"));
  assert.deepEqual(broken.failed, ["duration"]);
  assert.deepEqual(broken.input.problems, ["not_riff_wave"]);
  assert.equal(broken.input.diff_s, null);
  assert.equal(inspectWav(wav).checks.duration, undefined, "duration is optional");
  const extensible = riff({ extensible: true, channels: 6, bits: 24, data: Buffer.alloc(Math.round(seconds * RATE) * 18) });
  assert.equal(parseWav(extensible).fmt.format, 1);
  assert.equal(inspectWav(wav, extensible).ok, true);
  const unknown = inspectWav(wav, riff({ extensible: true, format: 2, data: Buffer.alloc(4) }));
  assert.deepEqual(unknown.input.problems, ["not_pcm"]);
});

test("CLI prints no names and exits 0, 1 or 2", async () => {
  const files = { "Avery-Private.wav": await exported(voiced), "Ref-Private.wav": riff({ data: Buffer.alloc(100) }) };
  const io = () => {
    const out = [], err = [];
    return { out, err, read: path => {
      if (!(path in files)) throw Object.assign(Error("ENOENT: " + path), { code: "ENOENT" });
      return files[path];
    }, write: s => out.push(s), fail: s => err.push(s) };
  };
  const run = (...argv) => {
    const env = io();
    const code = main(argv, env);
    const text = env.out.join("") + env.err.join("");
    assert.doesNotMatch(text, /Private|Avery|Ref-/);
    return { code, out: env.out.join(""), err: env.err.join("") };
  };
  assert.equal(run("Avery-Private.wav").code, 0);
  const mismatch = run("Avery-Private.wav", "--input", "Ref-Private.wav");
  assert.equal(mismatch.code, 1);
  assert.deepEqual(JSON.parse(mismatch.out).failed, ["duration"]);
  assert.equal(run("Avery-Private.wav", "--input", "Ref-Private.wav", "--tolerance", "4").code, 0);
  assert.deepEqual(run("Missing-Private.wav"), { code: 2, out: "", err: "Cannot read exported WAV (ENOENT)\n" });
  assert.equal(run("Avery-Private.wav", "--input", "Missing-Private.wav").err, "Cannot read input WAV (ENOENT)\n");
  for (const argv of [[], ["a.wav", "b.wav"], ["Avery-Private.wav", "--bogus"], ["Avery-Private.wav", "--tolerance", "x"],
    ["Avery-Private.wav", "--max-gap", "-1"], ["Avery-Private.wav", "--floor-db", "3"]]) assert.equal(run(...argv).code, 2, argv.join(" "));
  const strict = run("Avery-Private.wav", "--floor-db=-60", "--max-gap", "0.2");
  assert.equal(strict.code, 1);
  assert.deepEqual(JSON.parse(strict.out).failed, ["gaps"]);
  assert.equal(run("--help").code, 0);
});

test("CLI runs as a process on a file with a personal name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-wav-"));
  try {
    const path = join(dir, "Avery-Private.wav");
    writeFileSync(path, await exported(voiced));
    const ok = spawnSync(process.execPath, [SCRIPT, path], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).ok, true);
    assert.doesNotMatch(ok.stdout + ok.stderr, /Avery|Private|voice-wav-/);
    const missing = spawnSync(process.execPath, [SCRIPT, path + ".gone"], { encoding: "utf8" });
    assert.equal(missing.status, 2);
    assert.equal(missing.stdout, "");
    assert.doesNotMatch(missing.stderr, /Avery|Private|voice-wav-/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a saved file is named after its first words and the voice", async () => {
  const { wavName } = await import("../src/tools/voice.js");
  const name = (...texts) => wavName(texts.map(text => ({ text })), "Heart");
  assert.equal(name("First script, about boats."), "first-script-about-boats-heart.wav");
  assert.equal(name("Don’t stop.", "The café opens at nine today."), "dont-stop-the-cafe-opens-heart.wav");
  assert.equal(name("../../etc/passwd: “quoted” <b>?"), "etc-passwd-quoted-b-heart.wav");
  assert.equal(name("π"), "text-to-speech-heart.wav");
  assert.ok(name("a".repeat(500)).length <= 70);
  assert.equal(wavName([{ text: "Hello." }], "Fairy Godmother"), "hello-fairy-godmother.wav");
});
