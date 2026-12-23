import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";

const file = path => readFileSync(new URL("../src/home/chapters/" + path, import.meta.url));
const seconds = src => new Input({ formats: ALL_FORMATS, source: new BufferSource(file(src)) }).computeDuration();

test("the home recordings follow their waveform, transcript and edit clocks", async () => {
  const durations = {};
  for (const [name, times] of Object.entries(JSON.parse(file("voice/assets/times.json")))) {
    durations["voice/assets/" + name + ".mp3"] = times.read.at(-1);
    durations["voice/assets/hello-" + name + ".mp3"] = times.hello.at(-1);
  }
  const take = JSON.parse(file("video/assets/take.json"));
  for (const id of ["messy", "clean"]) durations["video/assets/" + id + ".mp3"] = take[id].seconds;
  for (const id of ["noisy", "clean"]) durations["clean/assets/" + id + ".mp3"] = JSON.parse(file("clean/assets/recording.json")).seconds;
  durations["transcribe/assets/recording.mp3"] = JSON.parse(file("transcribe/assets/recording.json")).seconds;
  assert.equal(Object.keys(durations).length, 21);
  for (const [src, expected] of Object.entries(durations)) {
    const actual = await seconds(src);
    assert.ok(Math.abs(actual - expected) < 0.05, src + " is " + actual + " s, expected " + expected);
  }
});
