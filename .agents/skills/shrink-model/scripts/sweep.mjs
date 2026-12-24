import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
const hash = data => createHash("sha256").update(data).digest("hex");

export async function split(input) {
  const seen = new Set(), pins = {};
  for (const key of ["calibration", "fixtures", "confirmation"]) {
    assert(Array.isArray(input[key]) && input[key].length, "Supply " + key);
    pins[key] = [];
    for (const path of input[key]) {
      const bytes = readFileSync(path);
      const image = sharp(bytes, { limitInputPixels: 16_000_000 });
      const metadata = await image.metadata();
      assert(metadata.format === "png" && (metadata.orientation ?? 1) === 1);
      const { data, info } = await image.removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
      const pixels = hash(Buffer.concat([Buffer.from(info.width + "x" + info.height + ":"), data]));
      assert(!seen.has(pixels), "Repeated pixels across or within splits");
      seen.add(pixels);
      pins[key].push({ pixels, file: hash(bytes) });
    }
  }
  for (const key of ["targets","confirmationTargets"]) {
    const count = pins[key === "targets" ? "fixtures" : "confirmation"].length;
    assert(Array.isArray(input[key]) && input[key].length === count, "Supply " + key);
    pins[key] = input[key].map(path => hash(readFileSync(path)));
  }
  return pins;
}

export function lockSelection(report, dir) {
  const variant = report.groundTruth.researchShortlist[0];
  if (!variant) return null;
  const selected = report.candidates.find(c => c.variant === variant);
  assert(selected?.outputs && selected.sha256 && selected.packedSha256);
  const lock = { variant, sha256: selected.sha256, packedSha256: selected.packedSha256,
    splits: report.splits, limits: report.groundTruth.limits };
  writeFileSync(join(dir, "selection.json"), JSON.stringify(lock), { flag: "wx" });
  return lock;
}

export async function sweep(input, report, dir, file, bodies) {
  assert(input.sweep === true && input.allowWeightChanges === true, "Explicit weight opt-in required");
  assert.equal(report.baseline.sha256, "ffbcae62a7b675d616e64cb392ee028786c4cf74f83596590fba13733ef00171",
    "Revalidate pruning topology and calibration taps for this OR-MBG revision");
  report.splits = await split(input);
  writeFileSync(join(dir, "splits.json"), JSON.stringify(report.splits), { flag: "wx" });
  await promisify(execFile)("python3", ["-B", join(import.meta.dirname, "build.py"), "--allow-weight-changes", resolve(file), dir,
    ...input.calibration.map(f => resolve(f))], {
    timeout: 900000, env: { ...process.env, VECLIB_MAXIMUM_THREADS: "2", OPENBLAS_NUM_THREADS: "2" },
  });
  const { evaluate } = await import("./evaluate.mjs");
  await evaluate(input, report, dir, bodies);
  await verify(input, report, dir, file);
  assert.deepEqual(await split(input), report.splits);
  const lock = lockSelection(report, dir);
  if (!lock) return;
  const choice = lock.variant;
  const { trial } = await import("./evaluate.mjs");
  const { judge } = await import("./judge.mjs");
  const run = (mode, raw, body) => trial(join(dir, "confirm-" + mode), input.port, mode, raw, body, input.confirmation);
  const raw = readFileSync(join(dir, (choice === "tdk" ? "gptq" : choice) + ".onnx"));
  const body = choice === "tdk" ? readFileSync(join(dir, "gptq.tdk")) : gzipSync(raw, { level: 9 });
  assert.equal(hash(raw), lock.sha256);
  assert.equal(hash(body), lock.packedSha256);
  const baseline = await run("baseline", bodies.raw, bodies.gzip);
  baseline.quality = { pairs: baseline.outputs.map(() => ({ probes: [] })) };
  await judge({ baseline, candidates: [] }, input.confirmationTargets);
  const candidate = await run(choice, raw, body);
  report.confirmation = { baseline, candidates: [candidate] };
  report.confirmation.result = await judge(report.confirmation, input.confirmationTargets);
  assert.deepEqual(await split(input), report.splits);
  assert.deepEqual(report.confirmation.result.researchShortlist, [choice], "Locked candidate failed confirmation");
}

export async function verify(input, report, dir, file) {
  const tdk = report.candidates.find(c => c.variant === "tdk" && c.outputs);
  if (tdk) {
    const { recovery } = await import("./recovery.mjs");
    report.compactRecovery = await recovery(dir, resolve(file), tdk.packedSha256, tdk.sha256);
    report.fallback = "CLI compact hash mismatch restored baseline. Offline reuse verified.";
    const gptq = report.candidates.find(c => c.variant === "gptq");
    assert(gptq?.outputs, "Missing GPTQ reference exports");
    assert(gptq.outputs.every((o,i) => o.sha256 === tdk.outputs[i].sha256), "TDK export mismatch");
  }
  if (input.targets) {
    const { judge } = await import("./judge.mjs");
    report.groundTruth = await judge(report, input.targets);
  }
}
