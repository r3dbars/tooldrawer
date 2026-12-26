// Offline deterministic measurements for one materialized workspace and for the unmodified
// scripts/new-tool.mjs generator. Each scale runs inside a fresh Node subprocess so ESM caches
// never leak across scales.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { FEATURED_EIGHT, SYNTHETIC_TOOLS, sliceSynthetic } from "../../tests/fixtures/scale-catalog.mjs";
import { measureBrowser } from "./browser.mjs";
import { readLiveCatalogIds } from "./materialize.mjs";
import { scoreSealedSearch } from "./sealed-search.mjs";
import { REPO_ROOT, withIsolatedClone } from "./workspace.mjs";

const THIS_FILE = fileURLToPath(import.meta.url);
const gz = (buf) => gzipSync(typeof buf === "string" ? Buffer.from(buf) : buf, { level: 9 }).length;
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(3));
};
const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3)) : 0);

function evalSearchSet(pairs, fn) {
  let top1 = 0;
  let top3 = 0;
  let mrrSum = 0;
  let staleBoundaryBlocked = 0;
  const times = [];
  const sampleMisses = [];
  const byTrainingStatus = {};
  for (const { id, query, trainingStatus } of pairs) {
    const t0 = performance.now();
    const res = fn(query);
    times.push(performance.now() - t0);
    const ranked = res.ids;
    const pos = ranked.indexOf(id);
    if (pos === 0) top1++;
    if (trainingStatus) {
      const group = byTrainingStatus[trainingStatus] ??= { total: 0, top1: 0 };
      group.total++;
      if (pos === 0) group.top1++;
    }
    if (pos >= 0 && pos < 3) top3++;
    if (pos >= 0) mrrSum += 1 / (pos + 1);
    if (res.boundary && res.boundary !== "no-tool" && ranked.length === 0) staleBoundaryBlocked++;
    if (pos !== 0 && sampleMisses.length < 10) {
      sampleMisses.push({ expected: id, got: ranked.slice(0, 3), boundary: res.boundary || null, query });
    }
  }
  const total = pairs.length;
  return {
    total,
    top1,
    top3,
    top1Rate: total ? Number((top1 / total).toFixed(4)) : 1,
    top3Rate: total ? Number((top3 / total).toFixed(4)) : 1,
    mrr: total ? Number((mrrSum / total).toFixed(4)) : 1,
    staleBoundaryBlocked,
    staleBoundaryBlockRate: total ? Number((staleBoundaryBlocked / total).toFixed(4)) : 0,
    p50Ms: pct(times, 50),
    p95Ms: pct(times, 95),
    sampleMisses,
    byTrainingStatus,
  };
}

function measureMcpList(tools) {
  const fullJson = JSON.stringify(tools);
  const noOutJson = JSON.stringify(tools.map(({ outputSchema: _out, ...rest }) => rest));
  const noOutBytes = Buffer.byteLength(noOutJson);
  const fullBytes = Buffer.byteLength(fullJson);
  const openTool = tools.find((t) => t.name === "open_tool");
  return {
    toolCount: tools.length,
    listBytesWithoutOutputSchema: noOutBytes,
    outputSchemaBytes: fullBytes - noOutBytes,
    totalListBytes: fullBytes,
    estTokensWithoutOutputSchema: Math.ceil(noOutBytes / 4),
    estTokensTotal: Math.ceil(fullBytes / 4),
    openToolIdDescChars: openTool?.inputSchema?.properties?.tool_id?.description?.length || 0,
    openToolTextDescChars: openTool?.inputSchema?.properties?.text?.description?.length || 0,
  };
}

function extractMainHtml(html) {
  const m = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  return m ? m[1] : html;
}

// Reuse the exact full answers from the strict pass. Only the original
// scope needs a separate search on the same scaled model.
export function measureCatalogGrowth({ baseIds, liveCatalog, negQueries, searchTools }) {
  const ids = liveCatalog.map(t => t.id);
  const live = new Set(ids);
  const original = new Set(baseIds);
  if (live.size !== ids.length || !original.size || original.size !== baseIds.length ||
      ids.some(id => typeof id !== "string" || !id) || baseIds.some(id => !live.has(id))) {
    throw new Error("Invalid original scope or live catalog.");
  }
  if (negQueries.length !== 61) throw new Error("Expected all 61 historical negatives.");
  const scope = Object.freeze(Object.fromEntries(baseIds.map(id => [id, true])));
  let scopedRejected = 0;
  const rows = Array.from(negQueries, ({ query, full }, i) => {
    if (full?.totalLive !== live.size || typeof full.refused !== "boolean" ||
        !Array.isArray(full.ids) || !Array.from(full.ids).every(id => live.has(id))) {
      throw new Error("Invalid full-catalog prediction from the strict run.");
    }
    const scoped = searchTools(query, scope);
    if (scoped?.totalLive !== original.size || !Array.isArray(scoped.liveMatches) ||
        !Array.from(scoped.liveMatches).every(tool => original.has(tool?.id))) {
      throw new Error("Invalid search result or out-of-scope match.");
    }
    if (scoped.boundary && !scoped.liveMatches.length) scopedRejected++;
    return {
      row: i + 1,
      digest: createHash("sha256").update(query).digest("hex"),
      refused: full.refused,
      first: full.ids[0] ?? null,
    };
  });
  return { scopedIds: Object.keys(scope), scopedRejected, prediction: { size: ids.length, ids, rows } };
}

export async function measureWorkspace(workDir, {
  scale = "current",
  baseIds = null,
  timings = {},
  runBrowser = false,
  catalogAware = false,
  qaPort = Number(process.env.QA_PORT || 9135),
} = {}) {
  const imp = (rel) => import(pathToFileURL(join(workDir, rel)).href);
  const genPath = join(workDir, "src/worker/html.generated.js");
  if (!existsSync(genPath)) {
    throw new Error(`Missing built UI bundle: ${genPath}. Run npm run build:ui first.`);
  }
  const smPath = join(workDir, "src/tools/search-model.generated.js");
  const htmlGeneratedBytes = statSync(genPath).size;
  const searchModelBytes = statSync(smPath).size;

  const tCold = performance.now();
  const [
    { default: worker },
    gen,
    { withBuildFiles },
    { measurePage, workerFetcher, assetsBinding },
    { websiteArt },
    { searchTools },
    { rankTools },
    { startingTools },
    { TOOLS_CATALOG, searchCatalog },
    { gradeServer },
  ] = await Promise.all([
    imp("src/worker/index.js"),
    imp("src/worker/html.generated.js"),
    imp("tests/build-output.mjs"),
    imp("scripts/loop/page-bytes.mjs"),
    imp("src/website.js"),
    imp("src/worker/find-tool-search.js"),
    imp("src/tools/intent.js"),
    imp("src/tools/registry.js"),
    imp("src/worker/catalog.js"),
    imp("scripts/tool-grade/rubric.mjs"),
  ]);
  const coldWorkerImportMs = Number((performance.now() - tCold).toFixed(2));
  const built = withBuildFiles(gen);

  const liveCatalog = TOOLS_CATALOG.filter((t) => t.status === "live");
  if (catalogAware && scale === "current" && baseIds?.length !== liveCatalog.length) {
    throw new Error("Original scope must cover the entire unscaled catalog.");
  }
  const initialBaseIds = baseIds || readLiveCatalogIds(workDir);
  const baseIdSet = new Set(initialBaseIds);
  const addedCount = Math.max(0, liveCatalog.length - baseIdSet.size);

  // 1. Bundles & Page Budgets
  const chunkEntries = Object.entries(built.CHUNKS);
  const regularChunks = chunkEntries.filter(
    ([name, code]) => !name.startsWith("/clean-local-")
      && !name.startsWith("/edit-video-local-")
      && !name.startsWith("/media-tools-local-")
      && !/export\{[^}]* as longClean[},]/.test(code),
  );
  const largestRegularChunk = regularChunks.reduce((best, [name, code]) => {
    const bytes = Buffer.byteLength(code);
    return bytes > best.bytes ? { name, bytes, gzipBytes: gz(code) } : best;
  }, { name: null, bytes: 0, gzipBytes: 0 });

  const fetcher = await workerFetcher({ root: workDir + "/" });
  const pageBytes = {};
  for (const p of ["/", "/tools", "/voice", "/cutout"]) {
    pageBytes[p] = await measurePage(p, fetcher);
  }

  const bundles = {
    timings,
    coldWorkerImportMs,
    htmlGeneratedBytes,
    searchModelBytes,
    searchModelGzipBytes: gz(readFileSync(smPath)),
    uiHtmlBytes: Buffer.byteLength(built.UI_HTML),
    uiHtmlGzipBytes: gz(built.UI_HTML),
    directoryHtmlBytes: Buffer.byteLength(built.DIRECTORY_HTML),
    guidesJsGzipBytes: built.ASSETS["/guides.js"] ? gz(built.ASSETS["/guides.js"].data) : 0,
    totalChunkCount: chunkEntries.length,
    largestRegularChunk,
    pageBytes,
  };

  // 2. Navigation (Featured Eight & /tools Directory)
  const homeRes = await fetcher("https://tooldrawer.app/?td_probe=audit");
  const toolsRes = await fetcher("https://tooldrawer.app/tools?td_probe=audit");
  const drawerMatch = homeRes.body.match(/<nav id="drawer"[\s\S]*?<\/nav>/);
  const featuredSlots = drawerMatch ? [...drawerMatch[0].matchAll(/<li[^>]*>\s*<a href="\/([^"]+)"/g)].map((m) => m[1]) : [];
  const toolsMain = extractMainHtml(toolsRes.body);
  const toolsImgTags = [...toolsMain.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const toolsLazyImgCount = toolsImgTags.filter((tag) => /\bloading=["']lazy["']/i.test(tag)).length;
  const toolsCategoryFilterCount = (toolsMain.match(/data-cat=|data-category-filter=|class="[^"]*\bcat(?:-btn|-chip)?\b|aria-pressed=/gi) || []).length;
  const toolsSearchInputCount = (toolsMain.match(/<input\b[^>]*type=["']search["']/gi) || []).length;

  const navigation = {
    featuredSlots,
    featuredSlotsPreserved: JSON.stringify(featuredSlots) === JSON.stringify(FEATURED_EIGHT),
    hasViewAllToolsLink: /class="btn[^"]*catalog"[^>]*href="\/tools"/.test(homeRes.body),
    homeRawBytes: Buffer.byteLength(homeRes.body),
    homeGzipBytes: gz(homeRes.body),
    toolsPageRawBytes: Buffer.byteLength(toolsRes.body),
    toolsPageGzipBytes: gz(toolsRes.body),
    toolsCardsCount: (toolsMain.match(/<a\b[^>]*class="tool"/g) || []).length,
    toolsSearchInputCount,
    toolsCategoryFilterCount,
    toolsImgCount: toolsImgTags.length,
    toolsLazyImgCount,
    toolsEagerImgCount: toolsImgTags.length - toolsLazyImgCount,
    websiteArtHasLazy: /\bloading=["']lazy["']/i.test(websiteArt("cutout")),
  };

  // 3. Worker warm latency (with ?td_probe=audit)
  const ASSETS = assetsBinding(join(workDir, "public"));
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const rpcReq = (path, method, params = {}) => () => new Request("https://tooldrawer.app" + path + "?td_probe=audit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const bench = async (reqFactory, iters = 20) => {
    for (let i = 0; i < 3; i++) await (await worker.fetch(reqFactory(), { ASSETS }, ctx)).arrayBuffer();
    const times = [];
    for (let i = 0; i < iters; i++) {
      const t0 = performance.now();
      const res = await worker.fetch(reqFactory(), { ASSETS }, ctx);
      await res.arrayBuffer();
      times.push(performance.now() - t0);
    }
    return { p50Ms: pct(times, 50), p95Ms: pct(times, 95) };
  };
  const workerLatency = {
    home: await bench(() => new Request("https://tooldrawer.app/?td_probe=audit")),
    toolsPage: await bench(() => new Request("https://tooldrawer.app/tools?td_probe=audit")),
    mcpToolsList: await bench(rpcReq("/mcp", "tools/list")),
    mcpFindTool: await bench(rpcReq("/mcp", "tools/call", { name: "find_tool", arguments: { query: "remove room echo from my podcast recording" } })),
  };

  // 4. Search quality (orig holdout, negatives, new-tool held-out, exact ID/MCP lookup)
  // Keep the mixed historical gate, but report how much came from sets
  // actually used to build this workspace's model. Excluded sets are historic too.
  const { default: { sets } } = await imp("src/tools/search-model.generated.js");
  const origHoldoutPairs = [];
  const negQueries = [];
  for (const setName of ["holdout", "holdout-v3", "adversarial-v2"]) {
    const trainingStatus = sets.includes(setName) ? "training" : "excluded";
    const dir = join(workDir, "tests", setName);
    for (const id of baseIdSet) {
      const f = join(dir, id + ".json");
      if (existsSync(f)) {
        for (const query of JSON.parse(readFileSync(f, "utf8"))) origHoldoutPairs.push({ id, query, trainingStatus });
      }
    }
    const negFile = join(dir, "unsupported.json");
    if (existsSync(negFile)) {
      for (const query of JSON.parse(readFileSync(negFile, "utf8"))) negQueries.push({ query });
    }
  }

  const synthetic = sliceSynthetic(liveCatalog.length, [...baseIdSet]);
  const newHeldOutPairs = [];
  for (const t of synthetic) {
    if (liveCatalog.some((x) => x.id === t.id)) {
      for (const query of t.evalQueries) newHeldOutPairs.push({ id: t.id, query });
    }
  }

  const runFindTool = (q) => {
    const r = searchTools(q);
    return { ids: r.liveMatches.map((t) => t.id), boundary: r.boundary?.id || null };
  };
  const runRankTools = (q) => {
    const r = rankTools(q, startingTools);
    return { ids: r.tools.slice(0, r.matched).map((t) => t.id), boundary: r.message || null };
  };

  let negCorrect = 0;
  let dedicatedOffers = 0;
  const negFpSamples = [];
  for (const negative of negQueries) {
    const { query } = negative;
    const r = searchTools(query);
    // Snapshot the first choice and refusal together before any other search.
    negative.full = { totalLive: r.totalLive, refused: Boolean(r.boundary), ids: r.liveMatches.map(t => t.id) };
    const refused = Boolean(r.boundary) && r.liveMatches.length === 0;
    const first = r.liveMatches[0];
    // A historical negative that a new listing now does is not a false offer.
    const dedicated = !refused && r.strongCatalog && first && !baseIdSet.has(first.id);
    if (refused) negCorrect++;
    else if (dedicated) dedicatedOffers++;
    else if (negFpSamples.length < 10) negFpSamples.push({ query, got: r.liveMatches.slice(0, 3).map((t) => t.id) });
  }
  const handled = negCorrect + dedicatedOffers;

  const exactLookupCollisions = [];
  for (const t of liveCatalog) {
    const query = `  ${t.mcpToolName.toUpperCase()}  `;
    const found = searchCatalog(query);
    if (found.liveMatches[0]?.id !== t.id) {
      exactLookupCollisions.push({ expected: t.id, query: t.mcpToolName, got: found.liveMatches[0]?.id || null });
    }
  }

  const newFindEval = evalSearchSet(newHeldOutPairs, runFindTool);
  const search = {
    catalogTotal: liveCatalog.length,
    originalHoldout: {
      findTool: evalSearchSet(origHoldoutPairs, runFindTool),
      rankTools: evalSearchSet(origHoldoutPairs, runRankTools),
    },
    newToolsHeldOut: {
      findTool: newFindEval,
      rankTools: evalSearchSet(newHeldOutPairs, runRankTools),
      staleBoundaryBlocked: newFindEval.staleBoundaryBlocked,
      staleBoundaryBlockRate: newFindEval.staleBoundaryBlockRate,
    },
    negativesFindTool: {
      total: negQueries.length,
      rejectedCorrectly: negCorrect,
      dedicatedOffers,
      falsePositives: negQueries.length - handled,
      rawRefusalRate: negQueries.length ? Number((negCorrect / negQueries.length).toFixed(4)) : 1,
      rejectionRate: negQueries.length ? Number((handled / negQueries.length).toFixed(4)) : 1,
      sampleFalsePositives: negFpSamples,
    },
    exactLookupCollisions,
    sealedFindTool: scoreSealedSearch(searchTools, liveCatalog.map((t) => t.id)),
  };

  // 5. MCP context & grading
  const mcpRpc = async (path, method, params = {}) => {
    const res = await worker.fetch(rpcReq(path, method, params)(), { ASSETS }, ctx);
    return (await res.json()).result;
  };
  const fullTools = (await mcpRpc("/mcp", "tools/list")).tools;
  const claudeTools = (await mcpRpc("/mcp/claude", "tools/list")).tools;
  const gradeFull = gradeServer(fullTools);
  const gradeClaude = gradeServer(claudeTools);
  const metaOnlyTools = fullTools.filter((t) => t.name === "find_tool" || t.name === "open_tool");
  const fullListStats = measureMcpList(fullTools);
  const metaListStats = measureMcpList(metaOnlyTools);

  const mcp = {
    hostedFull: {
      ...fullListStats,
      grade: gradeFull.summary,
      overlapsTop5: gradeFull.pairs.filter((p) => !p.toldApart).slice(0, 5),
    },
    hostedClaude: {
      ...measureMcpList(claudeTools),
      grade: gradeClaude.summary,
    },
    metaOnlyTwoStage: {
      ...metaListStats,
      contextSavingsVsFullPct: fullListStats.listBytesWithoutOutputSchema
        ? Number((100 * (1 - metaListStats.listBytesWithoutOutputSchema / fullListStats.listBytesWithoutOutputSchema)).toFixed(1))
        : 0,
    },
  };

  // 6. Optional headless Chrome verification
  const browser = runBrowser
    ? await measureBrowser(workDir, worker, ASSETS, { qaPort })
    : { skipped: true, reason: "fast mode (pass --mode full for headless Chrome)" };

  // Private checker input travels only to the parent. Never include examples
  // from the historical or held-out sets in the opt-in report.
  if (catalogAware) {
    for (const group of [search.originalHoldout, search.newToolsHeldOut]) {
      delete group.findTool.sampleMisses;
      delete group.rankTools.sampleMisses;
    }
    delete search.negativesFindTool.sampleFalsePositives;
    delete search.sealedFindTool?.unsupported?.sampleFalsePositives;
    delete search.sealedFindTool?.newTools?.sampleMisses;
  }
  return {
    scale,
    ...(catalogAware && { growth: measureCatalogGrowth({ baseIds, liveCatalog, negQueries, searchTools }) }),
    catalogTotal: liveCatalog.length,
    baseCount: baseIdSet.size,
    added: addedCount,
    measuredAt: new Date().toISOString(),
    navigation,
    search,
    mcp,
    bundles,
    workerLatency,
    browser,
  };
}

// Runs measureWorkspace in a fresh Node subprocess so ESM module graphs never leak across scales.
export function measureScaleSubprocess(workDir, opts = {}) {
  const payload = JSON.stringify({ workDir, opts });
  const code = `
    import { pathToFileURL } from "node:url";
    const { measureWorkspace } = await import(pathToFileURL(${JSON.stringify(THIS_FILE)}).href);
    const { workDir, opts } = JSON.parse(process.argv[1]);
    const result = await measureWorkspace(workDir, opts);
    process.stdout.write(JSON.stringify(result));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code, payload], {
    cwd: workDir,
    encoding: "utf8",
    maxBuffer: 40 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`measureScaleSubprocess failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  }
  return JSON.parse(r.stdout);
}

// Runs the unmodified scripts/new-tool.mjs generator inside an isolated clone:
// - Repeated --text probe (6 tools): catches TEXT_CAPABLE_TOOL_IDS Set corruption & >240 char desc
// - Batch generation probe (14 tools -> N=25): verifies linear speed and zero exit errors
// - --remove reversibility probe (earliest, middle, latest): verifies clean file/anchor reversal
export async function runGeneratorSweep({ repoRoot = REPO_ROOT } = {}) {
  const runNode = (cwd, args) => {
    const t0 = performance.now();
    const r = spawnSync(process.execPath, args, { cwd, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
    return { status: r.status, ms: Math.round(performance.now() - t0), stdout: r.stdout || "", stderr: r.stderr || "" };
  };
  const genArgs = (tool, includeText) => {
    const args = [
      "scripts/new-tool.mjs", tool.id,
      "--title", tool.title,
      "--does", tool.does,
      "--accepts", tool.accepts,
      "--category", tool.category,
      "--model", tool.model,
      "--keywords", tool.keywords,
      "--example", tool.example,
      "--related", tool.related,
    ];
    if (includeText && tool.text) args.push("--text");
    return args;
  };

  // Probe A: Repeated --text tool generation
  const textFlagProbe = await withIsolatedClone(async (workDir) => {
    // Write a minimal stub html.generated.js so mcp.js can be imported without a 5s bun build.
    const g = spawnSync("bun", ["build", "src/guides.js", "--target=browser", "--minify", "--outdir=dist"], { cwd: workDir, encoding: "utf8" });
    if (g.status !== 0) throw new Error(`guides build failed in generator probe: ${g.stderr}`);
    const b = spawnSync("bun", ["scripts/build-html.mjs"], { cwd: workDir, encoding: "utf8" });
    if (b.status !== 0) throw new Error(`build-html failed in generator probe: ${b.stderr}`);

    const textTools = SYNTHETIC_TOOLS.filter((t) => t.text).slice(0, 6);
    const rows = [];
    for (let i = 0; i < textTools.length; i++) {
      const t = textTools[i];
      const r = runNode(workDir, genArgs({ ...t, related: "cutout" }, true));
      const mcpSrc = readFileSync(join(workDir, "src/worker/mcp.js"), "utf8");
      const setLine = mcpSrc.split("\n").find((l) => l.includes("TEXT_CAPABLE_TOOL_IDS ="))?.trim() || "";
      const openDescMatch = mcpSrc.match(/const OPEN_TOOL_TEXT_DESCRIPTION =\s*"([^"]+)";/);
      const openTextDescLen = openDescMatch ? openDescMatch[1].length : null;
      const checkImport = runNode(workDir, [
        "--input-type=module",
        "-e",
        `import * as m from "./src/worker/mcp.js";
         import { readFileSync } from "node:fs";
         const src = readFileSync("./src/worker/mcp.js", "utf8");
         const match = src.match(/const TEXT_CAPABLE_TOOL_IDS = (new Set\\([\\s\\S]*?\\));/);
         const setVal = match ? Function("return " + match[1])() : null;
         console.log(JSON.stringify({ ok: true, tools: m.TOOLS.length, textSetSize: setVal ? setVal.size : -1 }));`,
      ]);
      let textSetSize = -1;
      if (checkImport.status === 0) {
        try { textSetSize = JSON.parse(checkImport.stdout.trim()).textSetSize; } catch {}
      }
      rows.push({
        nthTextTool: i + 1,
        id: t.id,
        genExit: r.status,
        ms: r.ms,
        setLine,
        textSetSize,
        openTextDescLen,
        mcpImportExit: checkImport.status,
        mcpImportError: checkImport.status === 0 ? null : (checkImport.stderr || checkImport.stdout).trim().split("\n").slice(0, 4).join("\n"),
      });
    }
    return rows;
  }, { repoRoot, prefix: "td-scale-gen-text-" });

  // Probe B: Sequential batch generation (to N=25) + --remove reversibility
  const { batchSweep, removeReversibility } = await withIsolatedClone(async (workDir) => {
    const liveIds = readLiveCatalogIds(workDir);
    const batch = sliceSynthetic(25, liveIds);
    const existing = new Set(liveIds);
    const times = [];
    const failures = [];
    for (const t of batch) {
      const toolForGen = { ...t, related: existing.has(t.related) ? t.related : "cutout" };
      const r = runNode(workDir, genArgs(toolForGen, false));
      times.push(r.ms);
      if (r.status !== 0) failures.push({ id: t.id, exit: r.status, err: (r.stderr || r.stdout).slice(0, 300) });
      else existing.add(t.id);
    }

    const targets = [batch[0], batch[Math.floor(batch.length / 2)], batch[batch.length - 1]].filter(Boolean);
    const removed = [];
    for (const t of targets) {
      const r = runNode(workDir, ["scripts/new-tool.mjs", t.id, "--remove"]);
      const filesRemoved = !existsSync(join(workDir, `src/tools/${t.id}.js`))
        && !existsSync(join(workDir, `tests/qa/${t.id}.spec.mjs`))
        && !existsSync(join(workDir, `scripts/bench/references/${t.id}.json`));
      removed.push({ id: t.id, exit: r.status, ms: r.ms, filesRemoved });
    }
    return {
      batchSweep: {
        added: batch.length,
        totalMs: times.reduce((a, b) => a + b, 0),
        avgMs: Math.round(avg(times)),
        failures,
      },
      removeReversibility: removed,
    };
  }, { repoRoot, prefix: "td-scale-gen-batch-" });

  return { textFlagProbe, batchSweep, removeReversibility };
}
