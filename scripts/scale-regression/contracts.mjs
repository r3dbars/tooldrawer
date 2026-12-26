// Strict, unrelaxed scaling regression contracts for ToolDrawer across current, 25, 50, and 100 tools.
// Thresholds intentionally mirror tests/navigation.test.mjs, tests/size-budget.test.mjs,
// tests/mcp-tool-quality.test.mjs, tests/tool-grade.test.mjs, and tests/search-surfaces.test.mjs.
// Never relax a threshold here; known pre-existing failures are documented explicitly in
// KNOWN_BASELINE_GAPS for reporting only and still fail strict evaluation.
import { FEATURED_EIGHT } from "../../tests/fixtures/scale-catalog.mjs";
import { checkSearchGrowth } from "../check-search-growth.mjs";

export const STRICT_THRESHOLDS = Object.freeze({
  navigation: Object.freeze({
    featuredSlots: FEATURED_EIGHT,
    homeFirstLoadGzipMax: 54_000,
    toolsMinSearchInputsAtScale: 1,
    toolsMinCategoryFiltersAtScale: 4,
    toolsMaxEagerImgsAtScale: 16,
    drawerMaxEagerImgsAtScale: 20,
  }),
  generator: Object.freeze({
    textFlagRequiredCount: 3,
    openTextDescMaxChars: 240,
    maxAvgGenMs: 500,
  }),
  search: Object.freeze({
    origHoldoutFindToolTop1Min: 0.96,
    origHoldoutRankToolsTop1Min: 0.80,
    negativesRejectionRateMin: 0.98,
    newToolsFindToolTop1Min: 0.80,
    newToolsStaleBoundaryBlockMax: 0.02,
    findToolLatencyP95MaxMs: 5.0,
    rankToolsLatencyP95MaxMs: 2.0,
  }),
  mcp: Object.freeze({
    fullListBytesMax: 16_500,
    claudeListBytesMax: 16_000,
    outputSchemaBytesMax: 8_000,
    openToolIdDescMaxChars: 240,
    gradeOverlapsMax: 0,
    gradeMinTdqsMin: 4.5,
    gradeCoherenceScoreMin: 4.0,
  }),
  bundles: Object.freeze({
    htmlGeneratedBytesMax: 1_170_000,
    maxRegularChunkBytesMax: 119_000,
    homeFirstLoadGzipMax: 54_000,
    cutoutFirstLoadGzipMax: 99_000,
    voiceFirstLoadGzipMax: 135_000,
    workerHomeP95MaxMs: 10.0,
    workerMcpListP95MaxMs: 10.0,
  }),
});

export const DOMAINS = Object.freeze(["navigation", "generator", "search", "mcp", "bundles"]);

// Known baseline gaps at origin/dev (for explicit reporting; NEVER suppresses a failure).
export const KNOWN_BASELINE_GAPS = Object.freeze({
  tools_page_search_input: "Directory /tools lacks a search input for N >= 25 (coord/scale-dec24-directory).",
  tools_page_category_filters: "Directory /tools lacks category filter controls for N >= 25 (coord/scale-dec24-directory).",
  tools_page_lazy_images: "Directory /tools loads tool SVGs eagerly instead of loading='lazy' (coord/scale-dec24-directory).",
  drawer_lazy_images: "Switcher #toolSwitch websiteArt() omits loading='lazy' (coord/scale-dec24-directory).",
  drawer_browser_search_filters: "Switcher #toolSwitch keeps all N <li> nodes rendered on query (coord/scale-dec24-directory).",
  text_flag_3x_valid_set: "scripts/new-tool/plan.mjs corrupts TEXT_CAPABLE_TOOL_IDS on 2nd/3rd --text tool (coord/scale-dec24-generator).",
  text_flag_open_desc_le_240: "OPEN_TOOL_TEXT_DESCRIPTION enumerates every text tool past 240 chars (coord/scale-dec24-generator).",
  new_tools_find_tool_top1: "find_tool misses new tools due to stale boundaries and orig-11 outcomes bonuses (coord/scale-dec24-agents).",
  new_tools_stale_boundary_block_rate: "Stale negative boundary rules short-circuit new tools before NB scoring (coord/scale-dec24-agents).",
  orig_holdout_rank_tools_top1: "Browser switcher rankTools degrades below 80% on orig-11 at N=100 (coord/scale-dec24-agents).",
  exact_mcp_name_lookup: "Legacy tool-names.js alias ('crop video' -> reframe-video) overrides exact live ID crop-video (coord/scale-dec24-agents).",
  mcp_full_list_bytes: "Flat hosted /mcp tools/list exceeds 16,500 B at N >= 16 (coord/scale-dec24-agents).",
  mcp_claude_list_bytes: "Flat hosted /mcp/claude tools/list exceeds 16,000 B at N >= 16 (coord/scale-dec24-agents).",
  mcp_full_output_schema_bytes: "Flat hosted /mcp outputSchema exceeds 8,000 B at N >= 17 (coord/scale-dec24-agents).",
  mcp_claude_open_tool_id_desc_chars: "open_tool.tool_id description enumerates all IDs past 240 chars at N >= 15 (coord/scale-dec24-agents).",
  mcp_grade_overlaps: "Flat MCP grading accumulates O(N^2) sibling overlaps starting at N=12 (coord/scale-dec24-agents).",
  mcp_grade_min_tdqs: "Flat MCP grading drops min TDQS below 4.5 at N >= 25 (coord/scale-dec24-agents).",
  mcp_grade_coherence_score: "Flat MCP rubric penalizes tool count >= 16, dropping coherence below 4.0 (coord/scale-dec24-agents).",
  html_generated_bytes: "Monolithic html.generated.js exceeds 1,170,000 B at N >= 35 (coord/scale-dec24-bundles).",
  max_regular_chunk_bytes: "Shared regular JS chunk exceeds 119,000 B at N >= 61 (coord/scale-dec24-bundles).",
  cutout_first_load_gzip: "/cutout first-load gzip exceeds 99,000 B at N >= 41 due to monolithic /guides.js (coord/scale-dec24-bundles).",
  voice_first_load_gzip: "/voice first-load gzip exceeds 135,000 B at N=100 due to monolithic /guides.js (coord/scale-dec24-bundles).",
});

function check(domain, id, pass, actual, expected, detail = "") {
  return {
    domain,
    id,
    pass: Boolean(pass),
    actual,
    expected,
    knownGap: !pass && id in KNOWN_BASELINE_GAPS ? KNOWN_BASELINE_GAPS[id] : null,
    ...(detail ? { detail } : {}),
  };
}

// The independent checker enforces 98% refusal and 100% first choice for
// definite cases. Keep every other strict check in this second verdict.
export function catalogGrowthVerdict({ scopedIds, scopedRejected }, review, strictChecks, currentIds) {
  // currentIds comes from the unscaled prediction validated by the checker.
  if (!Array.isArray(scopedIds) || scopedIds.length !== currentIds.length ||
      !currentIds.every(id => scopedIds.includes(id))) {
    throw new Error("Original scope differs from the unscaled catalog.");
  }
  const { total, historicalNegatives, definite } = review;
  const legacy = strictChecks.find(c => c.id === "negatives_rejection_rate");
  const reportedRefusal = legacy?.rawRefusalRate ?? legacy?.actual;
  if (total !== 61 || !Number.isInteger(scopedRejected) || scopedRejected < 0 || scopedRejected > total ||
      reportedRefusal !== Number((historicalNegatives.rejected / total).toFixed(4))) {
    throw new Error("Catalog growth measurements do not match the strict run.");
  }
  const originalScope = {
    rejected: scopedRejected, total,
    pass: scopedRejected / total >= STRICT_THRESHOLDS.search.negativesRejectionRateMin,
  };
  const ok = originalScope.pass && definite.pass && strictChecks.every(c => c === legacy || c.pass);
  return { ...review, originalScope, ok };
}

export function evaluateCatalogGrowth(evidencePath, measurements, scaleResults, generator) {
  const predictions = measurements.map(m => m.prediction);
  const review = checkSearchGrowth({ evidencePath, predictions });
  const sizes = review.sizes.map((row, i) => {
    const result = scaleResults[i];
    if (row.size !== result.catalogTotal) throw new Error("Catalog size mismatch.");
    return catalogGrowthVerdict(measurements[i], row, result.evaluation.checks, predictions[0].ids);
  });
  const ok = sizes.every(s => s.ok) && (!generator || generator.evaluation.ok);
  return { evidenceSha256: review.evidenceSha256, sizes, ok };
}

export function evaluateScaleMetrics(measured, { domains = DOMAINS } = {}) {
  const active = new Set(domains);
  const checks = [];
  const isScaled = measured.added > 0;
  const N = measured.catalogTotal;
  const T = STRICT_THRESHOLDS;

  if (active.has("navigation") && measured.navigation) {
    const nav = measured.navigation;
    const expected8 = T.navigation.featuredSlots;
    checks.push(check(
      "navigation",
      "featured_eight_slots",
      JSON.stringify(nav.featuredSlots) === JSON.stringify(expected8),
      nav.featuredSlots,
      expected8,
      nav.featuredSlotsPreserved ? "" : `Expected exact 8 featured slots on homepage /`,
    ));
    checks.push(check(
      "navigation",
      "homepage_view_all_link",
      nav.hasViewAllToolsLink === true,
      nav.hasViewAllToolsLink,
      true,
    ));
    checks.push(check(
      "navigation",
      "tools_page_card_count",
      nav.toolsCardsCount === N,
      nav.toolsCardsCount,
      N,
    ));
    if (isScaled) {
      checks.push(check(
        "navigation",
        "tools_page_search_input",
        nav.toolsSearchInputCount >= T.navigation.toolsMinSearchInputsAtScale,
        nav.toolsSearchInputCount,
        `>= ${T.navigation.toolsMinSearchInputsAtScale}`,
      ));
      checks.push(check(
        "navigation",
        "tools_page_category_filters",
        nav.toolsCategoryFilterCount >= T.navigation.toolsMinCategoryFiltersAtScale,
        nav.toolsCategoryFilterCount,
        `>= ${T.navigation.toolsMinCategoryFiltersAtScale}`,
      ));
      checks.push(check(
        "navigation",
        "tools_page_lazy_images",
        nav.toolsEagerImgCount <= T.navigation.toolsMaxEagerImgsAtScale,
        nav.toolsEagerImgCount,
        `<= ${T.navigation.toolsMaxEagerImgsAtScale}`,
        `${nav.toolsLazyImgCount} lazy of ${nav.toolsImgCount} images on /tools`,
      ));
      checks.push(check(
        "navigation",
        "drawer_lazy_images",
        nav.websiteArtHasLazy === true,
        nav.websiteArtHasLazy,
        true,
      ));
    }
    if (measured.browser && !measured.browser.skipped) {
      for (const vpKey of ["desktop1280", "mobile390"]) {
        const vp = measured.browser[vpKey];
        if (!vp) continue;
        checks.push(check(
          "navigation",
          `browser_${vpKey}_featured_eight`,
          JSON.stringify(vp.home.featuredDrawerLinks) === JSON.stringify(expected8.map((id) => `/${id}`)),
          vp.home.featuredDrawerLinks.length,
          expected8.length,
        ));
        checks.push(check(
          "navigation",
          `browser_${vpKey}_no_page_errors`,
          vp.consoleErrors.length === 0,
          vp.consoleErrors.length,
          0,
          vp.consoleErrors.join("; "),
        ));
        if (isScaled) {
          checks.push(check(
            "navigation",
            "drawer_browser_search_filters",
            vp.switcherDrawer.listItemsAfterQuery < N,
            vp.switcherDrawer.listItemsAfterQuery,
            `< ${N}`,
            `${vpKey} #toolSwitch rendered ${vp.switcherDrawer.listItemsAfterQuery} items after query`,
          ));
          checks.push(check(
            "navigation",
            "drawer_lazy_images",
            vp.switcherDrawer.imgReqsOnOpen <= T.navigation.drawerMaxEagerImgsAtScale,
            vp.switcherDrawer.imgReqsOnOpen,
            `<= ${T.navigation.drawerMaxEagerImgsAtScale}`,
            `${vpKey} #toolSwitch fired ${vp.switcherDrawer.imgReqsOnOpen} image requests on open`,
          ));
        }
      }
    }
  }

  if (active.has("search") && measured.search) {
    const s = measured.search;
    checks.push(check(
      "search",
      "orig_holdout_find_tool_top1",
      s.originalHoldout.findTool.top1Rate >= T.search.origHoldoutFindToolTop1Min,
      s.originalHoldout.findTool.top1Rate,
      `>= ${T.search.origHoldoutFindToolTop1Min}`,
    ));
    checks.push(check(
      "search",
      "orig_holdout_rank_tools_top1",
      s.originalHoldout.rankTools.top1Rate >= T.search.origHoldoutRankToolsTop1Min,
      s.originalHoldout.rankTools.top1Rate,
      `>= ${T.search.origHoldoutRankToolsTop1Min}`,
    ));
    const negHandled = s.negativesFindTool;
    const negCheck = check(
      "search",
      "negatives_rejection_rate",
      negHandled.rejectionRate >= T.search.negativesRejectionRateMin,
      negHandled.rejectionRate,
      `>= ${T.search.negativesRejectionRateMin}`,
      negHandled.rawRefusalRate != null
        ? `raw refusal ${negHandled.rawRefusalRate} (${negHandled.rejectedCorrectly}/${negHandled.total}); dedicated ${negHandled.dedicatedOffers ?? 0}`
        : "",
    );
    if (negHandled.rawRefusalRate != null) negCheck.rawRefusalRate = negHandled.rawRefusalRate;
    checks.push(negCheck);
    checks.push(check(
      "search",
      "exact_mcp_name_lookup",
      s.exactLookupCollisions.length === 0,
      s.exactLookupCollisions.length,
      0,
      s.exactLookupCollisions.map((c) => `${c.query}->${c.got}`).join(", "),
    ));
    checks.push(check(
      "search",
      "find_tool_latency_p95_ms",
      s.originalHoldout.findTool.p95Ms <= T.search.findToolLatencyP95MaxMs,
      s.originalHoldout.findTool.p95Ms,
      `<= ${T.search.findToolLatencyP95MaxMs}`,
    ));
    checks.push(check(
      "search",
      "rank_tools_latency_p95_ms",
      s.originalHoldout.rankTools.p95Ms <= T.search.rankToolsLatencyP95MaxMs,
      s.originalHoldout.rankTools.p95Ms,
      `<= ${T.search.rankToolsLatencyP95MaxMs}`,
    ));
    if (isScaled && s.newToolsHeldOut.findTool.total > 0) {
      checks.push(check(
        "search",
        "new_tools_find_tool_top1",
        s.newToolsHeldOut.findTool.top1Rate >= T.search.newToolsFindToolTop1Min,
        s.newToolsHeldOut.findTool.top1Rate,
        `>= ${T.search.newToolsFindToolTop1Min}`,
      ));
      checks.push(check(
        "search",
        "new_tools_stale_boundary_block_rate",
        s.newToolsHeldOut.staleBoundaryBlockRate <= T.search.newToolsStaleBoundaryBlockMax,
        s.newToolsHeldOut.staleBoundaryBlockRate,
        `<= ${T.search.newToolsStaleBoundaryBlockMax}`,
        `${s.newToolsHeldOut.staleBoundaryBlocked}/${s.newToolsHeldOut.findTool.total} queries blocked by named boundaries`,
      ));
    }
    if (s.sealedFindTool?.unsupported?.total) {
      checks.push(check(
        "search",
        "sealed_unsupported_rejection",
        s.sealedFindTool.unsupported.rejectionRate >= T.search.negativesRejectionRateMin,
        s.sealedFindTool.unsupported.rejectionRate,
        `>= ${T.search.negativesRejectionRateMin}`,
      ));
    }
    if (isScaled && s.sealedFindTool?.newTools?.total) {
      checks.push(check(
        "search",
        "sealed_new_tools_top1",
        s.sealedFindTool.newTools.top1Rate >= T.search.newToolsFindToolTop1Min,
        s.sealedFindTool.newTools.top1Rate,
        `>= ${T.search.newToolsFindToolTop1Min}`,
      ));
      checks.push(check(
        "search",
        "sealed_new_tools_stale_boundary",
        s.sealedFindTool.newTools.staleBoundaryBlockRate <= T.search.newToolsStaleBoundaryBlockMax,
        s.sealedFindTool.newTools.staleBoundaryBlockRate,
        `<= ${T.search.newToolsStaleBoundaryBlockMax}`,
        `${s.sealedFindTool.newTools.staleBoundaryBlocked}/${s.sealedFindTool.newTools.total} sealed queries blocked by named boundaries`,
      ));
    }
  }

  if (active.has("mcp") && measured.mcp) {
    const m = measured.mcp;
    checks.push(check(
      "mcp",
      "mcp_full_list_bytes",
      m.hostedFull.listBytesWithoutOutputSchema < T.mcp.fullListBytesMax,
      m.hostedFull.listBytesWithoutOutputSchema,
      `< ${T.mcp.fullListBytesMax}`,
    ));
    checks.push(check(
      "mcp",
      "mcp_claude_list_bytes",
      m.hostedClaude.listBytesWithoutOutputSchema < T.mcp.claudeListBytesMax,
      m.hostedClaude.listBytesWithoutOutputSchema,
      `< ${T.mcp.claudeListBytesMax}`,
    ));
    checks.push(check(
      "mcp",
      "mcp_full_output_schema_bytes",
      m.hostedFull.outputSchemaBytes < T.mcp.outputSchemaBytesMax,
      m.hostedFull.outputSchemaBytes,
      `< ${T.mcp.outputSchemaBytesMax}`,
    ));
    checks.push(check(
      "mcp",
      "mcp_claude_open_tool_id_desc_chars",
      m.hostedClaude.openToolIdDescChars <= T.mcp.openToolIdDescMaxChars,
      m.hostedClaude.openToolIdDescChars,
      `<= ${T.mcp.openToolIdDescMaxChars}`,
    ));
    checks.push(check(
      "mcp",
      "mcp_grade_overlaps",
      m.hostedFull.grade.overlaps <= T.mcp.gradeOverlapsMax,
      m.hostedFull.grade.overlaps,
      `<= ${T.mcp.gradeOverlapsMax}`,
    ));
    checks.push(check(
      "mcp",
      "mcp_grade_min_tdqs",
      m.hostedFull.grade.minTdqs >= T.mcp.gradeMinTdqsMin,
      m.hostedFull.grade.minTdqs,
      `>= ${T.mcp.gradeMinTdqsMin}`,
    ));
    checks.push(check(
      "mcp",
      "mcp_grade_coherence_score",
      m.hostedFull.grade.coherence.score >= T.mcp.gradeCoherenceScoreMin,
      m.hostedFull.grade.coherence.score,
      `>= ${T.mcp.gradeCoherenceScoreMin}`,
    ));
  }

  if (active.has("bundles") && measured.bundles) {
    const b = measured.bundles;
    checks.push(check(
      "bundles",
      "html_generated_bytes",
      b.htmlGeneratedBytes < T.bundles.htmlGeneratedBytesMax,
      b.htmlGeneratedBytes,
      `< ${T.bundles.htmlGeneratedBytesMax}`,
    ));
    checks.push(check(
      "bundles",
      "max_regular_chunk_bytes",
      b.largestRegularChunk.bytes < T.bundles.maxRegularChunkBytesMax,
      b.largestRegularChunk.bytes,
      `< ${T.bundles.maxRegularChunkBytesMax}`,
      b.largestRegularChunk.name || "",
    ));
    checks.push(check(
      "bundles",
      "home_first_load_gzip",
      b.pageBytes["/"].total < T.bundles.homeFirstLoadGzipMax,
      b.pageBytes["/"].total,
      `< ${T.bundles.homeFirstLoadGzipMax}`,
    ));
    checks.push(check(
      "bundles",
      "cutout_first_load_gzip",
      b.pageBytes["/cutout"].total < T.bundles.cutoutFirstLoadGzipMax,
      b.pageBytes["/cutout"].total,
      `< ${T.bundles.cutoutFirstLoadGzipMax}`,
    ));
    checks.push(check(
      "bundles",
      "voice_first_load_gzip",
      b.pageBytes["/voice"].total < T.bundles.voiceFirstLoadGzipMax,
      b.pageBytes["/voice"].total,
      `< ${T.bundles.voiceFirstLoadGzipMax}`,
    ));
    if (measured.workerLatency) {
      checks.push(check(
        "bundles",
        "worker_home_p95_ms",
        measured.workerLatency.home.p95Ms <= T.bundles.workerHomeP95MaxMs,
        measured.workerLatency.home.p95Ms,
        `<= ${T.bundles.workerHomeP95MaxMs}`,
      ));
      checks.push(check(
        "bundles",
        "worker_mcp_list_p95_ms",
        measured.workerLatency.mcpToolsList.p95Ms <= T.bundles.workerMcpListP95MaxMs,
        measured.workerLatency.mcpToolsList.p95Ms,
        `<= ${T.bundles.workerMcpListP95MaxMs}`,
      ));
    }
  }

  const failed = checks.filter((c) => !c.pass);
  const knownFailures = failed.filter((c) => c.knownGap);
  const unexpectedFailures = failed.filter((c) => !c.knownGap);
  return {
    ok: failed.length === 0,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    knownFailures: knownFailures.length,
    unexpectedFailures: unexpectedFailures.length,
    checks,
  };
}

export function evaluateGeneratorProbe(probe) {
  const checks = [];
  const T = STRICT_THRESHOLDS.generator;

  const third = probe.textFlagProbe.find((r) => r.nthTextTool === T.textFlagRequiredCount);
  const allThreeValid = probe.textFlagProbe.slice(0, T.textFlagRequiredCount).every(
    (r) => r.genExit === 0 && r.mcpImportExit === 0 && r.textSetSize === r.nthTextTool,
  );
  checks.push(check(
    "generator",
    "text_flag_3x_valid_set",
    Boolean(third) && allThreeValid,
    third ? { mcpImportExit: third.mcpImportExit, textSetSize: third.textSetSize } : null,
    { mcpImportExit: 0, textSetSize: T.textFlagRequiredCount },
    third?.mcpImportError || third?.setLine || "",
  ));

  const maxDesc = Math.max(0, ...probe.textFlagProbe.map((r) => r.openTextDescLen || 0));
  checks.push(check(
    "generator",
    "text_flag_open_desc_le_240",
    maxDesc > 0 && maxDesc <= T.openTextDescMaxChars,
    maxDesc,
    `<= ${T.openTextDescMaxChars}`,
  ));

  checks.push(check(
    "generator",
    "generator_batch_exit_0",
    probe.batchSweep.failures.length === 0 && probe.batchSweep.added > 0,
    { added: probe.batchSweep.added, failures: probe.batchSweep.failures.length },
    { failures: 0 },
    probe.batchSweep.failures[0]?.err || "",
  ));

  checks.push(check(
    "generator",
    "generator_batch_speed",
    probe.batchSweep.avgMs <= T.maxAvgGenMs,
    probe.batchSweep.avgMs,
    `<= ${T.maxAvgGenMs} ms/tool`,
  ));

  const allRemoved = probe.removeReversibility.length > 0 && probe.removeReversibility.every((r) => r.exit === 0 && r.filesRemoved);
  checks.push(check(
    "generator",
    "generator_remove_reversible",
    allRemoved,
    probe.removeReversibility.map((r) => ({ id: r.id, exit: r.exit, filesRemoved: r.filesRemoved })),
    "all exit 0 and files removed",
  ));

  const failed = checks.filter((c) => !c.pass);
  return {
    ok: failed.length === 0,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    knownFailures: failed.filter((c) => c.knownGap).length,
    unexpectedFailures: failed.filter((c) => !c.knownGap).length,
    checks,
  };
}
