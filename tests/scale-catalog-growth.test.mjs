import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scoreGrowth } from "../scripts/check-search-growth.mjs";
import { parseScaleArgs, runScaleRegression, writeScaleReport } from "../scripts/scale-regression.mjs";
import { catalogGrowthVerdict, evaluateCatalogGrowth, evaluateScaleMetrics } from "../scripts/scale-regression/contracts.mjs";
import { measureCatalogGrowth } from "../scripts/scale-regression/measure.mjs";
import { searchTools } from "../src/worker/find-tool-search.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

const negQueries = Array.from({ length: 61 }, (_, i) => ({
  query: `Invented job number ${i}`,
  full: { totalLive: 2, refused: true, ids: ["cutout"] },
}));
const baseIds = ["voice"];
const liveCatalog = [{ id: "voice" }, { id: "cutout" }];

test("only scoped search runs again, preserving the first answer even with a contradictory boundary", () => {
  const calls = [];
  const result = measureCatalogGrowth({
    baseIds, liveCatalog, negQueries,
    searchTools(query, scope) {
      calls.push(query);
      assert.deepEqual(scope, { voice: true });
      return {
        totalLive: 1,
        boundary: query === negQueries[1].query ? null : {},
        liveMatches: query === negQueries[0].query ? [liveCatalog[0]] : [],
      };
    },
  });
  assert.equal(result.scopedRejected, 59);
  assert.deepEqual(result.scopedIds, baseIds);
  assert.deepEqual(calls, negQueries.map(q => q.query));
  assert.deepEqual(result.prediction.rows[0], {
    row: 1, digest: createHash("sha256").update(negQueries[0].query).digest("hex"), refused: true, first: "cutout",
  });
  assert.doesNotMatch(JSON.stringify(result), /Invented job/);
});

test("real search can refuse a job in the original scope and offer the correct tool in the full catalog", () => {
  const liveCatalog = TOOLS_CATALOG.filter(t => t.status === "live");
  const query = "remove the background from my dog photo";
  const r = searchTools(query);
  const full = { totalLive: r.totalLive, refused: Boolean(r.boundary), ids: r.liveMatches.map(t => t.id) };
  const queries = negQueries.map(() => ({ query, full }));
  const result = measureCatalogGrowth({ baseIds, liveCatalog, negQueries: queries, searchTools });
  assert.equal(result.scopedRejected, 61);
  assert.ok(result.prediction.rows.every(r => r.first === "cutout" && !r.refused));
});

test("lost capabilities, truncated controls and unscoped answers fail closed", () => {
  const args = { baseIds, liveCatalog, negQueries, searchTools };
  for (const change of [
    { baseIds: [] }, { baseIds: ["transcribe"] }, { baseIds: ["voice", "voice"] },
    { negQueries: negQueries.slice(1) }, { liveCatalog: [liveCatalog[0], liveCatalog[0]] },
    ...[undefined, { totalLive: 2, refused: true, ids: ["unknown"] }, { totalLive: 2, ids: [] }].map(full => ({
      negQueries: [{ ...negQueries[0], full }, ...negQueries.slice(1)],
    })),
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

test("handled negatives still pin the catalog-aware check to raw refusals", () => {
  const { review, predictions } = sample();
  const row = scoreGrowth(review, predictions).sizes[1];
  const current = predictions[0].ids;
  const checks = strict(61).checks;
  const legacy = checks.find(c => c.id === "negatives_rejection_rate");
  legacy.rawRefusalRate = Number((58 / 61).toFixed(4));
  assert.equal(catalogGrowthVerdict({ scopedRejected: 61, scopedIds: current }, row, checks, current).ok, true);
  legacy.rawRefusalRate = 1;
  assert.throws(() => catalogGrowthVerdict({ scopedRejected: 61, scopedIds: current }, row, checks, current), /strict run/);
});

test("the supplemental gate preserves the strict verdict, both ambiguous counts and unrelated failures", () => {
  const { review, predictions } = sample();
  const row = scoreGrowth(review, predictions).sizes[1];
  const legacy = strict(58);
  const before = structuredClone(legacy);
  const current = predictions[0].ids;
  const verdict = (scopedRejected, checks, scopedIds = current) =>
    catalogGrowthVerdict({ scopedRejected, scopedIds }, row, checks, current);
  const report = verdict(60, legacy.checks, current.toReversed());
  for (const ids of [current.with(0, "job-12"), predictions[1].ids, current.with(1, current[0]), []]) {
    assert.throws(() => verdict(61, legacy.checks, ids), /Original scope/);
  }
  assert.deepEqual(legacy, before);
  assert.equal(legacy.ok, false);
  assert.equal(report.ok, true);
  assert.equal(report.asUnsupported.rejected, 58);
  assert.equal(report.asUnsupported.unsupported, 59);
  assert.equal(report.asSupported.correct, 3);
  assert.equal(verdict(59, legacy.checks).ok, false);
  assert.equal(verdict(61, strict(58, 0).checks).ok, false);
  assert.throws(() => verdict(61, strict(61).checks), /strict run/);
  for (const count of [62, -1, undefined, 60.5]) {
    assert.throws(() => verdict(count, legacy.checks), /strict run/);
  }
});

test("the checker sees strict wrong offers even if a replay would improve first choice at the same refusal count", () => {
  const { review, predictions } = sample();
  const { ids, rows } = predictions[1];
  const measured = measureCatalogGrowth({
    baseIds: predictions[0].ids,
    liveCatalog: ids.map(id => ({ id })),
    negQueries: negQueries.map(({ query }, i) => ({
      query, full: { totalLive: ids.length, refused: rows[i].refused, ids: rows[i].refused ? [] : ["job-1"] },
    })),
    searchTools(query, scope) {
      if (scope) return { totalLive: predictions[0].size, boundary: {}, liveMatches: [] };
      const row = rows[negQueries.findIndex(q => q.query === query)];
      return { totalLive: ids.length, boundary: row.refused, liveMatches: row.first ? [{ id: row.first }] : [] };
    },
  });
  predictions[1] = measured.prediction;
  const row = scoreGrowth(review, predictions).sizes[1];
  assert.equal(row.definite.correct, 0);
  assert.equal(catalogGrowthVerdict(measured, row, strict(58).checks, predictions[0].ids).ok, false);
});

test("wrong first or too many unsupported offers fail even with perfect original scope", () => {
  const { review, predictions } = sample();
  const verdict = () => {
    const row = scoreGrowth(review, predictions).sizes[1];
    const scopedIds = predictions[0].ids;
    return catalogGrowthVerdict({ scopedRejected: 61, scopedIds }, row, strict(row.historicalNegatives.rejected).checks, scopedIds);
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

test("preflight and the opened report file both reject aliases of the private review", async t => {
  const dir = mkdtempSync(join(tmpdir(), "scale-output-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const catalogAware = join(dir, "review");
  writeFileSync(catalogAware, "private");
  linkSync(catalogAware, join(dir, "hard"));
  symlinkSync(catalogAware, join(dir, "soft"));
  for (const path of ["review", "./review", "hard", "soft"]) {
    const opts = { catalogAware, out: dir + "/" + path };
    await assert.rejects(runScaleRegression(opts), /--out must not refer/);
    assert.throws(() => writeScaleReport(opts, {}), /--out must not refer/);
    assert.equal(readFileSync(catalogAware, "utf8"), "private");
  }
  const out = join(dir, "report");
  writeFileSync(out, "long previous report");
  writeScaleReport({ catalogAware, out }, {});
  assert.equal(readFileSync(out, "utf8"), "{}\n");
});
