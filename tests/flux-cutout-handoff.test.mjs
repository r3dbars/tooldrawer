import test from "node:test";
import assert from "node:assert/strict";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { cutoutHandoff } from "../src/tools/flux-cutout-handoff.js";

function image(width = 32, height = 16) {
  const pixels = Buffer.alloc(width * height * 4, Buffer.from([25, 70, 140, 255]));
  return new Blob([encodePng(width, height, pixels)], { type: "image/png" });
}

test("Background Remover gets one original File, even above the upscaler pixel limit", async () => {
  const png = image(1024, 1024);
  const calls = [];
  const click = cutoutHandoff((...args) => { calls.push(args); }, () => png);
  assert.equal(calls.length, 0);
  assert.deepEqual(await Promise.all([click(), click()]), [true, false]);
  assert.equal(calls.length, 1);
  const [[id, file]] = calls;
  assert.equal(id, "cutout");
  assert.equal(calls[0].length, 2);
  assert.ok(file instanceof File);
  assert.equal(file.name, "tooldrawer-image.png");
  assert.equal(file.type, "image/png");
  assert.deepEqual(await file.bytes(), await png.bytes());
  const decoded = parsePng(Buffer.from(await file.bytes()));
  assert.deepEqual([decoded.width, decoded.height], [1024, 1024]);
});

test("a missing host, unavailable result or changed panel cannot switch tools", async () => {
  const png = image();
  assert.equal(await cutoutHandoff(null, () => png)(), false);
  let current = null;
  let calls = 0;
  const click = cutoutHandoff(() => { calls++; }, () => current);
  assert.equal(await click(), false);
  for (const next of [null, image()]) {
    current = png;
    const pending = click();
    current = next;
    assert.equal(await pending, false);
  }
  assert.equal(calls, 0);
  assert.equal(await click(), true);
  assert.equal(calls, 1);
});

test("empty, mislabeled and incomplete outputs stay in the generator", async () => {
  const png = image();
  let calls = 0, errors = 0;
  for (const bad of [new Blob([], { type: "image/png" }), png.slice(0, png.size, "image/jpeg"),
    new Blob([new Uint8Array(100)], { type: "image/png" }), png.slice(0, -1, "image/png")]) {
    const click = cutoutHandoff(() => { calls++; }, () => bad, () => { errors++; });
    assert.equal(await click(), false);
  }
  assert.equal(calls, 0);
  assert.equal(errors, 4);
});

test("a failed switch leaves the same PNG available for retry", async () => {
  const png = image();
  const files = [];
  let errors = 0;
  const click = cutoutHandoff((id, file) => {
    files.push(file);
    if (files.length === 1) throw new Error("Unavailable");
    if (files.length === 2) return Promise.reject(new Error("Unavailable"));
    if (files.length === 3) return false;
  }, () => png, () => { errors++; });
  assert.equal(await click(), false);
  assert.equal(await click(), false);
  assert.equal(await click(), false);
  assert.equal(await click(), true);
  assert.equal(errors, 3);
  assert.equal(files.length, 4);
  for (const file of files) assert.deepEqual(await file.bytes(), await png.bytes());
});
