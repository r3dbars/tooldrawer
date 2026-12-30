import assert from "node:assert/strict";
import test from "node:test";
import { watchSlider } from "../src/tools/local-vision.js";
import { imageCompare } from "../src/ui/components/image-compare.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { Element } from "./helpers.mjs";

function compare(t, zoom = false) {
  const previous = globalThis.document;
  globalThis.document = { createElement: tag => new Element(tag) };
  t.after(() => { globalThis.document = previous; });
  const root = imageCompare(null, { width: 100, height: 100 }, false, zoom ? () => {} : null, { start: 35 });
  const { frame } = root, divider = frame.querySelector(".compare-divider");
  frame.setPointerCapture = () => {};
  frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  divider.contains = target => target === divider;
  const changes = [];
  frame.addEventListener("change", () => changes.push(frame.value));
  const pointer = (type, pointerId, clientX, target = frame) => {
    const fields = { pointerId, clientX, clientY: 50, button: 0 };
    frame["on" + type]({ type, target, ...fields });
    frame.dispatchEvent(Object.assign(new Event(type), fields));
  };
  return { root, frame, divider, changes, pointer };
}

test("a second touch cannot take over a cutout drag, and cancelling leaves the keyboard in control", t => {
  const { frame, divider, changes, pointer } = compare(t);
  const events = [];
  t.after(onDiagnostic(({ action, fields }) => { if (action === "vision.cutout_compare") events.push(fields); }));
  watchSlider(frame, "vision.cutout_compare", "cutout");
  pointer("pointerdown", 1, 35);
  pointer("pointermove", 1, 80);
  pointer("pointerdown", 2, 10);
  pointer("pointermove", 2, 20);
  assert.equal(frame.value, 80);
  pointer("pointercancel", 1, 80);
  pointer("pointerup", 2, 20);
  assert.equal(divider.getAttribute("aria-valuenow"), "35");
  assert.deepEqual(changes, []);
  divider.onkeydown({ key: "ArrowRight", preventDefault() {} });
  divider.onblur();
  assert.deepEqual(changes, [37]);
  assert.deepEqual(events.map(e => [e.drag, e.index]), [[false, 37]]);
  pointer("pointerdown", 3, 37);
  pointer("pointerdown", 4, 15);
  pointer("pointercancel", 4, 15);
  pointer("pointermove", 3, 115);
  pointer("pointerup", 3, 115);
  pointer("lostpointercapture", 3, 115);
  assert.deepEqual(changes, [37, 100]);
  assert.equal(events[1].drag, true);
});

for (const end of ["lostpointercapture", "pointercancel"]) {
  test(end + " rolls back a zoomed drag and clears the whole pinch", t => {
    const { root, frame, divider, changes, pointer } = compare(t, true);
    root.zoomIn(2, [0, 0]);
    pointer("pointerdown", 1, 35, divider);
    pointer("pointermove", 1, 80);
    assert.equal(frame.value, 80);
    pointer(end, 1, 80);
    assert.equal(frame.value, 35);
    pointer("pointerdown", 2, 35, divider);
    pointer("pointermove", 2, 60);
    pointer("pointerdown", 3, 10);
    pointer("pointermove", 3, 15);
    pointer(end, 3, 15);
    assert.equal(frame.value, 35);
    pointer("pointerdown", 4, 24);
    pointer("pointerup", 4, 24);
    pointer("pointerup", 2, 60);
    assert.deepEqual(changes, [24]);
  });
}
