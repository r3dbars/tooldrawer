import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

export function split(input) {
  assert(Array.isArray(input.calibration) && input.calibration.length, "Supply calibration images");
  assert(Array.isArray(input.fixtures) && input.fixtures.length, "Supply evaluation images");
  const hashes = [...input.calibration, ...input.fixtures].map(f => createHash("sha256").update(readFileSync(f)).digest("hex"));
  assert.equal(new Set(hashes).size, hashes.length, "Repeated image across or within splits");
  return hashes.slice(0, input.calibration.length);
}

export async function sweep(input, report, dir, file, bodies) {
  assert.equal(report.baseline.sha256, "ffbcae62a7b675d616e64cb392ee028786c4cf74f83596590fba13733ef00171",
    "Revalidate pruning topology and calibration taps for this OR-MBG revision");
  report.calibration = split(input);
  report.evaluation = input.fixtures.map(f => createHash("sha256").update(readFileSync(f)).digest("hex"));
  await promisify(execFile)("python3", ["-B", join(import.meta.dirname, "build.py"), resolve(file), dir,
    ...input.calibration.map(f => resolve(f))], {
    timeout: 900000, env: { ...process.env, VECLIB_MAXIMUM_THREADS: "2", OPENBLAS_NUM_THREADS: "2" },
  });
  const { evaluate } = await import("./evaluate.mjs");
  await evaluate(input, report, dir, bodies);
  await verify(input, report, dir, file);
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
