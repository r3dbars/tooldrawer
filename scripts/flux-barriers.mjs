// Measure Image Generator barriers from one aggregate JSON object, offline.
// node scripts/flux-barriers.mjs < counts.json
// Supply ordered web visit counts or a separate desktop pilot probe summary.
// See docs/flux-barriers.md for the scope, exact labels and synthetic examples.
import { readFileSync } from "node:fs";
import { isMain, readArgs } from "./args.mjs";

function checkKeys(object, allowed) {
  if (!object || typeof object !== "object" || Array.isArray(object) ||
      Object.keys(object).some(key => !allowed.includes(key))) throw Error("Unexpected aggregate field.");
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error("Expected a nonnegative integer count.");
  return value;
}

function share(numerator, denominator) {
  if (numerator > denominator) throw Error("A stage exceeds its eligible group.");
  return { numerator, denominator, rate: denominator ? numerator / denominator : null };
}

// Each child counts distinct visits with the entire ordered path from the open.
// Branches can overlap. A cached generation needs no transfer.
const parents = {
  "image.unsupported": "td_tool_opened",
  "image.pro_interest": "image.unsupported",
  "image.download_started": "td_tool_opened",
  "image.download_completed": "image.download_started",
  "image.generate_started": "td_tool_opened",
  "image.generate_completed": "image.generate_started",
  "image.saved": "image.generate_completed",
  "image.generate_failed": "td_tool_opened",
};

function web(input) {
  checkKeys(input, ["scope", "device_class", "complete", "unmatchedVisits", "ambiguousVisits", "visits"]);
  const { scope, device_class, complete, unmatchedVisits, ambiguousVisits, visits } = input;
  if (!["synthetic", "unattributed"].includes(scope) || complete !== true ||
      !["computer", "iphone", "ipad", "android", "other", "unknown"].includes(device_class))
    throw Error("Expected one complete, scoped web cohort.");
  checkKeys(visits, ["td_tool_opened", ...Object.keys(parents)]);
  const stages = {};
  for (const [action, parent] of Object.entries(parents))
    stages[action] = { parent, ...share(count(visits[action]), count(visits[parent])) };
  const { numerator: completed, denominator: started } = stages["image.download_completed"];
  return {
    scope, device_class, opens: visits.td_tool_opened,
    excluded: { unmatchedVisits: count(unmatchedVisits), ambiguousVisits: count(ambiguousVisits) },
    stages, downloadWithoutObservedCompletion: share(started - completed, started),
    saveAfterPreviewPerOpen: share(visits["image.saved"], visits.td_tool_opened),
  };
}

// Each pilot report stops at its first blocker. Only the aggregate probe
// columns from one desktop method and platform belong in this denominator.
const outcomes = {
  passedPreflight: ["ok"],
  lowMemoryHint: ["low_memory"],
  stoppedAtGraphics: ["webgpu", "gpu_limit", "gpu_size", "gpu_test", "gpu_memory"],
  stoppedAtStorage: ["opfs", "quota", "quota_unknown"],
  inconclusive: ["desktop", "inventory", "size", "timeout", "unavailable", "worker"],
};

function pilot(input) {
  checkKeys(input, ["scope", "target", "probes"]);
  const { scope, target, probes } = input;
  const portable = ["mac_chromium", "windows_chromium"].includes(target);
  if (!["synthetic", "pilot"].includes(scope) ||
      !(portable || ["mac_chrome", "windows_chrome"].includes(target)))
    throw Error("Expected one desktop pilot group.");
  const labels = Object.values(outcomes).flat().map(code => "probe." + code);
  if (!portable) labels.push("probe.not_run");
  checkKeys(probes, ["reports", ...labels]);
  const reports = count(probes.reports);
  const read = code => Object.hasOwn(probes, "probe." + code) ? count(probes["probe." + code]) : 0;
  const notRun = read("not_run");
  const attempted = reports - notRun;
  const checks = {};
  let total = 0;
  for (const [name, codes] of Object.entries(outcomes)) {
    const n = codes.reduce((sum, code) => sum + read(code), 0);
    checks[name] = share(n, attempted);
    total += n;
  }
  if (total !== attempted) throw Error("Probe counts must reconcile to reports.");
  return { scope, target, reports, notRun, attempted, checks };
}

export function barriers(input) {
  return input && Object.hasOwn(input, "probes") ? pilot(input) : web(input);
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  try {
    console.log(JSON.stringify(barriers(JSON.parse(readFileSync(0, "utf8"))), null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Expected one aggregate JSON object." : error.message);
    process.exitCode = 2;
  }
}
