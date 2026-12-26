// Permanent unit tests for the ToolDrawer scaling regression harness:
// 1. Verifies zero fake tools enter product code and fixtures stay balanced and disjoint.
// 2. Verifies strict thresholds match product contract tests and are never silently relaxed.
// 3. Verifies portable isolated cloning, zero edits to the user checkout, and deterministic cleanup.
// 4. Verifies current-scale strict contracts pass cleanly.
// 5. Proves deliberate regression detection across navigation, generator, search, MCP, and bundles
//    (both via contract fault injection and live isolated-clone mutation).
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { websiteApps } from "../src/website.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { DEFAULT_SCALES, FEATURED_EIGHT, SYNTHETIC_TOOLS, sliceSynthetic } from "./fixtures/scale-catalog.mjs";
import { parseScaleArgs, runScaleRegression } from "../scripts/scale-regression.mjs";
import { evaluateGeneratorProbe, evaluateScaleMetrics, KNOWN_BASELINE_GAPS, STRICT_THRESHOLDS } from "../scripts/scale-regression/contracts.mjs";
import { measureScaleSubprocess } from "../scripts/scale-regression/measure.mjs";
import { collectKnownQuerySet, loadSealedQueries, sealedOverlap, scoreSealedSearch } from "../scripts/scale-regression/sealed-search.mjs";
import { checkoutStatus, makeUniqueToolSvg, makeUniqueWebp, REPO_ROOT, withIsolatedClone } from "../scripts/scale-regression/workspace.mjs";
import { searchTools } from "../src/worker/find-tool-search.js";

const generatedPath = join(REPO_ROOT, "src/worker/html.generated.js");

function healthyBaselineMetrics(N = 25, baseCount = 11) {
  return {
    scale: N === baseCount ? "current" : N,
    catalogTotal: N,
    baseCount,
    added: Math.max(0, N - baseCount),
    navigation: {
      featuredSlots: [...FEATURED_EIGHT],
      featuredSlotsPreserved: true,
      hasViewAllToolsLink: true,
      toolsCardsCount: N,
      toolsSearchInputCount: 1,
      toolsCategoryFilterCount: 5,
      toolsImgCount: N,
      toolsLazyImgCount: Math.max(0, N - 8),
      toolsEagerImgCount: Math.min(8, N),
      websiteArtHasLazy: true,
    },
    search: {
      catalogTotal: N,
      originalHoldout: {
        findTool: { total: 320, top1Rate: 0.997, top3Rate: 1, mrr: 0.998, p95Ms: 0.5 },
        rankTools: { total: 320, top1Rate: 0.86, top3Rate: 0.95, mrr: 0.9, p95Ms: 0.2 },
      },
      newToolsHeldOut: {
        findTool: { total: Math.max(0, (N - baseCount) * 5), top1Rate: 0.92, top3Rate: 0.98, mrr: 0.95, p95Ms: 0.6 },
        rankTools: { total: Math.max(0, (N - baseCount) * 5), top1Rate: 0.88, top3Rate: 0.96, mrr: 0.91, p95Ms: 0.25 },
        staleBoundaryBlocked: 0,
        staleBoundaryBlockRate: 0,
      },
      negativesFindTool: { total: 50, rejectedCorrectly: 50, falsePositives: 0, rejectionRate: 1 },
      exactLookupCollisions: [],
    },
    mcp: {
      hostedFull: {
        toolCount: 10,
        listBytesWithoutOutputSchema: 12_000,
        outputSchemaBytes: 5_500,
        openToolIdDescChars: 110,
        grade: { overlaps: 0, minTdqs: 4.8, coherence: { score: 4.5, tool_count: 5 } },
      },
      hostedClaude: {
        toolCount: 10,
        listBytesWithoutOutputSchema: 11_500,
        outputSchemaBytes: 5_200,
        openToolIdDescChars: 110,
        grade: { overlaps: 0, minTdqs: 4.8, coherence: { score: 4.5, tool_count: 5 } },
      },
    },
    bundles: {
      htmlGeneratedBytes: 1_100_000,
      largestRegularChunk: { name: "/chunk-a.js", bytes: 105_000, gzipBytes: 35_000 },
      pageBytes: {
        "/": { total: 31_000 },
        "/tools": { total: 35_000 },
        "/cutout": { total: 93_000 },
        "/voice": { total: 126_000 },
      },
    },
    workerLatency: {
      home: { p50Ms: 0.04, p95Ms: 0.1 },
      mcpToolsList: { p50Ms: 0.06, p95Ms: 0.2 },
    },
    browser: { skipped: true, reason: "unit fixture" },
  };
}

test("synthetic scale fixture is disjoint from product catalog and spans all categories", () => {
  assert.deepEqual(DEFAULT_SCALES, ["current", 25, 50, 100]);
  assert.equal(SYNTHETIC_TOOLS.length, 89);

  const liveIds = new Set(TOOLS_CATALOG.map((t) => t.id));
  const websiteIds = new Set(Object.keys(websiteApps));
  const seenIds = new Set();
  const seenTitles = new Set();
  for (const t of SYNTHETIC_TOOLS) {
    assert.ok(!liveIds.has(t.id), `synthetic id ${t.id} leaked into live TOOLS_CATALOG`);
    assert.ok(!websiteIds.has(t.id), `synthetic id ${t.id} leaked into websiteApps`);
    assert.ok(!seenIds.has(t.id), `duplicate synthetic id ${t.id}`);
    assert.ok(!seenTitles.has(t.title), `duplicate synthetic title ${t.title}`);
    assert.equal(t.evalQueries.length, 5, `${t.id} needs 5 held-out eval queries`);
    assert.equal(t.trainQueries.length, 10, `${t.id} needs 10 training queries`);
    seenIds.add(t.id);
    seenTitles.add(t.title);
  }

  for (const target of [25, 50, 100]) {
    const slice = sliceSynthetic(target, [...liveIds]);
    assert.equal(liveIds.size + slice.length, target, `scale ${target}`);
    const cats = new Set(slice.map((t) => t.category));
    assert.deepEqual([...cats].sort(), ["Audio", "Images", "Text", "Video"], `scale ${target} covers all 4 categories`);
  }
});

test("sealed scale-search queries stay disjoint from eval, train, and scored discovery sets", () => {
  const sealed = loadSealedQueries();
  assert.ok(sealed.unsupported.length >= 12, "need a broad unsupported sealed set");
  assert.ok(sealed.newTools.length >= 12, "need new-tool paraphrases across categories");
  const overlap = sealedOverlap(sealed);
  assert.deepEqual(overlap, [], overlap.map((row) => row.query).join(" | "));

  const ids = new Set(sealed.newTools.map((row) => row.id));
  const synthetic = new Set(SYNTHETIC_TOOLS.map((t) => t.id));
  for (const id of ids) assert.ok(synthetic.has(id), `sealed new-tool ${id} is not in the scale fixture`);

  const seen = new Set();
  for (const query of [...sealed.unsupported, ...sealed.newTools.map((row) => row.query)]) {
    const key = query.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    assert.ok(!seen.has(key), `duplicate sealed query: ${query}`);
    seen.add(key);
  }
  assert.ok(collectKnownQuerySet().size > 200);
});

test("current catalog refuses every sealed unsupported paraphrase", () => {
  const liveIds = TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id);
  const scored = scoreSealedSearch(searchTools, liveIds);
  assert.equal(scored.unsupported.falsePositives, 0, JSON.stringify(scored.unsupported.sampleFalsePositives, null, 2));
  assert.equal(scored.unsupported.rejectionRate, 1);
  assert.equal(scored.newTools.total, 0, "shipped catalog must not include synthetic sealed targets");
});

test("strict scaling thresholds stay locked to product contract budgets", () => {
  const sizeTest = readFileSync(join(REPO_ROOT, "tests/size-budget.test.mjs"), "utf8");
  const mcpTest = readFileSync(join(REPO_ROOT, "tests/mcp-tool-quality.test.mjs"), "utf8");
  assert.match(sizeTest, /1_170_000/);
  assert.match(sizeTest, /119_000/);
  assert.match(sizeTest, /"\/": 54_000/);
  assert.match(sizeTest, /"\/cutout": 99_000/);
  assert.match(sizeTest, /"\/voice": 135_000/);
  assert.match(mcpTest, /16_500/);
  assert.match(mcpTest, /16_000/);
  assert.match(mcpTest, /8_000/);

  assert.equal(STRICT_THRESHOLDS.bundles.htmlGeneratedBytesMax, 1_170_000);
  assert.equal(STRICT_THRESHOLDS.bundles.maxRegularChunkBytesMax, 119_000);
  assert.equal(STRICT_THRESHOLDS.bundles.homeFirstLoadGzipMax, 54_000);
  assert.equal(STRICT_THRESHOLDS.bundles.cutoutFirstLoadGzipMax, 99_000);
  assert.equal(STRICT_THRESHOLDS.bundles.voiceFirstLoadGzipMax, 135_000);
  assert.equal(STRICT_THRESHOLDS.mcp.fullListBytesMax, 16_500);
  assert.equal(STRICT_THRESHOLDS.mcp.claudeListBytesMax, 16_000);
  assert.equal(STRICT_THRESHOLDS.mcp.outputSchemaBytesMax, 8_000);
  assert.equal(STRICT_THRESHOLDS.mcp.openToolIdDescMaxChars, 240);
  assert.equal(STRICT_THRESHOLDS.mcp.gradeOverlapsMax, 0);
  assert.equal(STRICT_THRESHOLDS.mcp.gradeMinTdqsMin, 4.5);
  assert.deepEqual(STRICT_THRESHOLDS.navigation.featuredSlots, FEATURED_EIGHT);
});

test("isolated cloning never mutates the checkout and cleans up deterministically on success and error", async () => {
  const before = checkoutStatus(REPO_ROOT);
  let capturedRoot = null;
  await withIsolatedClone(async (workDir) => {
    capturedRoot = dirname(workDir);
    assert.ok(existsSync(join(workDir, "package.json")));
    assert.equal(existsSync(join(workDir, ".git")), false, ".git is excluded from isolated clone");
    assert.equal(existsSync(join(workDir, "src/worker/html.generated.js")), false, "generated UI bundle is excluded");
    writeFileSync(join(workDir, "sentinel.tmp"), "isolated");
    assert.ok(existsSync(join(workDir, "sentinel.tmp")));
  });
  assert.equal(existsSync(capturedRoot), false, "temp clone cleaned up after success");
  assert.equal(existsSync(join(REPO_ROOT, "sentinel.tmp")), false, "source checkout never received sentinel");

  let errRoot = null;
  await assert.rejects(
    withIsolatedClone(async (workDir) => {
      errRoot = dirname(workDir);
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(existsSync(errRoot), false, "temp clone cleaned up after thrown error");
  assert.equal(checkoutStatus(REPO_ROOT), before, "source checkout status unchanged");

  // Unique generated icons have valid headers and distinct bytes per ID.
  const webpA = makeUniqueWebp("tool-alpha");
  const webpB = makeUniqueWebp("tool-beta");
  assert.equal(webpA.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(webpA.subarray(8, 12).toString("ascii"), "WEBP");
  assert.equal(webpA.readUInt32LE(4), webpA.length - 8);
  assert.notEqual(webpA.compare(webpB), 0);
  assert.match(makeUniqueToolSvg("tool-alpha", "Tool Alpha"), /<svg[^>]+viewBox="0 0 88 60"/);
});

test("deliberate regression injection is caught across all five domains", () => {
  const clean = evaluateScaleMetrics(healthyBaselineMetrics(25));
  assert.equal(clean.ok, true, "healthy synthetic baseline passes all checks");

  const failIds = (mutator) => {
    const m = healthyBaselineMetrics(25);
    mutator(m);
    const res = evaluateScaleMetrics(m);
    assert.equal(res.ok, false);
    return res.checks.filter((c) => !c.pass).map((c) => c.id);
  };

  // 1. Navigation regressions
  assert.ok(failIds((m) => { m.navigation.featuredSlots.pop(); }).includes("featured_eight_slots"));
  assert.ok(failIds((m) => { m.navigation.toolsSearchInputCount = 0; }).includes("tools_page_search_input"));
  assert.ok(failIds((m) => { m.navigation.toolsCategoryFilterCount = 0; }).includes("tools_page_category_filters"));
  assert.ok(failIds((m) => { m.navigation.toolsEagerImgCount = 25; }).includes("tools_page_lazy_images"));
  assert.ok(failIds((m) => { m.navigation.websiteArtHasLazy = false; }).includes("drawer_lazy_images"));

  // 2. Search quality regressions
  assert.ok(failIds((m) => { m.search.originalHoldout.findTool.top1Rate = 0.91; }).includes("orig_holdout_find_tool_top1"));
  assert.ok(failIds((m) => { m.search.newToolsHeldOut.findTool.top1Rate = 0.45; }).includes("new_tools_find_tool_top1"));
  assert.ok(failIds((m) => { m.search.newToolsHeldOut.staleBoundaryBlockRate = 0.16; }).includes("new_tools_stale_boundary_block_rate"));
  assert.ok(failIds((m) => { m.search.negativesFindTool.rejectionRate = 0.90; }).includes("negatives_rejection_rate"));
  assert.ok(failIds((m) => { m.search.exactLookupCollisions.push({ expected: "crop-video", query: "crop_video", got: "reframe-video" }); }).includes("exact_mcp_name_lookup"));
  assert.ok(failIds((m) => {
    m.search.sealedFindTool = {
      unsupported: { total: 16, rejectedCorrectly: 10, falsePositives: 6, rejectionRate: 0.625 },
      newTools: { total: 10, top1: 9, top1Rate: 0.9, staleBoundaryBlocked: 0, staleBoundaryBlockRate: 0 },
    };
  }).includes("sealed_unsupported_rejection"));
  assert.ok(failIds((m) => {
    m.search.sealedFindTool = {
      unsupported: { total: 16, rejectedCorrectly: 16, falsePositives: 0, rejectionRate: 1 },
      newTools: { total: 10, top1: 4, top1Rate: 0.4, staleBoundaryBlocked: 0, staleBoundaryBlockRate: 0 },
    };
  }).includes("sealed_new_tools_top1"));

  // 3. MCP context & grading regressions
  assert.ok(failIds((m) => { m.mcp.hostedFull.listBytesWithoutOutputSchema = 16_834; }).includes("mcp_full_list_bytes"));
  assert.ok(failIds((m) => { m.mcp.hostedClaude.listBytesWithoutOutputSchema = 16_221; }).includes("mcp_claude_list_bytes"));
  assert.ok(failIds((m) => { m.mcp.hostedFull.outputSchemaBytes = 8_097; }).includes("mcp_full_output_schema_bytes"));
  assert.ok(failIds((m) => { m.mcp.hostedClaude.openToolIdDescChars = 241; }).includes("mcp_claude_open_tool_id_desc_chars"));
  assert.ok(failIds((m) => { m.mcp.hostedFull.grade.overlaps = 1; }).includes("mcp_grade_overlaps"));
  assert.ok(failIds((m) => { m.mcp.hostedFull.grade.minTdqs = 4.2; }).includes("mcp_grade_min_tdqs"));
  assert.ok(failIds((m) => { m.mcp.hostedFull.grade.coherence.score = 2.5; }).includes("mcp_grade_coherence_score"));

  // 4. Bundle & page budget regressions
  assert.ok(failIds((m) => { m.bundles.htmlGeneratedBytes = 1_170_196; }).includes("html_generated_bytes"));
  assert.ok(failIds((m) => { m.bundles.largestRegularChunk.bytes = 119_016; }).includes("max_regular_chunk_bytes"));
  assert.ok(failIds((m) => { m.bundles.pageBytes["/cutout"].total = 99_098; }).includes("cutout_first_load_gzip"));
  assert.ok(failIds((m) => { m.bundles.pageBytes["/voice"].total = 139_681; }).includes("voice_first_load_gzip"));
  assert.ok(failIds((m) => { m.bundles.pageBytes["/"].total = 55_000; }).includes("home_first_load_gzip"));

  // 5. Generator regressions (known gaps remain strict failures, never relaxed!)
  const genFail = evaluateGeneratorProbe({
    textFlagProbe: [
      { nthTextTool: 1, genExit: 0, mcpImportExit: 0, textSetSize: 1, openTextDescLen: 140 },
      { nthTextTool: 2, genExit: 0, mcpImportExit: 0, textSetSize: 0, openTextDescLen: 165 },
      { nthTextTool: 3, genExit: 0, mcpImportExit: 1, textSetSize: -1, openTextDescLen: 263, mcpImportError: "TypeError" },
    ],
    batchSweep: { added: 14, totalMs: 500, avgMs: 36, failures: [] },
    removeReversibility: [{ id: "remove-reverb", exit: 0, filesRemoved: true }],
  });
  assert.equal(genFail.ok, false);
  const genFailedIds = genFail.checks.filter((c) => !c.pass).map((c) => c.id);
  assert.deepEqual(genFailedIds, ["text_flag_3x_valid_set", "text_flag_open_desc_le_240"]);
  assert.ok("text_flag_3x_valid_set" in KNOWN_BASELINE_GAPS);
});

test("a dedicated new listing counts as handling a historical negative", () => {
  const m = healthyBaselineMetrics(50);
  m.search.negativesFindTool = {
    total: 61,
    rejectedCorrectly: 50,
    dedicatedOffers: 10,
    falsePositives: 1,
    rawRefusalRate: 0.8197,
    rejectionRate: 0.9836,
  };
  const res = evaluateScaleMetrics(m, { domains: ["search"] });
  const neg = res.checks.find((c) => c.id === "negatives_rejection_rate");
  assert.equal(neg.pass, true);
  assert.equal(neg.actual, 0.9836);
  assert.equal(neg.rawRefusalRate, 0.8197);
  assert.match(neg.detail, /dedicated 10/);
});

test("current shipped catalog passes every strict scaling contract", { skip: !existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const report = await runScaleRegression(
    { scales: ["current"], mode: "fast", domains: ["navigation", "search", "mcp", "bundles"], json: true },
    { log: () => {} },
  );
  assert.equal(report.checkoutUnchanged, true);
  assert.equal(report.summary.ok, true, JSON.stringify(report.scaleResults[0].evaluation.checks.filter((c) => !c.pass), null, 2));
  assert.equal(report.scaleResults[0].measured.navigation.featuredSlotsPreserved, true);
  for (const result of Object.values(report.scaleResults[0].measured.search.originalHoldout)) {
    const groups = Object.values(result.byTrainingStatus);
    for (const key of ["total", "top1"]) {
      assert.equal(groups.reduce((sum, group) => sum + group[key], 0), result[key]);
    }
  }
});

test("live isolated-clone fault injection catches broken featured eight and blown MCP context budget", { skip: !existsSync(generatedPath) && "run npm run build:ui first" }, async () => {
  const before = checkoutStatus(REPO_ROOT);
  await withIsolatedClone(async (workDir) => {
    const cloneGenPath = join(workDir, "src/worker/html.generated.js");
    // Deliberate regression 1: corrupt the 8th featured slot in the cloned homepage bundle.
    const genSrc = readFileSync(cloneGenPath, "utf8");
    assert.ok(genSrc.includes('href=\\"/reframe-video\\"') || genSrc.includes('href="/reframe-video"'));
    writeFileSync(
      cloneGenPath,
      genSrc.replaceAll('href=\\"/reframe-video\\"', 'href=\\"/cutout\\"').replaceAll('href="/reframe-video"', 'href="/cutout"'),
    );
    // Deliberate regression 2: inflate hosted /mcp tools/list beyond 16,500 B.
    const mcpPath = join(workDir, "src/worker/mcp.js");
    const mcpSrc = readFileSync(mcpPath, "utf8");
    const padding = " Extra verbose context bloat".repeat(220);
    writeFileSync(mcpPath, mcpSrc.replace("Up to 15 min; check voice clarity first.", "Up to 15 min; check voice clarity first." + padding));

    const measured = measureScaleSubprocess(workDir, { scale: "current", runBrowser: false });
    const evalRes = evaluateScaleMetrics(measured, { domains: ["navigation", "mcp"] });
    assert.equal(evalRes.ok, false);
    const failedIds = evalRes.checks.filter((c) => !c.pass).map((c) => c.id);
    assert.ok(failedIds.includes("featured_eight_slots"), `expected featured_eight_slots failure, got ${failedIds}`);
    assert.ok(failedIds.includes("mcp_full_list_bytes"), `expected mcp_full_list_bytes failure, got ${failedIds}`);
    assert.ok(evalRes.unexpectedFailures >= 1, "featured_eight_slots is an unexpected regression, not a known baseline gap");
  }, { includeBuild: true });
  assert.equal(checkoutStatus(REPO_ROOT), before, "live fault injection never touched source checkout");
});

test("CLI argument parser accepts valid options", () => {
  const parsed = parseScaleArgs(["--scales", "current,25", "--mode", "full", "--only", "navigation,mcp", "--qa-port", "9135", "--report-only", "--json"]);
  assert.deepEqual(parsed.scales, ["current", 25]);
  assert.equal(parsed.mode, "full");
  assert.deepEqual(parsed.domains, ["navigation", "mcp"]);
  assert.equal(parsed.qaPort, 9135);
  assert.equal(parsed.reportOnly, true);
  assert.equal(parsed.json, true);
});
