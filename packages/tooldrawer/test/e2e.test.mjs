import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { decodeAudioToMono, writeMonoWav } from "../src/core/audio.mjs";
import { enlargeBase, upscale } from "../src/tools/upscale.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function runCliJson(args, { timeoutMs = 180_000, env, cwd = REPO_ROOT } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [BIN_PATH, ...args],
      {
        cwd,
        env: { ...process.env, ...env, TOOLDRAWER_DIAGNOSTICS: "0" },
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(
              `CLI failed (code=${error.code ?? "killed"}) for ${JSON.stringify(args)}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
            ),
          );
          return;
        }
        const out = String(stdout ?? "");
        const trimmed = out.trim();
        assert.ok(trimmed.startsWith("{") && trimmed.endsWith("}"), `Non-JSON stdout:\n${out}`);
        resolve(JSON.parse(out));
      },
    );
    if (child.stdin) {
      child.stdin.end();
    }
  });
}

function parseWavIndependent(buffer) {
  assert.ok(buffer.length >= 44, `WAV too short: ${buffer.length} bytes`);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF", "Missing RIFF header");
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE", "Missing WAVE header");

  let fmt = null;
  let dataSlice = null;
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = Math.min(start + size, buffer.length);

    if (id === "fmt ") {
      assert.ok(end - start >= 16, "Truncated fmt chunk");
      fmt = {
        audioFormat: buffer.readUInt16LE(start),
        channels: buffer.readUInt16LE(start + 2),
        sampleRate: buffer.readUInt32LE(start + 4),
        byteRate: buffer.readUInt32LE(start + 8),
        blockAlign: buffer.readUInt16LE(start + 12),
        bitsPerSample: buffer.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      dataSlice = buffer.subarray(start, end);
    }

    offset = start + size + (size & 1);
  }

  assert.ok(fmt, "WAV missing fmt chunk");
  assert.ok(dataSlice, "WAV missing data chunk");
  assert.equal(fmt.audioFormat, 1, `Expected PCM format (1), got ${fmt.audioFormat}`);
  assert.equal(fmt.bitsPerSample, 16, `Expected 16-bit PCM, got ${fmt.bitsPerSample}`);

  const totalSamples = Math.floor(dataSlice.length / 2);
  const sampleCount = Math.floor(totalSamples / fmt.channels);
  const samples = new Float32Array(sampleCount);
  let sumSq = 0;
  let peak = 0;

  for (let i = 0; i < sampleCount; i++) {
    let mono = 0;
    for (let c = 0; c < fmt.channels; c++) {
      mono += dataSlice.readInt16LE((i * fmt.channels + c) * 2) / 32768;
    }
    mono /= fmt.channels;
    samples[i] = mono;
    sumSq += mono * mono;
    const abs = Math.abs(mono);
    if (abs > peak) peak = abs;
  }

  return {
    ...fmt,
    sampleCount,
    samples,
    durationSec: sampleCount / fmt.sampleRate,
    rms: sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0,
    peak,
  };
}

function sliceRms(samples, startIndex, endIndex) {
  const start = Math.max(0, Math.floor(startIndex));
  const end = Math.min(samples.length, Math.floor(endIndex));
  assert.ok(end > start, `Invalid RMS window [${start}, ${end})`);
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / (end - start));
}

function writeMonoWav16(samples, sampleRate) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    buf.writeInt16LE(int16, 44 + i * 2);
  }
  return buf;
}

function upsample2x(samples24k) {
  const out = new Float32Array(samples24k.length * 2);
  for (let i = 0; i < samples24k.length; i++) {
    const cur = samples24k[i];
    const next = i + 1 < samples24k.length ? samples24k[i + 1] : cur;
    out[i * 2] = cur;
    out[i * 2 + 1] = 0.5 * (cur + next);
  }
  return out;
}

function trimActiveSpeech(samples, sampleRate, maxSeconds = 1.6) {
  const threshold = 0.015;
  let start = 0;
  while (start < samples.length && Math.abs(samples[start]) < threshold) start++;
  let end = samples.length - 1;
  while (end > start && Math.abs(samples[end]) < threshold) end--;
  const pad = Math.round(sampleRate * 0.03);
  start = Math.max(0, start - pad);
  end = Math.min(samples.length, end + pad);
  const maxLen = Math.round(sampleRate * maxSeconds);
  if (end - start > maxLen) end = start + maxLen;
  return samples.subarray(start, end);
}

async function createMugPhotoPng(filePath) {
  // High-contrast dark ceramic mug centered on a bright studio backdrop.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="mugBody" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#111827"/>
        <stop offset="28%" stop-color="#374151"/>
        <stop offset="65%" stop-color="#1f2937"/>
        <stop offset="100%" stop-color="#0b1120"/>
      </linearGradient>
      <linearGradient id="handleGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#374151"/>
        <stop offset="100%" stop-color="#111827"/>
      </linearGradient>
    </defs>
    <rect width="512" height="512" fill="#f4f5f7"/>
    <path d="M 342 186 C 414 186, 414 328, 342 328" fill="none" stroke="url(#handleGrad)" stroke-width="28" stroke-linecap="round"/>
    <rect x="148" y="138" width="206" height="238" rx="28" ry="28" fill="url(#mugBody)"/>
    <ellipse cx="251" cy="144" rx="103" ry="22" fill="#4b5563"/>
    <ellipse cx="251" cy="146" rx="91" ry="15" fill="#1c1917"/>
    <rect x="180" y="176" width="20" height="172" rx="10" fill="#9ca3af" opacity="0.28"/>
    <ellipse cx="251" cy="368" rx="94" ry="12" fill="#090d16"/>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(filePath);
}

describe("tooldrawer end-to-end verification", () => {
  let tmpDir;
  let kiteWavPath;
  let kiteWavParsed;

  before(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-e2e-"));
    kiteWavPath = path.join(tmpDir, "kite.wav");
  });

  after(async () => {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("1. speak (Kokoro 82M): generates a valid 24 kHz mono WAV with audible speech", async () => {
    const res = await runCliJson([
      "speak",
      "The red kite sailed over the dunes.",
      "--voice",
      "af_heart",
      "-o",
      kiteWavPath,
      "--json",
    ]);

    assert.equal(res.ok, true);
    assert.equal(res.tool, "speak");
    assert.equal(res.voice, "af_heart");
    assert.equal(res.sampleRate, 24000);
    assert.equal(path.resolve(res.path), path.resolve(kiteWavPath));

    const wavBytes = await readFile(kiteWavPath);
    assert.equal(res.bytes, wavBytes.length);
    assert.equal(res.sha256, sha256Hex(wavBytes));

    kiteWavParsed = parseWavIndependent(wavBytes);
    assert.equal(kiteWavParsed.channels, 1);
    assert.equal(kiteWavParsed.sampleRate, 24000);
    assert.equal(kiteWavParsed.bitsPerSample, 16);
    assert.ok(
      kiteWavParsed.rms > 0.01,
      `Expected non-silent speech RMS > 0.01, got ${kiteWavParsed.rms.toFixed(5)}`,
    );
    assert.ok(
      kiteWavParsed.durationSec >= 1.0 && kiteWavParsed.durationSec <= 8.0,
      `Expected duration in [1.0, 8.0]s, got ${kiteWavParsed.durationSec.toFixed(3)}s`,
    );
    assert.ok(
      Math.abs(res.durationSec - kiteWavParsed.durationSec) < 0.05,
      `Reported duration ${res.durationSec}s diverged from WAV ${kiteWavParsed.durationSec}s`,
    );
  });

  it("1b. speak twice without a path keeps the one file", async () => {
    const first = await runCliJson(["speak", "Same words.", "--json"], { cwd: tmpDir });
    const again = await runCliJson(["--json", "speak", "Same words."], { cwd: tmpDir });
    assert.equal(again.path, first.path);
    assert.equal(sha256Hex(await readFile(first.path)), again.sha256);
  });

  it("2. transcribe (Moonshine Tiny): round-trips the Kokoro WAV to text, segments, SRT, and VTT", async () => {
    assert.ok(kiteWavParsed, "speak test must produce kite.wav first");
    const srtPath = path.join(tmpDir, "kite.srt");
    const args = ["transcribe", kiteWavPath, "--format", "srt", "-o", srtPath, "--json"];

    // Saved: a short receipt that says where the words are, not what they are.
    const receipt = await runCliJson(args);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.tool, "transcribe");
    assert.equal(receipt.path, srtPath);
    assert.ok(receipt.wordCount >= 5, `wordCount ${receipt.wordCount}`);
    assert.ok(receipt.segmentCount >= 1, `segmentCount ${receipt.segmentCount}`);
    for (const key of ["text", "segments", "srt", "vtt"]) assert.ok(!(key in receipt), `receipt holds ${key}`);
    const written = await readFile(srtPath);
    assert.equal(receipt.bytes, written.length);
    assert.equal(receipt.sha256, sha256Hex(written));

    // --full adds the transcript to the same reply.
    const res = await runCliJson([...args, "--overwrite", "--full"]);

    assert.equal(res.ok, true);
    assert.equal(res.tool, "transcribe");
    assert.equal(typeof res.text, "string");
    assert.match(res.text, /kite/i, `Transcript should contain "kite": ${res.text}`);
    assert.match(res.text, /dunes/i, `Transcript should contain "dunes": ${res.text}`);

    assert.ok(Array.isArray(res.segments) && res.segments.length >= 1, "segments must be non-empty");
    assert.equal(res.segments.length, receipt.segmentCount);
    for (const seg of res.segments) {
      assert.equal(typeof seg.start, "number");
      assert.equal(typeof seg.end, "number");
      assert.equal(typeof seg.text, "string");
      assert.ok(seg.text.trim().length > 0);
    }

    assert.equal(typeof res.srt, "string");
    assert.match(res.srt, /\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/);
    assert.match(res.srt, /kite/i);

    assert.equal(typeof res.vtt, "string");
    assert.match(res.vtt, /^WEBVTT/);
    assert.match(res.vtt, /\d{2}:\d{2}:\d{2}\.\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}\.\d{3}/);

    assert.equal(typeof res.durationSec, "number");
    assert.ok(res.durationSec >= 1.0 && res.durationSec <= 8.0);

    const savedSrt = await readFile(srtPath, "utf8");
    assert.match(savedSrt, /\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/);
    assert.match(savedSrt, /kite/i);
  });

  it("keeps the script spelling and pairs each subtitle with the chosen voice on resume", async () => {
    const script = path.join(tmpDir, "part 1.txt");
    const text = "The blue plane was ready for the trip.";
    await writeFile(script, text);
    const run = voice => runCliJson(["--json", "batch", script, "--steps", "speak,transcribe",
      "--voice", voice, "--format", "vtt", "-o", path.join(tmpDir, "narrated")]);
    const first = await run("Emma");
    assert.equal(first.succeeded, 1);
    assert.ok(!JSON.stringify(first).includes(text));
    const manifest = JSON.parse(await readFile(first.manifestPath, "utf8"));
    const [wav, cues] = manifest.items[0].outputs;
    assert.equal(wav.facts.voice, "bf_emma");
    assert.equal(cues.path, wav.path.replace(/\.wav$/, ".vtt"));
    const vtt = await readFile(cues.path, "utf8");
    assert.equal(sha256Hex(Buffer.from(vtt)), cues.sha256);
    assert.ok(vtt.startsWith("WEBVTT") && vtt.trim().endsWith(text));
    assert.equal((await run("bf_emma")).skipped, 1);
    assert.equal((await run("Heart")).skipped, 0);
    assert.equal(await readFile(cues.path, "utf8"), vtt);
  });

  it("2b. transcribe hears speech that starts after a few seconds of room noise", async () => {
    const { samples } = await decodeAudioToMono(path.join(REPO_ROOT, "public/examples/jfk.wav"));
    // The recognizer answers nothing to this whole clip.
    const lead = 3 * 16000, clip = new Float32Array(lead + samples.length);
    clip.set(samples, lead);
    let seed = 7;
    for (let i = 0; i < clip.length; i++) clip[i] += ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff - 1) * 0.02;
    const file = path.join(tmpDir, "after-noise.wav");
    await writeMonoWav(file, [clip], clip.length, 16000);
    assert.match((await runCliJson(["transcribe", file, "--json"])).text, /ask not what your country can do for you/i);
  });

  it("2c. transcribe hears speech behind the faint music a separation leaves, with a click at each edge", async () => {
    const { samples } = await decodeAudioToMono(path.join(REPO_ROOT, "public/examples/jfk.wav"));
    // The recognizer answers nothing to this whole clip, and the click hides where the voice starts.
    const lead = 3 * 16000, clip = new Float32Array(lead + samples.length);
    clip.set(samples, lead);
    for (let i = 0; i < clip.length; i++) {
      const w = 2 * Math.PI * i / 16000;
      clip[i] += 0.0002 * (0.6 + 0.4 * Math.sin(2 * w)) * (Math.sin(220 * w) + Math.sin(277 * w) + Math.sin(330 * w) + Math.sin(440 * w));
    }
    clip.fill(0.02, 0, 960);
    clip.fill(0.02, clip.length - 160);
    const file = path.join(tmpDir, "after-music.wav");
    await writeMonoWav(file, [clip], clip.length, 16000);
    assert.match((await runCliJson(["transcribe", file, "--json"])).text, /ask not what your country can do for you/i);
  });

  it("2d. transcribe hears speech behind the faint sound a separation leaves, with a click at each edge", async () => {
    const { samples } = await decodeAudioToMono(path.join(REPO_ROOT, "public/examples/jfk.wav"));
    // The recognizer answers nothing to this whole clip, and the click hides where the voice starts.
    const lead = 2 * 16000, clip = new Float32Array(lead + samples.length);
    let seed = 7;
    for (let i = 0; i < clip.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const w = 2 * Math.PI * i / 16000;
      const tones = (0.6 + 0.4 * Math.sin(2 * w)) * (Math.sin(220 * w) + Math.sin(277 * w) + Math.sin(330 * w) + Math.sin(440 * w));
      clip[i] = 0.00042 * tones + 0.000714 * (seed / 0x3fffffff - 1) + (i < lead ? 0 : samples[i - lead] / 2);
    }
    clip.fill(0.02, 0, 960);
    clip.fill(0.02, clip.length - 160);
    const file = path.join(tmpDir, "after-mixed-noise.wav");
    await writeMonoWav(file, [clip], clip.length, 16000);
    assert.match((await runCliJson(["transcribe", file, "--json"])).text, /ask not what your country can do for you/i);
  });

  it("3. clean-audio (RNNoise WASM): denoises with zero lag and shortens long pauses", async () => {
    assert.ok(kiteWavParsed, "speak test must produce kite.wav first");

    const sampleRate = 48000;
    const speech48k = trimActiveSpeech(upsample2x(kiteWavParsed.samples), sampleRate, 1.5);
    const pauseSamples = Math.round(sampleRate * 1.5);
    const totalSamples = speech48k.length + pauseSamples + speech48k.length;
    const noisy = new Float32Array(totalSamples);

    // Deterministic steady broadband noise across speech and quiet pause.
    let seed = 0x12345678;
    const nextNoise = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return ((seed / 0xffffffff) * 2 - 1) * 0.02;
    };

    for (let i = 0; i < speech48k.length; i++) {
      noisy[i] = Math.max(-1, Math.min(1, speech48k[i] + nextNoise()));
    }
    for (let i = speech48k.length; i < speech48k.length + pauseSamples; i++) {
      noisy[i] = nextNoise();
    }
    const secondSpeechStart = speech48k.length + pauseSamples;
    for (let i = 0; i < speech48k.length; i++) {
      noisy[secondSpeechStart + i] = Math.max(-1, Math.min(1, speech48k[i] + nextNoise()));
    }

    const noisyWavPath = path.join(tmpDir, "noisy-with-pause.wav");
    await writeFile(noisyWavPath, writeMonoWav16(noisy, sampleRate));

    const quietStart = speech48k.length + Math.round(sampleRate * 0.3);
    const quietEnd = speech48k.length + Math.round(sampleRate * 1.2);
    const noisyQuietRms = sliceRms(noisy, quietStart, quietEnd);
    assert.ok(noisyQuietRms > 0.008, `Expected noisy pause RMS > 0.008, got ${noisyQuietRms}`);

    // Plain denoise: exact sample count / zero lag + strong noise reduction in quiet pause.
    const cleanWavPath = path.join(tmpDir, "cleaned.wav");
    const plainRes = await runCliJson([
      "clean-audio",
      noisyWavPath,
      "-o",
      cleanWavPath,
      "--json",
    ]);

    assert.equal(plainRes.ok, true);
    assert.equal(plainRes.tool, "clean-audio");
    assert.equal(plainRes.sampleRate, 48000);
    assert.equal(plainRes.pauseCuts, 0);
    assert.equal(plainRes.removedSec, 0);
    assert.equal(path.resolve(plainRes.path), path.resolve(cleanWavPath));

    const cleanBytes = await readFile(cleanWavPath);
    assert.equal(plainRes.bytes, cleanBytes.length);
    assert.equal(plainRes.sha256, sha256Hex(cleanBytes));

    const cleanParsed = parseWavIndependent(cleanBytes);
    assert.equal(cleanParsed.sampleRate, 48000);
    assert.equal(cleanParsed.channels, 1);
    assert.equal(
      cleanParsed.sampleCount,
      totalSamples,
      `Expected exact sample count preservation (${totalSamples}), got ${cleanParsed.sampleCount}`,
    );

    const cleanQuietRms = sliceRms(cleanParsed.samples, quietStart, quietEnd);
    assert.ok(
      cleanQuietRms < noisyQuietRms * 0.4,
      `Expected quiet-section RMS to drop by >60% (noisy=${noisyQuietRms.toFixed(5)}, clean=${cleanQuietRms.toFixed(5)})`,
    );

    const cleanSpeechRms = sliceRms(
      cleanParsed.samples,
      Math.round(sampleRate * 0.1),
      Math.max(Math.round(sampleRate * 0.3), speech48k.length - Math.round(sampleRate * 0.1)),
    );
    assert.ok(
      cleanSpeechRms > 0.02,
      `Expected speech energy to survive denoising (RMS=${cleanSpeechRms.toFixed(5)})`,
    );

    // Pause shortening: cuts the 1.5s quiet gap between speech bursts.
    const shortenedWavPath = path.join(tmpDir, "cleaned-shortened.wav");
    const shortRes = await runCliJson([
      "clean-audio",
      noisyWavPath,
      "-o",
      shortenedWavPath,
      "--shorten-pauses",
      "--json",
    ]);

    assert.equal(shortRes.ok, true);
    assert.equal(shortRes.tool, "clean-audio");
    assert.equal(shortRes.sampleRate, 48000);
    assert.ok(shortRes.pauseCuts >= 1, `Expected pauseCuts >= 1, got ${shortRes.pauseCuts}`);
    assert.ok(shortRes.removedSec > 0.3, `Expected removedSec > 0.3, got ${shortRes.removedSec}`);
    assert.ok(
      shortRes.durationSec < shortRes.originalDurationSec,
      `Expected shortened duration (${shortRes.durationSec}) < original (${shortRes.originalDurationSec})`,
    );

    const shortBytes = await readFile(shortenedWavPath);
    assert.equal(shortRes.bytes, shortBytes.length);
    assert.equal(shortRes.sha256, sha256Hex(shortBytes));

    const shortParsed = parseWavIndependent(shortBytes);
    assert.equal(shortParsed.sampleRate, 48000);
    assert.ok(
      shortParsed.sampleCount < totalSamples,
      `Expected fewer samples after pause shortening (${shortParsed.sampleCount} vs ${totalSamples})`,
    );
  });

  it("upscale enhances edges across tiles and preserves transparent pixels", async () => {
    const inputPath = path.join(tmpDir, "blocks.png");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="237" height="219">
      <rect x="10" y="10" width="97" height="209" fill="#dc5925"/>
      <rect x="107" y="10" width="130" height="209" fill="#386c86"/>
    </svg>`;
    await sharp(Buffer.from(svg)).png().toFile(inputPath);
    const result = await runCliJson(["upscale", inputPath, "--detail", "100", "--json"]);
    assert.equal(result.path, path.join(tmpDir, "blocks-upscaled.png"));
    assert.deepEqual([result.width, result.height, result.detail], [948, 876, 100]);
    const png = await readFile(result.path);
    assert.equal(sha256Hex(png), result.sha256);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [948, 876, 4]);
    assert.equal(data[3], 0);
    assert.ok(data[(100 * 948 + 100) * 4] > 190);
    const blue = data.subarray(-4);
    assert.ok(blue[2] > blue[0] + 50 && blue[3] === 255);
    const patch = await sharp(png).extract({ left: 612, top: 612, width: 26, height: 26 }).extractChannel(0).raw().toBuffer();
    assert.ok(Math.max(...patch) - Math.min(...patch) < 10, "tile seams in flat color");
    const plain = await upscale({ inputPath, outputPath: path.join(tmpDir, "plain.png"), detail: 0, offline: true });
    const edge = image => sharp(image).extract({ left: 312, top: 160, width: 18, height: 1 }).raw().toBuffer();
    assert.notDeepEqual(await edge(plain.path), await edge(png), "detail must affect edge pixels");
    // Detail 0 is the centered base itself, so the saved file must match it.
    const { data: rgb, info: input } = await sharp(inputPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let k = 0; k < rgb.length; k += 4) if (!rgb[k + 3]) rgb.fill(0, k, k + 3);
    const centered = await enlargeBase({ rgb, width: input.width, height: input.height });
    assert.ok((await sharp(plain.path).raw().toBuffer()).equals(centered), "Detail 0 must save the centered base");
    // The default path already holds the first result, so replacing it needs overwrite.
    await assert.rejects(upscale({ inputPath, width: 300, offline: true }), /already exists/);
    const resized = await upscale({ inputPath, width: 300, offline: true, overwrite: true });
    const exported = await sharp(resized.path).metadata();
    assert.deepEqual([exported.width, exported.height], [300, 277]);
  });

  it("upscale rejects oversized or invalid images, bad sizes and overwriting the source", async () => {
    const inputPath = path.join(tmpDir, "original.png");
    for (const [width, height] of [[1025, 1], [800, 751]]) {
      await sharp({ create: { width, height, channels: 3, background: "white" } }).png().toFile(inputPath);
      await assert.rejects(upscale({ inputPath, offline: true }), { code: "invalid_input" });
    }
    await writeFile(inputPath, "invalid");
    await assert.rejects(upscale({ inputPath, offline: true }), { code: "invalid_input" });
    await sharp({ create: { width: 10, height: 20, channels: 3, background: "blue" } }).png().toFile(inputPath);
    const original = await readFile(inputPath);
    for (const options of [{ width: 41 }, { detail: -1 }, { outputPath: inputPath }, { outputPath: inputPath + ".jpg" }])
      await assert.rejects(upscale({ inputPath, ...options, offline: true }), { code: "invalid_input" });
    assert.deepEqual(await readFile(inputPath), original);
  });

  it("4. cutout (OR-MBG ONNX): removes background to transparent PNG and supports --bg white --square 256", async () => {
    const mugPngPath = path.join(tmpDir, "mug.png");
    const cutoutPngPath = path.join(tmpDir, "mug-cutout.png");
    const squarePngPath = path.join(tmpDir, "mug-square.png");

    await createMugPhotoPng(mugPngPath);

    // Transparent cutout
    const res = await runCliJson(["cutout", mugPngPath, "-o", cutoutPngPath, "--json"]);
    assert.equal(res.ok, true);
    assert.equal(res.tool, "cutout");
    assert.equal(path.resolve(res.path), path.resolve(cutoutPngPath));
    assert.equal(res.width, 512);
    assert.equal(res.height, 512);
    assert.ok(
      res.transparentRatio > 0.05 && res.transparentRatio < 0.95,
      `Expected transparentRatio in (0.05, 0.95), got ${res.transparentRatio}`,
    );

    const cutoutBytes = await readFile(cutoutPngPath);
    assert.equal(res.bytes, cutoutBytes.length);
    assert.equal(res.sha256, sha256Hex(cutoutBytes));

    const { data: rgba, info } = await sharp(cutoutBytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 512);
    assert.equal(info.height, 512);
    assert.equal(info.channels, 4);

    const alphaAt = (x, y) => rgba[(y * info.width + x) * 4 + 3];
    for (const [cx, cy] of [
      [10, 10],
      [501, 10],
      [10, 501],
      [501, 501],
    ]) {
      assert.ok(
        alphaAt(cx, cy) < 32,
        `Expected corner (${cx},${cy}) alpha < 32, got ${alphaAt(cx, cy)}`,
      );
    }
    const centerAlpha = alphaAt(256, 260);
    assert.ok(centerAlpha > 200, `Expected center (256,260) alpha > 200, got ${centerAlpha}`);
    // Like the web app, no faint 1 to 4 haze and a solid subject reaches 255.
    let faint = 0, full = 0, near = 0, lowEdge = 0, highEdge = 0;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] > 0 && rgba[i] < 5) faint++;
      if (rgba[i] > 250 && rgba[i] < 255) near++;
      if (rgba[i] === 255) full++;
      if (rgba[i] >= 5 && rgba[i] < 30) lowEdge++;
      if (rgba[i] > 200 && rgba[i] <= 250) highEdge++;
    }
    assert.equal(faint, 0, "faint background pixels");
    assert.equal(near, 0, "nearly opaque pixels left at 251 to 254");
    assert.ok(lowEdge > 0 && highEdge > 0, `Expected soft edges to survive, got ${lowEdge} and ${highEdge}`);
    assert.ok(full > 512 * 512 * 0.05, `Expected solid mug pixels, got ${full}`);

    // White square 256x256 export
    const sqRes = await runCliJson([
      "cutout",
      mugPngPath,
      "--bg",
      "white",
      "--square",
      "256",
      "-o",
      squarePngPath,
      "--json",
    ]);
    assert.equal(sqRes.ok, true);
    assert.equal(sqRes.tool, "cutout");
    assert.equal(sqRes.width, 256);
    assert.equal(sqRes.height, 256);

    const sqBytes = await readFile(squarePngPath);
    assert.equal(sqRes.bytes, sqBytes.length);
    assert.equal(sqRes.sha256, sha256Hex(sqBytes));

    const { data: sqRgba, info: sqInfo } = await sharp(sqBytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(sqInfo.width, 256);
    assert.equal(sqInfo.height, 256);

    const sqPixel = (x, y) => {
      const idx = (y * sqInfo.width + x) * 4;
      return {
        r: sqRgba[idx],
        g: sqRgba[idx + 1],
        b: sqRgba[idx + 2],
        a: sqRgba[idx + 3],
      };
    };

    for (const [cx, cy] of [
      [4, 4],
      [251, 4],
      [4, 251],
      [251, 251],
    ]) {
      const p = sqPixel(cx, cy);
      assert.ok(
        p.a >= 250 && p.r >= 245 && p.g >= 245 && p.b >= 245,
        `Expected opaque white corner at (${cx},${cy}), got rgba(${p.r},${p.g},${p.b},${p.a})`,
      );
    }
  });

  it("4b. cutout double-checks holes inside the subject with a second model, only when there are some", async () => {
    // A flat cartoon dog drawn at 1024 px whose dark eyes match its brown backdrop: OR-MBG
    // alone cuts both eyes out (scripts/bench/tool-fixtures.mjs, pet-dark).
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 512 512"><rect width="512" height="512" fill="#2b1d12"/>
      <ellipse cx="256" cy="330" rx="120" ry="130" fill="#d9a35c"/><ellipse cx="256" cy="200" rx="105" ry="95" fill="#e0ad68"/>
      <ellipse cx="166" cy="215" rx="34" ry="70" fill="#b07a3c" transform="rotate(15 166 215)"/>
      <ellipse cx="346" cy="215" rx="34" ry="70" fill="#b07a3c" transform="rotate(-15 346 215)"/>
      <circle cx="218" cy="190" r="14" fill="#2b1d12"/><circle cx="294" cy="190" r="14" fill="#2b1d12"/>
      <ellipse cx="256" cy="238" rx="22" ry="15" fill="#120d0a"/></svg>`;
    const dogPath = path.join(tmpDir, "dark-dog.png"), outPath = path.join(tmpDir, "dark-dog-cutout.png");
    await sharp(Buffer.from(svg)).png().toFile(dogPath);
    const res = await runCliJson(["cutout", dogPath, "-o", outPath, "--overwrite", "--json"], { timeoutMs: 600_000 });
    assert.deepEqual([res.holesFound, res.holesFilled], [2, 2]);
    const { data } = await sharp(outPath).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    for (const [x, y] of [[436, 380], [588, 380]]) assert.ok(data[y * 1024 + x] >= 128, `eye at ${x},${y} stays solid`);
    assert.ok(data[20 * 1024 + 20] < 32, "the backdrop is still clear");

    // When the second model cannot load, the cutout keeps OR-MBG's mask and still saves.
    const { default: manifest } = await import("../src/shared/model-files.json", { with: { type: "json" } });
    const { cutout } = await import("../src/tools/cutout.mjs");
    const pinned = manifest["IS-Net"];
    manifest["IS-Net"] = { ...pinned, files: { "onnx/model.onnx": { bytes: 10, sha256: "0".repeat(64), parts: [] } } };
    try {
      const kept = await cutout({ inputPath: dogPath, outputPath: outPath, overwrite: true, offline: true });
      assert.deepEqual([kept.holesFound, kept.holesFilled], [2, 0]);
      const { data: open } = await sharp(outPath).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
      assert.ok(open[380 * 1024 + 436] < 128, "without the second model the eye stays as OR-MBG cut it");
    } finally {
      manifest["IS-Net"] = pinned;
    }

    // A cutout with no hole inside the subject never loads the second model; one with holes does.
    const mugPath = path.join(tmpDir, "mug.png");
    await createMugPhotoPng(mugPath);
    const plain = await runCliJson(["cutout", mugPath, "-o", path.join(tmpDir, "mug-plain.png"), "--overwrite", "--offline", "--json"]);
    assert.deepEqual([plain.holesFound, plain.holesFilled], [0, 0]);
    const stages = async inputPath => {
      const seen = new Set();
      await cutout({ inputPath, outputPath: path.join(tmpDir, "stages.png"), overwrite: true, onProgress: e => seen.add(e.stage) });
      return seen.has("second-model");
    };
    assert.equal(await stages(mugPath), false, "no second model without a hole");
    assert.equal(await stages(dogPath), true, "the second model runs for the eye holes");
  });

  it("4c. cutout ignores RGB hidden under fully transparent pixels at the model's native size", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 512 512">
      <ellipse cx="256" cy="247" rx="145" ry="175" fill="#f36f3a"/>
      <path fill="#395067" d="M245 401h22v75h-22Z"/>
      <ellipse cx="260" cy="247" rx="175" ry="194" fill="none" stroke="#207df2" opacity=".45" stroke-width="24"/>
      <path d="M160 187q5 -58 74 -79" stroke="white" fill="none" stroke-width="12"/></svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const run = async hidden => {
      for (let i = 0; i < data.length; i += 4) if (!data[i + 3]) data.set(hidden, i);
      const input = path.join(tmpDir, `globe-${hidden[0]}.png`);
      await sharp(data, { raw: info }).png().toFile(input);
      const corner = await sharp(input).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
      assert.deepEqual([...corner], [...hidden, 0], "the PNG stores the hidden color");
      const { path: output } = await runCliJson(["cutout", input, "--offline", "--json"]);
      return sharp(output).ensureAlpha().raw().toBuffer();
    };
    const black = await run([0, 0, 0]);
    const white = await run([255, 255, 255]);
    assert.ok(black.equals(white), "identical visible inputs must produce the same cutout");
    const alphaAt = (x, y) => white[(y * 1024 + x) * 4 + 3];
    assert.equal(alphaAt(512, 512), 255, "solid center");
    assert.ok(alphaAt(380, 264) > 240, "a white highlight must not turn into a hole");
    assert.ok(alphaAt(520, 106) > 100, "keep the translucent blue rim");
    let raised = 0;
    for (let i = 3; i < black.length; i += 4) {
      if (black[i] > data[i]) raised++;
    }
    assert.equal(raised, 0, "never fill an opening or make a translucent pixel more opaque");
  });

  it("4d. cutout keeps fine hair and glasses frames while clearing the lens openings", async () => {
    // Draw on transparency for the reference, then give the model only the flattened image.
    const hair = [0, 1, 2, 3].map(i =>
      `<path d="M178 100 Q${54 - i * 12} 122 ${95 - i * 13} 226 T${46 - i * 9} 359" stroke-width="${i + 1}"/>`);
    const subjects = {
      hair: `<ellipse cx="256" cy="245" rx="140" ry="181" fill="#4c2530"/>
        <ellipse cx="256" cy="261" rx="102" ry="123" fill="#e69c68"/>
        <path d="M196 239h28m64 0h28m-89 70q29 25 58 0" stroke-width="9"/>${hair.join("")}`,
      glasses: `<circle cx="152" cy="256" r="84"/><circle cx="360" cy="256" r="84"/>
        <path d="M236 256q20 -22 40 0M68 245l-26 -12M444 245l26 -12"/>`,
    };
    for (const [name, subject] of Object.entries(subjects)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
        <g stroke="#442031" stroke-width="6" stroke-linecap="round" fill="none">${subject}</g></svg>`;
      const image = sharp(Buffer.from(svg));
      const ref = await image.clone().extractChannel("alpha").raw().toBuffer();
      const input = path.join(tmpDir, `${name}.png`);
      await image.flatten({ background: "#f1f5fa" }).png().toFile(input);
      const { path: output } = await runCliJson(["cutout", input, "--offline", "--json"]);
      const alpha = await sharp(output).extractChannel("alpha").raw().toBuffer();
      let detail = 0, kept = 0, background = 0, clear = 0;
      for (let i = 0; i < ref.length; i++) {
        const x = i % 512, y = Math.floor(i / 512);
        if (name === "hair" && x >= 110) continue; // Exclude the solid head.
        if (ref[i] >= 128) {
          detail++;
          if (alpha[i] >= 128) kept++;
        } else if (ref[i] === 0 && (name === "hair" || Math.hypot(x - (x < 256 ? 152 : 360), y - 256) < 72)) {
          background++;
          if (alpha[i] < 5) clear++;
        }
      }
      assert.ok(kept / detail > 0.8, `${name} kept ${kept}/${detail} detail pixels`);
      assert.ok(clear / background > 0.9, `${name} cleared ${clear}/${background} background pixels`);
    }
  });

  it("4e. cutout keeps black wire glasses already outlined by transparency", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="256">
      <g fill="none" stroke="black" stroke-width="5">
        <circle cx="152" cy="128" r="84"/><circle cx="360" cy="128" r="84"/>
        <path d="M236 128q20 -22 40 0M68 117l-26 -12M444 117l26 -12"/>
      </g></svg>`;
    const input = path.join(tmpDir, "wire.png");
    await sharp(Buffer.from(svg)).png().toFile(input);
    const { path: output } = await runCliJson(["cutout", input, "--offline", "--json"]);
    const alpha = file => sharp(file).extractChannel("alpha").raw().toBuffer();
    assert.ok((await alpha(output)).equals(await alpha(input)), "preserve both the rims and the clear lenses");
  });
});
