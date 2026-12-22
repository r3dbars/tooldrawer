import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeAudioToMono, MAX_AUDIO_HOURS, openAudio, resample, SampleQueue } from "../src/core/audio.mjs";
import { cleanAudio, createDenoiser, denoiseSamples48k, openTake } from "../src/tools/clean-audio.mjs";
import { transcriptFormat } from "../src/core/transcript-format.mjs";
import { encodeWav, wavHeader } from "../src/shared/encode-wav.js";
import { joinPiece, pauseMeter, shortenPauses } from "../src/shared/pauses.js";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0 && "ffmpeg is not installed";
const ffmpeg = (...args) => {
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", ...args]);
  assert.equal(made.status, 0, String(made.stderr));
};
const rms = (x) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
const sine = (hz, rate, seconds) => Float32Array.from({ length: rate * seconds }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
const same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const wavOf = async (samples, rate) => {
  const pcm = Int16Array.from(samples, (v) => Math.round(v * 32767));
  return Buffer.from(await encodeWav([pcm], rate).arrayBuffer());
};
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-audio-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a WAV above the new rate's range is filtered, not folded into speech", async (t) => {
  const dir = await folder(t), path = join(dir, "tone.wav");
  // 10 kHz cannot exist at 16 kHz. Without a filter it comes back as a 6 kHz whistle.
  await writeFile(path, await wavOf(sine(10000, 48000, 1), 48000));
  // The tone starts and stops at once, which is a click at any rate, so measure between.
  assert.ok(rms((await decodeAudioToMono(path, 16000)).samples.slice(400, -400)) < 0.0002);
  // Speech frequencies keep their level.
  await writeFile(path, await wavOf(sine(3000, 48000, 1), 48000));
  const kept = (await decodeAudioToMono(path, 16000)).samples;
  assert.equal(kept.length, 16000);
  assert.ok(Math.abs(rms(kept.slice(400, -400)) - 0.5 / Math.SQRT2) < 0.002);
});

test("resampling gives the same samples however the recording is cut into blocks", async () => {
  const input = sine(440, 44100, 1);
  const run = async (size) => {
    const queue = new SampleQueue(resample((async function* () {
      for (let i = 0; i < input.length; i += size) yield input.subarray(i, i + size);
    })(), 44100, 48000));
    await queue.fill(Infinity);
    return queue.take(queue.length);
  };
  const whole = await run(input.length);
  assert.equal(whole.length, 48000);
  for (const size of [7, 997, 65536]) assert.ok(same(await run(size), whole), `blocks of ${size}`);
});

test("a compressed recording decodes past the length one buffer can hold", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "long.mp3");
  // 1,400 seconds is more than 256 MiB of 48 kHz float samples.
  ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", "-t", "1400", "-b:a", "16k", path);
  const audio = await openAudio(path, 48000);
  let samples = 0, largest = 0;
  for await (const block of audio.blocks) {
    samples += block.length;
    largest = Math.max(largest, block.length);
  }
  assert.ok(Math.abs(samples / 48000 - 1400) < 0.2, `${samples / 48000} seconds`);
  assert.ok(Math.abs(audio.seconds - 1400) < 0.2, "the stated length is known, for progress");
  assert.ok(largest < 48000 * 10, "held in small blocks");
});

test("a compressed stereo or surround recording is mixed to mono at the level a WAV is", { skip: noFfmpeg }, async (t) => {
  const dir = await folder(t);
  for (const layout of ["mono", "stereo", "5.1"]) {
    const count = { mono: 1, stereo: 2, "5.1": 6 }[layout], levels = [];
    for (const [name, codec] of [["a.wav", "pcm_s16le"], ["a.flac", "flac"], ["a.mov", "pcm_s16be"]]) {
      ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-af",
        `volume=4,pan=${layout}|${Array.from({ length: count }, (_, i) => `c${i}=c0`).join("|")}`, "-c:a", codec, join(dir, name));
      levels.push(rms((await decodeAudioToMono(join(dir, name), 48000)).samples));
    }
    // 0.5 at the peak, whatever the channel count.
    for (const level of levels) assert.ok(Math.abs(level - 0.5 / Math.SQRT2) < 0.002, `${layout}: ${levels}`);
  }
});

test("a recording over the limit is refused with the limit", async (t) => {
  const path = join(await folder(t), "long.wav");
  // One 8-bit sample per second keeps 12 hours small. The file is sparse.
  const seconds = MAX_AUDIO_HOURS * 3600, header = Buffer.from(wavHeader(seconds + 1, 1));
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  const count = async () => {
    let samples = 0;
    for await (const block of (await openAudio(path, 1)).blocks) samples += block.length;
    return samples;
  };
  await writeFile(path, header);
  await truncate(path, 44 + seconds);
  assert.equal(await count(), seconds);
  await truncate(path, 44 + seconds + 1);
  await assert.rejects(count(), (error) => error.exitCode === 2 && /longer than 12 hours/.test(error.message) && /Split/.test(error.hint));
});

test("a file that is not audio fails as bad input and says why", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "notes.mp3");
  await writeFile(path, "These are notes, not sound.");
  await assert.rejects(decodeAudioToMono(path), (error) => error.exitCode === 2 && /^Failed to decode audio file: ./.test(error.message));
});

test("a phone recording's WAV encodings are read through ffmpeg", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "voicemail.wav");
  for (const codec of ["pcm_mulaw", "pcm_alaw", "adpcm_ms"]) {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000:duration=1", "-c:a", codec, path);
    const { samples } = await decodeAudioToMono(path, 16000);
    assert.ok(samples.length >= 15000 && rms(samples) > 0.05, `${codec}: ${samples.length}`);
  }
});

test("a WAV encoding nothing here reads is named", { skip: process.platform === "win32" && "PATH lookup differs" }, async (t) => {
  const path = join(await folder(t), "odd.wav"), wav = await wavOf(sine(440, 8000, 1), 8000);
  wav.writeUInt16LE(7, 20);
  wav.writeUInt16LE(8, 34);
  await writeFile(path, wav);
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = "";
  await assert.rejects(decodeAudioToMono(path), (err) => err.code === "unsupported" && /format=7/.test(err.message) && /Install ffmpeg/.test(err.hint));
});

test("stopping early ends ffmpeg", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "tone.mp3");
  ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", "-t", "600", "-b:a", "16k", path);
  const stop = new AbortController();
  const queue = new SampleQueue((await openAudio(path, 48000, { signal: stop.signal })).blocks);
  await queue.fill(1);
  stop.abort();
  await assert.rejects(queue.fill(Infinity), { name: "AbortError" });
  await queue.close();
});

test("cleaning block by block gives the same sound as cleaning whole", async () => {
  let seed = 7;
  const input = Float32Array.from({ length: 48000 * 3 + 100 }, (_, i) =>
    0.3 * Math.sin((2 * Math.PI * 180 * i) / 48000) * Math.max(0, Math.sin(i / 9000)) + 0.02 * ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5));
  const whole = await denoiseSamples48k(input);
  assert.equal(whole.length, input.length);
  // The last size divides the first 3 seconds evenly, then leaves the 100 samples.
  for (const size of [48000, 480 * 7]) {
    const denoiser = await createDenoiser(), parts = [];
    for (let i = 0; ; i += size) {
      const block = input.slice(i, i + size), last = block.length < size;
      parts.push(...await denoiser.clean(block, last));
      if (last) break;
    }
    denoiser.close();
    assert.ok(same(Float32Array.from(parts), whole), `blocks of ${size}`);
  }
});

test("a recording that ends on a block boundary is saved whole", async (t) => {
  const dir = await folder(t), path = join(dir, "in.wav"), out = join(dir, "out.wav");
  // 10 minutes is the longest one cleaned in memory; 10:20 ends exactly on a 20 second block.
  for (const seconds of [600, 620]) {
    const samples = seconds * 48000;
    await writeFile(path, Buffer.from(wavHeader(samples * 2, 48000)));
    await truncate(path, 44 + samples * 2); // sparse silence
    const result = await cleanAudio({ inputPath: path, outputPath: out, overwrite: true });
    assert.equal(result.durationSec, seconds);
    assert.equal((await readFile(out)).length, 44 + samples * 2, `${seconds} seconds`);
  }
});

test("a long take waits in a temporary file that no ending leaves behind", async () => {
  const mine = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("tooldrawer-clean-"));
  const before = await mine(), take = await openTake(true);
  // The open file has no name, so stopping the command cannot leave a recording on disk.
  if (process.platform !== "win32") assert.deepEqual((await mine()).filter((name) => !before.includes(name)), []);
  await take.write(Float32Array.of(0, 0.5, -1));
  await take.write(Float32Array.of(1, -0.25));
  const back = await take.read(1, 5);
  for (const [i, v] of [0.5, -1, 1, -0.25].entries()) assert.ok(Math.abs(back[i] - v) < 2e-5);
  await take.close();
  assert.deepEqual((await mine()).filter((name) => !before.includes(name)), []);
});

test("pauses measured block by block are cut the same as in the whole take", () => {
  const rate = 48000, tone = sine(200, rate, 1), take = new Float32Array(rate * 7);
  take.set(tone, 0);
  take.set(tone, rate * 3);
  take.set(tone, rate * 6);
  const whole = shortenPauses(take, rate, { keepMs: 300, minMs: 700 });
  assert.equal(whole.cuts, 2);
  const meter = pauseMeter(rate);
  for (let i = 0; i < take.length; i += 480 * 25) meter.push(take.subarray(i, i + 480 * 25));
  const plan = meter.plan({ keepMs: 300, minMs: 700 });
  const pieces = plan.pieces.map((p) => joinPiece(p, take.slice(p.from, p.to), p.into && take.slice(p.into, p.into + p.to - p.from)));
  assert.equal(plan.length, whole.audio.length);
  assert.ok(same(Float32Array.from(pieces.flatMap((p) => [...p])), whole.audio));
});

test("the transcript format is the one asked for, then the file name's, then text", () => {
  for (const [name, format] of [["a.srt", "srt"], ["a.VTT", "vtt"], ["a.json", "json"], ["a.txt", "text"], ["a", "text"], ["srt", "text"], [undefined, "text"]]) {
    assert.equal(transcriptFormat(undefined, name), format, String(name));
  }
  assert.equal(transcriptFormat("json", "a.srt"), "json");
  assert.throws(() => transcriptFormat("docx", "a.srt"), /Unsupported output format/);
});
