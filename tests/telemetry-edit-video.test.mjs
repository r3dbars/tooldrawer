// Edit Video reports one quality check (how many words it found and how many
// possible cuts it left alone) and which edits were made. Never words, times, names or the video.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { validEvent } from "../src/worker/event-schema.js";
import { basicEvent } from "../src/telemetry/basic.js";
import controls from "../src/telemetry/controls/edit_video.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";

const read = path => readFileSync(new URL("../src/tools/" + path, import.meta.url), "utf8");
const panel = read("edit-video.js");
const parts = readdirSync(new URL("../src/tools/edit-video/", import.meta.url)).filter(name => name.endsWith(".js"));

const checked = extra => ({ event: "quality", action: "checked", tool: "edit-video", surface: "web", edition: "full",
  visit: randomUUID(), id: randomUUID(), run: randomUUID(), check: "edit_video_results", items: 120, issues: 2, ...extra });

test("the collector accepts the Edit Video check with counts only", () => {
  assert.equal(validEvent(checked()), true);
  assert.equal(basicEvent("quality", "checked"), false, "sent only with detailed reports");
  for (const extra of [{ check: "my interview" }, { items: "um" }, { issues: -1 }, { transcript: "um" }, { filename: "clip.mp4" }])
    assert.equal(validEvent(checked(extra)), false, JSON.stringify(extra));
});

test("the panel passes only counts to the check", () => {
  const calls = [...panel.matchAll(/ctx\.measure\?\.\((.*)\);/g)].map(m => m[1]);
  assert.deepEqual(calls, ['"edit_video_results", pieces.filter(piece => !piece.pause).length, held']);
  assert.doesNotMatch(panel, /ctx\.measure\(/, "measure is missing when detailed reports are off");
});

test("only loads.js reports from the editor's folder, and the worker never imports it", () => {
  for (const name of parts.filter(name => name !== "loads.js")) {
    const source = read("edit-video/" + name);
    assert.doesNotMatch(source, /ui\/metrics\.js|sendBeacon|\/api\/(?:panel-)?events/, name);
    if (name !== "analyze.js") assert.doesNotMatch(source, /loads\.js"/, name);
  }
});

test("edit controls are valid, sorted, emitted and accepted with a count", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("edit_video:")), []);
  assert.deepEqual([...controls].sort(), controls);
  const emitted = [...panel.matchAll(/changed\("[^"]+", "([a-z_]+)"|edited\("([a-z_]+)"|moved\("[^"]+", "([a-z_]+)"/g)]
    .map(([, a, b, c]) => "edit_video." + (a ?? b ?? c));
  assert.deepEqual([...new Set(emitted)].sort(), controls);
  for (const action of controls) {
    assert.ok(CONTROL_SET.has(action), action);
    const { check, items, issues, run, ...event } = checked({ event: "control", action, count: 3 });
    assert.equal(validEvent(event), true, action);
    assert.equal(validEvent({ ...event, text: "um" }), false, action);
  }
  assert.equal(basicEvent("control", "edit_video.cut"), false, "sent only with detailed reports");
});

test("an edit reports how many pieces changed, never the pieces", () => {
  const calls = [...panel.matchAll(/(?<!\w)control\(("edit_video[^\n]*)\);/g)].map(m => m[1]);
  assert.deepEqual(calls, ['"edit_video." + name, { tool: "edit-video", ...(count && { count }) }']);
  assert.match(panel, /edited\(name, result\.words \+ result\.pauses\)/);
});

test("the command can report every code the editor's page gives, and never its words", async () => {
  const { ERROR_CODES } = await import("../src/telemetry/vocab.js");
  const { CLI_ERROR_CODES } = await import("../packages/tooldrawer/src/core/reasons.mjs");
  const files = ["agent", "failure", "assets", "clarity", "download", "precise"].map(name => `edit-video/${name}.js`);
  const given = new Set([...files, "cached-model.js"].flatMap(file => [...read(file).matchAll(/"([a-z]+(?:_[a-z0-9]+)+)"/g)].map(m => m[1]))
    .filter(code => ERROR_CODES.includes(code)));
  assert.ok(given.size >= 10, [...given].join(" "));
  for (const code of given) assert.ok(CLI_ERROR_CODES.includes(code), code);
  // The page runs in Chrome with nothing else reachable, and has no reports of its own.
  assert.doesNotMatch(read("edit-video/agent.js"), /loads\.js"|analyze\.js"/);
});
