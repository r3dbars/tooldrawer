import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeAudioToMono, MAX_AUDIO_HOURS, openAudio, resample, SampleQueue } from "../src/core/audio.mjs";
import { cleanAudio, createDenoiser, denoiseSamples48k, openTake } from "../src/tools/clean-audio.mjs";
import { transcribe } from "../src/tools/transcribe.mjs";
import { openStereo44kStream } from "../src/tools/remove-music-io.mjs";
import { incompleteAudio } from "../src/shared/audio-copy.js";
import { subtitleWords } from "../src/core/subtitle-input.mjs";
import { transcriptFormat } from "../src/core/transcript-format.mjs";
import { encodeWav, wavHeader } from "../src/shared/encode-wav.js";
import { joinPiece, pauseMeter, shortenPauses } from "../src/shared/pauses.js";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0 && "needs ffmpeg on PATH";
const ffmpeg = (...args) => {
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", ...args]);
  assert.equal(made.status, 0, String(made.stderr));
};
// The length a file states, read as a tool reads it.
const openAudioSeconds = async (path) => {
  const audio = await openAudio(path, 16000);
  for await (const _ of audio.blocks) break;
  return audio.seconds;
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
  const seconds = MAX_AUDIO_HOURS * 3600;
  const save = async (length) => {
    const header = Buffer.from(wavHeader(length, 1));
    header.writeUInt16LE(1, 32);
    header.writeUInt16LE(8, 34);
    await writeFile(path, header);
    await truncate(path, 44 + length);
  };
  const count = async () => {
    let samples = 0;
    for await (const block of (await openAudio(path, 1)).blocks) samples += block.length;
    return samples;
  };
  await save(seconds);
  assert.equal(await count(), seconds);
  await save(seconds + 1);
  // A known size must fail at open, before reading 12 hours or loading a model.
  await assert.rejects(openAudio(path, 1), (error) => error.exitCode === 2 && /longer than 12 hours/.test(error.message) && /Split/.test(error.hint));
  // The music separator writes 44.1 kHz, 16-bit stereo, even from mono input.
  const lastSecond = Math.floor((0xffffffff - 36) / (44100 * 4));
  await save(lastSecond);
  const stereo = await openStereo44kStream(path, null);
  assert.equal(stereo.durationSec, lastSecond);
  await stereo.close();
  await save(lastSecond + 1);
  await assert.rejects(openStereo44kStream(path, null), { code: "invalid_input", message: /4 GB/, hint: /Split/ });
});

// A WAV chunk, with the pad byte an odd length needs. `stated` overrides the size field.
const chunk = (id, body, stated = body.length) => {
  const head = Buffer.alloc(8);
  head.write(id, "latin1");
  head.writeUInt32LE(stated, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
};
const wavFile = (...chunks) => {
  const body = Buffer.concat(chunks), riff = Buffer.from("RIFF\0\0\0\0WAVE", "latin1");
  riff.writeUInt32LE(4 + body.length, 4);
  return Buffer.concat([riff, body]);
};
const fmtChunk = ({ encoding = 1, channels = 1, rate = 8000, bits = 16 } = {}) => {
  const body = Buffer.alloc(16), frame = (channels * bits) / 8;
  body.writeUInt16LE(encoding, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(rate, 4);
  body.writeUInt32LE(rate * frame, 8);
  body.writeUInt16LE(frame, 12);
  body.writeUInt16LE(bits, 14);
  return chunk("fmt ", body);
};
const LIST = chunk("LIST", Buffer.from("INFOISFT\x05\0\0\0Lavf\0", "latin1"));
const cutShort = (error) => error.exitCode === 2 && error.code === "invalid_input" &&
  /WAV file is incomplete/.test(error.message) && /still copying/.test(error.hint);

test("both readers reject a damaged PCM block size before allocating a sample buffer", async t => {
  const path = join(await folder(t), "damaged.wav");
  const bytes = wavFile(fmtChunk(), chunk("data", Buffer.alloc(65536)));
  bytes.writeUInt16LE(65535, 32);
  await writeFile(path, bytes);
  const damaged = { code: "invalid_input", message: /sample size/, hint: /export a new PCM WAV/ };
  await assert.rejects(openAudio(path, 16000), damaged);
  await assert.rejects(openStereo44kStream(path, null), damaged);
});

test("a WAV that ends inside its sound is refused, wherever it was cut", async (t) => {
  const dir = await folder(t), path = join(dir, "call.wav");
  const read = async (bytes) => {
    await writeFile(path, bytes);
    return (await decodeAudioToMono(path, 8000)).samples.length;
  };
  for (const [name, fmt, before] of [
    ["16-bit mono", {}, []],
    ["16-bit stereo", { channels: 2 }, []],
    ["24-bit stereo", { channels: 2, bits: 24 }, []],
    ["32-bit float", { encoding: 3, bits: 32 }, []],
    ["a chunk before the sound", {}, [LIST]],
  ]) {
    const frame = ((fmt.channels ?? 1) * (fmt.bits ?? 16)) / 8, sound = Buffer.alloc(800 * frame);
    const head = wavFile(fmtChunk(fmt), ...before).length + 8;
    const whole = wavFile(fmtChunk(fmt), ...before, chunk("data", sound), LIST);
    assert.equal(await read(whole), 800, name);
    // Nothing yet, one frame, half, half with a split frame, all but one byte.
    for (const kept of [0, frame, 400 * frame, 400 * frame + 1, sound.length - 1]) {
      await assert.rejects(read(whole.subarray(0, head + kept)), cutShort, `${name}: ${kept} bytes`);
    }
  }
  // Other encodings are refused here too. ffmpeg would read the part without a word.
  const law = wavFile(fmtChunk({ encoding: 7, bits: 8 }), chunk("data", Buffer.alloc(801, 0xff)));
  await assert.rejects(read(law.subarray(0, 400)), cutShort, "mu-law");
});

test("a recording with no readable samples cannot replace a transcript or save a cleaned file", async (t) => {
  const dir = await folder(t), inputPath = join(dir, "draft.wav"), outputPath = join(dir, "draft.txt");
  await writeFile(outputPath, "Previous transcript");
  for (const data of [Buffer.alloc(0), Buffer.alloc(1600)]) {
    // Some recorders leave a size of zero until they close the file.
    await writeFile(inputPath, wavFile(fmtChunk(), chunk("data", data, 0)));
    const unreadable = err => err.code === "invalid_input" && /no readable samples/.test(err.message);
    await assert.rejects(transcribe({ inputPath, outputPath, overwrite: true, offline: true }), unreadable);
    await assert.rejects(cleanAudio({ inputPath }), unreadable);
    assert.equal(await readFile(outputPath, "utf8"), "Previous transcript");
    assert.deepEqual((await readdir(dir)).sort(), ["draft.txt", "draft.wav"]);
  }
  await writeFile(inputPath, wavFile(fmtChunk(), chunk("data", Buffer.alloc(0), 0xffffffff)));
  await assert.rejects(decodeAudioToMono(inputPath), { code: "invalid_input", message: /no readable samples/ });
  // Digital silence has a real duration and must still decode.
  await writeFile(inputPath, wavFile(fmtChunk(), chunk("data", Buffer.alloc(1600))));
  assert.equal((await decodeAudioToMono(inputPath, 8000)).samples.length, 800);
});

test("whole WAV files with odd lengths, extra chunks or a missing pad byte still open", async (t) => {
  const path = join(await folder(t), "odd.wav");
  const read = async (bytes) => {
    await writeFile(path, bytes);
    return (await decodeAudioToMono(path, 8000)).samples.length;
  };
  const eight = { bits: 8 }, odd = Buffer.alloc(801, 128);
  assert.equal(await read(wavFile(fmtChunk(eight), chunk("data", odd))), 801, "odd length");
  assert.equal(await read(wavFile(fmtChunk(eight), chunk("data", odd)).subarray(0, -1)), 801, "no pad byte");
  assert.equal(await read(wavFile(LIST, fmtChunk(eight), LIST, chunk("data", odd), LIST, LIST)), 801, "chunks all round");
  assert.equal(await read(wavFile(chunk("data", odd), fmtChunk(eight))), 801, "sound before its format");
  assert.equal(await read(Buffer.concat([wavFile(fmtChunk(), chunk("data", Buffer.alloc(1600))), Buffer.alloc(37)])), 800, "bytes after the end");
  // A size that isn't a whole number of frames loses no frame.
  const stereo = fmtChunk({ channels: 2 });
  assert.equal(await read(wavFile(stereo, chunk("data", Buffer.alloc(3200), 3203))), 800, "part of a frame");
});

test("a streamed WAV that never learned its length still opens", async (t) => {
  const path = join(await folder(t), "streamed.wav");
  // The sizes that programs write when they can't go back to fill in the real one.
  for (const stated of [0xffffffff, 0xffffffff - 36, 0xfffff000, 0x80000000, 0x7fffffff, 0x7fffff00, 0x7ffff000]) {
    await writeFile(path, wavFile(fmtChunk(), chunk("data", Buffer.alloc(1600), stated)));
    assert.equal((await decodeAudioToMono(path, 8000)).samples.length, 800, stated.toString(16));
  }
  if (noFfmpeg) return;
  // And one a real program streamed.
  const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000:duration=1", "-f", "wav", "pipe:1"]);
  assert.equal(made.stdout.readUInt32LE(made.stdout.indexOf("data", 36) + 4), 0xffffffff, "ffmpeg leaves the size open");
  await writeFile(path, made.stdout);
  assert.equal((await decodeAudioToMono(path, 8000)).samples.length, 8000);
});

const incomplete = (error) => error.exitCode === 2 && error.code === "invalid_input" &&
  /^This (?:MP3|FLAC|Ogg|AIFF|W64|WAV)? ?file is incomplete\. The end of its sound is missing\.$/.test(error.message) &&
  /still copying/.test(error.hint) && error.details?.reason === "corrupt_input" && Object.keys(error.details).length === 1;
// Sound that is quiet, then a tone, then quiet again, so silence never reads as an ending.
const QUIET_ENDS = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=4", "-af", "adelay=2000:all=1,apad=pad_dur=4"];

test("only an Ogg page header can declare missing sound, not those letters inside a packet", async () => {
  const page = Buffer.alloc(32);
  page.write("OggS");
  page[26] = 1;
  page[27] = 4;
  page.write("OggS", 28);
  const bytes = Buffer.concat([page, page]);
  const check = (n) => incompleteAudio((offset, length) => bytes.subarray(offset, Math.min(n, offset + length)), n);
  assert.equal(await check(32), null);
  assert.equal(await check(64), null);
  for (const end of [36, 50, 59, 61, 63]) assert.equal(await check(end), "Ogg file");
});

test("a compressed or large-file recording cut short is refused, and a whole one opens", { skip: noFfmpeg }, async (t) => {
  const dir = await folder(t);
  for (const [name, ...args] of [
    ["steady.mp3", "-b:a", "64k"], ["varying.mp3", "-q:a", "4", "-write_id3v1", "1"], ["a.flac"], ["a.opus", "-c:a", "libopus"], ["a.oga", "-c:a", "flac"],
    ["a.aiff"], ["a.aifc", "-f", "aiff", "-c:a", "pcm_s16le"], ["a.w64"], ["rf64.wav", "-rf64", "always"], ["a.m4a", "-c:a", "aac", "-movflags", "+faststart"],
  ]) {
    const path = join(dir, name);
    ffmpeg(...QUIET_ENDS, ...args, path);
    const whole = await readFile(path), { durationSec } = await decodeAudioToMono(path, 16000);
    assert.ok(Math.abs(durationSec - 10) < 0.1, `${name}: ${durationSec}`);
    for (const part of [0.3, 0.5, 0.9]) {
      // A cut on an exact frame boundary looks like a trimmed file, so try the next byte too.
      const results = [];
      for (const extra of [0, 1]) {
        await writeFile(path, whole.subarray(0, Math.floor(whole.length * part) + extra));
        results.push(await decodeAudioToMono(path, 16000).then(() => null, (error) => error));
      }
      assert.ok(results.some((error) => error && incomplete(error)), `${name} at ${part}: ${results}`);
    }
  }
});

test("a whole file that states the wrong length still opens", { skip: noFfmpeg }, async (t) => {
  const dir = await folder(t), at = (name) => join(dir, name), seconds = async (name) => (await decodeAudioToMono(at(name), 16000)).durationSec;
  // Trimmed without re-encoding: the FLAC still states 10 seconds.
  ffmpeg(...QUIET_ENDS, at("a.flac"));
  ffmpeg("-i", at("a.flac"), "-t", "5", "-c", "copy", at("trimmed.flac"));
  assert.ok(Math.abs((await openAudioSeconds(at("trimmed.flac"))) - 10) < 0.1, "states the old length");
  assert.ok(Math.abs(await seconds("trimmed.flac") - 5) < 0.3);
  // An editor that cuts an MP3 between frames and leaves the first frame alone.
  ffmpeg(...QUIET_ENDS, "-b:a", "64k", "-id3v2_version", "0", at("a.mp3"));
  const mp3 = await readFile(at("a.mp3")), frame = 192; // 64 kbps at 24 kHz
  await writeFile(at("cut.mp3"), mp3.subarray(0, frame * 200));
  assert.ok(Math.abs(await seconds("cut.mp3") - 4.8) < 0.1);
  await writeFile(at("joined.mp3"), Buffer.concat([mp3, mp3]));
  assert.ok(Math.abs(await seconds("joined.mp3") - 20) < 0.3);
  // An AIFF whose writer could not go back to fill in its size.
  ffmpeg(...QUIET_ENDS, at("a.aiff"));
  const aiff = await readFile(at("a.aiff"));
  aiff.writeUInt32BE(0x7f000008, aiff.indexOf("SSND") + 4);
  await writeFile(at("a.aiff"), aiff);
  assert.ok(Math.abs(await seconds("a.aiff") - 10) < 0.1);
});

test("a video longer than its sound opens, and is refused only when sound is missing", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "talk.mp4");
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=12", "-f", "lavfi", "-i", "sine=sample_rate=24000:duration=4",
    "-c:v", "mpeg4", "-c:a", "aac", "-movflags", "+faststart", path);
  const whole = await readFile(path), seconds = async () => (await decodeAudioToMono(path, 16000)).durationSec;
  assert.ok(Math.abs(await seconds() - 4) < 0.1);
  await writeFile(path, whole.subarray(0, Math.floor(whole.length * 0.85)));
  assert.ok(Math.abs(await seconds() - 4) < 0.1, "only pictures are missing");
  await writeFile(path, whole.subarray(0, Math.floor(whole.length * 0.2)));
  // Both readers must refuse the missing samples before a model sees a prefix.
  await assert.rejects(openAudio(path, 16000), incomplete);
  await assert.rejects(openStereo44kStream(path, null), incomplete);
  await assert.rejects(seconds(), incomplete);
});

test("a file that is not audio fails as bad input and says why", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "notes.mp3");
  await writeFile(path, "These are notes, not sound.");
  await assert.rejects(decodeAudioToMono(path), (error) => {
    assert.equal(error.exitCode, 2);
    assert.match(error.message, /could not read.*audio/i);
    assert.doesNotMatch(JSON.stringify(error), /ffmpeg|notes\.mp3|opening input|pipe:|td-audio-test/i);
    return true;
  });
});

test("video without an audio stream is different from a damaged file or quiet audio", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "movie.mp4");
  ffmpeg("-f", "lavfi", "-i", "color=blue:size=32x32:duration=1", "-an", "-c:v", "mpeg4", path);
  await assert.rejects(decodeAudioToMono(path), error => error.code === "invalid_input" &&
    /no audio track/i.test(error.message) && !JSON.stringify(error).includes("td-audio-test"));
});

test("a phone recording's WAV encodings are read through ffmpeg", { skip: noFfmpeg }, async (t) => {
  const path = join(await folder(t), "voicemail.wav");
  for (const codec of ["pcm_mulaw", "pcm_alaw", "adpcm_ms"]) {
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000:duration=1", "-c:a", codec, path);
    const { samples } = await decodeAudioToMono(path, 16000);
    assert.ok(samples.length >= 15000 && rms(samples) > 0.05, `${codec}: ${samples.length}`);
  }
});

test("a WAV encoding nothing here reads is named", { skip: process.platform === "win32" && "needs POSIX PATH lookup for a missing ffmpeg binary" }, async (t) => {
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

test("SRT and VTT keep repeated words on the recording clock through clicks and silence", async (t) => {
  const dir = await folder(t), inputPath = join(dir, "padded.wav"), rate = 16000;
  const pcm = new Float32Array(6 * rate);
  // Enough silence to trim the recognition window before the first click.
  pcm.fill(0.005, 0.8 * rate, 0.81 * rate);
  pcm.set(sine(220, rate, 1.5), 1.5 * rate);
  pcm.fill(0.05, 3.6 * rate, 3.61 * rate);
  pcm.set(sine(330, rate, 1.5), 4.2 * rate);
  await writeFile(inputPath, await wavOf(pcm, rate));

  const captionScript = "Go now, go now. Bring both bags.";
  for (const [ext, sep] of [["srt", ","], ["vtt", "."]]) {
    const outputPath = join(dir, `padded.${ext}`);
    const result = await transcribe({ inputPath, outputPath, captionScript, offline: true });
    const saved = await readFile(outputPath, "utf8");
    assert.deepEqual(result.segments.map(c => c.start), [1.5, 4.2]);
    assert.ok(saved.includes(`00:00:01${sep}500 --> `) && saved.includes(`00:00:04${sep}200 --> `), saved);
    assert.equal(subtitleWords(saved).map(word => word.text).join(" "), captionScript);
  }
});

test("saved subtitles round the last sample to milliseconds and keep the final line", async (t) => {
  const dir = await folder(t);
  const captionScript = "The lights are on across the harbor and the last ferry is here.";
  // At 16 kHz a millisecond is 16 samples. Even 2.0035 * 1000 falls just below 2003.5.
  for (const [samples, ms] of [[16007, 1000], [16008, 1001], [16009, 1001], [32056, 2004], [7, 1]]) {
    const inputPath = join(dir, `${samples}.wav`);
    await writeFile(inputPath, await wavOf(new Float32Array(samples).fill(0.25), 16000));
    for (const [ext, sep] of [["srt", ","], ["vtt", "."]]) {
      const outputPath = join(dir, `${samples}.${ext}`);
      const result = await transcribe({ inputPath, outputPath, captionScript, offline: true });
      const saved = await readFile(outputPath, "utf8");
      const end = (ms / 1000).toFixed(3).padStart(6, "0").replace(".", sep);
      assert.ok(saved.includes(` --> 00:00:${end}\n`), saved);
      assert.equal(result.durationSec, ms / 1000);
      assert.equal(result.segments.at(-1).end, result.durationSec);
      assert.equal(saved.trimEnd().split("\n").slice(-2).join(" "), captionScript);
    }
  }
});

test("the transcript format is the one asked for, then the file name's, then text", () => {
  for (const [name, format] of [["a.srt", "srt"], ["a.VTT ", "vtt"], ["a.json", "json"], ["a.txt", "text"], ["a.md", "text"], ["a", "text"], ["take v1.2", "text"], ["srt", "text"], [undefined, "text"]]) {
    assert.equal(transcriptFormat(undefined, name), format, String(name));
  }
  assert.equal(transcriptFormat("json", "a.srt"), "json");
  assert.equal(transcriptFormat("txt", "a.json"), "text");
  assert.equal(transcriptFormat("TXT", "a.vtt"), "text");
  for (const format of [undefined, "text"]) {
    assert.throws(() => transcriptFormat(format, "notes.docx"), { code: "invalid_input", message: /TXT, SRT, VTT and JSON files, not DOCX/, hint: /ending in \.txt, \.srt, \.vtt or \.json/ });
  }
  assert.throws(() => transcriptFormat("docx", "a.srt"), /Unsupported output format/);
});

test("transcribe rejects chunkSec outside 5–30 instead of clamping", async () => {
  await assert.rejects(
    () => transcribe({ inputPath: "unused.wav", chunkSec: 4 }),
    (error) => error.code === "invalid_input" && /chunkSec/i.test(error.message),
  );
  await assert.rejects(
    () => transcribe({ inputPath: "unused.wav", chunkSec: 31 }),
    (error) => error.code === "invalid_input" && /chunkSec/i.test(error.message),
  );
});
