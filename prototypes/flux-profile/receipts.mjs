// Usage: node prototypes/flux-profile/receipts.mjs --root <compact26/gpu>
// Summarize archived run-*/report.jsonl, passed.json and saved PNGs offline.
// Writes JSON to stdout. No browser, model, account or network required.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain, readArgs, refuse } from "../../scripts/args.mjs";
import { encoderPack } from "../../scripts/flux-compact-encoder.mjs";
import { parsePng, sha256Hex } from "../../scripts/fixtures/encoders.mjs";
import { fluxCompact } from "../../src/tools/flux-compact.js";

const block = 4 * 1024 ** 2;
const encoderParts = Math.ceil(encoderPack.bytes / block);
const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const positive = value => Number.isFinite(value) && value > 0;
function check(ok, message) {
  if (!ok) throw Error(message);
}

function timings(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length, middle = Math.floor(n / 2);
  const median = n % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { n, min: sorted[0], median, max: sorted.at(-1) };
}

// The archived compact site harness writes one PNG per successful stage.
// A second save after Cancel is evidence of preservation, not a new image.
function imageShape(png, bytes) {
  check(bytes.length === png.bytes && sha256Hex(bytes) === png.sha256, "PNG mismatch");
  const { width, height, pixels } = parsePng(bytes);
  check(pixels && png.dimensions?.length === 2 && width === png.dimensions[0] && height === png.dimensions[1],
    "Invalid PNG dimensions");
  return width + "x" + height;
}

export function readRun(rows, passed, readPng) {
  const { candidate, command, harness, encoder } = rows[0];
  check(sha(candidate) && sha(harness) && ["run", "replay", "edits", "timing", "compare", "without"].includes(command),
    "Unknown compact site receipt");
  const control = rows.find(row => row.control)?.control;
  check(command !== "compare" || sha(control), "Missing comparison control");
  const browser = rows.find(row => row.restart === false);
  check(browser?.cpuOnly === false, "Missing real browser run");
  // The harness records a status array only from its catch block. A killed
  // browser may leave neither that row nor a pass marker.
  const failed = rows.some(row => "status" in row || row.error || row.ok === false);
  const status = failed ? "failed" : passed ? "passed" : "incomplete";
  const totals = { q4Parts: 0, q8Parts: 0, q4EditParts: 0, q8EditParts: 0, violations: 0 };
  const cancellations = { download: 0, drawing: 0, encoder: 0 };
  const seen = new Set(), starts = new Map(), samples = [];
  const pausedParts = { base: 0, encoder: 0 };
  const final = rows.findLast(r => "parts" in r);
  let restarted = false;
  for (const row of rows) {
    const { stage } = row;
    if (row.restart === true) restarted = true;
    // Counts are cumulative sets of distinct block requests, even across a restart.
    if ("parts" in row) {
      check(Number.isSafeInteger(row.parts) && row.parts >= totals.q4Parts &&
        Number.isSafeInteger(row.q8Parts) && row.q8Parts >= totals.q8Parts &&
        Array.isArray(row.violations), "Invalid transfer counters");
      totals.q4Parts = row.parts;
      totals.q8Parts = row.q8Parts;
      totals.violations = Math.max(totals.violations, row.violations.length);
      if (stage === "cold" && row.held > 0) {
        check(!pausedParts.base && row.parts > 0, "Unexpected cold stop");
        pausedParts.base = row.parts;
        cancellations.download++;
      }
      continue;
    }
    if (stage === "cancel-render" && row.preserved) cancellations.drawing++;
    if (stage === "pause-encoder") {
      check(Number.isSafeInteger(row.partial) && row.partial > 0 && row.partial < encoderPack.bytes &&
        row.partial % block === 0 && !totals.q4EditParts, "Invalid encoder pause");
      pausedParts.encoder = row.partial / block;
      totals.q4EditParts = pausedParts.encoder;
      cancellations.encoder++;
    }
    if (row.started === true) {
      check(!starts.has(stage) && !seen.has(stage), "Duplicate start");
      starts.set(stage, row);
      continue;
    }
    const png = row.png ?? row.warmResult ?? row.q8Saved ?? (stage && row.saved);
    if (!png) {
      check(!row.result && !row.results && !("renderMs" in row || "warmMs" in row || "elapsed" in row), "Missing PNG");
      continue;
    }
    check(typeof stage === "string" && /^[a-z0-9-]+$/.test(stage) && !seen.has(stage), "Invalid or repeated image stage");
    seen.add(stage);
    const shape = imageShape(png, readPng(row.q8Saved ? "larger" : stage));
    const start = starts.get(stage);
    starts.delete(stage);
    const result = row.result ?? row.results?.at(-1);
    const model = row.q8Saved ? "q8" : result?.model;
    const reused = row.q8Saved ? null : result?.reused;
    check(["q4", "q8"].includes(model) && (!row.model || row.model === model) &&
      (!row.shape || row.shape === shape) && (row.q8Saved || typeof reused === "boolean"), "Invalid worker or shape");
    check(row.q8Saved || positive(result.workerMs), "Invalid worker duration");
    const pair = /^pair-[0-3]-[0-5]$/.test(stage);
    const revision = pair ? row.sha : ["q4-edit-control", "control-after-edit"].includes(stage) ? control : candidate;
    check(sha(revision) && (revision === candidate || revision === control), "Unknown worker revision");
    let phase, transferParts = 0, clickMs = null;
    if (row.saved) {
      check(model === "q4" && !reused && positive(row.renderMs), "Invalid first render");
      check(stage === "resume" ? pausedParts.base > 0 && !restarted : stage === "offline" && restarted,
        "Missing interruption or restart");
      phase = stage === "resume" ? "resumed" : "saved";
      clickMs = row.renderMs;
      // The final snapshot includes blocks fetched before the deliberate stop.
      if (phase === "resumed") transferParts = final.parts - pausedParts.base;
    } else if (row.q8Saved) {
      check(stage === "q8-download" && positive(row.elapsed) && row.blocks === final.q8Parts, "Invalid cold render");
      phase = "cold";
      clickMs = row.elapsed;
      transferParts = row.blocks;
    } else if (row.warmResult) {
      check(/^warm-[1-5]$/.test(stage) && model === "q4" && reused && positive(row.warmMs), "Invalid warm render");
      check(row.blocks === final.parts, "Inconsistent warm transfer counter");
      phase = "warm";
      clickMs = row.warmMs;
    } else if (row.consent || /^q[48]-edit/.test(stage)) {
      const key = model + "EditParts";
      check(stage.startsWith(model + "-edit") && row.consent?.reference === true && encoder === encoderPack.pin &&
        start?.before === Math.min(totals[key] * block, encoderPack.bytes) && row.after === encoderPack.bytes &&
        row.blocks === encoderParts && row.consent.edit === (start.before < row.after) &&
        row.consent.base === (stage === "q8-edit-combined"), "Inconsistent edit transfer");
      phase = "edited";
      transferParts = row.blocks - totals[key];
      totals[key] = row.blocks;
      if (row.consent.base) transferParts += final.q8Parts;
    } else {
      if (pair) {
        const arm = Number(stage.split("-")[1]);
        const expected = [control, candidate, candidate, control][arm];
        check(command === "compare" && model === "q4" && revision === expected &&
          reused === !stage.endsWith("-0"), "Invalid pair");
      } else {
        check(start && start.model === model && start.shape === shape, "Unmatched generation");
      }
      phase = reused ? "warm" : "saved";
    }
    check(Number.isSafeInteger(transferParts) && transferParts >= 0 &&
      (!["cold", "resumed"].includes(phase) || transferParts > 0), "Invalid block count");
    let context = "other";
    if (pair) context = "pair";
    else if (stage.endsWith("offline")) context = "offline";
    else if (row.warmResult) context = "repeat";
    else if (phase === "edited") context = "reference";
    else if (row.saved || row.q8Saved) context = "download";
    const key = { phase, model, shape, revision, context, reused, transferParts };
    samples.push({ key, clickMs, workerMs: result?.workerMs });
  }
  if (passed) {
    check(!failed && !starts.size && !totals.violations && passed.candidate === candidate && passed.command === command &&
      passed.harness === harness && passed.pin === fluxCompact.q4.pin && passed.bytes === fluxCompact.q4.bytes &&
      passed.parts === totals.q4Parts && seen.has("resume"), "Inconsistent pass marker");
    if (command === "compare") {
      check(samples.filter(s => s.key.context === "pair").length === 24, "Incomplete paired series");
    }
    for (const model of ["q4", "q8"]) {
      const count = samples.filter(s => s.key.model === model).reduce((sum, s) => sum + s.key.transferParts, 0);
      const paused = model === "q4" ? pausedParts.base + pausedParts.encoder : 0;
      check(count + paused === totals[model + "Parts"] + totals[model + "EditParts"],
        "Unreconciled model transfer");
    }
  }

  // Keep paired timing separate from shape checks and post-edit renders.
  const groups = Object.groupBy(samples, sample => JSON.stringify(sample.key));
  const breakdown = Object.values(groups).map(group => ({
    ...group[0].key, images: group.length,
    clickMs: timings(group.map(s => s.clickMs).filter(positive)),
    workerMs: timings(group.map(s => s.workerMs).filter(positive)),
  }));
  return { candidate, command, harness, status, cancellations, pausedParts, totals, unfinished: starts.size,
    images: samples.length, breakdown: status === "passed" ? breakdown : [] };
}

export function summarize(root) {
  const dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name.startsWith("run-"))
    .map(d => d.name).sort();
  check(dirs.length, "No archived runs");
  const runs = dirs.map((dir, index) => {
    const file = name => join(root, dir, name);
    try {
      const rows = readFileSync(file("report.jsonl"), "utf8").trim().split(/\r?\n/).map(JSON.parse);
      let passed;
      if (existsSync(file("passed.json"))) {
        passed = JSON.parse(readFileSync(file("passed.json")));
        check(passed && typeof passed === "object", "Invalid pass marker");
      }
      return readRun(rows, passed, stage => readFileSync(file(stage + ".png")));
    } catch {
      throw Error("Invalid receipt or PNG in run " + (index + 1));
    }
  });
  const count = status => runs.filter(run => run.status === status).length;
  const sum = (field, key) => runs.reduce((n, run) => n + run[field][key], 0);
  const counts = (field, keys) => Object.fromEntries(keys.map(key => [key, sum(field, key)]));
  const phases = ["cold", "resumed", "saved", "warm", "edited"];
  const groups = runs.flatMap(run => run.breakdown);
  return { passed: count("passed"), failed: count("failed"), incomplete: count("incomplete"),
    transferParts: counts("totals", ["q4Parts", "q8Parts", "q4EditParts", "q8EditParts"]),
    cancellations: counts("cancellations", ["download", "drawing", "encoder"]),
    violations: sum("totals", "violations"),
    timedImages: Object.fromEntries(phases.map(p => [p, groups.filter(g => g.phase === p).reduce((n, g) => n + g.images, 0)])),
    runs };
}

if (isMain(import.meta)) {
  const { root } = readArgs(null, import.meta, { root: { type: "string" } });
  if (!root) refuse("Supply --root.", import.meta);
  try {
    console.log(JSON.stringify(summarize(root), null, 2));
  } catch (error) {
    console.error(error.message.startsWith("Invalid receipt") ? error.message : "Cannot read the compact FLUX archive.");
    process.exitCode = 1;
  }
}
