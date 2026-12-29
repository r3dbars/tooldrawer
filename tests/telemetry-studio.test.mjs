import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import studio from "../src/telemetry/controls/studio.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";

const sources = ["../src/tools/studio.js", "../src/tools/sound.js",
  "../src/tools/identify-speakers/add-words.js", "../src/tools/identify-speakers/turns.js"].map(
  (p) => readFileSync(new URL(p, import.meta.url), "utf8"),
);

test("studio control labels are sorted, unique, valid and all registered", () => {
  assert.deepEqual([...studio].sort(), studio, "keep the list sorted");
  assert.equal(new Set(studio).size, studio.length);
  assert.deepEqual(INVALID_CONTROLS.filter((e) => e.startsWith("studio:")), []);
  for (const id of studio) assert.ok(CONTROL_SET.has(id), id);
});

test("every studio label the drawers emit is listed, and every listed label is emitted", () => {
  // A literal ending in "_" is the prefix of a composed label ("studio.save_" + ext).
  const used = new Set(sources.flatMap((s) => s.match(/"studio\.[a-z0-9_]+"/g) ?? []).map((s) => s.slice(1, -1))
    .filter((id) => !id.endsWith("_")));
  assert.deepEqual([...used].sort(), studio);
});

test("the drawers name controls explicitly, never through data-td-control as well", () => {
  for (const s of sources) assert.doesNotMatch(s, /data-td-control|dataset\.tdControl/);
});
