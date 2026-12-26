import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import app from "../src/telemetry/controls/app.js";
import { classifyError } from "../src/telemetry/vocab.js";
import { reportError, diagnosticLog } from "../src/ui/metrics.js";

// The shell (src/ui/app.js, boot.js and drawer.js) reads the page at import
// time, so these checks read its source: every app.* label it emits is
// registered, and every registered label is used.
const source = (await Promise.all(["app.js", "boot.js", "drawer.js", "model-storage.js"].map(f =>
  readFile(new URL("../src/ui/" + f, import.meta.url), "utf8")))).join("\n");

test("app control IDs are valid, sorted and registered", () => {
  assert.ok(app.length > 0);
  assert.deepEqual([...app].sort(), app);
  for (const id of app) assert.ok(CONTROL_SET.has(id), id);
});

test("every app control label in the shell is registered and every registered label is used", () => {
  const used = new Set([...source.matchAll(/["'](app\.[a-z0-9_.]+)["']/g)].map(m => m[1]));
  for (const id of used) assert.ok(app.includes(id), "unregistered " + id);
  for (const id of app) assert.ok(used.has(id), "unused " + id);
});

test("lazy tool loads no longer fail silently", () => {
  // Each loadTool/loadLibrary/loadIntentHelpers rejection reaches reportError.
  assert.doesNotMatch(source, /load(Tool|Library|IntentHelpers)\([^)]*\)\.then\([^)]*\)\.catch\(\(\) => \{\}\)/);
  assert.doesNotMatch(source, /loadTool\([^)]*\)\.then\([a-zA-Z]+, \(\) => \{\}\)/);
  assert.doesNotMatch(source, /\.catch\(\(\) => \{\}\)/);
});

test("controls carry only fixed fields, never text from the page", () => {
  for (const m of source.matchAll(/control\("app\.[a-z_]+"(?:, \{([^}]*)\})?\)/g)) {
    const keys = (m[1] || "").split(",").map(p => p.split(":")[0].trim()).filter(Boolean);
    for (const k of keys) assert.ok(["tool", "on", "index", "count"].includes(k), "field " + k + " in " + m[0]);
  }
  // Search text, link text and file names stay out of control data.
  assert.doesNotMatch(source, /control\([^)]*(drawerSearch\.value|textContent|\.name\b|href)/);
});

test("browser module load failures classify as module_load_failed", () => {
  for (const message of [
    "Failed to fetch dynamically imported module: https://tooldrawer.app/chunk-abc.js",
    "Importing a module script failed.",
    "error loading dynamically imported module: https://tooldrawer.app/chunk-abc.js",
  ]) assert.equal(classifyError(new TypeError(message)), "module_load_failed", message);
});

test("a lazy chunk failure is logged locally as a bounded network error without the URL", () => {
  const n = diagnosticLog().length;
  reportError("network", new TypeError("Failed to fetch dynamically imported module: https://tooldrawer.app/studio-x.js"), { tool: "voice" });
  const entry = diagnosticLog().slice(n).find(e => e.event === "error");
  assert.ok(entry);
  assert.equal(entry.action, "network");
  assert.equal(entry.fields.err_code, "module_load_failed");
  assert.equal(entry.fields.err_name, "TypeError");
  assert.equal(entry.fields.tool, "voice");
  assert.doesNotMatch(JSON.stringify(entry), /tooldrawer\.app|studio-x/);
  assert.equal(entry.sent, false);
});
