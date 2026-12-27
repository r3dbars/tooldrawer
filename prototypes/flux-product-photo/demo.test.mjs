import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32, inflateSync } from "node:zlib";
import { fixture } from "./demo.mjs";

// Independent reader for the fixture encoder's single-IDAT, unfiltered RGBA format.
function reopen(bytes) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  let offset = 8;
  function chunk(name) {
    const length = bytes.readUInt32BE(offset);
    const start = offset + 4;
    const end = start + 4 + length;
    assert.equal(bytes.toString("ascii", start, start + 4), name);
    assert.equal(crc32(bytes.subarray(start, end)), bytes.readUInt32BE(end));
    offset = end + 4;
    return bytes.subarray(start + 4, end);
  }
  const header = chunk("IHDR");
  assert.equal(header.readUInt32BE(0), 512);
  assert.equal(header.readUInt32BE(4), 512);
  assert.deepEqual([...header.subarray(8)], [8, 6, 0, 0, 0]);
  const raw = inflateSync(chunk("IDAT"));
  assert.equal(chunk("IEND").length, 0);
  assert.equal(offset, bytes.length);
  assert.equal(raw.length, 512 * 2049);
  const pixels = Buffer.alloc(512 * 2048);
  for (let y = 0; y < 512; y++) {
    const start = y * 2049;
    assert.equal(raw[start], 0);
    pixels.set(raw.subarray(start + 1, start + 2049), y * 2048);
  }
  return pixels;
}

test("standalone sample previews and saves the same reopened PNG", async t => {
  const root = await mkdtemp(join(tmpdir(), "product-photo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "example");
  const run = () => execFileSync(process.execPath, ["demo.mjs", dir], {
    cwd: new URL(".", import.meta.url), encoding: "utf8", stdio: "pipe",
  });
  const receipt = JSON.parse(run());
  assert.equal(receipt.fixture, true);
  assert.equal(receipt.upscaleEligible, true);
  assert.throws(run, /EEXIST/);
  const html = await readFile(receipt.review, "utf8");
  const original = await readFile(join(dir, "photo.png"));
  const product = await readFile(receipt.output);
  const links = [...html.matchAll(/(?:src|href)="data:image\/png;base64,([^"]+)"/g)];
  assert.deepEqual(links.map(m => Buffer.from(m[1], "base64")), [original, product, product]);
  assert.match(html, /download="product-photo.png"/);
  const { photo, subject, scene } = fixture();
  assert.deepEqual(reopen(original), Buffer.from(photo.data));
  const pixels = reopen(product);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = subject.data[i + 3] / 255;
    assert.equal(pixels[i + 3], 255);
    for (let j = i; j < i + 3; j++) {
      const expected = scene.data[j] + alpha * (subject.data[j] - scene.data[j]);
      assert.equal(pixels[j], Math.round(expected));
    }
  }
  const label = Array.from({ length: 160 }, (_, x) => {
    const i = (250 * 512 + 176 + x) * 4;
    return pixels[i + 2] > pixels[i] ? "B" : ".";
  }).join("");
  assert.equal(label.match(/B+/g).length, 4);
});
