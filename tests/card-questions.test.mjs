import test from "node:test";
import assert from "node:assert/strict";
import { ask } from "../src/ui/components/ask.js";
import { editGuard } from "../src/tools/controls.js";

for (const kind of ["delete", "discard"]) test(kind + " stays inside the visible part of a tall chat card", async t => {
  let dialog;
  class Node extends EventTarget {
    style = {};
    append() {}
    setAttribute() {}
    remove() {}
    showModal() { this.open = true; }
    getBoundingClientRect() { return { height: 120 }; }
  }
  const key = { closest: () => key, getBoundingClientRect: () => ({ top: 850, height: 40 }) };
  const globals = {
    document: { activeElement: key, body: { append(node) { dialog = node; } }, createElement: () => new Node() },
    innerHeight: 1800, getComputedStyle: () => ({ getPropertyValue: () => "" }),
    addEventListener() {}, removeEventListener() {},
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { this.callback([{ intersectionRect: { top: 600, bottom: 900 } }]); }
      disconnect() {}
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const result = kind === "delete" ? ask("Delete?", "Remove this file?", "Delete", "Cancel")
    : editGuard("test")("Discard?", () => assert.fail("dismissal discarded edits"));
  assert.equal(dialog.open, true);
  assert.equal(dialog.style.margin, "772px auto auto");
  dialog.dispatchEvent(new Event("close"));
  if (kind === "delete") assert.equal(await result, false);
});
