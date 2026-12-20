import test from "node:test";
import assert from "node:assert/strict";
import { trackScrub, mediaError, playFailed } from "../src/tools/transport.js";
import { classifyError, errorFields } from "../src/telemetry/vocab.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import player from "../src/telemetry/controls/player.js";

// A range input stand-in: value 0..1000 over a 100 s clip.
function rig(quiet = 30) {
  const seek = new EventTarget();
  seek.valueAsNumber = 0;
  const media = { duration: 100, currentTime: 0 };
  const sent = [];
  trackScrub(seek, media, (id, data) => sent.push([id, data]), quiet);
  const fire = (type, extra = {}) => seek.dispatchEvent(Object.assign(new Event(type), extra));
  const move = (value) => {
    seek.valueAsNumber = value;
    media.currentTime = value / 10;
    fire("input");
  };
  return { seek, media, sent, fire, move };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("player control ids are registered", () => {
  assert.deepEqual([...player].sort(), player);
  for (const id of player) assert.ok(CONTROL_SET.has(id), id);
});

test("a pointer drag sends exactly one scrub_drag at gesture end", () => {
  const { sent, fire, move } = rig();
  fire("pointerdown", { pointerType: "touch", clientX: 10 });
  for (let i = 1; i <= 40; i++) {
    fire("pointermove", { clientX: 10 + i * 5 });
    move(i * 10);
  }
  assert.equal(sent.length, 0, "nothing per pointermove");
  fire("pointerup");
  fire("change");
  assert.equal(sent.length, 1);
  const [id, data] = sent[0];
  assert.equal(id, "player.scrub_drag");
  assert.equal(data.drag, true);
  assert.equal(data.position_s, 40);
  assert.equal(data.jump_s, 40);
  assert.equal(data.direction, "forward");
  assert.ok(data.drag_ms >= 0);
});

test("a mouse released off the slider still ends the drag on change", () => {
  const { sent, fire, move, media, seek } = rig();
  media.currentTime = 50;
  seek.valueAsNumber = 500;
  fire("pointerdown", { pointerType: "mouse", clientX: 100 });
  fire("pointermove", { clientX: 40 });
  move(450);
  move(200);
  fire("change");
  assert.deepEqual(sent.map((s) => s[0]), ["player.scrub_drag"]);
  assert.equal(sent[0][1].direction, "backward");
  assert.equal(sent[0][1].jump_s, 30);
});

test("a tap seeks once without drag fields", () => {
  const { sent, fire, move } = rig();
  fire("pointerdown", { pointerType: "touch", clientX: 50 });
  move(730);
  fire("pointerup");
  fire("change");
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "player.seek");
  assert.equal(sent[0][1].drag, false);
  assert.equal(sent[0][1].drag_ms, undefined);
  assert.equal(sent[0][1].position_s, 73);
});

test("a touch the page takes for a scroll sends nothing", () => {
  const { sent, fire, move } = rig();
  fire("pointerdown", { pointerType: "touch", clientX: 50 });
  move(300);
  move(0); // scrollSafe restores the value and dispatches input
  fire("pointercancel");
  assert.equal(sent.length, 0);
});

test("a press with no value change sends nothing", () => {
  const { sent, fire } = rig();
  fire("pointerdown", { pointerType: "mouse", clientX: 5 });
  fire("pointerup");
  assert.equal(sent.length, 0);
});

test("arrow key seeks coalesce into one event per burst", async () => {
  const { sent, fire, move } = rig(30);
  for (let i = 1; i <= 6; i++) {
    fire("keydown", { key: "ArrowRight" });
    move(i * 50);
    fire("change");
  }
  assert.equal(sent.length, 0);
  await wait(60);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "player.seek_key");
  assert.equal(sent[0][1].count, 6);
  assert.equal(sent[0][1].position_s, 30);
  assert.equal(sent[0][1].direction, "forward");
  fire("keydown", { key: "ArrowLeft" });
  move(250);
  await wait(60);
  assert.equal(sent.length, 2);
  assert.equal(sent[1][1].direction, "backward");
  assert.equal(sent[1][1].jump_s, 5);
});

test("non-seek keys do nothing", async () => {
  const { sent, fire } = rig(10);
  fire("keydown", { key: "Tab" });
  fire("keydown", { key: "ArrowRight" }); // at the end already: no input follows
  await wait(30);
  assert.equal(sent.length, 0);
});

test("a throwing sink never reaches the player", () => {
  const seek = new EventTarget();
  seek.valueAsNumber = 0;
  trackScrub(seek, { duration: 10, currentTime: 0 }, () => { throw new Error("boom"); });
  seek.dispatchEvent(Object.assign(new Event("pointerdown"), { clientX: 0 }));
  seek.valueAsNumber = 500;
  seek.dispatchEvent(new Event("input"));
  seek.dispatchEvent(new Event("pointerup"));
});

test("media errors map to fixed messages and codes", () => {
  const cases = { 1: "aborted", 2: "fetch_failed", 3: "decode_failed", 4: "unsupported_format", 9: "media_failed" };
  for (const [code, expected] of Object.entries(cases)) {
    const err = mediaError({ code: Number(code), message: "PIPELINE_ERROR_DECODE: blob:https://example.test/x" });
    assert.equal(classifyError(err), expected);
    assert.equal(err.name, "MediaError");
    assert.doesNotMatch(errorFields(err, { detail: true }).err_msg || "", /blob|example/);
  }
});

test("play() rejections report the right reason", () => {
  const seen = [];
  const report = (stage, err) => seen.push([stage, errorFields(err)]);
  const dom = (name, message) => Object.assign(new Error(message), { name });
  playFailed(dom("NotAllowedError", "The request is not allowed by the user agent or the platform in the current context."), report);
  playFailed(dom("AbortError", "The play() request was interrupted by a call to pause()."), report);
  playFailed(dom("NotSupportedError", "The element has no supported sources."), report);
  playFailed(new TypeError("boom"), report);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0], ["playback", { err_name: "NotAllowedError", err_code: "autoplay_blocked" }]);
  assert.equal(seen[1][1].err_name, "TypeError");
});
