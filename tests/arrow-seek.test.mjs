// Arrow keys on a player's position slider move by seconds, not by its fine stops.
import assert from "node:assert/strict";
import test from "node:test";
import { arrowSeek, trackScrub } from "../src/tools/transport.js";

function rig(duration, start = 0) {
  const seek = new EventTarget(), sent = [], events = [];
  seek.value = 0;
  Object.defineProperty(seek, "valueAsNumber", { get: () => Number(seek.value) });
  const media = { duration, currentTime: start };
  trackScrub(seek, media, (id, data) => sent.push([id, data]), 10);
  for (const type of ["input", "change"]) seek.addEventListener(type, () => events.push(type));
  arrowSeek(seek, { at: () => media.currentTime, length: () => media.duration, go: s => { media.currentTime = s; } });
  const press = (key, extra) => {
    const e = Object.assign(new Event("keydown", { cancelable: true }), { key }, extra);
    seek.dispatchEvent(e);
    return e;
  };
  return { seek, media, sent, events, press };
}

test("an arrow moves 5 seconds and stops at either end", () => {
  const { media, press, seek, events } = rig(60);
  assert.equal(press("ArrowRight").defaultPrevented, true);
  assert.equal(media.currentTime, 5);
  assert.equal(seek.value, 83);
  assert.deepEqual(events, ["input", "change"]);
  press("ArrowUp");
  assert.equal(media.currentTime, 10);
  for (let i = 0; i < 3; i++) press("ArrowLeft");
  assert.equal(media.currentTime, 0);
  media.currentTime = 58;
  press("ArrowRight");
  assert.equal(media.currentTime, 60);
});

test("a short clip moves 1 second, and a very long one still moves 5", () => {
  const short = rig(8);
  short.press("ArrowRight");
  assert.equal(short.media.currentTime, 1);
  // Here one stop of the slider is 14 seconds.
  const long = rig(14_400);
  long.press("ArrowRight");
  long.press("ArrowRight");
  assert.equal(long.media.currentTime, 10);
});

test("other keys, browser shortcuts and an unknown length keep the browser's behaviour", () => {
  const { media, press } = rig(60, 20);
  for (const [key, extra] of [["Home"], ["PageUp"], ["ArrowLeft", { altKey: true }], ["ArrowRight", { metaKey: true }]])
    assert.equal(press(key, extra).defaultPrevented, false);
  media.duration = NaN;
  assert.equal(press("ArrowRight").defaultPrevented, false);
  assert.equal(media.currentTime, 20);
});

test("a run of presses is still one usage event", async () => {
  const { press, sent } = rig(100);
  for (let i = 0; i < 4; i++) press("ArrowRight");
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "player.seek_key");
  assert.equal(sent[0][1].count, 4);
  assert.equal(sent[0][1].position_s, 20);
});
