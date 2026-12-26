import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { barriers } from "../scripts/flux-barriers.mjs";
import { summarize } from "../scripts/flux-pilot.mjs";
import imageControls from "../src/telemetry/controls/image.js";

const visits = {
  td_tool_opened: 100, "image.unsupported": 20, "image.pro_interest": 5,
  "image.download_started": 40, "image.download_completed": 30,
  "image.generate_started": 60, "image.generate_completed": 48,
  "image.saved": 24, "image.generate_failed": 18,
};
const web = { scope: "synthetic", device_class: "computer", complete: true,
  unmatchedVisits: 3, ambiguousVisits: 2, visits };
const pilot = { scope: "synthetic", target: "mac_chrome", probes: {
  reports: 11, "probe.not_run": 1, "probe.ok": 4, "probe.low_memory": 1,
  "probe.webgpu": 1, "probe.gpu_limit": 1, "probe.quota": 2, "probe.timeout": 1,
} };

test("each image control uses its own eligible visits, even with cached starts and retries", () => {
  const result = barriers(web);
  assert.deepEqual(Object.keys(result.stages).sort(), imageControls);
  assert.deepEqual(result.stages["image.pro_interest"], {
    parent: "image.unsupported", numerator: 5, denominator: 20, rate: 0.25,
  });
  assert.deepEqual(result.excluded, { unmatchedVisits: 3, ambiguousVisits: 2 });
  assert.deepEqual(Object.fromEntries(Object.entries(result.stages).map(([k, v]) => [k, v.rate])), {
    "image.unsupported": 0.2, "image.pro_interest": 0.25,
    "image.download_started": 0.4, "image.download_completed": 0.75,
    "image.generate_started": 0.6, "image.generate_completed": 0.8,
    "image.saved": 0.5, "image.generate_failed": 0.18,
  });
  assert.deepEqual(result.downloadWithoutObservedCompletion, { numerator: 10, denominator: 40, rate: 0.25 });
  assert.deepEqual(result.saveAfterPreviewPerOpen, { numerator: 24, denominator: 100, rate: 0.24 });
});

test("no observations give null rates, distinct from zero interest among blocked visits", () => {
  const empty = Object.fromEntries(Object.keys(visits).map(key => [key, 0]));
  const result = barriers({ ...web, visits: empty });
  for (const metric of [...Object.values(result.stages), result.downloadWithoutObservedCompletion,
    result.saveAfterPreviewPerOpen]) assert.equal(metric.rate, null);
  const blocked = barriers({ ...web, scope: "unattributed", device_class: "unknown",
    visits: { ...empty, td_tool_opened: 1, "image.unsupported": 1 } });
  assert.equal(blocked.stages["image.pro_interest"].rate, 0);
  assert.equal(blocked.scope, "unattributed");
  assert.equal(blocked.downloadWithoutObservedCompletion.rate, null);
});

test("reject partial, unscoped, mixed, raw and impossible visit counts", () => {
  for (const patch of [{ complete: false }, { scope: "audit" }, { scope: "basic" },
    { device_class: "mixed" }, { unmatchedVisits: -1 }, { ambiguousVisits: 0.5 },
    { visit: "private" }, { probes: pilot.probes }, { visits: [] }])
    assert.throws(() => barriers({ ...web, ...patch }));
  for (const patch of [{ "image.pro_interest": 21 }, { "image.unsupported": 101 },
    { "image.download_completed": 41 }, { "image.generate_completed": 61 },
    { "image.saved": 49 }, { "image.saved": undefined }, { "image.saved": "1" },
    { td_tool_opened: Number.MAX_SAFE_INTEGER + 1 }, { "image.extra": 1 }])
    assert.throws(() => barriers({ ...web, visits: { ...visits, ...patch } }));
});

test("desktop first blockers reconcile separately from unrun checks and web counts", () => {
  const result = barriers(pilot);
  assert.equal(result.attempted, 10);
  assert.equal(result.notRun, 1);
  assert.deepEqual(Object.values(result.checks).map(m => m.rate), [0.4, 0.1, 0.2, 0.2, 0.1]);
  const skipped = barriers({ ...pilot, probes: { reports: 3, "probe.not_run": 3 } });
  assert.equal(skipped.checks.passedPreflight.rate, null);
  for (const patch of [{ reports: 12 }, { reports: 10 }, { "probe.ok": null },
    { "probe.low_memory": -1 }, { "probe.invalid": 1 }, { "probe.ok": 1.2 }])
    assert.throws(() => barriers({ ...pilot, probes: { ...pilot.probes, ...patch } }));
  assert.throws(() => barriers({ ...pilot, target: "iphone_safari" }));
  assert.throws(() => barriers({ ...pilot, target: "mac_chromium" }));
});

test("accept only the selected count columns from a synthetic portable pilot summary", () => {
  const target = "windows_chromium";
  const rows = ["opfs", "gpu_memory", "gpu_test", "ok"].map(probe => JSON.stringify({
    version: 2, target, ram: "unknown", graphics: "unknown", probe, size: 512, assumedStoredBytes: 0,
    download: "not_run", generation: "not_run", savedPng: "not_run",
  }));
  const group = summarize(rows.join("\n")).portable[target];
  assert.throws(() => barriers({ scope: "pilot", target, probes: group }));
  const probes = Object.fromEntries(Object.entries(group).filter(([k]) => k === "reports" || k.startsWith("probe.")));
  const result = barriers({ scope: "synthetic", target, probes });
  assert.deepEqual(result.checks.stoppedAtGraphics, { numerator: 2, denominator: 4, rate: 0.5 });
  assert.equal(result.checks.stoppedAtStorage.rate, 0.25);
});

test("stdin only, safe help and no content in error output", () => {
  const file = fileURLToPath(new URL("../scripts/flux-barriers.mjs", import.meta.url));
  const run = (input, ...args) => spawnSync(process.execPath, [file, ...args], { input, encoding: "utf8" });
  for (const example of [web, pilot]) {
    const result = run(JSON.stringify(example));
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), barriers(example));
  }
  assert.equal(run("private", "--help").status, 0);
  for (const result of [run("private"), run('{"private":"content"}'), run("private", "--typo")]) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /private|content/);
  }
});
