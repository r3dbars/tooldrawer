import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import home from "../src/telemetry/controls/home.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { gesture } from "../src/ui/story.js";

const read = f => fs.readFileSync(new URL("../src/ui/" + f, import.meta.url), "utf8");
const sources = { "home.js": read("home.js"), "story.js": read("story.js"), "tour-clip.js": read("tour-clip.js") };

test("home control IDs are valid, sorted, unique and merged", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("home:")), []);
  assert.deepEqual([...home].sort(), home);
  assert.equal(new Set(home).size, home.length);
  for (const id of home) assert.ok(CONTROL_SET.has(id), id);
});

test("every home label the homepage emits is listed, and every listed label is emitted", () => {
  const used = new Set();
  for (const src of Object.values(sources)) for (const [, id] of src.matchAll(/"(home\.[a-z0-9_.]+)"/g)) used.add(id);
  for (const id of used) assert.ok(home.includes(id), "unlisted " + id);
  for (const id of home) assert.ok(used.has(id), "never emitted " + id);
});

test("homepage control calls pass only fixed fields, never text or values typed by people", () => {
  for (const [file, src] of Object.entries(sources)) {
    for (const [call] of src.matchAll(/control\("home\.[a-z_]+"[^;]*\);/g)) {
      assert.doesNotMatch(call, /textContent|innerText|\.name\b|href|search\.value|aria-label/, file + ": " + call);
    }
  }
  // Amount edits report lengths only.
  assert.match(sources["story.js"], /editShape\(before, field\.value\)/);
});

test("one slider drag sends one event with its start, end and duration", async () => {
  const input = new EventTarget();
  input.value = "100";
  const sent = [];
  gesture(input, (from, to, drag, ms) => sent.push({ from, to, drag, ms }));
  input.dispatchEvent(new Event("pointerdown"));
  for (const v of ["120", "300", "450", "600"]) {
    input.value = v;
    input.dispatchEvent(new Event("input"));
  }
  assert.equal(sent.length, 0, "nothing per frame");
  input.dispatchEvent(new Event("pointerup"));
  input.dispatchEvent(new Event("change"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from, 100);
  assert.equal(sent[0].to, 600);
  assert.equal(sent[0].drag, true);
  assert.ok(sent[0].ms >= 0);

  // A key press is its own gesture, not a drag.
  input.dispatchEvent(new Event("keydown"));
  input.value = "590";
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new Event("change"));
  assert.deepEqual(sent.slice(1).map(({ from, to, drag }) => ({ from, to, drag })), [{ from: 600, to: 590, drag: false }]);

  // A tap that changes nothing leaves no stale start behind.
  input.dispatchEvent(new Event("pointerdown"));
  input.dispatchEvent(new Event("pointerup"));
  await new Promise(r => setTimeout(r, 5));
  input.dispatchEvent(new Event("keydown"));
  input.value = "580";
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new Event("change"));
  assert.equal(sent.at(-1).drag, false);
  assert.equal(sent.at(-1).from, 590);
  assert.equal(sent.length, 3);
});
