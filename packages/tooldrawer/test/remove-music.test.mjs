import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  removeMusic,
  removeMusicCacheStatus,
  removeMusicModels,
} from "../src/tools/remove-music.mjs";
import {
  createStreamingWavWriter,
  openStereo44kStream,
} from "../src/tools/remove-music-io.mjs";
import {
  decodePcmWavToStereo44k,
  encodeStereoWav,
  parsePcmWavBuffer,
  resampledLength,
  SCNET_DEFAULT_CHUNK_SEC,
  SCNET_SAMPLE_RATE,
  SOFT_LIMIT_CEILING,
} from "../src/shared/remove-music/core.js";

const execFileAsync = promisify(execFile);

const BENCH_SCNET = "/private/tmp/td-bench-music/models/scnet.onnx";
const BENCH_MIX = "/private/tmp/td-bench-music/audio/mix_0db_44100.wav";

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

function makeSyntheticStereoWav(durationSec = 3) {
  const sr = SCNET_SAMPLE_RATE;
  const n = Math.round(sr * durationSec);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const music = 0.2 * Math.sin(2 * Math.PI * 261.63 * t) + 0.15 * Math.sin(2 * Math.PI * 329.63 * t);
    const voice = t > 0.5 && t < 2.2
      ? 0.35 * Math.sin(2 * Math.PI * 180 * t) * (1 + 0.4 * Math.sin(2 * Math.PI * 520 * t))
      : 0;
    L[i] = Math.max(-1, Math.min(1, voice + music * 0.9));
    R[i] = Math.max(-1, Math.min(1, voice + music * 1.1));
  }
  return encodeStereoWav(L, R, sr);
}

function make51CenterOnlyWav(durationSec = 1.5, sampleRate = SCNET_SAMPLE_RATE) {
  const channels = 6; // ITU-R 5.1: L, R, C, LFE, Ls, Rs
  const frames = Math.round(sampleRate * durationSec);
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

  let off = 44;
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    // Put a clear voice-like signal ONLY in channel 2 (Center); L/R/LFE/Ls/Rs are 0!
    const cSample = Math.round(
      (0.55 * Math.sin(2 * Math.PI * 210 * t) * (1 + 0.35 * Math.sin(2 * Math.PI * 520 * t))) * 32767,
    );
    buf.writeInt16LE(0, off);          // ch0: L
    buf.writeInt16LE(0, off + 2);      // ch1: R
    buf.writeInt16LE(cSample, off + 4); // ch2: Center
    buf.writeInt16LE(0, off + 6);      // ch3: LFE
    buf.writeInt16LE(0, off + 8);      // ch4: Ls
    buf.writeInt16LE(0, off + 10);     // ch5: Rs
    off += 12;
  }
  return buf;
}

test("removeMusicModels lists pinned scnet.onnx metadata", async () => {
  const models = await removeMusicModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].key, "scnet");
  assert.equal(models[0].file, "scnet.onnx");
  assert.equal(models[0].bytes, 42769577);
  assert.equal(models[0].sha256, "926c27fe5cf1b16913e1232ca00c94a7c318ef70dad815d48a164e0f86c8957b");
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
    for (let i = 0; i < srcFrames; i++) {
      wavBuf.writeInt16LE(((i * 73) % 16001) - 8000, 44 + i * 2);
    }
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

test("removeMusic validates stem, input path, keepVideo, and overwrite safety", async () => {
  const dir = await mkdtemp(join(tmpdir(), "td-rm-validate-"));
  try {
    const wavPath = join(dir, "clip.wav");
    await writeFile(wavPath, makeSyntheticStereoWav(0.5));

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

test("removeMusic separates WAV stems and remuxes video losslessly with cached SCNet", async (t) => {
  const hasModel = await fileExists(BENCH_SCNET);
  if (!hasModel) {
    t.skip("Local SCNet benchmark model not found at " + BENCH_SCNET);
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), "td-rm-int-"));
  const cacheDir = join(workDir, "cache");
  const prevCacheDir = process.env.TOOLDRAWER_CACHE_DIR;

  try {
    const [model] = await removeMusicModels();
    await import("node:fs/promises").then(({ mkdir }) => mkdir(join(cacheDir, "remove-music"), { recursive: true }));
    await copyFile(BENCH_SCNET, join(cacheDir, "remove-music", `${model.sha256}.bin`));
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;

    const status = await removeMusicCacheStatus();
    assert.equal(status.ready, true);
    assert.equal(status.missingBytes, 0);

    // 1. WAV stem="both" separation (multi-chunk streaming pass producing both voice & music WAVs).
    const inputWav = (await fileExists(BENCH_MIX)) ? BENCH_MIX : join(workDir, "synth.wav");
    if (inputWav.startsWith(workDir)) {
      await writeFile(inputWav, makeSyntheticStereoWav(4));
    } else {
      // Slice first 4s of real benchmark mix to keep integration test fast (~0.7s).
      const raw = await readFile(BENCH_MIX);
      const frames = 4 * 44100;
      const slice = Buffer.alloc(44 + frames * 4);
      raw.copy(slice, 0, 0, 44);
      slice.writeUInt32LE(36 + frames * 4, 4);
      slice.writeUInt32LE(frames * 4, 40);
      raw.copy(slice, 44, 44, 44 + frames * 4);
      await writeFile(join(workDir, "clip4s.wav"), slice);
    }
    const testWav = (await fileExists(join(workDir, "clip4s.wav"))) ? join(workDir, "clip4s.wav") : inputWav;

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
    const hotFrames = Math.round(44100 * 1.0);
    const hotBuf = Buffer.alloc(44 + hotFrames * 4);
    hotBuf.write("RIFF", 0, "ascii");
    hotBuf.writeUInt32LE(36 + hotFrames * 4, 4);
    hotBuf.write("WAVE", 8, "ascii");
    hotBuf.write("fmt ", 12, "ascii");
    hotBuf.writeUInt32LE(16, 16);
    hotBuf.writeUInt16LE(1, 20);
    hotBuf.writeUInt16LE(2, 22);
    hotBuf.writeUInt32LE(44100, 24);
    hotBuf.writeUInt32LE(44100 * 4, 28);
    hotBuf.writeUInt16LE(4, 32);
    hotBuf.writeUInt16LE(16, 34);
    hotBuf.write("data", 36, "ascii");
    hotBuf.writeUInt32LE(hotFrames * 4, 40);
    for (let i = 0; i < hotFrames; i++) {
      const s = Math.round(Math.sin((2 * Math.PI * 240 * i) / 44100) * 32767);
      hotBuf.writeInt16LE(s, 44 + i * 4);
      hotBuf.writeInt16LE(s, 44 + i * 4 + 2);
    }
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
      await writeFile(wav51Path, make51CenterOnlyWav(1.5));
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
      assert.match(vidResult.sha256, /^[0-9a-f]{64}$/);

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
