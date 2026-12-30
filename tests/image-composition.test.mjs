import test from "node:test";
import assert from "node:assert/strict";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { imageComposition } from "../src/tools/image-composition.js";
import { createVoiceHarness } from "./voice-harness.mjs";

const png = encodePng(32, 16, Buffer.alloc(32 * 16 * 4, 180));
const picture = (bytes = png, type = "image/png") => new File([bytes], "sample.png", { type });

function mount(t) {
  t.mock.method(globalThis, "fetch", async () => new Response(""));
  createVoiceHarness(t);
  const field = document.createElement("textarea"), note = document.createElement("div");
  note.textContent = "Ready";
  const panel = imageComposition(field, note, { editing: true });
  const closed = t.mock.fn();
  const decode = globalThis.createImageBitmap = t.mock.fn(async file => {
    const { width, height } = parsePng(Buffer.from(await file.bytes()));
    return { width, height, close: closed };
  });
  t.after(() => {
    panel.dispose();
    delete globalThis.createImageBitmap;
  });
  const input = () => panel.controls.querySelector("input");
  const choose = file => {
    const node = input();
    node.files = file ? [file] : [];
    return node.onchange();
  };
  const [preview, remove] = panel.reference.children;
  return { field, note, panel, input, choose, remove, preview, pick: panel.controls.querySelector("button"), closed, decode };
}

test("six named native choices send exact output dimensions without a reference", t => {
  const { panel, field } = mount(t);
  const { size } = panel;
  assert.equal(size.getAttribute("aria-label"), "Image dimensions");
  assert.deepEqual(size.children.map(o => o.value), ["512x512", "1024x1024", "1024x768", "768x1024", "1024x576", "576x1024"]);
  for (const option of size.children) {
    size.value = option.value;
    const [width, height] = size.value.split("x").map(Number);
    assert.ok(option.textContent.endsWith(", " + width.toLocaleString("en-US") + " × " + height.toLocaleString("en-US")));
    assert.deepEqual(panel.options(), { width, height });
  }
  assert.equal(field.getAttribute("aria-label"), "Describe your image");
  assert.equal(imageComposition(field, document.createElement("div")).controls.children.length, 1);
});

test("type, signature, byte and geometry limits reject before decode", async t => {
  const { choose, panel, note, decode } = mount(t);
  const header = (w, h) => {
    const b = Buffer.from(png);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return picture(b);
  };
  for (const [file, error] of [
    [picture(png, "image/svg+xml"), /PNG/], [picture(png, "image/jpeg"), /PNG/],
    [picture(""), /read/], [picture("broken"), /read/],
    [{ size: 32 * 1024 ** 2 + 1, type: "image/png" }, /32 MB/],
    [header(6001, 4000), /24 megapixels/], [header(15, 32), /16 pixels/],
    [header(16, 100000), /16 pixels/], [header(16, 20000), /16 pixels/],
  ]) {
    await choose(file);
    assert.match(note.textContent, error);
    assert.equal(panel.options().reference, undefined);
    assert.equal(panel.pending, false);
  }
  assert.equal(decode.mock.callCount(), 0);
});

test("failed replacement keeps the last decoded file, retry and removal release previews", async t => {
  const { panel, field, input, choose, note, preview, remove, closed, decode } = mount(t);
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const file = picture();
  await choose(file);
  const first = preview.src;
  assert.ok(first);
  assert.equal(field.getAttribute("aria-label"), "Describe what to change");
  input().oncancel();
  await choose(null);
  await choose(picture(png.subarray(0, 33)));
  assert.match(note.textContent, /Could not read/);
  decode.mock.mockImplementationOnce(() => { throw Error("private decoder detail"); });
  await choose(file);
  assert.doesNotMatch(note.textContent, /private/);
  decode.mock.mockImplementationOnce(() => ({ width: 6001, height: 4000, close: closed }));
  await choose(file);
  assert.match(note.textContent, /24 megapixels/);
  assert.equal(panel.options().reference, file);
  assert.equal(preview.src, first);
  assert.equal(revoke.mock.callCount(), 0);
  await choose(file);
  assert.equal(note.textContent, "Ready");
  const second = preview.src;
  assert.notEqual(first, second);
  remove.click();
  assert.equal(panel.reference.hidden, true);
  assert.equal(panel.options().reference, undefined);
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments[0]), [first, second]);
  assert.equal(closed.mock.callCount(), 3);
});

test("late decodes cannot replace a newer choice or undo cancellation, removal, busy or disposal", async t => {
  const { panel, choose, note, pick, remove, closed, decode, input } = mount(t);
  const valid = picture();
  for (const action of ["replace", "cancel", "remove", "busy", "dispose"]) {
    await choose(valid);
    const started = Promise.withResolvers(), wait = Promise.withResolvers();
    decode.mock.mockImplementationOnce(() => {
      started.resolve();
      return wait.promise;
    });
    const late = choose(picture());
    await started.promise;
    assert.ok(panel.pending);
    assert.match(pick.textContent, /Cancel/);
    const newer = picture();
    if (action === "replace") await choose(newer);
    if (action === "cancel") pick.click();
    if (action === "remove") remove.click();
    if (action === "busy") {
      panel.setBusy(true);
      assert.ok(input().disabled && pick.disabled && panel.size.disabled && remove.disabled);
      panel.setBusy(false);
    }
    if (action === "dispose") panel.dispose();
    assert.equal(panel.pending, false);
    note.textContent = "New status";
    const count = closed.mock.callCount();
    if (action === "cancel") wait.reject(Error("late failure"));
    else wait.resolve({ width: 32, height: 16, close: closed });
    await late;
    assert.equal(closed.mock.callCount(), count + Number(action !== "cancel"));
    assert.equal(note.textContent, "New status");
    assert.equal(panel.options().reference, { replace: newer, cancel: valid, busy: valid }[action]);
  }
});

test("JPEG and WebP headers at the pixel limit reach decode and disposal frees the final preview", async t => {
  const { panel, choose, preview, decode, closed } = mount(t);
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0x0f, 0xa0, 0x17, 0x70, 1, 1, 0x11, 0]);
  const webp = Buffer.alloc(30);
  webp.write("RIFF");
  webp.write("WEBPVP8X", 8);
  webp.writeUIntLE(5999, 24, 3);
  webp.writeUIntLE(3999, 27, 3);
  const urls = [];
  for (const file of [picture(jpeg, "image/jpeg"), picture(webp, "image/webp")]) {
    decode.mock.mockImplementationOnce(() => ({ width: 6000, height: 4000, close: closed }));
    await choose(file);
    assert.equal(panel.options().reference, file);
    urls.push(preview.src);
  }
  panel.dispose();
  panel.dispose();
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments[0]), urls);
  assert.equal(closed.mock.callCount(), 2);
});
