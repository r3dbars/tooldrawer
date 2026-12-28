import test from "node:test";
import assert from "node:assert/strict";
import { HEIC_RED } from "./fixtures/heic-red.mjs";
import { heifGrid, heifHeader, heifTileGrid, heifWithIdat, withIrot } from "./heif-build.mjs";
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
  assert.deepEqual(still.nclx, { primaries: 2, transfer: 2, matrix: 6, fullRange: true });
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
  assert.equal(still.nclx, undefined);
  assert.deepEqual(still.tiles[0].sample, sample);
  assert.equal(still.transforms.find((t) => t.type === "irot").value, 180);
});

test("HEIC clean aperture removes encoder padding before the size check and in transform order", () => {
  // An odd-sized image padded on the right and bottom has a centre offset of
  // half a pixel in each direction. Its 802 × 750 coded area exceeds 600,000.
  const clap = [801, 1, 749, 1, -4194304, 8388608, -1, 2];
  const bytes = heifWithIdat({ width: 802, height: 750, rotation: 90, clap });
  const still = parseHevcStill(bytes);
  assert.deepEqual([still.width, still.height], [802, 750]);
  assert.deepEqual(still.transforms, [
    { type: "clap", left: 0, top: 0, width: 801, height: 749 },
    { type: "irot", value: 90 },
  ]);
  assert.deepEqual(imageSize(bytes), { width: 749, height: 801 });
  assert.deepEqual(sizeAfter(still.width, still.height, still.transforms), heifDisplaySize(bytes));
  const rotated = heifWithIdat({ rotation: 90, rotateFirst: true, clap: [44, 2, 31, 1, 1, 1, 1, 2] });
  assert.deepEqual(parseHevcStill(rotated).transforms, [
    { type: "irot", value: 90 },
    { type: "clap", left: 2, top: 1, width: 22, height: 31 },
  ]);
  assert.deepEqual(heifDisplaySize(rotated), { width: 22, height: 31 });
});

test("unsupported or malformed HEIC crop rectangles are never guessed", () => {
  for (const clap of [
    [30, 1, 24, 1, 0, 1], [30, 0, 24, 1, 0, 1, 0, 1], [30, 1, 24, 1, 0, 1, 0, 0],
    [0, 1, 24, 1, 0, 1, 0, 1], [33, 1, 24, 1, 0, 1, 0, 1], [30, 1, 24, 1, -2, 1, 0, 1],
    [30, 1, 24, 1, 0, 1, 1, 1], [31, 1, 24, 1, 0, 1, 0, 1], [61, 2, 24, 1, 0, 1, 0, 1],
  ]) {
    const bytes = heifWithIdat({ clap });
    assert.equal(heifDisplaySize(bytes), null);
    assert.equal(parseHevcStill(bytes), null);
  }
});

test("only the still's own nclx property supplies its matrix and range", () => {
  const bytes = HEIC_RED.slice();
  const pos = Buffer.from(bytes).indexOf("nclx");
  assert.ok(pos > 0);
  bytes[pos + 9] = 1;
  bytes[pos + 10] = 0x01;
  assert.deepEqual(parseHevcStill(bytes).nclx, { primaries: 2, transfer: 2, matrix: 1, fullRange: false });
  bytes.set(Buffer.from("prof"), pos);
  assert.equal(parseHevcStill(bytes).nclx, undefined);
});

test("a tiled HEIC may crop its outer edge but cannot leave part of the photo blank", () => {
  const [tile] = parseHevcStill(HEIC_RED).tiles;
  const still = parseHevcStill(heifTileGrid(tile, { width: 580 }));
  assert.deepEqual([still.width, still.height], [580, 200]);
  assert.deepEqual(still.tiles.map(t => [t.x, t.y]), [[0, 0], [300, 0]]);
  assert.equal(parseHevcStill(heifTileGrid(tile, { count: 1 })), null, "missing right tile");
  assert.equal(parseHevcStill(heifTileGrid(tile, { width: 601 })), null, "tiles do not cover the declared width");
});

test("JPEG and truncated HEIC are not stills", () => {
  assert.equal(heifDisplaySize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), null);
  assert.equal(parseHevcStill(HEIC_RED.subarray(0, 24)), null);
  assert.equal(shouldDecodeHevc(HEIC_RED, { name: "photo.jpg" }), true);
  assert.equal(shouldDecodeHevc(new Uint8Array([0xff, 0xd8]), { name: "photo.jpg" }), false);
  assert.equal(shouldDecodeHevc(new Uint8Array(8), { name: "IMG_0001.HEIC", type: "image/heic" }), true);
});

test("a 48 megapixel photo and a panorama keep every tile", () => {
  const photo = parseHevcStill(heifGrid({ rows: 7, cols: 13, width: 8064, height: 6048 }));
  assert.equal(photo.tiles.length, 91);
  assert.deepEqual([photo.tiles[90].x, photo.tiles[90].y], [12 * 640, 6 * 896]);
  const panorama = parseHevcStill(heifGrid({ rows: 8, cols: 32, tile: [512, 512], width: 16382, height: 3900 }));
  assert.equal(panorama.tiles.length, 256);
  assert.equal(parseHevcStill(heifGrid({ rows: 40, cols: 40, width: 100, height: 100 })), null);
});

test("Display P3 is read from the photo or from its tiles", () => {
  const p3 = (options) => parseHevcStill(heifGrid({ rows: 1, cols: 2, width: 1280, height: 896, ...options })).p3;
  assert.equal(p3({ profile: "Display P3" }), true);
  assert.equal(p3({ profile: "Display P3", profileOn: "tile" }), true);
  assert.equal(p3({ profile: "DCI-P3 D65 Gamut with sRGB Transfer" }), true);
  assert.equal(p3({ profile: "sRGB IEC61966-2.1" }), false);
  assert.equal(p3({}), false);
});
