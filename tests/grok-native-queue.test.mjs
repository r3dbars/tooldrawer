import test from "node:test";
import assert from "node:assert/strict";
import { nativeQueue } from "../src/ui/grok-voice.js";
import { encodeWav } from "../src/tools/encode-wav.js";

class Media extends EventTarget {
  currentTime = 0;
  paused = true;
  ended = false;
  starts = [];
  async play() {
    if (this.rejected) throw Error("Playback interrupted");
    // A new media load may restore the default rate before playback.
    this.playbackRate = this.defaultPlaybackRate ?? 1;
    this.starts.push([this.currentTime, this.playbackRate, this.src.length]);
    this.paused = this.ended = false;
  }
  pause() {
    this.paused = true;
    queueMicrotask(() => this.dispatchEvent(new Event("pause")));
  }
  end() {
    this.ended = true;
    this.pause();
    this.dispatchEvent(new Event("ended"));
  }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const part = i => ({start:i*4,end:i*4+4,bytes:new Uint8Array(48).fill(i+1)});

function fixture(t) {
  const previous = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      this.result = "x".repeat(blob.size);
      queueMicrotask(() => this.onload());
    }
  };
  t.after(() => { if (previous) globalThis.FileReader=previous; else delete globalThis.FileReader; });
  const media = new Media(), events = [];
  const queue = nativeQueue(media,encodeWav,()=>events.push("drain"),()=>events.push("interrupted"));
  return {queue, media, events};
}

test("Grok iPhone can resume after media interruption at the same word and group ready speech", async t => {
  const {queue,media,events}=fixture(t);
  const parts = [part(0)];
  queue.start(parts, 1);
  await tick();
  media.currentTime=1.75;
  media.pause();
  await tick();
  assert.deepEqual(events,["interrupted"]);
  assert.equal(queue.offset,1.75);
  assert.equal(queue.playing,false);
  queue.start(parts,1.25);
  await tick();
  assert.deepEqual(media.starts[1],[1.75,1.25,92]);
  for (let i=1;i<=3;i++) { parts.push(part(i));queue.append(); }
  media.end();
  await tick();
  assert.equal(queue.time,4);
  assert.deepEqual(media.starts[2],[0,1.25,188]);
  media.end();
  await tick();
  assert.equal(queue.offset,16);
  assert.deepEqual(events,["interrupted","drain"]);
});

test("Grok iPhone cancellation invalidates pending playback and denied play stays resumable",async t=>{
  const {queue,media,events}=fixture(t);
  queue.start([part(0)],1);
  queue.pause();
  await tick();
  assert.equal(media.starts.length,0);
  media.rejected=true;
  queue.start([part(0)],1);
  await tick();
  assert.deepEqual(events,["interrupted"]);
  assert.equal(queue.offset,0);
  media.rejected=false;
  queue.start([part(0)],1);
  await tick();
  assert.equal(media.starts.length,1);
});

test("a short Grok opening hands off to ready phrases without a false stall", async t => {
  const {queue, media, events} = fixture(t);
  const parts = [{...part(0),end:1}];
  queue.start(parts,1.5);
  await tick();
  for (let i=1;i<=2;i++) {
    const phrase = part(i);
    parts.push({...phrase,start:phrase.start-3,end:phrase.end-3});
    queue.append();
  }
  media.end();
  await tick();
  assert.equal(queue.time,1);
  assert.equal(media.starts.length,2);
  assert.equal(media.starts[1][1],1.5);
  assert.deepEqual(events,[]);
  media.end();
  await tick();
  assert.equal(queue.offset,9);
  assert.deepEqual(events,["drain"]);
});
