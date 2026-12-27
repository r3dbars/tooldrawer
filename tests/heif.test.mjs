import test from "node:test";
import assert from "node:assert/strict";
import { HEIC_RED } from "./fixtures/heic-red.mjs";
import { heifHeader, heifWithIdat, withIrot } from "./heif-build.mjs";
import {
  annexB, heifBrand, heifDisplaySize, hevcCodec, looksLikeHeif, parseHevcStill, shouldDecodeHevc, sizeAfter,
} from "../src/tools/heif.js";
import { imageSize } from "../src/tools/local-vision.js";

test("the red HEIC fixture is a 300 × 200 HEVC still", () => {
  assert.equal(heifBrand(HEIC_RED), "heic");
  assert.equal(looksLikeHeif(HEIC_RED), true);
  assert.deepEqual(heifDisplaySize(HEIC_RED), { width: 300, height: 200 });
  assert.deepEqual(imageSize(HEIC_RED), { width: 300, height: 200 });
  const still = parseHevcStill(HEIC_RED);
  assert.ok(still);
  assert.equal(still.tiles.length, 1);
  assert.equal(still.width, 300);
  assert.equal(still.height, 200);
  assert.deepEqual(still.transforms.filter((t) => t.type === "irot"), [{ type: "irot", value: 0 }]);
  assert.ok(still.tiles[0].hvcC.length >= 23);
  assert.ok(still.tiles[0].sample.length > 0);
  assert.match(hevcCodec(still.tiles[0].hvcC), /^hvc1\./);
  const raw = annexB(still.tiles[0].hvcC, still.tiles[0].sample);
  assert.ok(raw.length > 4);
  assert.deepEqual([...raw.subarray(0, 4)], [0, 0, 0, 1]);
});

test("irot swaps the size a rotated HEIC is seen at", () => {
  const turned = withIrot(HEIC_RED, 1);
  assert.deepEqual(heifDisplaySize(turned), { width: 200, height: 300 });
  assert.deepEqual(imageSize(turned), { width: 200, height: 300 });
  assert.deepEqual(sizeAfter(300, 200, [{ type: "irot", value: 90 }]), { width: 200, height: 300 });
  const still = parseHevcStill(turned);
  assert.equal(still.transforms.find((t) => t.type === "irot").value, 90);
});

test("heifDisplaySize reads ispe from a synthetic header without HEVC bytes", () => {
  const bytes = heifHeader({ width: 4032, height: 3024, rotation: 90 });
  assert.deepEqual(heifDisplaySize(bytes), { width: 3024, height: 4032 });
  assert.deepEqual(imageSize(bytes), { width: 3024, height: 4032 });
});

test("parseHevcStill reads a sample stored in idat", () => {
  const sample = new Uint8Array([0, 0, 0, 4, 0x26, 1, 0, 1]);
  const bytes = heifWithIdat({ width: 32, height: 24, rotation: 180, sample });
  const still = parseHevcStill(bytes);
  assert.ok(still);
  assert.equal(still.width, 32);
  assert.equal(still.height, 24);
  assert.deepEqual(still.tiles[0].sample, sample);
  assert.equal(still.transforms.find((t) => t.type === "irot").value, 180);
});

test("JPEG and truncated HEIC are not stills", () => {
  assert.equal(heifDisplaySize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), null);
  assert.equal(parseHevcStill(HEIC_RED.subarray(0, 24)), null);
  assert.equal(shouldDecodeHevc(HEIC_RED, { name: "photo.jpg" }), true);
  assert.equal(shouldDecodeHevc(new Uint8Array([0xff, 0xd8]), { name: "photo.jpg" }), false);
  assert.equal(shouldDecodeHevc(new Uint8Array(8), { name: "IMG_0001.HEIC", type: "image/heic" }), true);
});
