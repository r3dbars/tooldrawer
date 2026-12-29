// Find Video Moments: the reference photo in browsers without createImageBitmap.
import test from "node:test";
import assert from "node:assert/strict";

function fallbackPhoto(t, image) {
  const { document, createImageBitmap } = globalThis;
  globalThis.createImageBitmap = undefined;
  globalThis.document = { createElement: tag => tag === "img" ? image : {} };
  t.after(() => {
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
    if (createImageBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = createImageBitmap;
  });
  t.mock.method(URL, "createObjectURL", () => "blob:bad-reference");
  return t.mock.method(URL, "revokeObjectURL", () => {});
}

test("the fallback decoder releases a reference photo URL even when the image is unreadable", async t => {
  const { rasterReferenceImage } = await import("../src/tools/find-moments/media.js");
  const release = fallbackPhoto(t, { set src(url) { this.onerror(); } });
  await assert.rejects(rasterReferenceImage(new Blob(["bad"])), /Could not read/);
  assert.deepEqual(release.mock.calls.map(call => call.arguments), [["blob:bad-reference"]]);
});

test("leaving a pending reference photo decode releases its URL without waiting for an image event", async t => {
  const { rasterReferenceImage } = await import("../src/tools/find-moments/media.js");
  const image = { removeAttribute(name) { delete this[name]; } };
  const release = fallbackPhoto(t, image);
  const controller = new AbortController();
  const read = rasterReferenceImage(new Blob(["pending"]), controller.signal).catch(error => error);
  assert.equal(image.src, "blob:bad-reference");
  controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(release.mock.callCount(), 1);
  assert.equal(image.src, undefined);
  assert.equal((await read).name, "AbortError");
});
