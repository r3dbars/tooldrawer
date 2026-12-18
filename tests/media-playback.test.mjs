import { test } from "node:test";
import assert from "node:assert/strict";
import { watchPlayback } from "../src/tools/playback.js";

class Media extends EventTarget {
  currentTime = 0; playbackRate = 1; paused = true; ended = false; seeking = false; isConnected = true;
  src = "blob:one";
  getAttribute(name) { return name === "src" ? this.src : null; }
  fire(...types) { for (const t of types) this.dispatchEvent(new Event(t)); }
  play() { this.paused = false; this.fire("play", "playing"); }
  pause() { this.paused = true; this.fire("pause"); }
  seek(to) { this.seeking = true; this.fire("seeking"); this.currentTime = to; this.seeking = false; this.fire("seeked", "timeupdate"); }
  tick(to) { this.currentTime = to; this.fire("timeupdate"); }
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test("a shared player reports start, pause, resume, one seek per burst, speed, stall and end, with numbers only", async () => {
  const media = new Media(), sent = [];
  watchPlayback(media, "clip", (action, data) => sent.push({ action, ...data }), 20);
  watchPlayback(media, "clip", () => assert.fail("watched twice"));
  // Moving the playhead before the first play sets it up and reports nothing.
  media.seek(2.2);
  await wait(40);
  assert.deepEqual(sent, []);
  media.play();
  media.tick(3.4);
  media.pause();
  media.play();
  // A drag: three seeks in a row are one report from where it started.
  media.seek(5);
  media.seek(6.6);
  media.seek(1.2);
  await wait(40);
  media.playbackRate = 1.5;
  media.fire("ratechange");
  media.fire("waiting");
  media.fire("playing");
  media.currentTime = 9;
  media.ended = true;
  media.paused = true;
  media.fire("pause", "ended");
  // Play after the end rewinds first: a replay, not a seek.
  media.paused = false;
  media.seeking = true;
  media.fire("seeking");
  media.currentTime = 0;
  media.ended = false;
  media.seeking = false;
  media.fire("seeked", "play", "playing");
  await wait(40);
  const actions = sent.map(e => e.action);
  assert.deepEqual(actions, ["started", "paused", "resumed", "seek", "speed", "stalled", "recovered", "ended", "replayed"]);
  assert.deepEqual(sent[3], { action: "seek", player: "media", position_s: 1, rate_pct: 100, jump_s: 2, direction: "backward" });
  assert.equal(sent[4].rate_pct, 150);
  assert.equal(typeof sent[6].stall_ms, "number");
  for (const e of sent) {
    assert.equal(e.player, "media");
    for (const [k, v] of Object.entries(e)) if (!["action", "player", "direction"].includes(k)) assert.ok(Number.isInteger(v) && v >= 0, k);
  }
});

test("a new source starts over, and clearing a player reports no pause", () => {
  const media = new Media(), sent = [];
  watchPlayback(media, "caption", action => sent.push(action), 20);
  media.play();
  media.src = "blob:two";
  media.fire("emptied");
  media.play();
  media.src = "";
  media.pause();
  assert.deepEqual(sent, ["started", "started"]);
});

test("a chapter that streams before its WAV reports as a stream and stays one source when the WAV arrives", () => {
  const media = new Media(), sent = [];
  media.src = null;
  media.dataset = { stream: "1", source: "chapter" };
  watchPlayback(media, "audiobook", (action, data) => sent.push({ action, ...data }), 20);
  media.play();
  media.tick(2.4);
  media.fire("waiting");
  media.fire("playing");
  media.pause();
  // The WAV replaces the stream at the same place.
  delete media.dataset.stream;
  media.src = "blob:chapter";
  media.play();
  assert.deepEqual(sent.map(e => e.action + ":" + e.player),
    ["started:stream", "stalled:stream", "recovered:stream", "paused:stream", "resumed:media"]);
});
