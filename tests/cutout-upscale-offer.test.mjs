import { test } from "node:test";
import assert from "node:assert/strict";
import { upscaleOffer, upscalePixels } from "../src/tools/local-vision.js";

// Background Remover offers "Upscale transparent PNG" only when the upscaler
// would not shrink the cutout first: at most 1,024 px on the long side.
test("cutout offers the upscaler only up to 1,024 px on the long side", () => {
  for (const [w, h] of [[1025, 400], [400, 1025], [1600, 1200], [3024, 4032], [4096, 2731]])
    assert.equal(upscaleOffer(w, h), null, `${w} x ${h} is not offered`);
  assert.deepEqual(upscaleOffer(360, 270), { scale: 1, w: 360, h: 270 });
  assert.deepEqual(upscaleOffer(1024, 400), { scale: 1, w: 1024, h: 400 });
  assert.deepEqual(upscaleOffer(400, 1024), { scale: 1, w: 400, h: 1024 });
});

// Run `check` as if on a phone.
function onPhone(t, check) {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 } });
  t.after(() => real ? Object.defineProperty(globalThis, "navigator", real) : delete globalThis.navigator);
  return check();
}

test("on a computer every cutout within 1,024 px goes to the upscaler at its own size", () => {
  assert.equal(upscalePixels(), 1024 * 1024);
  for (const [w, h] of [[800, 800], [1024, 768], [1024, 1024]]) assert.deepEqual(upscaleOffer(w, h), { scale: 1, w, h });
});

test("on a phone a cutout within 1,024 px but over 600,000 pixels says the size it is resized to", t => onPhone(t, () => {
  assert.equal(upscalePixels(), 600000);
  const offer = upscaleOffer(1024, 768);
  assert.ok(offer.scale < 1);
  assert.deepEqual([offer.w, offer.h], [894, 670]);
  assert.ok(offer.w * offer.h <= 600000);
  // Resized, it still comes back at least 2.6 times larger after a 4x upscale.
  assert.ok(offer.w * 4 > 1024 * 2.6);
  const square = upscaleOffer(1024, 1024);
  assert.deepEqual([square.w, square.h], [774, 774]);
}));

test("an empty image is never offered", () => {
  for (const [w, h] of [[0, 0], [0, 10], [10, 0], [NaN, 10]]) assert.equal(upscaleOffer(w, h), null);
});
