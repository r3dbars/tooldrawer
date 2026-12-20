import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { enlargeBase, upscale } from "../src/tools/upscale.mjs";
import { youtubeTranscript } from "../src/tools/youtube.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function runCliJson(args, { timeoutMs = 180_000, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [BIN_PATH, ...args],
      {
        cwd: REPO_ROOT,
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

async function createInvoicePngWithExif(filePath) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="260" viewBox="0 0 900 260">
    <rect width="900" height="260" fill="#ffffff"/>
    <text x="40" y="58" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="600" fill="#000000">Invoice for Alex</text>
    <text x="40" y="114" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="600" fill="#000000">Email: alex@example.com</text>
    <text x="40" y="170" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="600" fill="#000000">Phone: 555-019-2834</text>
    <text x="40" y="226" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="600" fill="#000000">Code: SecretProject</text>
  </svg>`;
  await sharp(Buffer.from(svg))
    .withMetadata({
      exif: {
        IFD0: {
          ImageDescription: "SyntheticExifShouldBeStripped",
        },
      },
    })
    .png()
    .toFile(filePath);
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

  it("2. transcribe (Moonshine Tiny): round-trips the Kokoro WAV to text, segments, SRT, and VTT", async () => {
    assert.ok(kiteWavParsed, "speak test must produce kite.wav first");
    const srtPath = path.join(tmpDir, "kite.srt");

    const res = await runCliJson([
      "transcribe",
      kiteWavPath,
      "--format",
      "srt",
      "-o",
      srtPath,
      "--json",
    ]);

    assert.equal(res.ok, true);
    assert.equal(res.tool, "transcribe");
    assert.equal(typeof res.text, "string");
    assert.match(res.text, /kite/i, `Transcript should contain "kite": ${res.text}`);
    assert.match(res.text, /dunes/i, `Transcript should contain "dunes": ${res.text}`);

    assert.ok(Array.isArray(res.segments) && res.segments.length >= 1, "segments must be non-empty");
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
    assert.deepEqual([result.width, result.height, result.detail], [711, 657, 100]);
    const png = await readFile(result.path);
    assert.equal(sha256Hex(png), result.sha256);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [711, 657, 4]);
    assert.equal(data[3], 0);
    assert.ok(data[(100 * 711 + 100) * 4] > 190);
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
    for (const options of [{ width: 31 }, { detail: -1 }, { outputPath: inputPath }, { outputPath: inputPath + ".jpg" }])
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

  it("5. ocr & redact (Tesseract + sharp): reads text, masks PII/terms to black, strips EXIF, and defeats re-OCR", async () => {
    const invoicePngPath = path.join(tmpDir, "invoice.png");
    const redactedPngPath = path.join(tmpDir, "invoice-redacted.png");

    await createInvoicePngWithExif(invoicePngPath);
    const inputMeta = await sharp(invoicePngPath).metadata();
    assert.ok(inputMeta.exif, "Synthetic input PNG should contain EXIF metadata prior to redaction");

    // Step A: OCR reads email and custom term cleanly.
    const ocrRes = await runCliJson(["ocr", invoicePngPath, "--json"]);
    assert.equal(ocrRes.ok, true);
    assert.equal(ocrRes.tool, "ocr");
    assert.match(ocrRes.text, /alex@example\.com/i, `OCR missed email:\n${ocrRes.text}`);
    assert.match(ocrRes.text, /SecretProject/i, `OCR missed custom term:\n${ocrRes.text}`);
    assert.ok(ocrRes.lineCount >= 3, `Expected lineCount >= 3, got ${ocrRes.lineCount}`);
    assert.ok(ocrRes.wordCount >= 6, `Expected wordCount >= 6, got ${ocrRes.wordCount}`);
    assert.ok(Array.isArray(ocrRes.lines) && ocrRes.lines.length >= 3);

    // Step B: Redact email, phone, and SecretProject.
    const redactRes = await runCliJson([
      "redact",
      invoicePngPath,
      "-o",
      redactedPngPath,
      "--terms",
      "SecretProject",
      "--json",
    ]);
    assert.equal(redactRes.ok, true);
    assert.equal(redactRes.tool, "redact");
    assert.equal(redactRes.mode, "image");
    assert.equal(path.resolve(redactRes.path), path.resolve(redactedPngPath));
    assert.equal(redactRes.metadataStripped, true);
    assert.ok(redactRes.maskCount >= 2, `Expected maskCount >= 2, got ${redactRes.maskCount}`);
    assert.ok(Array.isArray(redactRes.boxes) && redactRes.boxes.length >= 2);

    const redactedBytes = await readFile(redactedPngPath);
    assert.equal(redactRes.bytes, redactedBytes.length);
    assert.equal(redactRes.sha256, sha256Hex(redactedBytes));

    // Verify EXIF was actually stripped from the output PNG.
    const redactedMeta = await sharp(redactedBytes).metadata();
    assert.equal(redactedMeta.exif, undefined, "Redacted PNG must have EXIF metadata stripped");

    // Verify masked boxes contain solid black pixels.
    const { data: redRgba, info: redInfo } = await sharp(redactedBytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    for (const box of redactRes.boxes) {
      const x = typeof box.x === "number" ? box.x : box.x0;
      const y = typeof box.y === "number" ? box.y : box.y0;
      const w = typeof box.width === "number" ? box.width : box.x1 - box.x0;
      const h = typeof box.height === "number" ? box.height : box.y1 - box.y0;
      const cx = Math.max(0, Math.min(redInfo.width - 1, Math.floor(x + w / 2)));
      const cy = Math.max(0, Math.min(redInfo.height - 1, Math.floor(y + h / 2)));
      const idx = (cy * redInfo.width + cx) * 4;
      const [r, g, b, a] = [redRgba[idx], redRgba[idx + 1], redRgba[idx + 2], redRgba[idx + 3]];
      assert.ok(
        r <= 12 && g <= 12 && b <= 12 && a >= 250,
        `Expected black pixel inside mask center (${cx},${cy}), got rgba(${r},${g},${b},${a})`,
      );
    }

    // Step C: Re-running OCR on the redacted PNG no longer recovers alex@example.com.
    const afterOcr = await runCliJson(["ocr", redactedPngPath, "--json"]);
    assert.equal(afterOcr.ok, true);
    assert.ok(
      !/alex@example\.com/i.test(afterOcr.text),
      `Redacted PNG should no longer contain alex@example.com, got:\n${afterOcr.text}`,
    );
    assert.ok(
      !/SecretProject/i.test(afterOcr.text),
      `Redacted PNG should no longer contain SecretProject, got:\n${afterOcr.text}`,
    );
  });

  it("5b. redact: an email OCR splits after a dot is masked whole in the exported pixels", async () => {
    // Menlo 34 px reads "jordan. lee@example.com"; DejaVu Sans Mono where Menlo is missing.
    const cardPath = path.join(tmpDir, "card.png");
    const outPath = path.join(tmpDir, "card-redacted.png");
    const line = (fill) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="90"><rect width="100%" height="100%" fill="#fff"/>` +
      `<text x="24" y="58" font-family="Menlo, DejaVu Sans Mono, monospace" font-size="34" xml:space="preserve">` +
      `<tspan fill="${fill.label}">Email: </tspan><tspan fill="${fill.address}">jordan.lee@example.com</tspan></text></svg>`;
    await sharp(Buffer.from(line({ label: "#111", address: "#111" }))).png().toFile(cardPath);

    const res = await runCliJson(["redact", cardPath, "-o", outPath, "--json"]);
    assert.equal(res.ok, true);
    assert.equal(res.maskCount, 1);

    // Every inked pixel of the address is black in the export; the label is not.
    const ink = async (fill) =>
      (await sharp(Buffer.from(line(fill))).flatten({ background: "#fff" }).greyscale().raw().toBuffer());
    const address = await ink({ label: "#fff", address: "#111" });
    const label = await ink({ label: "#111", address: "#fff" });
    const out = await sharp(outPath).flatten({ background: "#fff" }).greyscale().raw().toBuffer();
    let exposed = 0;
    let inked = 0;
    let labelMasked = 0;
    for (let i = 0; i < out.length; i++) {
      if (address[i] < 160 && (inked++, out[i] > 8)) exposed++;
      if (label[i] < 160 && out[i] <= 8 && address[i] > 250) labelMasked++;
    }
    assert.ok(inked > 1000);
    assert.equal(exposed, 0, `${exposed} of ${inked} address pixels visible; boxes ${JSON.stringify(res.boxes)}`);
    assert.equal(labelMasked, 0, "the Email: label stays visible");

    const afterOcr = await runCliJson(["ocr", outPath, "--json"]);
    // The label survives (Tesseract reads the lone word as "Email:" or "Enail:").
    assert.match(afterOcr.text, /E[mn]ail:/);
    assert.doesNotMatch(afterOcr.text, /jordan|lee|example/i, afterOcr.text);
  });

  it("6. youtube: fetches captions via mocked watch/player/timedtext endpoints and writes SRT", async () => {
    const videoId = "abcDE123_-4";
    const apiKey = "MOCK_INNERTUBE_KEY_9876";
    const calls = [];

    const mockFetch = async (url, init = {}) => {
      const href = String(url);
      calls.push({ url: href, method: init.method || "GET" });

      if (href === `https://www.youtube.com/watch?v=${videoId}`) {
        return new Response(
          `<!doctype html><html><head><script>ytcfg.set({"INNERTUBE_API_KEY":"${apiKey}"});</script></head></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }

      if (href === `https://www.youtube.com/youtubei/v1/player?key=${apiKey}`) {
        assert.equal(init.method, "POST");
        const body = JSON.parse(init.body);
        assert.equal(body.videoId, videoId);
        assert.equal(body.context?.client?.clientName, "ANDROID");
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: "OK" },
            videoDetails: { videoId, title: "Local Kite Workshop" },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    languageCode: "en",
                    baseUrl: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en`,
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (href.startsWith(`https://www.youtube.com/api/timedtext?`)) {
        const parsed = new URL(href);
        assert.equal(parsed.searchParams.get("v"), videoId);
        assert.equal(parsed.searchParams.get("fmt"), "json3");
        return new Response(
          JSON.stringify({
            events: [
              { tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: "Welcome to the workshop." }] },
              {
                tStartMs: 2500,
                dDurationMs: 3500,
                segs: [{ utf8: "Today we sail " }, { utf8: "a red kite." }],
              },
              { tStartMs: 6000, dDurationMs: 2000, segs: [{ utf8: "Everything stays local." }] },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("Not found", { status: 404 });
    };

    const outSrtPath = path.join(tmpDir, "youtube-mock.srt");
    const result = await youtubeTranscript({
      url: `https://www.youtube.com/watch?v=${videoId}`,
      format: "srt",
      outputPath: outSrtPath,
      fetchFn: mockFetch,
    });

    assert.equal(calls.length, 3, `Expected 3 YouTube lookup requests, got ${calls.length}`);
    assert.equal(result.tool, "youtube");
    assert.equal(result.source, "youtube");
    assert.equal(result.videoId, videoId);
    assert.equal(result.title, "Local Kite Workshop");
    assert.equal(result.language, "en");
    assert.equal(result.automatic, false);
    assert.equal(result.cueCount, 3);
    assert.deepEqual(result.cues, [
      { ms: 0, text: "Welcome to the workshop." },
      { ms: 2500, text: "Today we sail a red kite." },
      { ms: 6000, text: "Everything stays local." },
    ]);
    assert.match(result.srt, /00:00:00,000\s+-->\s+00:00:02,500/);
    assert.match(result.srt, /Today we sail a red kite\./);
    assert.match(result.vtt, /^WEBVTT/);
    assert.match(result.vtt, /00:00:02\.500\s+-->\s+00:00:06\.000/);

    const saved = await readFile(outSrtPath, "utf8");
    assert.equal(saved, result.srt);
    assert.equal(result.bytes, Buffer.byteLength(saved, "utf8"));
    assert.equal(result.sha256, sha256Hex(Buffer.from(saved, "utf8")));
  });

  it("6b. youtube: a link without https:// works, and a missing track names the MCP and CLI paste options", async () => {
    const videoId = "abcDE123_-4";
    const mockFetch = async (url) => {
      const href = String(url);
      if (href === `https://www.youtube.com/watch?v=${videoId}`) {
        return new Response('<script>ytcfg.set({"INNERTUBE_API_KEY":"MOCK_KEY"});</script>', { status: 200 });
      }
      if (href.startsWith("https://www.youtube.com/youtubei/v1/player")) {
        return new Response(JSON.stringify({
          playabilityStatus: { status: "OK" },
          videoDetails: { videoId, title: "Quiet Garden Walk" },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("Not found", { status: 404 });
    };
    await assert.rejects(
      youtubeTranscript({ url: `youtube.com/watch?v=${videoId}`, fetchFn: mockFetch }),
      (err) => {
        assert.equal(err.code, "no_captions");
        assert.match(err.hint, /paste \(--paste\) or pasteFile \(--paste-file\)/);
        return true;
      },
    );
  });
});
