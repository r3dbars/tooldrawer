import test from "node:test";
import assert from "node:assert/strict";
import atelier from "../src/telemetry/controls/atelier.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { read } from "./helpers.mjs";

const sources = ["src/ui/craft/commands.js", "src/ui/craft/pages.js", "src/worker/tools-page.js"].map(read);
const calls = sources.flatMap(src => [...src.matchAll(/control\((?:"atelier\.[a-z_]+"|how)[^;]*\);/g)].map(m => m[0]));

test("atelier control IDs are valid, sorted, unique, merged and in use", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("atelier:")), []);
  assert.deepEqual([...new Set(atelier)].sort(), atelier);
  for (const id of atelier) assert.ok(CONTROL_SET.has(id), id);
  const used = new Set(sources.flatMap(src => src.match(/atelier\.[a-z0-9_]+/g) || []));
  assert.deepEqual([...used].sort(), atelier);
});

test("atelier control calls pass only fixed fields, never text, links or names", () => {
  assert.ok(calls.length);
  for (const call of calls)
    assert.doesNotMatch(call.replace(/^control\((?:"[^"]+"|how)/, ""), /textContent|innerText|\.value\b|\.name\b|href|aria-label|input\b/, call);
});
