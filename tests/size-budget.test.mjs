// Byte budgets for what visitors download. Limits sit about 15% above the
// December 2026 build (npm run build:ui). Raise one only with the reason in the
// commit message; a smaller build is always fine.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { withBuildFiles } from "./build-output.mjs";
import { measurePage, workerFetcher } from "../scripts/loop/page-bytes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generatedPath = path.join(root, "src/worker/html.generated.js");
const gzip = text => gzipSync(text).length;
const kb = n => (n / 1024).toFixed(1) + " KB";

test("generated bundle stays inside its size budget", { skip: !fs.existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const gen = withBuildFiles(await import("../src/worker/html.generated.js"));

  // The Worker parses this module on every cold start. Chunks and versioned
  // scripts and styles are static files in public/, so only the chat
  // resources and page templates stay inline.
  const total = fs.statSync(generatedPath).size;
  // Raised from 1,140,000 to 1,170,000 after adding find-moments, identify-speakers and remove-music stubs.
  assert.ok(total < 1_170_000, `html.generated.js is ${kb(total)}, over the 1,170,000 byte budget`);

  // The streaming demuxer/decoder (Mediabunny) is only fetched after a
  // long file is chosen. Keep the ordinary chunk budget intact, and cap
  // both the transfer and parse sizes of this one optional dependency.
  const chunks = Object.entries(gen.CHUNKS);
  const decoders = chunks.filter(([name, code]) => name.startsWith("/chunk-") && /export\{[^}]* as longClean[},]/.test(code));
  assert.equal(decoders.length, 1);
  const [decoder, source] = decoders[0];
  assert.ok(Buffer.byteLength(source) < 420_000 && gzip(source) < 115_000, "long audio decoder exceeds budget");
  assert.ok(chunks.some(([, code]) => code.includes('import(".' + decoder + '")')), "decoder must load on demand");
  // HEVC stills: parse HEIF with the photo tools, then load WebCodecs only after
  // a HEIC file is chosen. People who never open one should not download it.
  const heic = chunks.filter(([, code]) => code.includes("This browser cannot read HEIC photos"));
  assert.equal(heic.length, 1, "HEIC WebCodecs decoder should be one chunk");
  const [heicName, heicSource] = heic[0];
  assert.ok(heicName.startsWith("/chunk-"), `${heicName} should be a lazy chunk`);
  assert.ok(gzip(heicSource) < 8_000, `HEIC decoder is ${kb(gzip(heicSource))} gzipped, over 8 KB`);
  assert.ok(chunks.some(([, code]) => code.includes('import(".' + heicName + '")')), "HEIC decoder must load on demand");
  for (const [name, code] of chunks) {
    if (name === decoder) continue;
    if (name.startsWith("/clean-local-")) {
      assert.ok(Buffer.byteLength(code) < 440_000 && gzip(code) < 125_000, "chat decoder exceeds budget");
      continue;
    }
    // The video editor with its media reader and writer, fetched after a
    // video is chosen (scripts/edit-video-asset.mjs). One file holds Edit Video
    // and Reframe Video, so both share a single copy of Mediabunny. Measured at
    // 641 KB, 181 KB gzipped, with both tools (December 22, 2026). The limits
    // leave about 15% above that.
    if (name.startsWith("/edit-video-local-")) {
      assert.ok(Buffer.byteLength(code) < 740_000 && gzip(code) < 210_000, `video editor is ${kb(Buffer.byteLength(code))}, ${kb(gzip(code))} gzipped, over budget`);
      continue;
    }
    if (name.startsWith("/media-tools-local-")) {
      assert.ok(Buffer.byteLength(code) < 700_000 && gzip(code) < 200_000, `media tools bundle is ${kb(Buffer.byteLength(code))}, ${kb(gzip(code))} gzipped, over budget`);
      continue;
    }
    const bytes = Buffer.byteLength(code);
    assert.ok(bytes < 119_000, `${name} is ${kb(bytes)}, over the 119,000 byte chunk budget`);
  }

  // The homepage script and the shared script of the text pages.
  const viewer = chunks.find(([, code]) => /\bas mountDiagnostics\b/.test(code))?.[0];
  for (const [file, limit] of [["/start.js", 38_500], ["/pages.js", 26_000]]) {
    const { data } = gen.ASSETS[file];
    assert.ok(data.includes(`import("${viewer}")`), `${file} must load the diagnostics viewer on demand`);
    assert.ok(gzip(data) < limit, `${file} is ${kb(gzip(data))} gzipped, over the ${limit} byte budget`);
  }
});

// The page, styles and scripts a visitor downloads before choosing a file.
// scripts/loop/page-bytes.mjs prints the same numbers.
test("each page's first load stays inside its size budget", { skip: !fs.existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const fetcher = await workerFetcher();
  for (const [page, limit] of Object.entries({
    "/": 54_000, "/voice": 135_000, "/transcribe": 118_000,
    "/clean-audio": 99_000, "/cutout": 99_000, "/upscale": 99_000, "/remove-background": 100_000, "/edit-video": 99_000,
    "/reframe-video": 99_000, "/find-moments": 99_000, "/identify-speakers": 99_000, "/remove-music": 99_000,
  })) {
    const { total } = await measurePage(page, fetcher);
    assert.ok(total < limit, `${page} first load is ${kb(total)} gzipped, over the ${limit} byte budget`);
  }
});

// Sample and card images are fetched on first use or on the home page.
// Each budget sits about 15% above the re-encoded file.
test("sample and card images stay inside their size budget", () => {
  const budgets = {
    "art/drawer.webp": 73_000,
    "art/minimal/share.jpg": 50_000,
    "examples/studio.webp": 60_000,
    "examples/dial.webp": 64_000,
    "examples/podcast.webp": 83_000,
    "examples/macaw-3x.webp": 64_000,
    "examples/daisy.png": 79_000,
  };
  for (const [file, limit] of Object.entries(budgets)) {
    const size = fs.statSync(path.join(root, "public", file)).size;
    assert.ok(size < limit, `public/${file} is ${kb(size)}, over the ${limit} byte budget`);
  }
});

test("social preview points at the JPEG share image", async () => {
  const { shareImage } = await import("../src/brand.js");
  const file = shareImage.split("?")[0];
  assert.match(file, /\.jpg$/);
  const bytes = fs.readFileSync(path.join(root, "public", file));
  assert.equal(bytes.subarray(0, 3).toString("hex"), "ffd8ff", "share image should be a JPEG");
  // 1200 x 630 is the size social cards expect.
  let i = 2;
  while (i < bytes.length) {
    const marker = bytes[i + 1];
    const length = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2) {
      assert.deepEqual([bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)], [1200, 630]);
      return;
    }
    i += 2 + length;
  }
  assert.fail("share image has no frame header");
});
