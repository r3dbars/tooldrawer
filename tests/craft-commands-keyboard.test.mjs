import assert from "node:assert/strict";
import test from "node:test";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";

// Install the real Actions menu. The Play button only counts clicks.
async function actions(t) {
  checkReports(t, "voice");
  const bar = new Element("footer"), switcher = new Element("button");
  const panel = new Element("main");
  panel.dataset.panel = "voice";
  panel.closest = selector => selector === "main" ? panel : null;
  panel.contains = node => panel.children.includes(node);
  const play = new Element("button");
  play.setAttribute("id", "v-playBtn");
  play.tagName = "BUTTON";
  play.closest = () => null;
  play.getClientRects = () => play.hidden ? [] : [{}];
  panel.append(play);

  const body = new Element("body");
  const doc = Object.assign(new EventTarget(), {
    body,
    createElement: tag => Object.assign(new Element(tag), { scrollIntoView() {} }),
    getElementById: id => ({ standaloneBar: bar, toolSwitch: switcher })[id],
    querySelector(selector) {
      if (selector.includes("main[data-panel]")) return panel.hidden ? null : panel;
      if (selector === "dialog[open]") return body.children.find(el => el.open);
      return null;
    },
  });
  const win = new EventTarget();
  const globals = { document: doc, window: win, getComputedStyle: () => ({ visibility: "visible" }), matchMedia: () => ({ matches: false }) };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const { install } = await import("../src/ui/craft/commands.js");
  install();
  const dialog = body.querySelector("dialog");
  // Native close events run after the handler that called dialog.close().
  dialog.close = () => {
    dialog.open = false;
    queueMicrotask(() => dialog.dispatchEvent(new Event("close")));
  };
  const input = dialog.querySelector("input");
  function press(key, options = {}) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key, ...options });
    const inFilter = dialog.open;
    win.dispatchEvent(event);
    if (inFilter) input.onkeydown(event);
    return event.defaultPrevented;
  }
  return { dialog, input, panel, play, switcher, press };
}

const shortcut = { ctrlKey: true, shiftKey: true };
const composition = [
  { isComposing: true },
  { isComposing: true, keyCode: 229 },
  { isComposing: false, keyCode: 229 },
];

test("IME confirmation cannot press Play in Actions, then Enter chooses it once", async t => {
  const { press, dialog, input, play } = await actions(t);
  assert.equal(press("K", shortcut), true);
  input.value = "play";
  input.oninput();
  for (const ime of composition) {
    const prevented = press("Enter", ime);
    assert.equal(play.clicks, 0);
    assert.equal(prevented, false);
    assert.equal(dialog.open, true);
    assert.equal(input.value, "play");
  }
  assert.equal(press("Enter"), true);
  assert.equal(dialog.open, false);
  assert.equal(play.clicks, 1);
});

test("IME navigation leaves the selection alone, then arrows and Escape work", async t => {
  const { press, dialog, input, play, switcher } = await actions(t);
  assert.equal(press("K", { metaKey: true, shiftKey: true }), true);
  const selected = () => input.getAttribute("aria-activedescendant");
  const first = selected();
  for (const ime of composition) {
    for (const key of ["ArrowDown", "ArrowUp", "Escape"]) {
      assert.equal(press(key, ime), false);
      assert.equal(selected(), first);
      assert.equal(dialog.open, true);
    }
  }
  assert.equal(press("ArrowDown"), true);
  assert.notEqual(selected(), first);
  assert.equal(press("ArrowUp"), true);
  assert.equal(selected(), first);
  assert.equal(press("Escape"), true);
  assert.equal(dialog.open, false);
  assert.equal(play.clicks + switcher.clicks, 0);
});

test("Actions leaves composing shortcuts, typing and native keys alone", async t => {
  const { press, dialog, play, switcher } = await actions(t);
  for (const ime of composition) {
    assert.equal(press("K", { ...shortcut, ...ime }), false);
    assert.equal(press("K", { metaKey: true, shiftKey: true, ...ime }), false);
  }
  for (const key of ["k", " ", "Escape", "Enter"]) assert.equal(press(key), false);
  for (const key of ["a", "c", "v", "z", "k"]) {
    assert.equal(press(key, { ctrlKey: true }), false);
    assert.equal(press(key, { metaKey: true }), false);
  }
  assert.equal(press("K", { ...shortcut, altKey: true }), false);
  assert.equal(press("K", { ...shortcut, repeat: true }), false);
  assert.ok(!dialog.open);
  assert.equal(play.clicks + switcher.clicks, 0);
});

test("Enter rechecks that the panel and Play button are still visible", async t => {
  const { press, panel, play } = await actions(t);
  for (const node of [panel, play]) {
    assert.equal(press("K", shortcut), true);
    node.hidden = true;
    assert.equal(press("Enter"), true);
    assert.equal(play.clicks, 0);
    node.hidden = false;
  }
});
