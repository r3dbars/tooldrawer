import test from "node:test";
import assert from "node:assert/strict";
import { voiceMark } from "../src/tools/voice-mark.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { PHONON_VOICES } from "../src/tools/phonon-voices.js";
import { QUICK_VOICES } from "../src/tools/quick-voices.js";

test("every voice has a mark of its own, drawn inside its 28 by 28 box", () => {
  const owners = new Map();
  for (const voice of [...KOKORO_VOICES, ...PHONON_VOICES, ...QUICK_VOICES]) {
    const mark = voiceMark(voice);
    assert.equal(owners.get(mark), undefined, `${voice.name} has the same mark as ${owners.get(mark)}`);
    owners.set(mark, voice.name);
    const dots = [...mark.matchAll(/cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)].map(dot => dot.slice(1).map(Number));
    assert.ok(dots.length > 8, `${voice.name} has only ${dots.length} dots`);
    for (const [x, y, r] of dots) assert.ok(Math.min(x, y) >= r && Math.max(x, y) <= 28 - r, `${voice.name} has a dot at ${x}, ${y}`);
  }
});
