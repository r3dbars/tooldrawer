// Per-tool scenarios for scripts/verify-local-package.mjs. Each scenario runs
// against the packed, installed package and checks the result itself (audio,
// pixels, text), not only `ok: true`.
//
// A new CLI/MCP tool needs an entry here. The verifier fails when the
// installed catalog lists a tool without one.
//
// Scenario phases, all optional except one CLI phase and `mcp`:
//   offline(ctx)     runs before any model download, network blocked
//   offlineMiss(ctx) returns CLI args that must fail with exit 3 on an empty cache
//   cli(ctx)         runs after downloads, network blocked, with --offline
//   mcp(ctx)         runs over a real stdio MCP connection, network blocked
// Set dependsOnModels when the cli/mcp phases need another tool's model even
// though this tool downloads nothing; --skip-models then skips them.
//
// ctx: { dir, speechDir, state, sharp, pdfLib, cli(args, opts), mcp(name, args, opts), measure(key, value) }
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SRT_RANGE,
  VTT_RANGE,
  encodeWav16,
  noisyTwoBursts,
  parseWav,
  rms,
  sha256Hex,
  syntheticVoice,
  syntheticVowel,
  trimActive,
  upsample2x,
} from "./checks.mjs";

// The tools every release must keep. More may be added.
export const REQUIRED_TOOLS = Object.freeze([
  "speak",
  "transcribe",
  "cutout",
  "upscale",
  "clean_audio",
  "ocr",
  "redact",
  "youtube_transcript",
]);

const KITE = "The red kite sailed over the dunes.";
const EMAIL = "alex@example.com";
const PHONE = "555-019-2834";
const TERM = "SecretProject";

// --------------------------------------------------------------- helpers

async function readWritten(result, expectedPath) {
  assert.equal(path.resolve(result.path), path.resolve(expectedPath), "Reported path differs from the requested path");
  const bytes = await readFile(result.path);
  assert.equal(result.bytes, bytes.length, "Reported bytes differ from the file on disk");
  assert.equal(result.sha256, sha256Hex(bytes), "Reported sha256 differs from the file on disk");
  return bytes;
}

async function readReported(result) {
  const bytes = await readFile(result.path);
  assert.equal(result.bytes, bytes.length, "Reported bytes differ from the file on disk");
  assert.equal(result.sha256, sha256Hex(bytes), "Reported sha256 differs from the file on disk");
  return bytes;
}

function assertResourceLink(reply, mimeType) {
  const link = reply.result.content.find((item) => item.type === "resource_link");
  assert.ok(link, "Reply has no resource_link for the written file");
  assert.equal(link.mimeType, mimeType);
  assert.equal(path.resolve(fileURLToPath(link.uri)), path.resolve(reply.data.path), "resource_link points elsewhere");
}

async function writeOnce(ctx, key, filePath, make) {
  if (!ctx.state[key]) {
    await make(filePath);
    ctx.state[key] = filePath;
  }
  return ctx.state[key];
}

function probeWav(ctx) {
  return writeOnce(ctx, "probeWav", path.join(ctx.dir, "probe.wav"), (file) =>
    writeFile(file, encodeWav16(syntheticVoice(16000, 1.5), 16000)),
  );
}

function mugPng(ctx) {
  // A dark mug on a bright backdrop: corners must turn transparent, the body opaque.
  return writeOnce(ctx, "mugPng", path.join(ctx.dir, "mug.png"), (file) =>
    ctx.sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
      <defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#111827"/><stop offset="30%" stop-color="#374151"/><stop offset="100%" stop-color="#0f172a"/>
      </linearGradient></defs>
      <rect width="512" height="512" fill="#f4f5f7"/>
      <path d="M 342 186 C 414 186, 414 328, 342 328" fill="none" stroke="#1f2937" stroke-width="28" stroke-linecap="round"/>
      <rect x="148" y="138" width="206" height="238" rx="28" ry="28" fill="url(#b)"/>
      <ellipse cx="251" cy="144" rx="103" ry="22" fill="#4b5563"/>
      <ellipse cx="251" cy="146" rx="91" ry="15" fill="#1c1917"/>
      <ellipse cx="251" cy="368" rx="94" ry="12" fill="#090d16"/>
    </svg>`)).png().toFile(file),
  );
}

function invoicePng(ctx) {
  return writeOnce(ctx, "invoicePng", path.join(ctx.dir, "invoice.png"), (file) =>
    ctx.sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="260">
      <rect width="900" height="260" fill="#ffffff"/>
      <g font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="600" fill="#000000">
        <text x="40" y="58">Invoice for Alex</text>
        <text x="40" y="114">Email: ${EMAIL}</text>
        <text x="40" y="170">Phone: ${PHONE}</text>
        <text x="40" y="226">Code: ${TERM}</text>
      </g>
    </svg>`))
      .withMetadata({ exif: { IFD0: { ImageDescription: "SyntheticExifShouldBeStripped" } } })
      .png()
      .toFile(file),
  );
}

function invoicePdf(ctx) {
  return writeOnce(ctx, "invoicePdf", path.join(ctx.dir, "invoice.pdf"), async (file) => {
    const { PDFDocument, StandardFonts } = ctx.pdfLib;
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    ["Invoice for Alex", `Email: ${EMAIL}`, `Phone: ${PHONE}`].forEach((line, i) =>
      page.drawText(line, { x: 72, y: 700 - i * 36, size: 24, font }),
    );
    await writeFile(file, await doc.save());
  });
}

async function rgba(ctx, bytes) {
  const { data, info } = await ctx.sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { info, at: (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)] };
}

async function assertEnlargedMug(ctx, bytes, width) {
  const img = await rgba(ctx, bytes);
  assert.equal(img.info.width, width);
  assert.equal(img.info.height, width);
  assert.ok(img.at(10, 10)[0] > 230, "Light backdrop was lost");
  assert.ok(img.at(width / 2, width / 2)[0] < 80, "Dark mug was lost");
}

async function assertCutout(ctx, bytes) {
  const img = await rgba(ctx, bytes);
  assert.equal(img.info.width, 512);
  assert.equal(img.info.height, 512);
  for (const [x, y] of [[10, 10], [501, 10], [10, 501], [501, 501]]) {
    assert.ok(img.at(x, y)[3] < 32, `Corner (${x},${y}) should be transparent, alpha ${img.at(x, y)[3]}`);
  }
  assert.ok(img.at(256, 260)[3] > 200, `Mug body should be opaque, alpha ${img.at(256, 260)[3]}`);
}

async function noisySpeechWav(ctx, name) {
  const kite = ctx.state.kite?.wav;
  assert.ok(kite, "speak must produce a WAV before this step");
  const speech = trimActive(upsample2x(kite.samples), 48000, 1.5);
  const { samples, quiet } = noisyTwoBursts(speech, 48000);
  const file = path.join(ctx.dir, name);
  await writeFile(file, encodeWav16(samples, 48000));
  return { file, samples, quiet, speech, speechLength: speech.length, kiteSha256: sha256Hex(await readFile(ctx.state.kite.path)) };
}

async function assertMasksAreSolid(ctx, bytes, boxes) {
  const img = await rgba(ctx, bytes);
  assert.ok(boxes.length >= 2, `Expected at least 2 masks, got ${boxes.length}`);
  for (const box of boxes) {
    const cx = Math.min(img.info.width - 1, Math.max(0, Math.floor(box.x + box.width / 2)));
    const cy = Math.min(img.info.height - 1, Math.max(0, Math.floor(box.y + box.height / 2)));
    const [r, g, b, a] = img.at(cx, cy);
    assert.ok(r <= 12 && g <= 12 && b <= 12 && a >= 250, `Mask centre (${cx},${cy}) is rgba(${r},${g},${b},${a}), not black`);
  }
}

const CAMERA = "ExampleCam";

// A sideways (EXIF orientation 6) JPEG carrying camera and GPS tags.
function gpsJpeg(ctx) {
  return writeOnce(ctx, "gpsJpeg", path.join(ctx.dir, "gps-photo.jpg"), (file) =>
    ctx.sharp({ create: { width: 640, height: 480, channels: 3, background: "#3366cc" } })
      .withMetadata({
        orientation: 6,
        exif: {
          IFD0: { Make: CAMERA, Model: "X1" },
          IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "0/1 7/1 0/1" },
        },
      })
      .jpeg({ quality: 95 })
      .toFile(file),
  );
}

async function assertConvertedPhoto(ctx, bytes, { format, width, height }) {
  const meta = await ctx.sharp(bytes).metadata();
  assert.equal(meta.format, format);
  assert.equal(meta.width, width, "Rotation and resize should give the expected width");
  assert.equal(meta.height, height);
  assert.equal(meta.exif, undefined, "EXIF (with GPS) survived conversion");
  assert.ok(!meta.orientation || meta.orientation === 1, `Orientation should be baked in, got ${meta.orientation}`);
  assert.ok(!bytes.includes(Buffer.from(CAMERA)), "Camera make survived conversion");
  const img = await rgba(ctx, bytes);
  const [r, g, b] = img.at(Math.floor(width / 2), Math.floor(height / 2));
  assert.ok(Math.abs(r - 0x33) < 12 && Math.abs(g - 0x66) < 12 && Math.abs(b - 0xcc) < 12, `Colour changed to rgb(${r},${g},${b})`);
}

// --------------------------------------------------------------- fixtures

export const FIXTURES = Object.freeze([
  {
    cliName: "speak",
    mcpName: "speak",
    offlineMiss: () => ["speak", "Offline probe.", "--offline", "--json"],
    async cli(ctx) {
      const out = path.join(ctx.dir, "kite.wav");
      const { json, ms } = await ctx.cli(["speak", KITE, "--voice", "af_heart", "-o", out, "--offline", "--json"], { budget: "speak.cli" });
      assert.equal(json.tool, "speak");
      assert.equal(json.voice, "af_heart");
      assert.equal(json.sampleRate, 24000);
      const wav = parseWav(await readWritten(json, out));
      assert.equal(wav.channels, 1);
      assert.equal(wav.sampleRate, 24000);
      assert.ok(wav.rms > 0.01, `Speech is silent (rms ${wav.rms.toFixed(4)})`);
      assert.ok(wav.durationSec >= 1 && wav.durationSec <= 8, `Unexpected length ${wav.durationSec.toFixed(2)} s`);
      assert.ok(Math.abs(json.durationSec - wav.durationSec) < 0.05, "Reported duration differs from the WAV");
      ctx.measure("speak.rtf", ms / 1000 / wav.durationSec);
      ctx.state.kite = { path: out, wav };

      // stdin script plus a described voice.
      const piped = path.join(ctx.dir, "piped.wav");
      const second = await ctx.cli(["speak", "--voice", "British male", "-o", piped, "--offline", "--json"], {
        input: "Tests passed on every platform.\n",
      });
      assert.equal(second.json.voice, "bm_george");
      assert.ok(parseWav(await readWritten(second.json, piped)).rms > 0.01, "Piped speech is silent");
    },
    async mcp(ctx) {
      const first = await ctx.mcp("speak", { text: KITE, voice: "af_heart", offline: true });
      const rel = path.relative(ctx.speechDir, first.data.path);
      assert.ok(rel && !rel.startsWith("..") && !path.isAbsolute(rel), `Default output should go to TD_SPEECH_DIR, got ${first.data.path}`);
      const wav = parseWav(await readReported(first.data));
      assert.ok(wav.rms > 0.01, "MCP speech is silent");
      assertResourceLink(first, "audio/wav");
      assert.match(first.data.takeId ?? "", /^[0-9a-f-]{36}$/i, "speak should return a takeId");
      ctx.state.mcpKite = first.data.path;

      const revised = await ctx.mcp("speak", { takeId: first.data.takeId, speed: 1.35, offline: true }, { budget: "speak.mcp.warm" });
      assert.equal(revised.data.speed, 1.35);
      assert.equal(revised.data.voice, "af_heart");
      assert.notEqual(path.resolve(revised.data.path), path.resolve(first.data.path), "A revision must not overwrite the earlier take");
      assert.ok(revised.data.durationSec < first.data.durationSec, "A faster take should be shorter");
      parseWav(await readReported(revised.data));
    },
  },
  {
    cliName: "transcribe",
    mcpName: "transcribe",
    offlineMiss: async (ctx) => ["transcribe", await probeWav(ctx), "--offline", "--json"],
    async cli(ctx) {
      assert.ok(ctx.state.kite, "speak must run first");
      const out = path.join(ctx.dir, "kite.srt");
      const { json, ms } = await ctx.cli(["transcribe", ctx.state.kite.path, "--format", "srt", "-o", out, "--offline", "--json"], { budget: "transcribe.cli" });
      assert.equal(json.tool, "transcribe");
      assert.match(json.text, /kite/i, `Transcript missed "kite": ${json.text}`);
      assert.match(json.text, /dunes/i, `Transcript missed "dunes": ${json.text}`);
      assert.ok(json.segments?.length >= 1 && json.segments.every((s) => typeof s.start === "number" && s.text.trim()));
      assert.match(json.srt, SRT_RANGE);
      assert.match(json.vtt, /^WEBVTT/);
      const saved = await readFile(out, "utf8");
      assert.match(saved, SRT_RANGE);
      assert.match(saved, /kite/i);
      ctx.measure("transcribe.rtf", ms / 1000 / ctx.state.kite.wav.durationSec);
    },
    async mcp(ctx) {
      assert.ok(ctx.state.mcpKite, "MCP speak must run first");
      const out = path.join(ctx.dir, "mcp-kite.vtt");
      const { data } = await ctx.mcp("transcribe", { inputPath: ctx.state.mcpKite, format: "vtt", outputPath: out, offline: true });
      assert.match(data.text, /kite/i, `Transcript missed "kite": ${data.text}`);
      const saved = await readFile(out, "utf8");
      assert.match(saved, /^WEBVTT/);
      assert.match(saved, VTT_RANGE);
    },
  },
  {
    cliName: "clean-audio",
    mcpName: "clean_audio",
    dependsOnModels: true, // its cli and mcp phases denoise speech made by speak
    // Bundled runtime: works on an empty cache. Checks file shape only,
    // because the synthetic voice is not real speech.
    async offline(ctx) {
      const voice = syntheticVoice(48000, 1.2);
      const { samples } = noisyTwoBursts(voice, 48000, { seed: 0xc1ea });
      const input = path.join(ctx.dir, "synthetic-noisy.wav");
      await writeFile(input, encodeWav16(samples, 48000));
      const out = path.join(ctx.dir, "synthetic-clean.wav");
      const { json } = await ctx.cli(["clean-audio", input, "-o", out, "--json"]);
      assert.equal(json.tool, "clean-audio");
      assert.equal(json.sampleRate, 48000);
      const wav = parseWav(await readWritten(json, out));
      assert.equal(wav.sampleRate, 48000);
      assert.equal(wav.channels, 1);
      assert.equal(wav.sampleCount, samples.length, "Clean Audio must keep the exact length");

      // A vowel RNNoise hears as a voice: no model, so the same input on every machine.
      // It must keep its level while the pause noise goes. The output hash in the
      // report shows whether the cleaner itself differs between machines.
      const vowel = syntheticVowel(48000, 1.2);
      const burst = noisyTwoBursts(vowel, 48000, { seed: 0xc1ea });
      const vowelIn = path.join(ctx.dir, "vowel-noisy.wav");
      await writeFile(vowelIn, encodeWav16(burst.samples, 48000));
      const vowelOut = path.join(ctx.dir, "vowel-clean.wav");
      const vowelRun = await ctx.cli(["clean-audio", vowelIn, "-o", vowelOut, "--json"]);
      const cleaned = parseWav(await readWritten(vowelRun.json, vowelOut));
      const window = [4800, vowel.length - 4800];
      const kept = rms(cleaned.samples, ...window) / rms(vowel, ...window);
      const pause = rms(cleaned.samples, ...burst.quiet) / rms(burst.samples, ...burst.quiet);
      assert.ok(kept > 0.7, `The vowel should keep its level (kept ${kept.toFixed(2)} of it)`);
      assert.ok(pause < 0.4, `Noise in the pause should drop by 60% (kept ${pause.toFixed(2)} of it)`);
      return { vowelKept: Number(kept.toFixed(3)), vowelSha256: vowelRun.json.sha256 };
    },
    async cli(ctx) {
      const { file, samples, quiet, speech: input, speechLength, kiteSha256 } = await noisySpeechWav(ctx, "noisy-speech.wav");
      const out = path.join(ctx.dir, "clean-speech.wav");
      const { json, ms } = await ctx.cli(["clean-audio", file, "-o", out, "--json"], { budget: "clean-audio.cli" });
      assert.equal(json.pauseCuts, 0);
      const wav = parseWav(await readWritten(json, out));
      assert.equal(wav.sampleCount, samples.length, "Clean Audio must keep the exact length");
      const before = rms(samples, ...quiet);
      const after = rms(wav.samples, ...quiet);
      assert.ok(after < before * 0.4, `Noise in the pause should drop by 60% (before ${before.toFixed(4)}, after ${after.toFixed(4)})`);
      const window = [4800, Math.max(14400, speechLength - 4800)];
      const speech = rms(wav.samples, ...window), spoken = rms(input, ...window);
      // The input level comes from speak on this machine, so report it with any failure.
      const seen = `rms ${speech.toFixed(4)}, input speech rms ${spoken.toFixed(4)}, speak sha256 ${kiteSha256.slice(0, 12)}`;
      assert.ok(speech > 0.02, `Speech should survive denoising (${seen})`);
      assert.ok(speech > spoken * 0.5, `Speech should keep at least half its level (${seen})`);
      ctx.measure("clean-audio.rtf", ms / 1000 / wav.durationSec);

      const shorter = path.join(ctx.dir, "clean-speech-short.wav");
      const cut = await ctx.cli(["clean-audio", file, "-o", shorter, "--shorten-pauses", "--json"]);
      assert.ok(cut.json.pauseCuts >= 1, `Expected a pause cut, got ${cut.json.pauseCuts}`);
      assert.ok(cut.json.removedSec > 0.3, `Expected > 0.3 s removed, got ${cut.json.removedSec}`);
      assert.ok(parseWav(await readWritten(cut.json, shorter)).sampleCount < samples.length);
      return { inputSpeechRms: Number(spoken.toFixed(4)), outputSpeechRms: Number(speech.toFixed(4)), speakSha256: kiteSha256 };
    },
    async mcp(ctx) {
      const { file, samples } = await noisySpeechWav(ctx, "mcp-noisy-speech.wav");
      const out = path.join(ctx.dir, "mcp-clean.wav");
      const reply = await ctx.mcp("clean_audio", { inputPath: file, outputPath: out, shortenPauses: true });
      assert.equal(reply.data.tool, "clean-audio");
      assert.ok(reply.data.pauseCuts >= 1, `Expected a pause cut, got ${reply.data.pauseCuts}`);
      const wav = parseWav(await readWritten(reply.data, out));
      assert.equal(wav.sampleRate, 48000);
      assert.ok(wav.sampleCount < samples.length);
      assertResourceLink(reply, "audio/wav");
    },
  },
  {
    cliName: "upscale",
    mcpName: "upscale",
    offlineMiss: async (ctx) => ["upscale", await mugPng(ctx), "--offline", "--json"],
    async cli(ctx) {
      const out = path.join(ctx.dir, "enlarged.png");
      const { json } = await ctx.cli(["upscale", await mugPng(ctx), "-o", out, "--offline", "--json"]);
      assert.equal(json.tool, "upscale");
      assert.equal(json.detail, 50);
      await assertEnlargedMug(ctx, await readWritten(json, out), 1536);
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-enlarged.png");
      const reply = await ctx.mcp("upscale", {
        inputPath: await mugPng(ctx), outputPath: out, width: 768, detail: 75, offline: true,
      });
      assert.equal(reply.data.detail, 75);
      await assertEnlargedMug(ctx, await readWritten(reply.data, out), 768);
      assertResourceLink(reply, "image/png");
    },
  },
  {
    cliName: "cutout",
    mcpName: "cutout",
    offlineMiss: async (ctx) => ["cutout", await mugPng(ctx), "--offline", "--json"],
    async cli(ctx) {
      const input = await mugPng(ctx);
      const out = path.join(ctx.dir, "mug-cutout.png");
      const { json } = await ctx.cli(["cutout", input, "-o", out, "--offline", "--json"], { budget: "cutout.cli" });
      assert.equal(json.tool, "cutout");
      assert.ok(json.transparentRatio > 0.05 && json.transparentRatio < 0.95, `transparentRatio ${json.transparentRatio}`);
      await assertCutout(ctx, await readWritten(json, out));

      const square = path.join(ctx.dir, "mug-square.png");
      const sq = await ctx.cli(["cutout", input, "--bg", "white", "--square", "256", "-o", square, "--offline", "--json"]);
      const img = await rgba(ctx, await readWritten(sq.json, square));
      assert.equal(img.info.width, 256);
      assert.equal(img.info.height, 256);
      for (const [x, y] of [[4, 4], [251, 4], [4, 251], [251, 251]]) {
        const [r, g, b, a] = img.at(x, y);
        assert.ok(a >= 250 && r >= 245 && g >= 245 && b >= 245, `Corner (${x},${y}) should be white, got rgba(${r},${g},${b},${a})`);
      }
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-mug.png");
      const reply = await ctx.mcp("cutout", { inputPath: await mugPng(ctx), outputPath: out, offline: true });
      await assertCutout(ctx, await readWritten(reply.data, out));
      assertResourceLink(reply, "image/png");
    },
  },
  {
    cliName: "ocr",
    mcpName: "ocr",
    offlineMiss: async (ctx) => ["ocr", await invoicePng(ctx), "--offline", "--json"],
    async cli(ctx) {
      const { json } = await ctx.cli(["ocr", await invoicePng(ctx), "--offline", "--json"], { budget: "ocr.cli" });
      assert.equal(json.tool, "ocr");
      assert.match(json.text, /alex@example\.com/i, `OCR missed the email:\n${json.text}`);
      assert.match(json.text, /SecretProject/i, `OCR missed the term:\n${json.text}`);
      assert.ok(json.lineCount >= 3 && json.lines.every((line) => line.bbox), "Lines need bounding boxes");

      // Text-layer PDF: OCR when Poppler is installed, text extraction otherwise.
      const pdf = await ctx.cli(["ocr", await invoicePdf(ctx), "--offline", "--json"]);
      assert.match(pdf.json.text, /alex@example\.com/i, `PDF OCR missed the email:\n${pdf.json.text}`);
    },
    async mcp(ctx) {
      const { data } = await ctx.mcp("ocr", { inputPath: await invoicePng(ctx), offline: true });
      assert.match(data.text, /alex@example\.com/i, `OCR missed the email:\n${data.text}`);
    },
  },
  {
    cliName: "redact",
    mcpName: "redact",
    offlineMiss: async (ctx) => ["redact", await invoicePng(ctx), "--offline", "--json"],
    async offline(ctx) {
      const { json } = await ctx.cli(["redact", "--text", `Email ${EMAIL} or call ${PHONE} about ${TERM}`, "--terms", TERM, "--json"], {
        budget: "redact.text.cli",
      });
      assert.equal(json.mode, "text");
      assert.equal(json.maskCount, 3);
      for (const secret of [EMAIL, PHONE, TERM]) assert.ok(!json.redactedText.includes(secret), `${secret} survived text redaction`);
      assert.match(json.redactedText, /^Email .+ or call .+ about .+$/);
    },
    async cli(ctx) {
      const input = await invoicePng(ctx);
      assert.ok((await ctx.sharp(input).metadata()).exif, "Fixture should carry EXIF before redaction");
      const out = path.join(ctx.dir, "invoice-redacted.png");
      const { json } = await ctx.cli(["redact", input, "--terms", TERM, "-o", out, "--offline", "--json"], { budget: "redact.image.cli" });
      assert.equal(json.mode, "image");
      assert.equal(json.metadataStripped, true);
      const bytes = await readWritten(json, out);
      assert.equal((await ctx.sharp(bytes).metadata()).exif, undefined, "EXIF survived redaction");
      await assertMasksAreSolid(ctx, bytes, json.boxes);
      const reread = await ctx.cli(["ocr", out, "--offline", "--json"]);
      for (const secret of [/alex@example\.com/i, /SecretProject/i]) {
        assert.ok(!secret.test(reread.json.text), `Re-OCR of the redacted PNG still finds ${secret}:\n${reread.json.text}`);
      }

      const pdfOut = path.join(ctx.dir, "invoice-redacted.pdf");
      const pdf = await ctx.cli(["redact", input, "--terms", TERM, "-o", pdfOut, "--offline", "--json"]);
      const pdfBytes = await readWritten(pdf.json, pdfOut);
      assert.equal(pdfBytes.subarray(0, 5).toString("latin1"), "%PDF-");
      assert.ok(!pdfBytes.includes(Buffer.from(EMAIL)), "Flattened PDF still contains the email as text");
      const doc = await ctx.pdfLib.PDFDocument.load(pdfBytes);
      assert.equal(doc.getPageCount(), 1);
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-redacted.png");
      const reply = await ctx.mcp("redact", { inputPath: await invoicePng(ctx), outputPath: out, terms: [TERM], offline: true });
      assert.equal(reply.data.mode, "image");
      await assertMasksAreSolid(ctx, await readWritten(reply.data, out), reply.data.boxes);
      assertResourceLink(reply, "image/png");
      const reread = await ctx.mcp("ocr", { inputPath: out, offline: true });
      assert.ok(!/alex@example\.com/i.test(reread.data.text), `Re-OCR still finds the email:\n${reread.data.text}`);

      const text = await ctx.mcp("redact", { text: `Call ${PHONE}` });
      assert.equal(text.data.mode, "text");
      assert.ok(!text.data.redactedText.includes(PHONE), "Phone survived MCP text redaction");
    },
  },
  {
    cliName: "youtube",
    mcpName: "youtube_transcript",
    // Pasted captions only: fetching from YouTube is a third-party network
    // call and is covered by mocked tests in packages/tooldrawer/test/e2e.test.mjs.
    async offline(ctx) {
      const paste = path.join(ctx.dir, "captions.txt");
      await writeFile(paste, "0:00 Welcome to the workshop.\n0:04 Today we sail a red kite.\n0:09 Everything stays local.\n");
      const out = path.join(ctx.dir, "captions.srt");
      const { json } = await ctx.cli(["youtube", "--paste-file", paste, "--format", "srt", "-o", out, "--json"], { budget: "youtube.paste.cli" });
      assert.equal(json.tool, "youtube");
      assert.equal(json.cueCount, 3);
      assert.deepEqual(json.cues.map((cue) => cue.ms), [0, 4000, 9000]);
      const saved = await readFile(out, "utf8");
      assert.equal(saved, json.srt);
      assert.match(saved, /00:00:04,000\s+-->\s+00:00:09,000\r?\nToday we sail a red kite\./);

      const plain = await ctx.cli(["youtube", "--paste-file", paste, "--no-timestamps", "--json"]);
      assert.ok(!/\d:\d\d/.test(plain.json.text), `--no-timestamps left time codes:\n${plain.json.text}`);
      assert.match(plain.json.text, /red kite/);
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-captions.vtt");
      const { data } = await ctx.mcp("youtube_transcript", {
        paste: "0:00 Welcome to MCP captions.\n0:05 Nothing leaves this machine.",
        format: "vtt",
        outputPath: out,
      });
      assert.equal(data.cueCount, 2);
      const saved = await readFile(out, "utf8");
      assert.match(saved, /^WEBVTT/);
      assert.match(saved, /00:00:00\.000\s+-->\s+00:00:05\.000/);
    },
  },
  {
    cliName: "convert-image",
    mcpName: "convert_image",
    // Bundled (sharp): no model download.
    async offline(ctx) {
      const input = await gpsJpeg(ctx);
      const original = sha256Hex(await readFile(input));
      const out = path.join(ctx.dir, "photo-small.webp");
      const { json } = await ctx.cli(["convert-image", input, "--format", "webp", "--width", "240", "-o", out, "--json"], { budget: "convert-image.cli" });
      assert.equal(json.tool, "convert-image");
      assert.equal(json.removedGps, true);
      assert.equal(json.metadataStripped, true);
      await assertConvertedPhoto(ctx, await readWritten(json, out), { format: "webp", width: 240, height: 320 });
      assert.equal(sha256Hex(await readFile(input)), original, "The original file changed");
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-photo.png");
      const reply = await ctx.mcp("convert_image", { inputPath: await gpsJpeg(ctx), outputPath: out });
      assert.equal(reply.data.removedGps, true);
      await assertConvertedPhoto(ctx, await readWritten(reply.data, out), { format: "png", width: 480, height: 640 });
      assertResourceLink(reply, "image/png");
    },
  },
  {
    cliName: "image-info",
    mcpName: "image_info",
    // Reports which private metadata exists without printing the values.
    async offline(ctx) {
      const { json, stdout } = await ctx.cli(["image-info", await gpsJpeg(ctx), "--json"], { budget: "image-info.cli" });
      assert.equal(json.format, "jpeg");
      assert.equal(json.width, 480, "Width should be reported after EXIF rotation");
      assert.equal(json.height, 640);
      assert.equal(json.hasGps, true);
      assert.ok(!stdout.includes(CAMERA) && !stdout.includes("51/1"), "image-info printed private metadata values");
    },
    async mcp(ctx) {
      const { data, result } = await ctx.mcp("image_info", { inputPath: await gpsJpeg(ctx) });
      assert.equal(data.hasGps, true);
      assert.ok(!JSON.stringify(result).includes(CAMERA), "image_info returned private metadata values");
    },
  },
]);
