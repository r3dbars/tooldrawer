import { fileURLToPath } from "node:url";
import { decodeAudioToMono, toPcm16 } from "../src/core/audio.mjs";
import { getCacheDir } from "../src/core/cache-dir.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { collect } from "../src/core/diagnostics.mjs";
import { RUNTIMES } from "../src/core/model-identity.mjs";
import { serializeError } from "../src/core/errors.mjs";
import { OutputRecoveryError, sha256, withOutputGroup } from "../src/core/io.mjs";
import fs, { constants, copyFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  musicThreads,
  removeMusic,
  removeMusicCacheStatus,
  removeMusicModels,
  startableThreads,
} from "../src/tools/remove-music.mjs";
import {
  createStreamingWavWriter,
  openStereo44kStream,
  planOutputPaths,
} from "../src/tools/remove-music-io.mjs";
import {
  decodePcmWavToStereo44k,
  encodeStereoWav,
  parsePcmWavBuffer,
  resampledLength,
  separateTracks,
  SCNET_DEFAULT_CHUNK_SEC,
  SCNET_SAMPLE_RATE,
  SOFT_LIMIT_CEILING,
} from "../src/shared/remove-music/core.js";

const execFileAsync = promisify(execFile);

const recording = fileURLToPath(new URL("../../../public/examples/jfk.wav", import.meta.url));
const bench = process.env.TOOLDRAWER_MUSIC_BENCH || join(tmpdir(), "td-bench-music");

async function fileExists(p) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function hasFfmpeg() {
  try {
    await execFileAsync("ffmpeg", ["-version"]);
    await execFileAsync("ffprobe", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

function make51CenterOnlyWav(samples) {
  const sampleRate = SCNET_SAMPLE_RATE;
  const channels = 6; // ITU-R 5.1: L, R, C, LFE, Ls, Rs
  const frames = samples.length;
  const dataBytes = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  const pcm = toPcm16(samples);
  for (let i = 0; i < frames; i++) buf.writeInt16LE(pcm[i], 44 + i * 12 + 4);
  return buf;
}

test("uncompressed WAV parser leaves 5.1 files to ffmpeg rather than dropping Center", () => {
  const wav = make51CenterOnlyWav(new Float32Array(32).fill(0.5));
  assert.equal(parsePcmWavBuffer(wav), null);
});

test("removeMusicModels lists pinned scnet.onnx metadata", async () => {
  const models = await removeMusicModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].key, "scnet");
  assert.equal(models[0].file, "scnet.onnx");
  assert.equal(models[0].bytes, 42769577);
  assert.equal(models[0].sha256, "926c27fe5cf1b16913e1232ca00c94a7c318ef70dad815d48a164e0f86c8957b");
});

test("SCNet reports bundled WASM on first use and reuse, without inventing cache hits", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-music-runtime-"));
  const previous = process.env;
  process.env = { ...previous, TOOLDRAWER_CACHE_DIR: dir, QA_MODEL_DIR: dir };
  t.after(async () => { process.env = previous; await rm(dir, { recursive: true, force: true }); });
  const inputPath = join(dir, "tone.wav");
  const tone = Float32Array.from({ length: 4096 }, (_, i) => Math.sin(i / 10) / 4);
  await writeFile(inputPath, encodeStereoWav(tone, tone));
  const bytes = Buffer.from("fixture");
  const pin = { sha256: sha256(bytes), bytes: bytes.length };
  await writeFile(join(dir, pin.sha256 + ".bin"), bytes);
  const read = fs.readFile;
  const mock = t.mock.method(fs, "readFile", async (file, ...args) => {
    if (file.href?.endsWith("/remove-music-origins.json")) {
      return JSON.stringify({ scnet: { revision: "1".repeat(40), files: { "scnet.onnx": pin } } });
    }
    if (file.href?.endsWith("/ort-wasm-simd-threaded.wasm")) return bytes;
    return read(file, ...args);
  });
  syncBuiltinESMExports();
  const standIn = `export const env = { wasm: {} };
    export class Tensor { constructor(type, data) { this.data = data; } }
    export const InferenceSession = { create: async () => ({ run: async ({ spec }) => ({ y: spec }) }) };`;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name.endsWith("/ort.wasm.min.mjs")) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(standIn) };
      return next(name, context);
    },
  });
  t.after(() => { hooks.deregister(); mock.mock.restore(); syncBuiltinESMExports(); });
  const { removeMusic } = await import("../src/tools/remove-music.mjs?runtime");
  const run = (name, onProgress) => collect(() => removeMusic({ inputPath, outputPath: join(dir, name), offline: true, onProgress }));
  const first = await run("first.wav"), second = await run("second.wav");
  const failed = await run("early.wav", event => { if (event.stage === "separate") throw Error("before inference"); });
  assert.ok(first.result && second.result && failed.error);
  assert.deepEqual([first, second, failed].map(r => r.notes.row.runtime), [RUNTIMES.videoChecks, RUNTIMES.videoChecks, undefined]);
  assert.match(first.notes.row.model_rev, /^scnet-/);
  assert.equal(second.notes.row.model_rev, first.notes.row.model_rev);
  assert.deepEqual([first, second].map(r => [r.notes.row.hits, r.notes.row.attempts]), [[1, 0], [0, 0]]);
});

test("streaming WAV writer and 48 kHz resampler match browser core bit-for-bit", async () => {
  assert.equal(SCNET_DEFAULT_CHUNK_SEC, 4);
  const dir = await mkdtemp(join(tmpdir(), "td-rm-parity-unit-"));
  try {
    // 1. Limiter parity across quiet, knee (0.88..0.944], and hot (> 0.944) samples.
    const left = new Float32Array([0, 0.5, 0.88, 0.9, -0.93, 1.2, -1.4]);
    const right = new Float32Array([0.1, -0.5, -0.88, -0.9, 0.93, -1.2, 0.944]);
    const browserWav = encodeStereoWav(left, right, SCNET_SAMPLE_RATE);

    const outPath = join(dir, "streamed.wav");
    const writer = await createStreamingWavWriter(outPath, { sampleRate: SCNET_SAMPLE_RATE, overwrite: true });
    await writer.writeChunk(left.subarray(0, 3), right.subarray(0, 3));
    await writer.writeChunk(left.subarray(3), right.subarray(3));
    await writer.finalize();
    const nodeWav = await readFile(outPath);
    assert.ok(nodeWav.equals(Buffer.from(browserWav)), "streaming WAV must match encodeStereoWav byte-for-byte");

    // 2. 48 kHz mono WAV streaming resample matches browser decodePcmWavToStereo44k bit-for-bit.
    const srcFrames = 4800;
    const dataBytes = srcFrames * 2;
    const wavBuf = Buffer.alloc(44 + dataBytes);
    wavBuf.write("RIFF", 0, "ascii");
    wavBuf.writeUInt32LE(36 + dataBytes, 4);
    wavBuf.write("WAVE", 8, "ascii");
    wavBuf.write("fmt ", 12, "ascii");
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(1, 22);
    wavBuf.writeUInt32LE(48000, 24);
    wavBuf.writeUInt32LE(48000 * 2, 28);
    wavBuf.writeUInt16LE(2, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write("data", 36, "ascii");
    wavBuf.writeUInt32LE(dataBytes, 40);
    const { samples } = await decodeAudioToMono(recording, 48000);
    const pcm = toPcm16(samples.subarray(24000, 24000 + srcFrames));
    for (let i = 0; i < srcFrames; i++) wavBuf.writeInt16LE(pcm[i], 44 + i * 2);
    const wavPath = join(dir, "in48k.wav");
    await writeFile(wavPath, wavBuf);

    const parsed = parsePcmWavBuffer(wavBuf);
    const browserDec = decodePcmWavToStereo44k(wavBuf, parsed);

    const stream = await openStereo44kStream(wavPath, null);
    const blocksL = [];
    const blocksR = [];
    for await (const b of stream.blocks) {
      blocksL.push(b.left);
      blocksR.push(b.right);
    }
    const total = blocksL.reduce((s, a) => s + a.length, 0);
    assert.equal(total, resampledLength(srcFrames, 48000, SCNET_SAMPLE_RATE));
    const nodeL = new Float32Array(total);
    const nodeR = new Float32Array(total);
    let at = 0;
    for (let i = 0; i < blocksL.length; i++) {
      nodeL.set(blocksL[i], at);
      nodeR.set(blocksR[i], at);
      at += blocksL[i].length;
    }
    assert.ok(Buffer.from(nodeL.buffer).equals(Buffer.from(browserDec.mixL.buffer)));
    assert.ok(Buffer.from(nodeR.buffer).equals(Buffer.from(browserDec.mixR.buffer)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("one channel keeps its loudness whatever file it comes in", async (t) => {
  if (!await execFileAsync("ffmpeg", ["-version"]).then(() => true, () => false)) return t.skip("needs ffmpeg");
  const dir = await mkdtemp(join(tmpdir(), "tooldrawer-loudness-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const make = async (name, layout, codec) => {
    const path = join(dir, name);
    await execFileAsync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.5", "-af", `pan=${layout}`, "-c:a", codec, path]);
    return path;
  };
  const loudness = async (path) => {
    const stream = await openStereo44kStream(path, null);
    const sum = [0, 0];
    let count = 0;
    for await (const { left, right } of stream.blocks) {
      count += left.length;
      for (let i = 0; i < left.length; i++) { sum[0] += left[i] ** 2; sum[1] += right[i] ** 2; }
    }
    return sum.map((energy) => 10 * Math.log10(energy / count));
  };
  const near = (got, want, label) => got.forEach((db, side) => assert.ok(Math.abs(db - want[side]) < 0.2, `${label}: ${got} against ${want}`));

  const wav = await loudness(await make("one.wav", "mono|c0=c0", "pcm_s16le"));
  near(await loudness(await make("one.m4a", "mono|c0=c0", "aac")), wav, "one-channel M4A");
  near(await loudness(await make("one.flac", "mono|c0=c0", "flac")), wav, "one-channel FLAC");
  near(await loudness(await make("two.flac", "stereo|c0=c0|c1=0.5*c0", "flac")), [wav[0], wav[1] - 6.02], "two channels stay as they are");
  // ffmpeg's own mix for surround sound: front plus 0.707 of the center and the back.
  const six = await loudness(await make("six.flac", "5.1|FL=0.1*c0|FR=0.1*c0|FC=0.1*c0|LFE=0*c0|BL=0*c0|BR=0*c0", "flac"));
  assert.ok(Math.abs(six[0] - six[1]) < 0.01 && six[0] > wav[0] - 20 && six[0] < wav[0] - 14, `surround is mixed, not copied: ${six}`);
});

test("both audio outputs preserve leading spaces and reject ambiguous filenames", () => {
  const options = { absInput: resolve("Café 🎙️.wav"), stem: "both", outputPath: " voice.wav", musicOutputPath: " music.wav" };
  const { primaryTarget, musicTarget } = planOutputPaths(options);
  assert.equal(primaryTarget, resolve(options.outputPath));
  assert.equal(musicTarget, resolve(options.musicOutputPath));
  for (const key of ["outputPath", "musicOutputPath"]) {
    assert.throws(() => planOutputPaths({ ...options, [key]: "track.wav " }), { code: "invalid_input" });
  }
});

test("a late conflict on the second WAV removes the new first WAV and preserves the competing file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-stems-conflict-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const voice = join(dir, "voice 🎙️ " + "a".repeat(220) + ".wav");
  const music = join(dir, "music.wav");
  const first = await createStreamingWavWriter(voice);
  const second = await createStreamingWavWriter(music);
  try {
    await assert.rejects(withOutputGroup({}, async stage => {
      await first.finalize(stage);
      assert.deepEqual((await readdir(dir)).filter(name => name.endsWith(".wav")), []);
      await second.finalize(stage);
      await writeFile(music, "another writer");
    }), /already exists/);
  } finally {
    await first.abort();
    await second.abort();
  }
  assert.deepEqual(await readdir(dir), ["music.wav"]);
  assert.equal(await readFile(music, "utf8"), "another writer");
});

test("removeMusic validates stem, input path, keepVideo, and overwrite safety", async () => {
  const dir = await mkdtemp(join(tmpdir(), "td-rm-validate-"));
  try {
    const wavPath = join(dir, "clip.wav");
    await copyFile(recording, wavPath);

    await assert.rejects(
      removeMusic({ inputPath: wavPath, stem: "drums" }),
      /Invalid stem/,
    );
    await assert.rejects(
      removeMusic({ inputPath: join(dir, "missing.wav") }),
      /File not found/,
    );
    await assert.rejects(
      removeMusic({ inputPath: wavPath, keepVideo: true }),
      /keepVideo requires a video input/,
    );
    await assert.rejects(
      removeMusic({ inputPath: wavPath, outputPath: wavPath, overwrite: true }),
      /output path is the input file/i,
    );
    const existingOut = join(dir, "existing.wav");
    await writeFile(existingOut, "taken");
    await assert.rejects(
      removeMusic({ inputPath: wavPath, outputPath: existingOut, overwrite: false }),
      /already exists/i,
    );
    await assert.rejects(
      removeMusic({ inputPath: wavPath, musicOutputPath: join(dir, "bad.mp3") }),
      /musicOutputPath must be a \.wav file/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("music separation uses as many threads as the website's worker on the same computer", async () => {
  const { threadsFor } = await import("../../../src/tools/remove-music/worker.js");
  for (const cores of [1, 2, 3, 4, 10, 64]) {
    assert.equal(musicThreads(cores), threadsFor(false, true, { hardwareConcurrency: cores }));
  }
});

test("music separation uses one thread when worker threads cannot start", async () => {
  assert.equal(await startableThreads(1), 1);
  assert.equal(await startableThreads(3), 3);
  // Node's permission model throws from the constructor. A process limit reports an error event.
  class Denied { constructor() { throw new Error("ERR_ACCESS_DENIED"); } }
  class Failing extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit("error", new Error("ERR_WORKER_INIT_FAILED"))); }
    async terminate() {}
  }
  assert.equal(await startableThreads(4, Denied), 1);
  assert.equal(await startableThreads(4, Failing), 1);
});

test("streamed SCNet stems match browser WASM samples across chunk boundaries", async (t) => {
  const [model] = await removeMusicModels();
  const cached = join(getCacheDir(), "remove-music", model.sha256 + ".bin");
  if (!(await fileExists(cached))) return t.skip("needs cached SCNet weights; run npm run models -- --cache first");

  const dir = await mkdtemp(join(tmpdir(), "td-scnet-parity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await readFile(recording);
  const { mixL, mixR } = decodePcmWavToStereo44k(input, parsePcmWavBuffer(input));
  // In a clip this short, the last bit of some samples depends on the thread count (3 or more),
  // so this also fails if the command quietly drops to one thread.
  const short = join(dir, "short.wav");
  const end = Math.round(0.9 * SCNET_SAMPLE_RATE);
  await writeFile(short, Buffer.from(encodeStereoWav(mixL.slice(0, end), mixR.slice(0, end))));

  // Run the browser's in-memory path here on the website's thread count, independently of the
  // streaming package. The tests after this one share this threaded runtime.
  const ort = await import("../src/video-runtime/ort.wasm.min.mjs");
  Object.assign(ort.env.wasm, {
    numThreads: musicThreads(),
    wasmPaths: "./",
    wasmBinary: await readFile(new URL("../src/video-runtime/ort-wasm-simd-threaded.wasm", import.meta.url)),
  });
  const session = await ort.InferenceSession.create(await readFile(cached), { executionProviders: ["wasm"] });
  t.after(() => session.release());

  const cli = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
  for (const [name, path] of [["full", recording], ["short", short]]) {
    // The command runs in its own process and an empty folder: the threaded runtime must not
    // look for its files there.
    const { stdout } = await execFileAsync(process.execPath, [
      cli, "remove-music", path, "--stem", "both", "-o", join(dir, name + "-voice.wav"),
      "--music-output", join(dir, name + "-music.wav"), "--offline", "--json", "--full",
    ], { cwd: dir });
    const result = JSON.parse(stdout);
    const wav = await readFile(path);
    const mix = decodePcmWavToStereo44k(wav, parsePcmWavBuffer(wav));
    const stems = await separateTracks(mix.mixL, mix.mixR, async (data, dims) => {
      const { y } = await session.run({ spec: new ort.Tensor("float32", data, dims) });
      return y.data;
    });
    for (const [stem, output] of [["voice", result.path], ["music", result.musicPath]]) {
      const expected = encodeStereoWav(stems[stem + "L"], stems[stem + "R"]);
      assert.ok((await readFile(output)).equals(Buffer.from(expected)), `${name} ${stem} WAV differs from browser`);
    }
  }
});

test("removeMusic separates WAV stems and remuxes video losslessly with cached SCNet", async (t) => {
  const [model] = await removeMusicModels();
  const cached = join(getCacheDir(), "remove-music", `${model.sha256}.bin`);
  const modelPath = await fileExists(cached) ? cached : join(bench, "models", model.file);
  const hasModel = await fileExists(modelPath);
  if (!hasModel) {
    t.skip("needs cached SCNet weights at " + modelPath + "; run npm run models -- --cache first");
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), "td-rm-int-"));
  const cacheDir = join(workDir, "cache");
  const prevCacheDir = process.env.TOOLDRAWER_CACHE_DIR;

  try {
    await import("node:fs/promises").then(({ mkdir }) => mkdir(join(cacheDir, "remove-music"), { recursive: true }));
    await copyFile(modelPath, join(cacheDir, "remove-music", `${model.sha256}.bin`), constants.COPYFILE_FICLONE);
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;

    const status = await removeMusicCacheStatus();
    assert.equal(status.ready, true);
    assert.equal(status.missingBytes, 0);

    // 1. WAV stem="both" separation (multi-chunk streaming pass producing both voice & music WAVs).
    const testWav = join(workDir, "clip4s.wav");
    const mix = join(bench, "audio", "mix_0db_44100.wav");
    const { samples } = await decodeAudioToMono(recording, SCNET_SAMPLE_RATE);
    const frames = 4 * SCNET_SAMPLE_RATE;
    if (await fileExists(mix)) {
      const raw = await readFile(mix);
      const slice = raw.subarray(0, 44 + frames * 4);
      slice.writeUInt32LE(slice.length - 8, 4);
      slice.writeUInt32LE(slice.length - 44, 40);
      await writeFile(testWav, slice);
    } else {
      const speech = samples.subarray(0, frames);
      await writeFile(testWav, encodeStereoWav(speech, speech, SCNET_SAMPLE_RATE));
    }

    const voiceOut = join(workDir, "clip4s-voice.wav");
    const musicOut = join(workDir, "clip4s-music.wav");
    const wavResult = await removeMusic({
      inputPath: testWav,
      outputPath: voiceOut,
      musicOutputPath: musicOut,
      stem: "both",
      chunkSec: 2,
      offline: true,
    });

    assert.equal(wavResult.tool, "remove-music");
    assert.equal(wavResult.path, voiceOut);
    assert.equal(wavResult.outputPath, voiceOut);
    assert.equal(wavResult.musicPath, musicOut);
    assert.equal(wavResult.stem, "both");
    assert.equal(wavResult.videoCopied, false);
    assert.equal(wavResult.sampleRate, 44100);
    assert.equal(wavResult.channels, 2);
    assert.ok(wavResult.durationSec >= 3.9 && wavResult.durationSec <= 4.1);
    assert.ok(wavResult.musicRemovedDb > 0, `expected musicRemovedDb > 0, got ${wavResult.musicRemovedDb}`);
    assert.equal(wavResult.lowVoiceWarning, false);
    assert.match(wavResult.sha256, /^[0-9a-f]{64}$/);

    // Verify standalone WAV files are written with mode 0644 (not 0600).
    const [voiceStat, musicStat] = await Promise.all([stat(voiceOut), stat(musicOut)]);
    assert.equal(voiceStat.mode & 0o777, 0o644, "standalone voice WAV should be mode 0644");
    assert.equal(musicStat.mode & 0o777, 0o644, "standalone music WAV should be mode 0644");

    const [origBuf, voiceBuf, musicBuf] = await Promise.all([
      readFile(testWav),
      readFile(voiceOut),
      readFile(musicOut),
    ]);
    assert.equal(wavResult.sha256, sha256(voiceBuf));
    assert.equal(wavResult.musicSha256, sha256(musicBuf));
    assert.equal(wavResult.bytes, voiceBuf.length);
    assert.equal(wavResult.musicBytes, musicBuf.length);
    assert.equal(voiceBuf.length, origBuf.length);
    assert.equal(musicBuf.length, origBuf.length);
    // Verify voice + music reconstructs mix within 2 LSB of 16-bit quantization across chunk seams!
    for (let i = 44; i < voiceBuf.length; i += 200) {
      const sum = voiceBuf.readInt16LE(i) + musicBuf.readInt16LE(i);
      const mix = origBuf.readInt16LE(i);
      assert.ok(Math.abs(sum - mix) <= 2, `sample at ${i}: voice+music=${sum} vs mix=${mix}`);
    }

    // 2. Hot 0 dBFS WAV test: verify soft peak limiting prevents flat-clipping at 32767.
    const hotWavPath = join(workDir, "hot-0dbfs.wav");
    const hot = samples.slice(0.25 * SCNET_SAMPLE_RATE, 1.25 * SCNET_SAMPLE_RATE);
    const peak = hot.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    assert.ok(peak > 0);
    for (let i = 0; i < hot.length; i++) hot[i] /= peak;
    const hotBuf = Buffer.from(encodeStereoWav(hot, hot, SCNET_SAMPLE_RATE, { softLimit: false }));
    const peakIndex = hot.findIndex(sample => Math.abs(sample) === 1);
    assert.ok(peakIndex >= 0);
    assert.equal(Math.abs(hotBuf.readInt16LE(44 + peakIndex * 4)), 32767);
    await writeFile(hotWavPath, hotBuf);
    const hotRes = await removeMusic({ inputPath: hotWavPath, stem: "both", offline: true });
    const hotVoice = await readFile(hotRes.path);
    const hotMusic = await readFile(hotRes.musicPath);
    const maxAllowed = Math.round(SOFT_LIMIT_CEILING * 32767) + 1;
    let maxPeak = 0;
    for (let i = 44; i + 1 < hotVoice.length; i += 2) {
      const av = Math.abs(hotVoice.readInt16LE(i));
      const am = Math.abs(hotMusic.readInt16LE(i));
      if (av > maxPeak) maxPeak = av;
      if (am > maxPeak) maxPeak = am;
    }
    assert.ok(maxPeak <= maxAllowed && maxPeak < 32767, `expected soft-limited peak <= ${maxAllowed}, got ${maxPeak}`);

    if (await hasFfmpeg()) {
      // 3. 6-ch 5.1 WAV with Center-channel-only signal must NOT drop channel 2!
      const wav51Path = join(workDir, "surround51.wav");
      // Allow for the center channel attenuation in FFmpeg's stereo downmix.
      const center = samples.subarray(0, 1.5 * SCNET_SAMPLE_RATE).map(s => s * 3);
      await writeFile(wav51Path, make51CenterOnlyWav(center));
      const res51 = await removeMusic({ inputPath: wav51Path, stem: "both", offline: true });
      const [v51, m51] = await Promise.all([readFile(res51.path), readFile(res51.musicPath)]);
      let energy51 = 0;
      for (let i = 44; i + 1 < v51.length; i += 2) {
        const s = (v51.readInt16LE(i) + m51.readInt16LE(i)) / 32768;
        energy51 += s * s;
      }
      const rms51 = Math.sqrt(energy51 / ((v51.length - 44) / 2));
      assert.ok(rms51 > 0.1, `5.1 Center channel signal was dropped! rms=${rms51.toFixed(5)}`);

      // 4. Lossless video stream-copy remux test (.mp4 48 kHz -> preserves 0 frame loss & 48 kHz!).
      const testVideo = join(workDir, "demo.mp4");
      await execFileAsync("ffmpeg", [
        "-nostdin", "-y",
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2",
        "-i", testWav,
        "-t", "2",
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        "-c:a", "aac", "-ar", "48000", "-b:a", "128k",
        testVideo,
      ]);

      const vidResult = await removeMusic({
        inputPath: testVideo,
        stem: "both",
        offline: true,
      });

      assert.equal(vidResult.videoCopied, true);
      assert.equal(vidResult.path, join(workDir, "demo-no-music.mp4"));
      assert.equal(vidResult.musicPath, join(workDir, "demo-music.wav"));
      assert.equal(vidResult.sampleRate, 48000);
      assert.ok(vidResult.bytes > 1000);
      assert.equal(vidResult.sha256, sha256(await readFile(vidResult.path)));
      assert.equal(vidResult.musicSha256, sha256(await readFile(vidResult.musicPath)));

      const [{ stdout: inProbeJson }, { stdout: outProbeJson }] = await Promise.all([
        execFileAsync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", testVideo]),
        execFileAsync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", vidResult.path]),
      ]);
      const inStreams = JSON.parse(inProbeJson).streams;
      const outStreams = JSON.parse(outProbeJson).streams;
      const inV = inStreams.find((s) => s.codec_type === "video");
      const outV = outStreams.find((s) => s.codec_type === "video");
      const outA = outStreams.find((s) => s.codec_type === "audio");

      assert.ok(outV, "output MP4 must have video stream");
      assert.ok(outA, "output MP4 must have audio stream");
      assert.equal(outV.codec_name, inV.codec_name);
      assert.equal(outV.width, inV.width);
      assert.equal(outV.height, inV.height);
      assert.equal(outV.nb_frames, inV.nb_frames, "lossless video copy must preserve exact frame count (no -shortest)");
      assert.equal(outA.codec_name, "aac");
      assert.equal(outA.channels, 2);
      assert.equal(Number(outA.sample_rate), 48000, "must preserve source 48 kHz audio sample rate");

      // 5. Audio-only .mp4 must disable copyVideo and output WAV cleanly instead of crashing on -map 0:v:0!
      const audioOnlyMp4 = join(workDir, "podcast.mp4");
      await execFileAsync("ffmpeg", [
        "-nostdin", "-y",
        "-i", testWav,
        "-t", "1",
        "-vn",
        "-c:a", "aac", "-b:a", "128k",
        audioOnlyMp4,
      ]);
      const audioOnlyRes = await removeMusic({ inputPath: audioOnlyMp4, offline: true });
      assert.equal(audioOnlyRes.videoCopied, false);
      assert.equal(audioOnlyRes.path, join(workDir, "podcast-voice.wav"));
      assert.ok(audioOnlyRes.bytes > 44);

      // 6. .mkv and .webm preserve their container extensions on omitted outputPath.
      const testMkv = join(workDir, "clip.mkv");
      await execFileAsync("ffmpeg", [
        "-nostdin", "-y",
        "-i", testVideo,
        "-c", "copy",
        testMkv,
      ]);
      const mkvRes = await removeMusic({ inputPath: testMkv, offline: true });
      assert.equal(mkvRes.videoCopied, true);
      assert.equal(mkvRes.path, join(workDir, "clip-no-music.mkv"));
      assert.ok(mkvRes.bytes > 1000);

      const testWebm = join(workDir, "clip.webm");
      await execFileAsync("ffmpeg", [
        "-nostdin", "-y",
        "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=15:duration=1",
        "-i", testWav,
        "-t", "1",
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "libvpx", "-b:v", "200k",
        "-c:a", "libopus", "-ar", "48000", "-b:a", "96k",
        testWebm,
      ]);
      const webmRes = await removeMusic({ inputPath: testWebm, offline: true });
      assert.equal(webmRes.videoCopied, true);
      assert.equal(webmRes.path, join(workDir, "clip-no-music.webm"));
      assert.equal(webmRes.sampleRate, 48000);
      assert.ok(webmRes.bytes > 1000);
      const { stdout: webmProbeJson } = await execFileAsync("ffprobe", [
        "-v", "error", "-show_streams", "-of", "json", webmRes.path,
      ]);
      const webmA = JSON.parse(webmProbeJson).streams.find((s) => s.codec_type === "audio");
      assert.equal(webmA.codec_name, "opus");
      assert.equal(Number(webmA.sample_rate), 48000);
    }
  } finally {
    if (prevCacheDir === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = prevCacheDir;
    await rm(workDir, { recursive: true, force: true });
  }
});

test("removeMusic rolls back both stems on cancellation or full disk and reports a retained backup", async t => {
  if (!(await removeMusicCacheStatus()).ready) return t.skip("needs cached SCNet weights; run npm run models -- --cache first");
  const dir = await mkdtemp(join(tmpdir(), "td-stems-save-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "clip.wav");
  const outputPath = join(dir, "voice.wav");
  const musicOutputPath = join(dir, "background.wav");
  const { samples } = await decodeAudioToMono(recording, SCNET_SAMPLE_RATE);
  const speech = samples.subarray(22050, 44100);
  await writeFile(inputPath, encodeStereoWav(speech, speech));
  await writeFile(outputPath, "previous voice");
  await writeFile(musicOutputPath, "previous background");

  for (const fault of ["cancel", "full", "recovery"]) {
    const stop = new AbortController();
    const { rename } = fs;
    let replaced = false;
    fs.rename = async (from, to) => {
      if (to === musicOutputPath) throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
      if (to === outputPath && fault === "recovery" && replaced) throw new Error("Restore blocked");
      await rename(from, to);
      if (to === outputPath) {
        replaced = true;
        if (fault === "cancel") stop.abort();
      }
    };
    syncBuiltinESMExports();
    let done = false, recoveryHint;
    try {
      await assert.rejects(removeMusic({
        inputPath, outputPath, musicOutputPath, stem: "both", offline: true, overwrite: true,
        signal: stop.signal,
        onProgress: event => { if (event.stage === "done") done = true; },
      }), err => {
        if (fault === "cancel") assert.equal(err.name, "AbortError");
        if (fault === "full") {
          assert.equal(err.code, "ENOSPC");
          assert.match(serializeError(err).error.hint, /^Free up space/);
        }
        if (fault === "recovery") {
          assert.ok(err instanceof OutputRecoveryError);
          assert.ok(err.hint.includes(outputPath));
          recoveryHint = err.hint;
        }
        return true;
      });
    } finally {
      fs.rename = rename;
      syncBuiltinESMExports();
    }
    assert.equal(replaced, true);
    assert.equal(done, false);
    assert.equal(await readFile(musicOutputPath, "utf8"), "previous background");
    const files = await readdir(dir);
    const backup = files.find(name => name.endsWith(".bak"));
    assert.equal(files.length, fault === "recovery" ? 4 : 3);
    if (fault === "recovery") assert.ok(backup && recoveryHint.includes(join(dir, backup)));
    assert.equal(await readFile(backup ? join(dir, backup) : outputPath, "utf8"), "previous voice");
  }
});

test("removeMusic closes the WAV input even when setup stops before the first sample", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-stems-setup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "source.wav");
  const samples = new Float32Array(1024).fill(0.25);
  const original = encodeStereoWav(samples, samples);
  await writeFile(inputPath, original);
  const { open } = fs;
  const inputs = [], outputs = [];
  fs.open = async (path, ...args) => {
    const file = await open(path, ...args);
    if (path === inputPath) inputs.push(file);
    // Fail the second writer after the first has opened, regardless of the temporary names.
    if (args[0] === "wx" && dirname(path) === dir) {
      outputs.push(file);
      if (outputs.length === 2) {
        file.write = async () => { throw Object.assign(new Error("Disk full"), { code: "ENOSPC" }); };
      }
    }
    return file;
  };
  syncBuiltinESMExports();
  try {
    const options = {
      inputPath, outputPath: join(dir, "voice.wav"), musicOutputPath: join(dir, "side.wav"),
      stem: "both", offline: true,
    };
    const stop = new AbortController();
    await assert.rejects(removeMusic({
      ...options, signal: stop.signal,
      onProgress: event => { if (event.stage === "model") stop.abort(); },
    }), { name: "AbortError" });
    assert.deepEqual(inputs.map(file => file.fd), [-1]);
    if ((await removeMusicCacheStatus()).ready) {
      await assert.rejects(removeMusic(options), { code: "ENOSPC" });
      assert.deepEqual(inputs.map(file => file.fd), [-1, -1]);
      assert.deepEqual(outputs.map(file => file.fd), [-1, -1]);
    }
    assert.deepEqual(await readdir(dir), ["source.wav"]);
    assert.deepEqual(await readFile(inputPath), Buffer.from(original));
  } finally {
    fs.open = open;
    syncBuiltinESMExports();
    for (const file of [...inputs, ...outputs]) await file.close();
  }
});
