import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { scoreGrowth } from "../scripts/check-search-growth.mjs";
import { parseScaleArgs, runScaleRegression } from "../scripts/scale-regression.mjs";
import { catalogGrowthVerdict, evaluateCatalogGrowth, evaluateScaleMetrics } from "../scripts/scale-regression/contracts.mjs";
import { measureCatalogGrowth } from "../scripts/scale-regression/measure.mjs";
import { searchTools } from "../src/worker/find-tool-search.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

const negQueries = Array.from({ length: 61 }, (_, i) => ({ query: `Invented job number ${i}` }));
const baseIds = ["voice"];
const liveCatalog = [{ id: "voice" }, { id: "cutout" }];

test("the scaled search gets every query with the original scope and with the full catalog", () => {
  const calls = [];
  const result = measureCatalogGrowth({
    baseIds, liveCatalog, negQueries,
    searchTools(query, scope) {
      calls.push({ query, scope });
      if (scope) {
        assert.deepEqual(scope, { voice: true });
        return { totalLive: 1, boundary: query === negQueries[1].query ? null : {}, liveMatches: query === negQueries[0].query ? [liveCatalog[0]] : [] };
      }
      return { totalLive: 2, boundary: {}, liveMatches: [liveCatalog[1]] };
    },
  });
  assert.equal(result.scopedRejected, 59);
  for (const scoped of [true, false]) {
    assert.deepEqual(calls.filter(c => Boolean(c.scope) === scoped).map(c => c.query), negQueries.map(q => q.query));
  }
  assert.deepEqual(result.prediction.rows[0], {
    row: 1, digest: createHash("sha256").update(negQueries[0].query).digest("hex"), refused: true, first: "cutout",
  });
  assert.doesNotMatch(JSON.stringify(result), /Invented job/);
});

test("real search can refuse a job in the original scope and offer the correct tool in the full catalog", () => {
  const liveCatalog = TOOLS_CATALOG.filter(t => t.status === "live");
  const queries = negQueries.map(() => ({ query: "remove the background from my dog photo" }));
  const result = measureCatalogGrowth({ baseIds, liveCatalog, negQueries: queries, searchTools });
  assert.equal(result.scopedRejected, 61);
  assert.ok(result.prediction.rows.every(r => r.first === "cutout" && !r.refused));
});

test("lost capabilities, truncated controls and unscoped answers fail closed", () => {
  const args = { baseIds, liveCatalog, negQueries, searchTools };
  for (const change of [
    { baseIds: [] }, { baseIds: ["transcribe"] }, { baseIds: ["voice", "voice"] },
    { negQueries: negQueries.slice(1) }, { liveCatalog: [liveCatalog[0], liveCatalog[0]] },
    { searchTools: () => ({ totalLive: 2, liveMatches: [] }) },
    { searchTools: () => ({ totalLive: 1, liveMatches: [liveCatalog[1]] }) },
    { searchTools: () => ({ totalLive: 1, liveMatches: Array(1) }) },
    { searchTools: () => ({ totalLive: 1, boundary: {} }) },
  ]) assert.throws(() => measureCatalogGrowth({ ...args, ...change }), /Invalid|61 historical/);
});

// Synthetic decisions precede all predictions. Two cases become supported and
// one ambiguous. The old 58/61 refusal result must remain a strict failure.
function sample() {
  const catalogs = [11, 25, 50, 100].map(n => Array.from({ length: n }, (_, i) => "job-" + i));
  const labels = negQueries.map(({ query }, i) => ({
    row: i + 1, digest: createHash("sha256").update(query).digest("hex"),
    witness: i < 3 ? "job-12" : "-",
    labels: i < 2 ? ["U", "D", "D", "D"] : i === 2 ? ["U", "A", "A", "A"] : ["U", "U", "U", "U"],
  }));
  const predictions = catalogs.map(ids => ({
    size: ids.length, ids,
    rows: labels.map(({ row, digest }) => {
      const offered = ids.includes("job-12") && row <= 3;
      return { row, digest, refused: !offered, first: offered ? "job-12" : null };
    }),
  }));
  return { review: { catalogs, labels }, predictions };
}

function strict(rejectedCorrectly, top1Rate = 1) {
  const metric = { top1Rate, p95Ms: 0 };
  return evaluateScaleMetrics({
    search: {
      originalHoldout: { findTool: metric, rankTools: metric }, exactLookupCollisions: [],
      negativesFindTool: { rejectionRate: Number((rejectedCorrectly / 61).toFixed(4)) },
    },
  }, { domains: ["search"] });
}

test("the supplemental gate preserves the strict verdict, both ambiguous counts and unrelated failures", () => {
  const { review, predictions } = sample();
  const row = scoreGrowth(review, predictions).sizes[1];
  const legacy = strict(58);
  const before = structuredClone(legacy);
  const report = catalogGrowthVerdict(60, row, legacy.checks);
  assert.deepEqual(legacy, before);
  assert.equal(legacy.ok, false);
  assert.equal(report.ok, true);
  assert.equal(report.asUnsupported.rejected, 58);
  assert.equal(report.asUnsupported.unsupported, 59);
  assert.equal(report.asSupported.correct, 3);
  assert.equal(catalogGrowthVerdict(59, row, legacy.checks).ok, false);
  assert.equal(catalogGrowthVerdict(61, row, strict(58, 0).checks).ok, false);
  assert.throws(() => catalogGrowthVerdict(61, row, strict(61).checks), /strict run/);
  for (const count of [62, -1, undefined, 60.5]) {
    assert.throws(() => catalogGrowthVerdict(count, row, legacy.checks), /strict run/);
  }
});

test("wrong first or too many unsupported offers fail even with perfect original scope", () => {
  const { review, predictions } = sample();
  const verdict = () => {
    const row = scoreGrowth(review, predictions).sizes[1];
    return catalogGrowthVerdict(61, row, strict(row.historicalNegatives.rejected).checks);
  };
  const rows = predictions[1].rows;
  rows[0].first = "job-1";
  assert.equal(verdict().ok, false);
  rows[0].first = "job-12";
  Object.assign(rows[3], { refused: false, first: "job-1" });
  assert.equal(verdict().ok, true);
  Object.assign(rows[4], { refused: false, first: "job-1" });
  assert.equal(verdict().ok, false);
});

test("only an explicit complete run with a pinned review can request a second verdict", async () => {
  assert.equal(parseScaleArgs([]).catalogAware, undefined);
  const opts = parseScaleArgs(["--catalog-aware", "absent-review.json", "--only", "search"]);
  assert.equal(opts.catalogAware, "absent-review.json");
  await assert.rejects(runScaleRegression(opts), /Missing private/);
  await assert.rejects(runScaleRegression({ ...opts, scales: ["current"] }), /all default scales/);
  await assert.rejects(runScaleRegression({ ...opts, domains: ["mcp"] }), /requires search/);
  assert.throws(() => evaluateCatalogGrowth(import.meta.filename, [], []), /fingerprint mismatch/);
  for (const flags of [[], ["--catalog-aware="], ["--catalog-aware", "second"]]) {
    const args = ["scripts/scale-regression.mjs", "--report-only", "--catalog-aware", opts.catalogAware, ...flags];
    const run = spawnSync(process.execPath, args, { encoding: "utf8" });
    assert.equal(run.status, 2);
    assert.equal(run.stdout, "");
    assert.doesNotMatch(run.stderr, /absent-review/);
  }
});
