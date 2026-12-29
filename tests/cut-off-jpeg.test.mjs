import test from "node:test";
import assert from "node:assert/strict";
import { incompleteImage } from "../src/tools/image-copy.js";

test("a thumbnail in a JPEG header cannot stand in for the full picture", async () => {
  const thumbnail = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const header = Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 6);
  const scan = Uint8Array.of(0xff, 0xda, 0, 2, 1, 0xff, 0, 0xd9);
  // The outer end marker straddles two reads. Extra data comes after it.
  const photo = new Blob([header, thumbnail, scan, new Uint8Array(65535 - 16), Uint8Array.of(0xff, 0xd9)]);
  assert.equal(await incompleteImage(photo), null);
  assert.equal(await incompleteImage(new Blob([photo, "trailer"])), null);
  for (const at of [3, 5, 9, 12, 18, 65535, photo.size - 1]) {
    assert.equal(await incompleteImage(photo.slice(0, at)), "JPEG", String(at));
  }
});

// The decoder checks the pixels. Here only the markers and lengths matter.
const start = Uint8Array.of(0xff, 0xd8);
const end = Uint8Array.of(0xff, 0xd9);
const app = Uint8Array.of(0xff, 0xe1, 0, 8, 0xff, 0xd8, 1, 2, 0xff, 0xd9);
const scan = Uint8Array.of(0xff, 0xda, 0, 4, 1, 2, 3, 0xff, 0, 0xd9, 4, 0xff, 0xd0, 5);

test("a JPEG with extra data after its last scan is complete", async () => {
  for (const parts of [
    [start, app, scan, end],
    [start, app, scan, scan, end, "notes"],
    [start, scan, new Uint8Array(65535 - scan.length), end, "notes"],
    [start, scan, new Uint8Array(65534 - scan.length), app, scan, end, "notes"],
  ]) assert.equal(await incompleteImage(new Blob(parts)), null);
});

test("a thumbnail, stuffed byte or partial final scan cannot finish the main JPEG", async () => {
  for (const tail of [scan, new Blob([scan, scan, new Uint8Array(200000)]), Uint8Array.of(0xff, 0xda, 0), Uint8Array.of(0xff)])
    assert.equal(await incompleteImage(new Blob([start, app, tail])), "JPEG");
  for (const part of ["", "GIF89a", Uint8Array.of(0xff, 0x00)]) assert.notEqual(await incompleteImage(new Blob([part])), "JPEG");
});

test("a normal JPEG needs only its first bytes and last marker, and a partial one uses bounded reads", async () => {
  for (const complete of [true, false]) {
    const jpeg = new Blob([start, app, scan, new Uint8Array(300000), complete ? end : ""]);
    let read = 0, largest = 0;
    const file = { size: jpeg.size, slice(from, to) {
      const part = jpeg.slice(from, to);
      read += part.size;
      largest = Math.max(largest, part.size);
      return part;
    } };
    assert.equal(await incompleteImage(file), complete ? null : "JPEG");
    if (complete) assert.equal(read, 14);
    assert.ok(largest <= 65536);
  }
});
