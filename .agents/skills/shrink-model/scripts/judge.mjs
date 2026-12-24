// Re-score saved CLI exports without retraining or rerunning inference.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { load, scoreMasks } from "./masks.mjs";
import { join } from "node:path";
import { metrics } from "./evaluate.mjs";

// Fixed before selection. Every image must independently satisfy these limits.
export const limits = Object.freeze({ minIou: .95, maxMae: .03, maxEdgeMae: .20,
  maxNewlyMissing: 0, maxNewlyExtra: 0 });

function passes(p) {
  return p.iou >= limits.minIou && p.mae <= limits.maxMae && p.edgeMae <= limits.maxEdgeMae &&
    p.probes.every(probe => probe.pass);
}

export function select(rows) {
  const [baseline, ...others] = rows;
  assert(baseline.pairs.length && baseline.pairs.every(passes), "Baseline quality failed");
  for (const row of others) {
    row.nonRegressing = row.pairs.length === baseline.pairs.length && row.pairs.every((p,i) => {
      const ref = baseline.pairs[i];
      return passes(p) && p.iou >= ref.iou && p.mae <= ref.mae && p.edgeMae <= ref.edgeMae &&
        p.newlyMissing <= limits.maxNewlyMissing && p.newlyExtra <= limits.maxNewlyExtra;
    });
  }
  return others.filter(r => r.nonRegressing && r.downloadBytes < baseline.downloadBytes && r.variant !== "lazy")
    .sort((a,b) => a.downloadBytes-b.downloadBytes).map(r => r.variant);
}

export async function judge(report, paths) {
  assert(paths.length > 0 && paths.length === report.baseline.outputs.length, "One grayscale or RGBA target per fixture");
  const targets = await Promise.all(paths.map(p => load(p, true)));
  const bases = await Promise.all(report.baseline.outputs.map(o => load(o.path, false)));
  const rows = [];
  for (const run of [report.baseline, ...report.candidates.filter(c => c.outputs)]) {
    const pairs = [];
    assert.equal(run.outputs.length, paths.length);
    for (const [i, o] of run.outputs.entries()) {
      const image = await load(o.path, false);
      assert.equal(image.sha256, o.sha256);
      assert.equal(bases[i].sha256, report.baseline.outputs[i].sha256);
      const target = targets[i];
      const probes = report.baseline.quality.pairs[i].probes.map(p => [p.x,p.y,p.target]);
      const pair = metrics(target.data, image.data, target.width, probes);
      Object.assign(pair, scoreMasks(target, bases[i], image).paired);
      assert(metrics(target.data, target.data, target.width, probes).probes.every(p => p.pass),
        "Target mask conflicts with supplied alpha checks");
      pairs.push(pair);
    }
    rows.push({ variant: run.variant, downloadBytes: run.downloadBytes, pairs,
      worstIou: Math.min(...pairs.map(p => p.iou)), meanMae: pairs.reduce((n,p) => n+p.mae,0)/pairs.length });
  }
  const shortlist = select(rows);
  return { limits, targetSha256: targets.map(t => t.sha256), rows, researchShortlist: shortlist };
}

if (process.argv[1] === import.meta.filename) {
  const [, , reportFile, ...paths] = process.argv;
  const report = JSON.parse(readFileSync(reportFile));
  report.groundTruth = await judge(report, paths);
  const path = join(report.evidence, "judged.json");
  writeFileSync(path, JSON.stringify(report, null, 2));
  console.log(path);
}
