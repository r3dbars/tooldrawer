// A menu that edits the result must not act on one stray key while it is closed.
import assert from "node:assert/strict";
import test from "node:test";
import { confirmSelect } from "../src/ui/components/confirm-select.js";

function rig(t, { rest = "", platform = "Win32" } = {}) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });
  t.after(() => Object.defineProperty(globalThis, "navigator", old));
  const select = new EventTarget(), chosen = [], waits = [];
  select.value = rest;
  confirmSelect(select, value => chosen.push(value), value => waits.push(value));
  const fire = (type, extra) => {
    const event = Object.assign(new Event(type, { cancelable: true }), extra);
    select.dispatchEvent(event);
    return event;
  };
  const press = (key, value, extra) => {
    const event = fire("keydown", { key, ...extra });
    if (value !== undefined) { select.value = value; select.onchange(); }
    return event;
  };
  return { select, chosen, waits, fire, press, later: () => new Promise(r => setTimeout(r, 5)) };
}

test("a key on the closed menu waits for Enter", t => {
  const { press, chosen, waits } = rig(t);
  press("s", "speaker_1");
  assert.deepEqual(chosen, []);
  press("ArrowDown", "speaker_2");
  assert.deepEqual(waits, ["speaker_1", "speaker_2"]);
  assert.equal(press("Enter").defaultPrevented, true);
  assert.deepEqual(chosen, ["speaker_2"]);
});

test("Escape, leaving the menu and going back to the first choice all drop what is held", t => {
  const { press, fire, select, chosen, waits } = rig(t, { rest: "speaker_1" });
  press("t", "speaker_2");
  assert.equal(press("Escape").defaultPrevented, true);
  assert.equal(select.value, "speaker_1");
  press("t", "speaker_2");
  fire("blur");
  assert.equal(select.value, "speaker_1");
  press("t", "speaker_2");
  press("ArrowUp", "speaker_1");
  assert.equal(press("Enter").defaultPrevented, false, "nothing is held, so Enter is the browser's");
  assert.deepEqual(chosen, []);
  assert.deepEqual(waits, ["speaker_2", "", "speaker_2", "", "speaker_2", ""]);
});

test("a choice from the open menu counts at once, also after a held one", async t => {
  const { press, fire, select, chosen, later } = rig(t, { platform: "MacIntel" });
  select.value = "speaker_1"; select.onchange();
  assert.deepEqual(chosen, ["speaker_1"]);
  // Opening the menu puts the held name back, or choosing it again would not be a change.
  for (const open of [() => fire("pointerdown"), () => press(" "), () => press("ArrowDown")]) {
    chosen.length = 0;
    select.value = "";
    press("t", "speaker_2");
    open();
    assert.equal(select.value, "");
    await later();
    select.value = "speaker_2"; select.onchange();
    assert.deepEqual(chosen, ["speaker_2"]);
  }
});
