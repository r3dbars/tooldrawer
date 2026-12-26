import assert from "node:assert/strict";
import test from "node:test";
import { resetPicker } from "../src/tools/controls.js";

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
