// Sample recordings download only when someone reaches for them, so the page states each
// length in advance. It must read the same as the player once the file arrives.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
import { formatTime } from "../src/ui/components/clock.js";
import { resultExample } from "../src/ui/craft/result-examples.js";

const file = path => new URL("../" + path, import.meta.url);
const seconds = src => new Input({ formats: ALL_FORMATS, source: new BufferSource(readFileSync(file("public" + src))) }).computeDuration();

test("example captions state the length the player shows", async () => {
  let clips = 0;
  for (const id of ["transcribe", "clean-audio"]) {
    for (const [, length, src] of resultExample(id).matchAll(/ · ([\d:]+)<\/figcaption><audio [^>]*src="([^"]+)"/g)) {
      assert.equal(length, formatTime(await seconds(src)), src);
      clips++;
    }
  }
  assert.equal(clips, 3);
});

test("the home page clock knows each recording's length", async () => {
  const site = readFileSync(file("src/worker/site.js"), "utf8"), start = readFileSync(file("src/ui/atelier/start.client.js"), "utf8");
  const clips = [...site.matchAll(/<audio preload="none" id="([\w-]+)" src="([^"]+)"/g)];
  assert.equal(clips.length, 2);
  for (const [, id, src] of clips) {
    const stated = Number(new RegExp(`sound: "${id}",\\s*seconds: ([\\d.]+)`).exec(start)?.[1]);
    assert.ok(Math.abs(stated - await seconds(src)) < 0.05, `${src} is stated as ${stated} s`);
  }
});
