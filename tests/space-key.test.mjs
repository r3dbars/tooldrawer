import assert from "node:assert/strict";
import test from "node:test";
import { shortcutsFor } from "../src/ui/craft/shortcuts.js";

let pages = 0;
// A stand-in for the page: a list of buttons, and a focused thing that says which selectors it matches.
async function page(t) {
  const win = new EventTarget(), view = { keys: [], dialog: false };
  const doc = { querySelector: () => view.dialog ? {} : null, querySelectorAll: query => { view.query = query; return view.keys; } };
  for (const [name, value] of Object.entries({ window: win, document: doc })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  // The file installs itself, so each page loads its own copy.
  await import("../src/ui/space-key.js?" + ++pages);
  view.key = (ariaLabel, more) => {
    const key = { ariaLabel, clicks: 0, click() { key.clicks++; }, getClientRects: () => [{}], ...more };
    view.keys.push(key);
    return key;
  };
  view.press = (options, target = { matches: () => false, removeAttribute() {} }) => {
    const event = new Event("keydown", { cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    win.dispatchEvent(Object.assign(event, { key: " ", ...options }));
    return event.defaultPrevented;
  };
  return view;
}

test("Space presses the visible Play or Pause key once and keeps the page still", async t => {
  const view = await page(t);
  assert.equal(view.press(), false, "nothing to play yet, so the page scrolls as usual");
  const others = ["Play caption at 0:01", "Stop recording", "Generating audio"].map(name => view.key(name));
  const hidden = view.key("Play", { getClientRects: () => [] });
  assert.equal(view.press(), false);
  assert.match(view.query, /:enabled:not\(\[inert\] \*\)/);
  for (const name of ["Play", "Pause", "Play recording", "Pause recording"]) {
    const play = view.key(name);
    assert.equal(view.press(), true);
    assert.equal(view.press({ repeat: true }), true, "a held key must not scroll the page");
    assert.equal(play.clicks, 1, name);
    view.keys.pop();
  }
  assert.deepEqual([...others, hidden].map(key => key.clicks), [0, 0, 0, 0]);
});

test("Space keeps its own job while typing, in a menu, in a dialog and on a focused control", async t => {
  const view = await page(t), play = view.key("Play");
  assert.equal(view.press({}, { matches: () => true }), false);
  for (const held of ["metaKey", "ctrlKey", "altKey", "shiftKey"]) assert.equal(view.press({ [held]: true }), false);
  assert.equal(view.press({ key: "Enter" }), false);
  view.dialog = true;
  assert.equal(view.press(), false);
  assert.equal(play.clicks, 0);
});

test("every tool with a Play key lists the space bar", () => {
  for (const id of ["voice", "transcribe", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"])
    assert.deepEqual(shortcutsFor(id)[0], ["Space", "Play or pause"], id);
  for (const id of ["cutout", "upscale"]) assert.deepEqual(shortcutsFor(id), [], id);
});
