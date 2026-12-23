// Check the clock shown before a homepage recording downloads.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
const file = path => new URL("../" + path, import.meta.url);
const seconds = src => new Input({ formats: ALL_FORMATS, source: new BufferSource(readFileSync(file("public/" + src.slice(1)))) }).computeDuration();

test("the home page clock knows each recording's length", async () => {
  const site = readFileSync(file("src/worker/site.js"), "utf8"), start = readFileSync(file("src/ui/atelier/start.client.js"), "utf8");
  const clips = [...site.matchAll(/<audio preload="none" id="([\w-]+)" src="([^"]+)"/g)];
  assert.equal(clips.length, 2);
  for (const [, id, src] of clips) {
    const stated = Number(new RegExp(`sound: "${id}",\\s*seconds: ([\\d.]+)`).exec(start)?.[1]);
    assert.ok(Math.abs(stated - await seconds(src)) < 0.05, `${src} is stated as ${stated} s`);
  }
});
