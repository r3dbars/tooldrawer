import test from "node:test";
import assert from "node:assert/strict";
import { watchFolderDrops } from "../src/ui/folder-drop.js";

test("folder drops stop before a tool can take a partial selection and allow a file retry", t => {
  const status = {}, page = new EventTarget();
  const doc = { getElementById: () => status, querySelector: () => null };
  for (const [name, value] of Object.entries({ window: page, document: doc })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  watchFolderDrops({}, message => { status.textContent = message; });
  const file = new File(["clip"], "clip.wav");
  const empty = new File([], "empty.wav");
  const folder = { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) };
  function drop(items, files) {
    const event = new Event("drop", { cancelable: true });
    event.dataTransfer = { items, files, types: ["Files"] };
    page.dispatchEvent(event);
    return event.defaultPrevented;
  }
  for (const files of [[], [empty], [file, empty]]) {
    assert.equal(drop([folder], files), true);
    assert.match(status.textContent, /folder/i);
    assert.equal(drop([], [file]), false);
    assert.equal(status.textContent, "");
  }
  assert.equal(drop([], []), true);
  assert.equal(drop([], [empty]), false);
  assert.equal(drop([{ kind: "file", getAsEntry() { throw new Error("Blocked"); } }], [file]), false);
});
