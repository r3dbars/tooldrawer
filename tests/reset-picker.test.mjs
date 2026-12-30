import assert from "node:assert/strict";
import test from "node:test";
import { encodePng } from "../scripts/fixtures/encoders.mjs";
import { resetPicker } from "../src/tools/controls.js";
import { incompleteImage } from "../src/tools/image-copy.js";
import { setupStudio, stubNeed, until, withSiteBuild } from "./studio-page.mjs";
import { openPanel } from "./transcribe-harness.mjs";

test("resetPicker transfers change and cancel only to an empty replacement", () => {
  const calls = [];
  let mounted;
  const original = {
    value: "photo.png",
    onchange() { calls.push("change"); },
    oncancel() { calls.push("cancel"); },
    cloneNode() { return { value: this.value }; },
    replaceWith(node) { mounted = node; },
  };
  const next = resetPicker(original);
  assert.equal(next, mounted);
  assert.equal(next.value, "");
  assert.equal(original.onchange, null);
  assert.equal(original.oncancel, null);
  next.oncancel();
  next.onchange();
  assert.deepEqual(calls, ["cancel", "change"]);
});

function dismiss(key, input) {
  const other = document.createElement("button");
  for (const [event, foreground, active, expected] of [
    ["cancel", false, document.body, document.body],
    ["cancel", true, other, other],
    ["cancel", true, document.body, key],
    ["change", true, document.body, key],
  ]) {
    document.hasFocus = () => true;
    document.activeElement = key;
    let opens = 0;
    input.click = () => { opens++; };
    key.click();
    // The chooser closed. Focus may have fallen back to the page.
    document.hasFocus = () => foreground;
    document.activeElement = active;
    input.files = [];
    input["on" + event]();
    assert.equal(opens, 1);
    assert.ok(document.activeElement === expected, event + " should restore only lost focus to the opener");
  }
}

test("dismissing Choose a photo on the website keeps the keyboard on that button", t => {
  withSiteBuild(t);
  const { drawer, studio, face } = setupStudio(t);
  t.after(() => drawer.dispose());
  dismiss(face.querySelector(".pick"), studio.querySelector("input"));
});

test("dismissing Choose another returns focus to that button and keeps the previous result", async t => {
  withSiteBuild(t);
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (await incompleteImage(file)) throw new DOMException("Incomplete image", "EncodingError");
    ctx.show(document.createElement("img"));
  });
  const { drawer, studio, body, retry } = setupStudio(t);
  t.after(() => drawer.dispose());
  const png = encodePng(32, 16, Buffer.alloc(32 * 16 * 4, 180));
  const drop = (bytes, name) => drawer.acceptFiles([new File([bytes], name, { type: "image/png" })], { via: "drop" });
  drop(png, "harbor.png");
  await until(() => !body.inert);
  const result = body.firstChild;
  drop(png.subarray(0, -12), "partial.png");
  await until(() => !body.inert);
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, "Choose another");
  dismiss(retry, studio.querySelector("input"));
  assert.ok(result && body.firstChild === result);
});

test("dismissing Choose file in Speech to Text restores lost keyboard focus on the website", t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const { $ } = openPanel(t, { site: true });
  const key = $("#tx-pickBtn");
  key.focus = () => { document.activeElement = key; };
  dismiss(key, $("#tx-file"));
});
