// One synthetic input and the same on-disk proof for both packed install paths.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function makeMug(sharp) {
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
    <rect width="256" height="256" fill="white"/>
    <path d="M176 92 C238 92 238 176 176 176" fill="none" stroke="#184a88" stroke-width="16"/>
    <rect x="60" y="72" width="124" height="132" rx="20" fill="#184a88"/>
    <ellipse cx="122" cy="78" rx="62" ry="14" fill="#09274b"/></svg>`)).png().toBuffer();
}

export async function verifyMug(sharp, path, receipt, solid) {
  const png = readFileSync(path);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.tool, "cutout");
  assert.equal(receipt.path, path);
  assert.equal(receipt.cachedModel, !solid);
  assert.equal(receipt.bytes, png.length);
  assert.equal(receipt.sha256, createHash("sha256").update(png).digest("hex"));
  const { format, width, height, channels } = await sharp(png).metadata();
  assert.deepEqual([format, width, height, channels], ["png", 256, 256, 4]);
  const pixels = await sharp(png).raw().toBuffer();
  // Solid mode removes only pixels connected to the outside of the artwork.
  const handle = (134 * width + 200) * 4;
  if (solid) assert.deepEqual([...pixels.subarray(handle, handle + 4)], [255, 255, 255, 255], "Lost the enclosed handle color");
  let clear = 0, opaque = 0;
  for (let i = 0; i < width * height; i++) {
    const x = i % width, y = Math.floor(i / width), a = pixels[i * 4 + 3];
    if (a === 0) clear++;
    if (a === 255) opaque++;
    if (x < 24 || x >= 232 || y < 24 || y >= 232) assert.equal(a, 0);
    if (x >= 96 && x < 160 && y >= 112 && y < 176) {
      assert.deepEqual([...pixels.subarray(i * 4, i * 4 + 4)], [24, 74, 136, 255]);
    }
  }
  assert.ok(clear > 30000 && opaque > 12000);
  return { bytes: png.length, sha256: receipt.sha256, clear, opaque };
}
