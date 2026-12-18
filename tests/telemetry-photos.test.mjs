import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import photosControls from "../src/telemetry/controls/photos.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { upscale, erase } from "../src/tools/photos.js";
import { diagnosticLog } from "../src/ui/metrics.js";

const source = ["src/tools/photos.js", "src/tools/sticker.js"]
  .map((p) => readFileSync(new URL("../" + p, import.meta.url), "utf8"))
  .join("\n");

test("photos control IDs are valid, sorted and registered", () => {
  assert.ok(photosControls.length > 0);
  assert.deepEqual([...photosControls].sort(), photosControls);
  assert.equal(new Set(photosControls).size, photosControls.length);
  for (const id of photosControls) {
    assert.ok(CONTROL_SET.has(id), id);
    assert.ok(id.startsWith("photos."), id);
  }
  assert.deepEqual(INVALID_CONTROLS.filter((x) => x.startsWith("photos:")), []);
});

test("every photos control the tools emit is listed, and every listed one is emitted", () => {
  const used = new Set(source.match(/"photos\.[a-z0-9_.]+"/g).map((s) => s.slice(1, -1)));
  assert.deepEqual([...used].sort(), [...photosControls].sort());
});

test("telemetry calls in photo tools carry no file names or file contents", () => {
  const calls = source.match(/\b(?:tap|control|reportError|failed|mark|fail)\([^;]*\)/g) ?? [];
  assert.ok(calls.length > 10);
  for (const call of calls) assert.doesNotMatch(call, /file\.name|\.name\b(?!\s*===)|textContent|aria/, call);
});

const fresh = () => diagnosticLog().length;
const errorsSince = (n) => diagnosticLog().slice(n).filter((e) => e.event === "error");

test("an oversized photo reports input_read with the tool and the original message", async () => {
  const n = fresh();
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  await assert.rejects(upscale(ctx, { size: 13e6, name: "Holiday Beach Party.png" }), (err) => {
    assert.match(err.message, /under 12 MB/);
    // Marked so the shared run handler does not report it a second time.
    assert.equal(err[Symbol.for("td.reported")], true);
    return true;
  });
  const [entry] = errorsSince(n);
  assert.equal(entry.action, "input_read");
  assert.equal(entry.fields.tool, "upscale");
  assert.equal(entry.fields.err_name, "Error");
  assert.doesNotMatch(JSON.stringify(entry), /Holiday|Beach/);
});

test("an image that cannot be decoded reports input_decode with the real error name", async () => {
  const n = fresh();
  const ctx = { tool: { id: "erase" }, signal: new AbortController().signal };
  // No DOM in node, so decoding fails the way a broken decoder would.
  await assert.rejects(erase(ctx, { size: 10, type: "image/png", name: "Avery Lane portrait.png" }));
  const [entry] = errorsSince(n);
  assert.equal(entry.action, "input_decode");
  assert.equal(entry.fields.tool, "erase");
  assert.equal(entry.fields.err_name, "ReferenceError");
  assert.doesNotMatch(JSON.stringify(diagnosticLog()), /Avery|portrait/);
});

test("a cancelled run is not reported as a failure", async () => {
  const n = fresh();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(upscale({ tool: { id: "upscale" }, signal: controller.signal }, { size: 14e6 }));
  assert.deepEqual(errorsSince(n), []);
});
