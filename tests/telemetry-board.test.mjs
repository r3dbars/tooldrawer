import test from "node:test";
import assert from "node:assert/strict";
import { watchCorners, watchFinish, boardFailed } from "../src/tools/board.js";
import { diagnosticLog } from "../src/ui/metrics.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import board from "../src/telemetry/controls/board.js";

// The local diagnostics log records control and error calls even while
// reporting is off, so the gestures can be checked without a page.
const since = (n) => diagnosticLog().slice(n);
const fire = (target, type, props = {}) => target.dispatchEvent(Object.assign(new Event(type), props));

test("board control IDs are valid, sorted and registered", () => {
  assert.deepEqual([...board].sort(), board);
  for (const id of board) assert.ok(CONTROL_SET.has(id), id);
});

test("one corner drag gesture is one control event with index and duration", () => {
  const handles = [new EventTarget(), new EventTarget(), new EventTarget(), new EventTarget()];
  watchCorners(handles);
  const n = diagnosticLog().length;
  fire(handles[2], "pointerdown", { pointerId: 1 });
  for (let i = 0; i < 30; i++) fire(handles[2], "pointermove", { pointerId: 1 });
  fire(handles[2], "pointerup", { pointerId: 1 });
  fire(handles[2], "lostpointercapture", { pointerId: 1 });
  // A tap without movement is not a drag.
  fire(handles[0], "pointerdown");
  fire(handles[0], "pointerup");
  // Hover moves with no press are ignored.
  fire(handles[1], "pointermove");
  const drags = since(n).filter((e) => e.event === "control");
  assert.equal(drags.length, 1);
  assert.equal(drags[0].action, "board.corner_drag");
  assert.equal(drags[0].fields.index, 2);
  assert.equal(drags[0].fields.drag, true);
  assert.equal(drags[0].fields.tool, "whiteboard");
  assert.equal(typeof drags[0].fields.drag_ms, "number");
});

test("arrow key nudges coalesce into one event per focus visit", () => {
  const handles = [new EventTarget()];
  watchCorners(handles);
  const n = diagnosticLog().length;
  for (const key of ["ArrowLeft", "ArrowLeft", "ArrowUp", "a", "Enter"]) fire(handles[0], "keydown", { key });
  fire(handles[0], "blur");
  fire(handles[0], "blur");
  const events = since(n).filter((e) => e.event === "control");
  assert.deepEqual(events.map((e) => [e.action, e.fields.count, e.fields.index]), [["board.corner_nudge", 3, 0]]);
});

test("finish choice is recorded as on/off, never the option text", () => {
  const select = Object.assign(new EventTarget(), { value: "raw" });
  watchFinish(select);
  const n = diagnosticLog().length;
  fire(select, "change");
  select.value = "clean";
  fire(select, "change");
  const events = since(n).filter((e) => e.event === "control");
  assert.deepEqual(events.map((e) => e.fields.on), [false, true]);
  assert.ok(events.every((e) => e.action === "board.finish" && !JSON.stringify(e).includes("Soften")));
});

test("a straighten failure reports the original error name and a scrubbed message", () => {
  const n = diagnosticLog().length;
  boardFailed(new RangeError("Keep corners in clockwise order with space between them."));
  const [entry] = since(n).filter((e) => e.event === "error");
  assert.equal(entry.action, "output");
  assert.equal(entry.fields.tool, "whiteboard");
  assert.equal(entry.fields.err_name, "RangeError");
  assert.match(entry.fields.err_msg, /clockwise/);
});
