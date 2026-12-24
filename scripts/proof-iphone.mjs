// Verify a private build in physical iPhone Safari. See docs/device-qa.md.
// npm run proof:iphone -- --origin https://machine.tailnet.ts.net --sha <full-commit> [--preflight]
// --preflight checks prerequisites and the private preview without opening Safari.
// Without it this uses QA_IPHONE_UDID, runs all three proofs and clears preview caches.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain, readArgs } from "./args.mjs";
import { newQaRun } from "./loop/qa-run.mjs";
import { checkout, verifyBuild } from "./iphone-target.mjs";
import { runTools, TOOLS } from "./qa-iphone-six.mjs";
import { runFiles, TOOLS as FILES } from "./qa-iphone-files.mjs";
import { runRetry } from "./qa-iphone-retry.mjs";
import { proof as sample } from "./proof/proofs/iphone-six.mjs";
import { proof as files } from "./proof/proofs/iphone-files.mjs";
import { proof as retry } from "./proof/proofs/ios-retry-device.mjs";

export const coverage = Object.fromEntries(TOOLS.map(tool => [tool, {
  sample: true, file: FILES.includes(tool), retry: tool === "voice",
}]));

export function requireDevice(env) {
  assert(env.QA_IPHONE_UDID?.trim(), "Set QA_IPHONE_UDID for the paired physical iPhone");
  assert(!env.QA_SAFARIDRIVER_URL && !env.QA_SAFARIDRIVER_PORT, "Use dedicated local SafariDriver ports");
  assert(!Object.keys(env).some(k => /^IPHONE_(SIX|FILES|RETRY)_/.test(k)), "Unset iPhone proof overrides");
}

export function validateReceipt(receipt, target, run, kind, dir) {
  assert.deepEqual(receipt.private_candidate, target);
  assert(receipt.origin === target.origin && receipt.release_before === target.sha && receipt.release_after === target.sha,
    "Mixed origin or build");
  assert(receipt.qa_run === run && receipt.audit?.marked && !receipt.audit.reopened, "Missing audit mark or reopened session");
  assert(receipt.device?.physical && receipt.device.kind === "iPhone" && receipt.audit.iphone, "Missing physical iPhone");
  for (const [tool, cases] of Object.entries(coverage)) {
    if (!cases[kind]) continue;
    const row = kind === "retry" ? receipt : receipt.tools?.[tool];
    assert(row?.file && dirname(row.file) === dir && statSync(row.file).isFile() && statSync(row.file).size > 0,
      "Missing output for " + tool);
    assert(row.reports?.unmarked === 0, "Missing or unmarked report capture for " + tool);
  }
}

const cases = [
  ["sample", sample, "IPHONE_SIX_OUT", runTools],
  ["file", files, "IPHONE_FILES_OUT", runFiles],
  ["retry", retry, "IPHONE_RETRY_OUT", (env, target) => runRetry(env, { target })],
];

async function main({ origin, sha, preflight }) {
  requireDevice(process.env);
  assert(origin && sha, "Supply --origin and --sha");
  for (const path of ["/usr/bin/safaridriver", "/usr/bin/afconvert", "packages/tooldrawer/node_modules/onnxruntime-node"])
    assert(existsSync(path), "Missing " + path);
  const target = await checkout(origin, sha);
  const id = newQaRun();
  await verifyBuild(target, id);
  console.table(coverage);
  if (preflight) return console.log("Private build verified. Pairing and outputs untested.");
  const root = process.cwd();
  const dir = resolve("dist/private-iphone", sha, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  console.log(dir);
  const report = { private_candidate: target, coverage, passed: false, proofs: {} };
  const save = () => writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2) + "\n");
  save();
  for (const [kind, proof, output, measure] of cases) {
    const outDir = join(dir, kind);
    mkdirSync(outDir);
    const run = newQaRun();
    const env = { ...process.env, [output]: outDir, QA_RUN: run, TOOLDRAWER_QA_RUN: run,
      TOOLDRAWER_DIAGNOSTICS: "audit", DO_NOT_TRACK: "1" };
    const result = await proof.run({ root, outDir, env, candidate: target, measure: () => measure(env, target) });
    report.proofs[kind] = { run, checks: result.checks };
    save();
    validateReceipt(JSON.parse(readFileSync(join(outDir, "receipt.json"), "utf8")), target, run, kind, outDir);
    assert(result.checks.length && result.checks.every(c => c.pass), "Failed " + kind + " checks. See report.json");
  }
  assert.deepEqual(await checkout(origin, sha), target);
  await verifyBuild(target, id);
  report.passed = true;
  save();
  console.log("Private iPhone proofs passed");
}

if (isMain(import.meta)) {
  const args = readArgs("proof:iphone", import.meta, {
    origin: { type: "string" }, sha: { type: "string" }, preflight: { type: "boolean" },
  });
  main(args).catch(error => {
    const message = String(error.message).split("\n")[0];
    console.error(process.env.QA_IPHONE_UDID ? message.replaceAll(process.env.QA_IPHONE_UDID, "[device]") : message);
    process.exitCode = 1;
  });
}
