import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TARGETS, KINDS, validateTargets, validateTarget, commandRefs, targetScores, headroom, rankTargets,
  formatRanking, measureTargets, withHeavySlot, targetProgress, main } from "../scripts/loop/targets.mjs";
import { pageAssets, staticImports, measurePage, pageScores, gzipBytes, assetsBinding, workerFetcher } from "../scripts/loop/page-bytes.mjs";
import { fromMcpPerf, DISCOVERY_PREFIX } from "../scripts/loop/collect.mjs";
import { score, validateScore } from "../scripts/loop/contracts.mjs";
import { GROUPS } from "../scripts/bench/tool-metrics.mjs";
import { unmappedThresholds } from "../scripts/bench/metric-bar.mjs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const runSource = readFileSync("scripts/bench/run.mjs", "utf8");
const git = { commit: "abcdef1234567", dirty: false };
const rec = (o) => score({ git, at: "2026-12-18T12:00:00.000Z", unit: "ratio", better: "higher", ...o });

test("catalog: valid targets across tools and every kind", () => {
  validateTargets();
  assert.ok(TARGETS.length >= 5 && TARGETS.length <= 20, `${TARGETS.length} targets`);
  const tools = new Set(TARGETS.map(t => t.tool).filter(Boolean));
  assert.ok(tools.size >= 3, `only ${tools.size} tools`);
  for (const kind of KINDS) assert.ok(TARGETS.some(t => t.kind === kind), "no " + kind + " target");
  assert.ok(TARGETS.some(t => !t.heavy), "at least one cheap target");
});

test("catalog: every command, file and scope path exists", () => {
  for (const t of TARGETS) {
    for (const command of [t.score, t.repro].filter(Boolean)) {
      const { scripts, files } = commandRefs(command);
      assert.ok(scripts.length + files.length, `${t.id}: command names nothing checkable`);
      for (const s of scripts) assert.ok(pkg.scripts[s], `${t.id}: npm script ${s} missing`);
      for (const f of files) assert.ok(existsSync(f), `${t.id}: ${f} missing`);
    }
    for (const p of t.scope) assert.ok(existsSync(p), `${t.id}: scope path ${p} missing`);
    // A bench target runs a task the runner knows, with the --shipped option it understands.
    const task = /bench:models -- --run --shipped ([a-z-]+)/.exec(t.score)?.[1];
    if (t.score.includes("bench:models")) {
      assert.ok(task, `${t.id}: bench command must use --run --shipped <task>`);
      assert.ok(GROUPS[task], `${t.id}: unknown bench task ${task}`);
      assert.equal(t.check, "bench." + task, `${t.id}: check must be the shipped bench check`);
      assert.ok(t.heavy, `${t.id}: bench runs are heavy`);
    }
  }
  assert.match(runSource, /--shipped/);
});

test("catalog: metric names match what the scorers write", () => {
  // Discovery: per-tool rates from tests/discovery-bench.mjs, with the set's prefix.
  const prefixes = Object.values(DISCOVERY_PREFIX);
  for (const t of TARGETS.filter(t => t.check === "discovery")) {
    assert.ok(prefixes.some(p => RegExp(`^${p}top[13]_rate$`).test(t.metric)), t.id);
  }
  // Page bytes: the names pageScores writes.
  const pageMetrics = new Set(pageScores({ voice: { total: 3, html: 1, js: 1, css: 1, requests: 2 } }, { git }).map(r => r.metric));
  for (const t of TARGETS.filter(t => t.check === "page-bytes")) assert.ok(pageMetrics.has(t.metric), t.id);
  // MCP perf: the names fromMcpPerf derives from a report with the cases the targets read.
  const c = { medianMs: 1, p95Ms: 1, coldMs: 2, bytes: { raw: 9, gzip: 5, brotli: 4 } };
  const report = { schema: 1, meta: { sha: "abcdef1234", dirty: false, date: "2026-12-18T11:00:00.000Z", config: { rates: [1] } },
    moduleInit: { medianMs: 40 },
    server: { "/mcp": { "resources/read": c, "tools/call:find_tool:q=one": c, "tools/call:find_tool:q=two": c } },
    app: { "app|voice": { "1x": { fcpMs: 1, readyMs: 2, longTaskMs: 0 } } } };
  const mcp = fromMcpPerf(report).map(r => `${r.tool ?? "-"}|${r.metric}`);
  for (const t of TARGETS.filter(t => t.check === "mcp-perf")) assert.ok(mcp.includes(`${t.tool ?? "-"}|${t.metric}`), t.id);
  // Bench: a metric scripts/bench/scores.mjs writes for the task, better in the same direction.
  for (const t of TARGETS.filter(t => t.check.startsWith("bench."))) {
    const gate = { op: t.better === "lower" ? "<=" : ">=", value: t.goal };
    assert.deepEqual(unmappedThresholds({ thresholds: { [t.check.slice("bench.".length)]: { [t.metric]: gate } } }), [], t.id);
  }
});

test("validateTarget rejects malformed entries", () => {
  const good = TARGETS[0];
  assert.throws(() => validateTarget({ ...good, kind: "vibes" }), /kind/);
  assert.throws(() => validateTarget({ ...good, better: "none" }), /better/);
  assert.throws(() => validateTarget({ ...good, goal: "high" }), /goal/);
  assert.throws(() => validateTarget({ ...good, scope: [] }), /scope/);
  assert.throws(() => validateTarget({ ...good, extra: 1 }), /unknown keys/);
  assert.throws(() => validateTargets([good, good]), /Duplicate/);
  assert.deepEqual(commandRefs("npm run build:ui && node scripts/loop/page-bytes.mjs --x"), { scripts: ["build:ui"], files: ["scripts/loop/page-bytes.mjs"] });
});

test("headroom: share of the goal for higher, share of the value for lower; 0 past the goal", () => {
  assert.equal(headroom({ better: "higher", goal: 0.9 }, 0.72), (0.9 - 0.72) / 0.9);
  assert.equal(headroom({ better: "higher", goal: 0.9 }, 0.95), 0);
  assert.equal(headroom({ better: "lower", goal: 100 }, 200), 0.5);
  assert.equal(headroom({ better: "lower", goal: 100 }, 80), 0);
  assert.equal(headroom({ better: "lower", goal: 0 }, 0), 0);
  assert.equal(headroom({ better: "lower", goal: 1 }, null), null);
});

const T = (id, o) => ({ id, tool: "voice", kind: "quality", check: "c." + id, metric: "m", better: "higher", goal: 1,
  score: "true", heavy: false, minutes: 1, scope: ["x"], notes: "n".repeat(40), ...o });

test("rankTargets: failing gates first, then headroom, then unmeasured; clean records win", () => {
  const targets = [T("small", {}), T("big", {}), T("gated", {}), T("none", {}), T("broken", {})];
  const scores = [
    rec({ check: "c.small", tool: "voice", metric: "m", value: 0.95 }),
    rec({ check: "c.big", tool: "voice", metric: "m", value: 0.5 }),
    // A dirty record is ignored when a clean one exists.
    { ...rec({ check: "c.big", tool: "voice", metric: "m", value: 0.99 }), dirty: true },
    rec({ check: "c.gated", tool: "voice", metric: "m", value: 0.97, threshold: { op: ">=", value: 0.98 } }),
    rec({ check: "c.other", tool: "voice", metric: "m", value: 0.1 }),
  ];
  const rows = rankTargets(scores, { targets, errors: { broken: 1 } });
  assert.deepEqual(rows.map(r => r.id), ["gated", "big", "small", "broken", "none"]);
  assert.deepEqual(rows.map(r => r.status), ["fail", "below_goal", "below_goal", "error", "unmeasured"]);
  assert.equal(rows[1].value, 0.5);
  assert.equal(rows[1].n, 1);
  assert.deepEqual(rows[0].threshold, { op: ">=", value: 0.98 });
  // The same records as a map keyed by scoreKey rank the same way.
  const map = new Map(scores.map((r, i) => [String(i), [r]]));
  assert.deepEqual(rankTargets(map, { targets, errors: { broken: 1 } }).map(r => r.id), rows.map(r => r.id));
  assert.match(formatRanking(rows), /gated\s+voice\s+quality\s+0\.97/);
});

test("rankTargets: spread over repeats, flagged noisy past the compare tolerance", () => {
  const target = T("ms", { metric: "t_ms", better: "lower", goal: 10 });
  const at = v => rec({ check: "c.ms", tool: "voice", metric: "t_ms", value: v, unit: "ms", better: "lower" });
  const budgets = [{ unit: "ms", rel: 0.1 }];
  const steady = rankTargets([at(100), at(104)], { targets: [target], budgets })[0];
  assert.equal(steady.value, 102);
  assert.equal(steady.spread, 4);
  assert.equal(steady.noisy, false); // ms may move 10%
  const noisy = rankTargets([at(100), at(140)], { targets: [target], budgets })[0];
  assert.equal(noisy.noisy, true);
  assert.equal(targetScores(target, [at(1), rec({ check: "c.ms", tool: null, metric: "t_ms", value: 2 })]).length, 1);
});

test("targetProgress: improved only past the run-to-run spread, else the budget", () => {
  const target = T("ms", { metric: "t_ms", better: "lower", goal: 30 });
  const at = (v, commit = "abcdef1234567") => score({ git: { commit, dirty: false }, at: "2026-12-18T12:00:00.000Z",
    check: "c.ms", tool: "voice", metric: "t_ms", value: v, unit: "ms", better: "lower" });
  const progress = (base, head) => targetProgress(target, base, head, { budgets: [{ unit: "ms", rel: 0.1 }] });
  const base = [at(44), at(50)];
  assert.equal(progress(base, [at(30), at(32)]).verdict, "improved");
  assert.equal(progress(base, [at(42), at(45)]).verdict, "unchanged"); // within the 6 ms spread
  assert.equal(progress(base, [at(60), at(61)]).verdict, "worse");
  const p = progress(base, [at(30), at(32)]);
  assert.equal(p.delta, -16);
  assert.equal(p.noise, 6);
  assert.equal(p.headroom_after, 1 / 31);
  // A timing must also beat its budget (10% for ms), even when both sides repeat closely.
  assert.equal(progress([at(100), at(100.2)], [at(93), at(93.5)]).verdict, "unchanged");
  assert.equal(progress([at(100), at(100.2)], [at(85), at(85.5)]).verdict, "improved");
  // One run each side: the budget tolerance (10% for ms) decides.
  assert.equal(progress([at(100)], [at(95)]).verdict, "unchanged");
  assert.equal(progress([at(100)], [at(80)]).verdict, "improved");
  // A budget past 100% can still see a tool get faster: a third of the time is three times the speed.
  const wide = ms => targetProgress(target, [at(100)], [at(ms)], { budgets: [{ unit: "ms", rel: 1.9 }] }).verdict;
  assert.deepEqual([33, 36, 280, 300].map(wide), ["improved", "unchanged", "unchanged", "worse"]);
  // An exact metric (bytes, quality) moves on any change when both sides repeat exactly.
  const q = T("q", {});
  const r = (v) => rec({ check: "c.q", tool: "voice", metric: "m", value: v });
  assert.equal(targetProgress(q, [r(0.5), r(0.5)], [r(0.51), r(0.51)]).verdict, "improved");
  assert.equal(targetProgress(q, [], [r(0.5)]).verdict, "unmeasured");
});

test("measureTargets runs each command once per repeat, cheap first, heavy in one slot", async () => {
  const targets = [T("h1", { score: "heavy-a", heavy: true }), T("c1", { score: "cheap" }), T("c2", { score: "cheap" }),
    T("h2", { score: "heavy-b", heavy: true })];
  const calls = [], slots = [];
  const runner = (command) => { calls.push(command); return { status: command === "heavy-b" ? 1 : 0, seconds: 0 }; };
  const slot = async (owner, fn) => { slots.push(owner); return fn(1); };
  const { runs, errors } = await measureTargets(targets, { repeat: 2, runner, slot, log: () => {} });
  assert.deepEqual(calls, ["cheap", "cheap", "heavy-a", "heavy-b", "heavy-a", "heavy-b"]);
  assert.deepEqual(slots, ["loop-targets 2 heavy score commands"]);
  // No heavy command, no slot.
  slots.length = 0;
  await measureTargets([T("c3", { score: "cheap" })], { runner, slot, log: () => {} });
  assert.equal(slots.length, 0);
  assert.equal(runs.length, 6);
  assert.deepEqual(errors, { h2: 2 });
});

test("withHeavySlot takes a free slot, records its owner and gives it back", async () => {
  const home = mkdtempSync(join(tmpdir(), "loop-targets-"));
  mkdirSync(join(home, "locks", "slot-1"), { recursive: true });
  mkdirSync(join(home, "locks", "slot-2"));
  let seen;
  const n = await withHeavySlot("test owner", (slot) => {
    seen = readFileSync(join(home, "locks", "slot-" + slot, "owner"), "utf8");
    return slot;
  }, { home, shared: false, log: () => {} });
  assert.equal(n, 3);
  assert.match(seen, /^test owner pid \d+ host \S+ started \d{4}-/);
  assert.deepEqual(readdirSync(join(home, "locks")).sort(), ["slot-1", "slot-2"]);
  mkdirSync(join(home, "locks", "slot-3"));
  await assert.rejects(withHeavySlot("x", () => 1, { home, shared: false, pollMs: 5, timeoutMs: 20, log: () => {} }), /No heavy-job slot/);
});

test("page-bytes: first-load assets, static imports only, each asset once", async () => {
  const html = `<link rel="stylesheet" href="/tools.css?v=1"><link rel="modulepreload" href="/chunk-a.js">
    <link rel="icon" href="/favicon.png"><link rel="preconnect" href="https://cdn.example.com">
    <script type="module" src="/tools.js?v=2"></script><script src="https://cdn.example.com/x.js"></script><script>inline()</script>`;
  assert.deepEqual(pageAssets(html, "https://tooldrawer.app/voice").map(a => [a.url, a.kind]), [
    ["https://tooldrawer.app/tools.css?v=1", "css"], ["https://tooldrawer.app/chunk-a.js", "js"], ["https://tooldrawer.app/tools.js?v=2", "js"]]);
  assert.deepEqual(staticImports(`import{a}from"./chunk-a.js";import"./chunk-b.js";const l=()=>import("./lazy.js")`, "https://tooldrawer.app/tools.js"),
    ["https://tooldrawer.app/chunk-a.js", "https://tooldrawer.app/chunk-b.js"]);
  const bodies = {
    "https://tooldrawer.app/voice": html, "https://tooldrawer.app/tools.css?v=1": "body{}",
    "https://tooldrawer.app/chunk-a.js": `import"./chunk-b.js";`, "https://tooldrawer.app/tools.js?v=2": `import{a}from"./chunk-a.js";import("./lazy.js")`,
    "https://tooldrawer.app/chunk-b.js": "export const b=1",
  };
  const fetched = [];
  const fetcher = async url => { fetched.push(url); return url in bodies ? { status: 200, body: bodies[url] } : { status: 404, body: "" }; };
  const m = await measurePage("/voice", fetcher);
  assert.equal(m.requests, 5);
  assert.ok(!fetched.some(u => u.includes("lazy")));
  assert.equal(m.css, gzipBytes("body{}"));
  assert.equal(m.total, m.html + m.js + m.css);
  await assert.rejects(measurePage("/missing", fetcher), /answered 404/);
  const rs = pageScores({ home: m, voice: m }, { git });
  rs.forEach(validateScore);
  assert.equal(rs.find(r => r.tool === null && r.metric === "first_load_gzip_bytes").value, m.total);
  assert.equal(rs.find(r => r.tool === "voice" && r.metric === "requests").unit, "count");
});

test("CLI: bad arguments exit 2, a listing ranks every target", async () => {
  const quiet = { out: () => {}, err: () => {} };
  assert.equal(await main(["--only", "no-such-target"], quiet), 2);
  assert.equal(await main(["--repeat", "9"], quiet), 2);
  assert.equal(await main(["--measure", "--commit", "abcdef1"], quiet), 2);
  let printed = "";
  assert.equal(await main(["--json", "--commit", "abcdef1"], { out: s => { printed += s; }, err: () => {} }), 0);
  const { rows } = JSON.parse(printed);
  assert.equal(rows.length, TARGETS.length);
  assert.ok(rows.every(r => typeof r.status === "string"));
});

// Pages link static files that the Worker serves through its ASSETS binding. With an empty env
// every loop run of a page-bytes target failed on both sides ("an asset answered 404").
test("page-bytes serves public/ the way the ASSETS binding does", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "page-bytes-assets-"));
  mkdirSync(join(dir, "public", "static"), { recursive: true });
  writeFileSync(join(dir, "public", "static", "page.js"), "export const x = 1;\n");
  writeFileSync(join(dir, "secret.txt"), "outside public\n");
  const assets = assetsBinding(join(dir, "public"));
  const ok = await assets.fetch(new Request("https://tooldrawer.app/static/page.js?v=1"));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "export const x = 1;\n");
  assert.equal((await assets.fetch(new Request("https://tooldrawer.app/static/missing.js"))).status, 404);
  assert.equal((await assets.fetch(new Request("https://tooldrawer.app/%2e%2e/secret.txt"))).status, 404);
  assert.equal((await assets.fetch(new Request("https://tooldrawer.app/static"))).status, 404, "a folder is not a file");
});

test("page-bytes keeps the homepage to its HTML and one script", { skip: !existsSync("src/worker/html.generated.js") && "no build: run npm run build:ui" }, async () => {
  const fetchPage = await workerFetcher();
  const home = await measurePage("/", fetchPage);
  assert.equal(home.requests, 2, "only the HTML and shared page script");
  const m = await measurePage("/voice", fetchPage);
  assert.ok(m.requests > home.requests, "a tool page loads its own scripts");
  assert.ok(m.js > 0 && m.total === m.html + m.js + m.css);
});
