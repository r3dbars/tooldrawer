import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import studio from "../src/telemetry/controls/studio.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { classifyError } from "../src/telemetry/vocab.js";
import { control, diagnosticLog } from "../src/ui/metrics.js";
import { parseCues } from "../src/tools/workflow-audio.js";
import { editSession } from "../src/tools/workflow-kit.js";

const sources = ["../src/tools/studio.js", "../src/tools/workflow-audio.js", "../src/tools/sound.js"].map(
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

test("an editing session reports one event with lengths only", () => {
  const input = Object.assign(new EventTarget(), { value: "Hola, Rosa" });
  const seen = [];
  editSession(input, (shape) => {
    seen.push(shape);
    control("studio.cue_edit", { tool: "translate-subtitles", ...shape, index: 2 });
  });
  input.dispatchEvent(new Event("focus"));
  input.value = "Hello, Rosa. Good morning";
  input.dispatchEvent(new Event("change"));
  input.dispatchEvent(new Event("focus"));
  input.value = "Hello";
  input.dispatchEvent(new Event("change"));
  assert.deepEqual(seen, [
    { chars: 25, chars_added: 15, chars_removed: 0 },
    { chars: 5, chars_added: 0, chars_removed: 20 },
  ]);
  const entries = diagnosticLog().filter((e) => e.event === "control" && e.action === "studio.cue_edit");
  assert.equal(entries.length, 2);
  for (const { fields, sent } of entries) {
    assert.equal(sent, false, "reporting is off in this process");
    for (const [k, v] of Object.entries(fields))
      if (typeof v === "string") assert.equal(k, "tool", "only the tool id is a string");
    assert.ok(!JSON.stringify(fields).includes("Rosa"));
  }
});

test("a failed callback never breaks the edit field", () => {
  const input = Object.assign(new EventTarget(), { value: "" });
  editSession(input, () => { throw Error("boom"); });
  input.value = "Synthetic";
  assert.doesNotThrow(() => input.dispatchEvent(new Event("change")));
});

test("readable workflow errors carry a fixed reason instead of unknown", () => {
  const caught = (f) => { try { f(); } catch (e) { return e; } };
  const broken = caught(() => parseCues("Broken\n00:02 --> 00:05\nHola"));
  assert.match(broken.message, /caption timing/);
  assert.equal(classifyError(broken), "bad_format");
  assert.equal(classifyError(caught(() => parseCues("WEBVTT\n\nNOTE only"))), "empty_input");
  const many = Array.from({ length: 151 }, (_, i) => `00:00:${String(i % 60).padStart(2, "0")}.000 --> 00:00:${String(i % 60).padStart(2, "0")}.500\nHola`).join("\n\n");
  assert.equal(classifyError(caught(() => parseCues(many))), "too_large");
});
