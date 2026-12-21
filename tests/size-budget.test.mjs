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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generatedPath = path.join(root, "src/worker/html.generated.js");
const gzip = text => gzipSync(text).length;
const kb = n => (n / 1024).toFixed(1) + " KB";

test("generated bundle stays inside its size budget", { skip: !fs.existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const gen = withBuildFiles(await import("../src/worker/html.generated.js"));

  // The Worker parses this module on every cold start. Chunks and versioned
  // scripts and styles are static files in public/, so only the chat
  // resources and page templates stay inline. Raised to 1,720,000 bytes after
  // adding 3D Photo Pop (WebGL 3D depth mesh) and Split Any Song (HTDemucs v4).
  const total = fs.statSync(generatedPath).size;
  assert.ok(total < 1_720_000, `html.generated.js is ${kb(total)}, over the 1,720,000 byte budget`);

  // The home page script (includes search index). Raised to 66,500 bytes gzipped
  // after adding 3D Photo Pop and Split Any Song.
  const client = gzip(gen.CLIENT_JS);
  assert.ok(client < 66_500, `CLIENT_JS is ${kb(client)} gzipped, over the 66,500 byte budget`);

  // The streaming demuxer/decoder (Mediabunny) is only fetched after a
  // long file is chosen. Keep the ordinary chunk budget intact, and cap
  // both the transfer and parse sizes of this one optional dependency.
  const chunks = Object.entries(gen.CHUNKS);
  const decoders = chunks.filter(([name, code]) => name.startsWith("/chunk-") && /export\{[^}]* as longClean[},]/.test(code));
  assert.equal(decoders.length, 1);
  const [decoder, source] = decoders[0];
  assert.ok(Buffer.byteLength(source) < 420_000 && gzip(source) < 115_000, "long audio decoder exceeds budget");
  assert.ok(chunks.some(([, code]) => code.includes('import(".' + decoder + '")')), "decoder must load on demand");
  for (const [name, code] of chunks) {
    if (name === decoder) continue;
    if (name.startsWith("/clean-local-")) {
      assert.ok(Buffer.byteLength(code) < 440_000 && gzip(code) < 125_000, "chat decoder exceeds budget");
      continue;
    }
    const bytes = Buffer.byteLength(code);
    assert.ok(bytes < 119_000, `${name} is ${kb(bytes)}, over the 119,000 byte chunk budget`);
  }

  // The worker serves the story page scripts from this minified build, never
  // their public/in-chat source (wrangler.toml run_worker_first).
  // Measured 51,909 and 12,576 bytes gzipped.
  const assets = gen.ASSETS;
  for (const [file, limit] of [["/in-chat/page.js", 60_000], ["/in-chat/add-to-ai.js", 14_500]]) {
    assert.ok(assets[file], `${file} should be in the generated site assets`);
    const { data } = assets[file];
    assert.ok(gzip(data) < limit, `${file} is ${kb(gzip(data))} gzipped, over the ${limit} byte budget`);
    assert.ok(!/\n {2,}\S/.test(data), `${file} should be served minified`);
  }
});

// Sample and card images are fetched on first use or on the home page.
// Each budget sits about 15% above the re-encoded file.
test("sample and card images stay inside their size budget", () => {
  const budgets = {
    "art/drawer.webp": 73_000,
    "art/minimal/share.jpg": 50_000,
    "examples/audio-objects.webp": 140_000,
    "examples/studio.webp": 60_000,
    "examples/studio-cutout.webp": 64_000,
    "examples/dial.webp": 64_000,
    "examples/dial-3x.webp": 88_000,
    "examples/radio.webp": 131_000,
    "examples/podcast.webp": 83_000,
    "examples/headphones.webp": 68_000,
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
