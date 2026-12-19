import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeWav } from "../../src/tools/encode-wav.js";
import { inspectWav } from "../../scripts/voice-wav.mjs";

const RATE = 24000;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

// Synthetic take: 0.05 s silence, 0.3 s faded 220 Hz tone at half scale, 0.05 s silence.
function take(rate = RATE, seconds = 0.3) {
  const lead = Math.round(0.05 * rate), tone = Math.round(seconds * rate), fade = Math.round(rate / 200);
  const pcm = new Int16Array(lead * 2 + tone);
  for (let i = 0; i < tone; i++) {
    const env = Math.min(1, i / fade, (tone - 1 - i) / fade);
    pcm[lead + i] = Math.round(Math.sin(2 * Math.PI * 220 * i / rate) * 0.5 * env * 32767);
  }
  return pcm;
}
const pcmBytes = pcm => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
// The same bytes the Voice tool downloads.
const exported = async (pcm, rate = RATE) =>
  Buffer.from(await encodeWav([new Uint8Array(pcm.buffer)], rate).arrayBuffer());

// Hand-framed RIFF pieces, so sizes and padding can disagree with the bytes.
function chunk(id, body, { size = body.length, pad = true } = {}) {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(size >>> 0, 4);
  return Buffer.concat([head, body, pad && body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function fmt({ channels = 1, rate = RATE, bits = 16, align = channels * bits / 8, byteRate = rate * align, size = 16 } = {}) {
  const body = Buffer.alloc(Math.max(size, 16));
  body.writeUInt16LE(1, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(rate, 4);
  body.writeUInt32LE(byteRate, 8);
  body.writeUInt16LE(align, 12);
  body.writeUInt16LE(bits, 14);
  return chunk("fmt ", body.subarray(0, size));
}
function wave(chunks, riffSize) {
  const body = Buffer.concat([Buffer.from("WAVE", "latin1"), ...chunks]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE((riffSize ?? body.length) >>> 0, 4);
  return Buffer.concat([head, body]);
}

// Every number in a report is finite, and the report survives JSON unchanged.
function finite(report) {
  const walk = (value, path) => {
    if (typeof value === "number") assert.ok(Number.isFinite(value), path + " = " + value);
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path + "." + k);
  };
  walk(report, "report");
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  return report;
}

const pcm = take();
const DATA = pcmBytes(pcm);

test("reported frames, duration and PCM hash follow the data bytes actually present", async () => {
  const wav = await exported(pcm);
  assert.equal(wav.readUInt32LE(40), DATA.length, "export declares its data size at byte 40");
  const clean = finite(inspectWav(wav));
  assert.equal(clean.ok, true, clean.failed.join());
  assert.equal(clean.format.frames, pcm.length);
  assert.equal(clean.format.duration_s, 0.4);
  assert.equal(clean.sha256.pcm, hash(DATA));

  // Data declared longer than the file, RIFF size still matching: only the data chunk is named.
  const long = Buffer.from(wav);
  long.writeUInt32LE(DATA.length + 4800, 40);
  const truncated = finite(inspectWav(long));
  assert.deepEqual(truncated.problems, ["data_truncated"]);
  assert.equal(truncated.ok, false);
  assert.equal(truncated.checks.header, false);
  assert.equal(truncated.format.frames, pcm.length, "frames come from bytes present, not the declared size");
  assert.equal(truncated.format.duration_s, 0.4);
  assert.equal(truncated.sha256.pcm, hash(DATA));

  // Unfinalized streaming header: both sizes left at the 0xFFFFFFFF placeholder.
  const streamed = Buffer.from(wav);
  streamed.writeUInt32LE(0xffffffff, 4);
  streamed.writeUInt32LE(0xffffffff, 40);
  const live = finite(inspectWav(streamed));
  assert.deepEqual(live.problems, ["riff_size", "data_truncated"]);
  assert.equal(live.ok, false);
  assert.equal(live.format.frames, pcm.length);
  assert.equal(live.sha256.pcm, hash(DATA));

  // Data declared shorter than the samples that follow, RIFF size covering them all.
  const short = Buffer.from(wav);
  short.writeUInt32LE(DATA.length - 4800, 40);
  const cut = finite(inspectWav(short));
  assert.equal(cut.format.frames, pcm.length - 2400, "frames follow the declared data size");
  assert.equal(cut.format.duration_s, 0.3);
  assert.equal(cut.sha256.pcm, hash(DATA.subarray(0, DATA.length - 4800)));
  assert.equal(cut.ok, false, "voiced samples past the declared data are not silently accepted");
  assert.equal(cut.checks.header, false);

  // An empty but well-formed data chunk reports zero length and fails as silent.
  const empty = finite(inspectWav(wave([fmt(), chunk("data", Buffer.alloc(0))])));
  assert.equal(empty.problems, undefined);
  assert.equal(empty.checks.header, true);
  assert.deepEqual([empty.format.frames, empty.format.duration_s], [0, 0]);
  assert.equal(empty.sha256.pcm, hash(Buffer.alloc(0)));
  assert.deepEqual(empty.levels, { peak_dbfs: null, rms_dbfs: null, silent_fraction: null });
  assert.deepEqual(empty.failed, ["audible", "lead", "gaps", "tail"]);
});

test("two exports joined end to end report the first take only and a bad RIFF size", async () => {
  const first = await exported(pcm);
  const second = await exported(take(RATE, 1));
  const joined = finite(inspectWav(Buffer.concat([first, second])));
  assert.deepEqual(joined.problems, ["riff_size"]);
  assert.equal(joined.ok, false);
  assert.equal(joined.format.frames, pcm.length);
  assert.equal(joined.sha256.pcm, hash(DATA));
  assert.equal(joined.sha256.file, hash(Buffer.concat([first, second])));
});

test("a view into a larger buffer is measured by its own bytes", async () => {
  const wav = await exported(pcm);
  const backing = new Uint8Array(wav.length + 10).fill(0x5a);
  backing.set(wav, 3);
  const view = backing.subarray(3, 3 + wav.length);
  const fromView = finite(inspectWav(view));
  assert.deepEqual(fromView, inspectWav(Buffer.from(wav)));
  assert.equal(fromView.ok, true, fromView.failed.join());
  assert.equal(fromView.sha256.file, hash(wav));
});

test("every truncation point is reported without throwing, with sizes from the bytes present", async () => {
  const tiny = new Int16Array(100).map((_, i) => Math.round(Math.sin(i / 3) * 8000));
  const wav = await exported(tiny, 8000);
  assert.equal(wav.length, 44 + 200);
  for (let length = 0; length < wav.length; length++) {
    const part = wav.subarray(0, length);
    let report;
    assert.doesNotThrow(() => { report = inspectWav(part); }, "length " + length);
    finite(report);
    assert.equal(report.ok, false, "length " + length);
    assert.equal(report.checks.header, false, "length " + length);
    assert.equal(report.sha256.file, hash(part));
    if (length < 44) {
      assert.equal(report.sha256.pcm, null, "length " + length);
      continue;
    }
    assert.equal(report.sha256.pcm, hash(wav.subarray(44, length)), "length " + length);
    assert.equal(report.format.frames, (length - 44) >> 1, "length " + length);
    assert.equal(report.format.duration_s, Math.round(((length - 44) >> 1) / 8000 * 1e4) / 1e4, "length " + length);
    if ((length - 44) & 1) assert.ok(report.problems.includes("partial_frame"), "length " + length);
  }
});

test("chunk padding, order and fmt sizes are framed by the RIFF rules", () => {
  const listInfo = chunk("LIST", Buffer.from("INFOx", "latin1"));

  // Metadata after the data chunk is skipped and does not change the PCM sizes.
  const tagged = finite(inspectWav(wave([fmt(), chunk("data", DATA), listInfo])));
  assert.equal(tagged.ok, true, tagged.failed.join());
  assert.equal(tagged.format.frames, pcm.length);
  assert.equal(tagged.sha256.pcm, hash(DATA));

  // fmt after data is legal RIFF.
  const late = finite(inspectWav(wave([chunk("data", DATA), fmt()])));
  assert.equal(late.ok, true, late.failed.join());
  assert.equal(late.format.frames, pcm.length);

  // WAVEFORMATEX with cbSize = 0 (an 18-byte fmt) is still the tool format.
  const ex = finite(inspectWav(wave([fmt({ size: 18 }), chunk("data", DATA)])));
  assert.equal(ex.ok, true, ex.failed.join());
  assert.equal(ex.format.frames, pcm.length);

  // An odd data chunk with its pad byte: the hash covers the data only, and the next chunk is found.
  const three = Buffer.from([1, 2, 3]);
  const padded = finite(inspectWav(wave([fmt(), chunk("data", three), listInfo])));
  assert.deepEqual(padded.problems, ["partial_frame"]);
  assert.equal(padded.format.frames, 1);
  assert.equal(padded.sha256.pcm, hash(three));

  // The same file without the pad byte misframes the next chunk, and that is named.
  const unpadded = finite(inspectWav(wave([fmt(), chunk("data", three, { pad: false }),
    chunk("LIST", Buffer.from("INFO", "latin1"))])));
  assert.deepEqual(unpadded.problems, ["chunk_truncated", "partial_frame"]);
  assert.equal(unpadded.sha256.pcm, hash(three));

  // A first data chunk wins over a later one.
  const twice = finite(inspectWav(wave([fmt(), chunk("data", DATA), chunk("data", Buffer.alloc(48000))])));
  assert.equal(twice.format.frames, pcm.length);
  assert.equal(twice.sha256.pcm, hash(DATA));

  // A 14-byte WAVEFORMAT has no bit depth: no format, but the data hash is still reported.
  const old = finite(inspectWav(wave([fmt({ size: 14 }), chunk("data", DATA)])));
  assert.deepEqual(old.problems, ["fmt_short", "fmt_missing"]);
  assert.equal(old.format, null);
  assert.equal(old.sha256.pcm, hash(DATA));
  assert.equal(old.ok, false);

  // A chunk before data that claims more bytes than the file holds hides the data chunk.
  const greedy = finite(inspectWav(wave([fmt(), chunk("LIST", Buffer.from("INFO", "latin1"), { size: 1 << 20 }),
    chunk("data", DATA)])));
  assert.deepEqual(greedy.problems, ["chunk_truncated", "data_missing"]);
  assert.equal(greedy.sha256.pcm, null);
  assert.equal(greedy.checks.audible, false);
});

test("fmt values that cannot frame samples are named and never yield NaN sizes", () => {
  const data = chunk("data", DATA);
  const cases = [
    [{ align: 0, byteRate: RATE * 2 }, ["block_align", "byte_rate"], null, null],
    [{ align: 4 }, ["block_align"], pcm.length / 2, 0.2],
    [{ rate: 0 }, ["fmt_values"], pcm.length, null],
    [{ channels: 0 }, ["fmt_values"], null, null],
    [{ bits: 12, align: 2, byteRate: RATE * 2 }, ["fmt_values"], pcm.length, 0.4],
  ];
  for (const [header, problems, frames, duration] of cases) {
    const label = JSON.stringify(header);
    const report = finite(inspectWav(wave([fmt(header), data])));
    assert.deepEqual(report.problems, problems, label);
    assert.equal(report.ok, false, label);
    assert.equal(report.checks.header, false, label);
    assert.equal(report.format.frames, frames, label);
    assert.equal(report.format.duration_s, duration, label);
    assert.equal(report.sha256.pcm, hash(DATA), label);
  }
});
