// Re-score saved CLI exports without retraining or rerunning inference.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { metrics } from "./evaluate.mjs";

const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
const hash = data => createHash("sha256").update(data).digest("hex");
const mask = data => sharp(data).extractChannel(3).raw().toBuffer({ resolveWithObject: true });

export function select(rows) {
  const [baseline, ...others] = rows;
  for (const row of others) {
    row.nonRegressing = row.pairs.every((p,i) => {
      const ref = baseline.pairs[i];
      return p.iou >= ref.iou && p.mae <= ref.mae && p.edgeMae <= ref.edgeMae &&
        p.probes.every((probe,j) => probe.pass || !ref.probes[j].pass);
    });
  }
  return others.filter(r => r.nonRegressing && r.downloadBytes < baseline.downloadBytes && r.variant !== "lazy")
    .sort((a,b) => a.downloadBytes-b.downloadBytes).map(r => r.variant);
}

export async function judge(report, paths) {
  assert(paths.length > 0 && paths.length === report.baseline.outputs.length, "One RGBA target per fixture");
  const files = paths.map(p => readFileSync(p));
  const targets = await Promise.all(files.map(mask));
  const rows = [];
  for (const run of [report.baseline, ...report.candidates.filter(c => c.outputs)]) {
    const pairs = [];
    assert.equal(run.outputs.length, paths.length);
    for (const [i, o] of run.outputs.entries()) {
      const png = readFileSync(o.path);
      assert.equal(hash(png), o.sha256);
      const { data, info } = await mask(png);
      assert.equal(info.width, targets[i].info.width);
      const probes = report.baseline.quality.pairs[i].probes.map(p => [p.x,p.y,p.target]);
      const pair = metrics(targets[i].data, data, info.width, probes);
      assert(pair.edgeMae !== null, "Expected a target with a foreground boundary");
      assert(metrics(targets[i].data, targets[i].data, info.width, probes).probes.every(p => p.pass),
        "Target mask conflicts with supplied alpha checks");
      pairs.push(pair);
    }
    rows.push({ variant: run.variant, downloadBytes: run.downloadBytes, pairs,
      worstIou: Math.min(...pairs.map(p => p.iou)), meanMae: pairs.reduce((n,p) => n+p.mae,0)/pairs.length });
  }
  const shortlist = select(rows);
  return { targetSha256: files.map(hash), rows, shortlist, recommendedExperiment: shortlist[0] ?? "baseline" };
}

if (process.argv[1] === import.meta.filename) {
  const [, , reportFile, ...paths] = process.argv;
  const report = JSON.parse(readFileSync(reportFile));
  report.groundTruth = await judge(report, paths);
  const path = join(report.evidence, "judged.json");
  writeFileSync(path, JSON.stringify(report, null, 2));
  console.log(path);
}
