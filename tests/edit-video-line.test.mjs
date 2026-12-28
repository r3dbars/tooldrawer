// The blue part of the video timeline follows playback and a drag.
import test from "node:test";
import assert from "node:assert/strict";
import { videoLine } from "../src/tools/edit-video/timeline.js";

test("the video timeline fills to where the video is", () => {
  const set = {}, on = {}, seek = { valueAsNumber: 0, classList: { add() {} }, style: { setProperty: (name, value) => { set[name] = value; } }, addEventListener: (type, fn) => { on[type] = fn; } };
  const fill = videoLine(seek);
  fill(0.25);
  assert.equal(set["--at"], 0.25);
  fill(0 / 0);
  assert.equal(set["--at"], 0, "no length yet");
  fill(1.2);
  assert.equal(set["--at"], 1);
  seek.valueAsNumber = 600;
  on.input();
  assert.equal(set["--at"], 0.6, "a drag moves it before the video catches up");
});
