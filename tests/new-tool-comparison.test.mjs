import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparison } from "../scripts/new-tool/comparison.mjs";

const cli = "scripts/new-tool/comparison.mjs";
const run = (...args) => execFileSync(process.execPath, args, { encoding: "utf8" });
const sha256 = "a".repeat(64);

test("real offline shrink-model file screen keeps downloads unknown across files", t => {
  const dir = mkdtempSync(join(tmpdir(), "comparison-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const local = join(dir, "sample.bin");
  const raw = Buffer.from("sample data ".repeat(1000));
  writeFileSync(local, raw);
  const request = join(dir, "request.json");
  writeFileSync(request, JSON.stringify({
    model: "example/sample", task: "screen", revision: "b".repeat(40), file: "sample.bin",
    devices: ["desktop-cpu"], local, sha256: createHash("sha256").update(raw).digest("hex"),
  }));
  const source = JSON.parse(run(".agents/skills/shrink-model/scripts/compare.mjs", request));
  const path = join(source.evidence, "report.json");
  const { files } = JSON.parse(run(cli, "--report", path, "--report", path));
  assert.equal(files.length, 2);
  assert.equal(files[0].baseline.rawBytes, raw.length);
  assert.ok(files[0].missing.includes("baseline.downloadBytes"));
  assert.deepEqual(files[0].candidates.map(c => c.variant), ["gzip9", "br6", "zstd9"]);
  for (const row of files[0].candidates) {
    assert.equal(row.evidence, "exact");
    assert.equal(row.fileSavedVsGzipBytes, source.candidates[0].encodedBytes - row.encodedBytes);
    assert.equal(row.savedVsBaselineDownloadBytes, null);
    assert.deepEqual(row.missing, ["downloadBytes"]);
  }
});

test("transport requires both the exact check and matching decoded pin", () => {
  const candidate = { kind: "transport", variant: "br6", decodedSha256: sha256, downloadBytes: 85 };
  const screen = overrides => comparison({
    baseline: { sha256, downloadBytes: 80, manifestGzipBytes: 110 }, candidates: [{ ...candidate, ...overrides }],
  }).candidates[0];
  assert.equal(screen({}).evidence, "missing");
  assert.equal(screen({ exact: true }).savedVsBaselineDownloadBytes, -5);
  assert.equal(screen({ exact: true, decodedSha256: "b".repeat(64) }).evidence, "failed");
  assert.equal(screen({ exact: true, status: "blocked" }).evidence, "failed");
  assert.equal(screen({ exact: true, downloadBytes: -1 }).savedVsBaselineDownloadBytes, null);
});

test("judge evidence requires complete pairs and preserves regressions and conditional zero downloads", () => {
  const pairs = [{ iou: 1, mae: 0, edgeMae: 0 }];
  const row = { variant: "lazy", pairs, nonRegressing: true };
  const source = {
    baseline: { sha256, downloadBytes: 75 }, candidates: [{ variant: "lazy", downloadBytes: 0 }],
    groundTruth: { targetSha256: [sha256], rows: [{ variant: "baseline", pairs }, row] },
  };
  const screen = () => comparison(source).candidates[0];
  assert.equal(screen().evidence, "paired");
  assert.deepEqual(screen().pairedQuality.candidate, { worstIou: 1, meanMae: 0 });
  assert.equal(screen().downloadBytes, 0);
  assert.equal(screen().savedVsBaselineDownloadBytes, null);
  row.nonRegressing = false;
  assert.equal(screen().evidence, "failed");
  row.pairs = [];
  assert.ok(screen().missing.includes("pairedQuality"));
});

test("blocked and empty reports retain gaps and help reads no report", () => {
  const result = comparison({ status: "blocked", baseline: null, candidates: [] });
  assert.ok(result.missing.includes("candidates"));
  assert.ok(result.missing.includes("baseline.sha256"));
  assert.match(run(cli, "--help", "--report", "absent.json"), /--report/);
  assert.throws(() => comparison({}), /shrink-model/);
});
