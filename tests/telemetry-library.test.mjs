// Library telemetry: drawer browsing, recent and favorite tools and the browse
// handoff. Synthetic input only; nothing leaves the
// process because reporting is never turned on here (entries stay in the local
// diagnostics log, which records every call).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import library from "../src/telemetry/controls/library.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { diagnosticLog } from "../src/ui/metrics.js";

const OWNED = ["library.js", "browse-tools.js", "recent-tools.js"]
  .map(name => [name, readFileSync(new URL("../src/ui/" + name, import.meta.url), "utf8")]);
const since = n => diagnosticLog().slice(n);
const mark = () => diagnosticLog().length;

test("every library control ID is valid, sorted and accepted", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("library:")), []);
  assert.deepEqual([...library].sort(), library);
  for (const id of library) assert.ok(CONTROL_SET.has(id), id);
});

test("every control the library code emits is in the library list", () => {
  const used = new Set();
  for (const [, source] of OWNED) {
    for (const [, id] of source.matchAll(/control\("(library\.[a-z0-9_.]+)"[,)]/g)) used.add(id);
  }
  // The filter tabs build their ID from fixed tab names.
  for (const tab of ["all", "favorites", "recent"]) used.add("library.filter_" + tab);
  for (const id of used) assert.ok(library.includes(id), id + " missing from controls/library.js");
  for (const id of library) assert.ok(used.has(id), id + " is listed but never emitted");
});

test("library code never sends the search text, only its length", () => {
  const source = OWNED.find(([name]) => name === "library.js")[1];
  for (const line of source.split("\n").filter(l => /control\(/.test(l))) {
    assert.doesNotMatch(line.replace(/search\.value\.trim\(\)\.length/g, ""), /search\.value|\bq\b|query/, line);
  }
});

test("browse opens the unfiltered directory without storing the query", async t => {
  const saved = globalThis.location;
  t.after(() => { if (saved === undefined) delete globalThis.location; else globalThis.location = saved; });
  let assigned;
  globalThis.location = { assign: url => { assigned = url; } };
  const { browseTools } = await import("../src/ui/browse-tools.js");
  const start = mark();
  let prevented = false;
  browseTools({ button: 0, preventDefault: () => { prevented = true; } }, "  invoice for Maple Street Bakery  ");
  assert.equal(assigned, "/tools");
  assert.ok(prevented);
  const entries = since(start);
  assert.deepEqual(entries.map(e => [e.event, e.action]), [["control", "library.browse_tools"]]);
  assert.deepEqual(entries[0].fields, { chars: "invoice for Maple Street Bakery".length });
  assert.doesNotMatch(JSON.stringify(entries), /Maple|invoice|Bakery/);
  assert.doesNotMatch(OWNED.find(([name]) => name === "browse-tools.js")[1], /sessionStorage/);
});

test("recent tools report storage failures, except the sandbox's expected denial", async t => {
  const saved = globalThis.localStorage;
  t.after(() => { if (saved === undefined) delete globalThis.localStorage; else globalThis.localStorage = saved; });
  const { writeRecent, listRecent } = await import("../src/ui/recent-tools.js");
  globalThis.localStorage = {
    getItem() { throw Object.assign(new Error("The operation is insecure."), { name: "SecurityError" }); },
    setItem() { throw Object.assign(new Error("The operation is insecure."), { name: "SecurityError" }); },
  };
  let start = mark();
  assert.deepEqual(listRecent("recent"), []);
  writeRecent("favorites", ["voice"]);
  assert.deepEqual(listRecent("favorites"), ["voice"], "session-only favorites still work");
  assert.equal(since(start).filter(e => e.event === "error").length, 0);

  // A different error from the browse test, so the 2 s duplicate filter keeps it.
  globalThis.localStorage = { setItem() { throw new TypeError("storage is broken"); } };
  start = mark();
  writeRecent("recent", ["voice"]);
  const errors = since(start).filter(e => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "storage");
});

