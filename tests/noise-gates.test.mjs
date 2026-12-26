// Every key a gate writes has measured noise (docs/agent-loop.md, "Noise"). gate-keys.json lists
// the keys the last stored run of each gate in GATES wrote (`npm run score -- noise missing --all
// --write`); this file fails when one of them has neither five repeats in noise.json nor a
// justified exemption in scripts/loop/gate-keys.mjs, and when the list stops covering a gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendScores, score } from "../scripts/loop/contracts.mjs";
import { buildEntries, drifts, loadNoise, MIN_REPEATS, writeNoise } from "../scripts/loop/noise.mjs";
import { classify, currentCheck, currentKey, EXEMPT, exemptionProblems, fillFor, gateOf, inventoryProblems, lastRuns, loadInventory, writeInventory } from "../scripts/loop/gate-keys.mjs";
import { releaseRequired } from "../scripts/loop/noise-required.mjs";
import { noiseMain } from "../scripts/loop/noise-cli.mjs";
import { OWN_CONFIG } from "../scripts/qa/flows.mjs";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const rec = (commit, metric, { check = "qa.e2e-images", tool = null, value = 1, dirty = false, at = "2026-12-18T10:00:00Z", unit = "count", better = "higher" } = {}) =>
  score({ check, tool, metric, value, unit, better, git: { commit, dirty }, at });
const tableOf = entries => ({ v: 1, min_repeats: MIN_REPEATS, entries });
const any = () => true;

test("last run: newest clean run in this checkout's history, every key it wrote", () => {
  const records = [
    rec(A, "passed", { at: "2026-12-18T10:00:00Z" }), rec(A, "duration_ms", { at: "2026-12-18T10:00:00Z", unit: "ms", better: "none" }),
    // Newer, but dirty: a clean run wins.
    rec(B, "passed", { at: "2026-12-18T11:00:00Z", dirty: true }), rec(B, "extra_dirty", { at: "2026-12-18T11:00:00Z", dirty: true }),
    // Newest and clean, but on another branch: our history wins when it has a run.
    rec(C, "passed", { at: "2026-12-18T12:00:00Z" }), rec(C, "other_branch_metric", { at: "2026-12-18T12:00:00Z" }),
  ];
  const ours = lastRuns(records, { current: any, ancestors: new Set([A, B]) });
  assert.deepEqual(Object.keys(ours.gates.qa).sort(), ["qa.e2e-images|-|duration_ms", "qa.e2e-images|-|passed"]);
  assert.equal(ours.gates.qa["qa.e2e-images|-|passed"].ours, true);
  // With no history to go by, the newest clean run.
  const all = lastRuns(records, { current: any });
  assert.deepEqual(Object.keys(all.gates.qa).sort(), ["qa.e2e-images|-|other_branch_metric", "qa.e2e-images|-|passed"]);
  // A check with only dirty runs still lists its keys.
  const dirty = lastRuns([rec(B, "passed", { dirty: true })], { current: any });
  assert.deepEqual(Object.keys(dirty.gates.qa), ["qa.e2e-images|-|passed"]);
});

test("last run: checks outside GATES go to other, and removed checks and tools are dropped", () => {
  const records = [rec(A, "match", { check: "unregistered.voice", tool: "voice" }), rec(A, "passed", { check: "qa.gone" }), rec(A, "completed", { check: "bench.voice.kitten", tool: "voice", unit: "bool" }),
    rec(A, "top1_rate", { check: "discovery", tool: "redact" }), rec(A, "top1_rate", { check: "discovery", tool: "voice" }), rec(A, "passed", { check: "parity.redact", tool: "redact" })];
  const r = lastRuns(records);
  assert.deepEqual(Object.keys(r.other), ["unregistered"]);
  assert.deepEqual([...r.stale].sort(), ["parity.redact", "qa.gone", "redact"]);
  assert.deepEqual(Object.keys(r.gates.bench), ["bench.voice.kitten|voice|completed"]);
  assert.deepEqual(Object.keys(r.gates.discovery), ["discovery|voice|top1_rate"]);
  assert.equal(gateOf("bench.voice.kitten"), "bench");
  assert.equal(gateOf("qa.e2e-audio"), "qa");
  assert.equal(gateOf("unregistered.voice"), null);
});

test("current checks: candidates that became the shipped adapter, gone tasks and removed specs", () => {
  const shipped = { upscale: "espcn", voice: "kokoro", "cutout-hard": "ormbg", cutout: "ormbg" };
  const flows = new Set(["e2e-images"]);
  assert.equal(currentCheck("bench.upscale.espcn", { shipped, flows }), false);
  assert.equal(currentCheck("bench.voice.kitten", { shipped, flows }), true);
  assert.equal(currentCheck("bench.voice", { shipped, flows }), true);
  assert.equal(currentCheck("bench.cutout-hard.modnet", { shipped, flows }), true);
  assert.equal(currentCheck("bench.retired", { shipped, flows }), false);
  assert.equal(currentCheck("qa.e2e-images", { shipped, flows }), true);
  assert.equal(currentCheck("qa.upscale-model", { shipped, flows }), false);
  assert.equal(currentCheck("check", { shipped, flows }), true);
});

test("classify: measured with five repeats on any host, exempt, or missing", () => {
  const t = tableOf({
    "qa.e2e-images|-|passed|m5": { check: "qa.e2e-images", tool: null, metric: "passed", n: 5, exact: true },
    "qa.e2e-images|-|duration_ms|m5": { check: "qa.e2e-images", tool: null, metric: "duration_ms", n: 4 },
  });
  const exempt = [{ gate: "release", check: "release", kind: "derived", why: "Counts from compare over stored records", measure: "x" }];
  const rows = classify({ qa: ["qa.e2e-images|-|passed", "qa.e2e-images|-|duration_ms"], release: ["release|-|compared"] }, t, { exempt });
  assert.deepEqual(rows.map(r => [r.id, r.status]), [["qa.e2e-images|-|passed", "measured"], ["qa.e2e-images|-|duration_ms", "missing"], ["release|-|compared", "exempt"]]);
  assert.equal(rows[0].exact, true);
});

test("exemptions need a kind, a reason, a command, and for paid keys the owner's decision", () => {
  assert.deepEqual(exemptionProblems(EXEMPT), []);
  const bad = exemptionProblems([
    { gate: "x", kind: "guess", why: "short", measure: "m" },
    { gate: "y", kind: "paid", why: "Each repeat runs real agents and spends credits", measure: "npm run agents:trial" },
    { gate: "z", kind: "paid", why: "Each repeat runs real agents and spends credits", measure: "npm run agents:trial", decision: { date: "2026-12-18", answer: "not now" } },
  ]);
  assert.equal(bad.length, 3);
  assert.match(bad[0], /kind/);
  assert.match(bad[1], /reason/);
  assert.match(bad[2], /decision/);
});

test("fill commands name the gate's own repeat", () => {
  assert.equal(currentCheck("guard.bench.transcribe-hard"), true);
  assert.equal(currentCheck("guard.bench.gone"), false);
  assert.match(fillFor("bench", "guard.bench.transcribe-hard"), /--run transcribe-hard --repeat 5 --guard$/);
  assert.match(fillFor("bench", "bench.cutout.modnet"), /--run cutout --repeat 5 --candidates$/);
  assert.match(fillFor("bench", "bench.cutout-hard"), /--run cutout-hard --repeat 5 --shipped$/);
  assert.match(fillFor("qa", "qa.e2e-images"), /score:repeat -- 5 qa -- tests\/qa\/e2e-images\.spec\.mjs$/);
  assert.equal(fillFor("mcp-perf", "mcp-perf"), "npm run score:repeat -- 5 mcp-perf");
});

test("noise missing --all lists every key of the last stored runs, and exits 1 while one lacks repeats", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noise-all-")), store = mkdtempSync(join(tmpdir(), "noise-all-store-"));
  const file = join(dir, "noise.json");
  appendScores([rec(A, "passed"), rec(A, "skipped", { better: "none" })], { dir });
  const out = [];
  const code = await noiseMain(["missing", "--all", "--json", "--dir", dir, "--store", store, "--file", file], { log: s => out.push(s), error: s => out.push(s) });
  assert.equal(code, 1);
  const j = JSON.parse(out.join("\n"));
  assert.ok(j.missing.some(m => m.key === "qa.e2e-images|-|passed" && /score:repeat -- 5 qa/.test(m.fill)));
  assert.ok(j.no_run.some(g => g.gate === "fleet" && g.why));
});

test("skip-only QA groups neither erase a measured run nor inflate its repeat count", () => {
  const records = [];
  for (let i = 0; i < 5; i++) {
    const at = `2026-12-18T10:00:0${i}Z`;
    records.push(rec(A, "passed", { at, value: i ? 1 : null }), rec(A, "duration_ms", { at, unit: "ms" }));
  }
  records.push(rec(B, "passed", { at: "2026-12-19T10:00:00Z", value: null }));
  assert.equal(lastRuns(records).gates.qa["qa.e2e-images|-|passed"].commit, A.slice(0, 10));
  assert.deepEqual(buildEntries(records), {});
  assert.deepEqual([...lastRuns(records.slice(0, 2)).skipped], ["qa.e2e-images"]);
});

test("empty history cannot pass the all-gate audit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noise-empty-"));
  const out = [];
  assert.equal(await noiseMain(["missing", "--all", "--json", "--dir", dir, "--store", dir], { log: s => out.push(s) }), 1);
  assert.ok(JSON.parse(out[0]).problems.includes("No stored run: check"));
});

test("noise build takes in nothing about a removed tool, and noise prune drops what is there except its varying timings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noise-prune-")), file = join(dir, "noise.json"), keys = join(dir, "keys.json");
  const run = async (...args) => { const out = []; assert.equal(await noiseMain(args, { log: s => out.push(s), error: s => out.push(s) }), 0, out.join("\n")); return out.join("\n"); };
  for (const tool of ["voice", "redact"]) appendScores([1, 2, 3, 4, 5].map(i => rec(A, "top1_rate", { check: "discovery", tool, at: `2026-12-18T10:00:0${i}Z` })), { dir });
  await run("build", "--dir", dir, "--store", dir, "--out", file);
  assert.deepEqual(Object.values(loadNoise(file).entries).map(e => e.tool), ["voice"]);

  const entry = { n: 5, median: 9, sigma: 1, unit: "ms", commit: A, date: "2026-12-18" }, exact = { ...entry, sigma: 0, exact: true };
  writeNoise(tableOf({ "discovery|redact|rank|m5": { ...exact, unit: "count" }, "discovery|voice|rank|m5": { ...exact, unit: "count" }, "qa.gone|-|duration_ms|m5": entry, "qa.gone|-|same_ms|m5": exact }), file);
  writeInventory({ v: 1, gates: { discovery: ["discovery|redact|rank", "discovery|voice|rank"], qa: ["qa.gone|-|duration_ms"] } }, keys);
  const written = () => [file, keys].map(f => readFileSync(f, "utf8")), before = written();
  assert.equal(await run("prune", "--file", file, "--keys", keys, "--dry-run"), "4 noise entries and 3 gate keys before, 2 noise entries and 1 gate keys after a real run.");
  assert.deepEqual(written(), before, "a dry run writes nothing");
  assert.equal(await run("prune", "--file", file, "--keys", keys), "4 noise entries and 3 gate keys before, 2 noise entries and 1 gate keys now.");
  assert.deepEqual(Object.keys(loadNoise(file).entries), ["discovery|voice|rank|m5", "qa.gone|-|duration_ms|m5"]);
  assert.deepEqual(loadInventory(keys).gates, { discovery: ["discovery|voice|rank"], qa: [] });
});

test("a noise command refuses an option it does not read, before or after its name", async () => {
  const temp = join(tmpdir(), "no-such-noise.json"), files = ["--file", temp, "--keys", temp];
  for (const [refusal, ...argv] of [
    ["prune does not take --json", "prune", ...files, "--json"],
    ["prune does not take --out", "--out", temp, "prune", ...files],
    ["build does not take --file", "build", "--dir", temp, "--store", temp, "--out", temp, "--file", temp],
    ["show does not take --dry-run", "--dry-run", "show", "--file", temp],
  ]) {
    const said = [];
    assert.equal(await noiseMain(argv, { log: s => said.push(s), error: s => said.push(s) }), 2);
    assert.equal(said[0].split("\n")[0], "noise " + refusal);
  }
});

test("committed inventory covers every gate, shipped task, e2e flow and release requirement", async () => {
  assert.deepEqual(inventoryProblems(loadInventory(), await releaseRequired()), []);
});

test("only an e2e spec whose own config writes no scores is left out of the inventory", async () => {
  const release = await releaseRequired(), inv = loadInventory();
  inv.gates.qa = inv.gates.qa.filter(k => !k.startsWith("qa.e2e-audio|"));
  assert.ok(inventoryProblems(inv, release).includes("Missing QA flow: e2e-audio"));
  const own = Object.entries(OWN_CONFIG).filter(([file]) => file.startsWith("e2e-"));
  assert.ok(own.length);
  for (const [file, config] of own) {
    // In its own process: the config reads the environment as it loads.
    const code = `const { default: c } = await import(${JSON.stringify(new URL("../" + config, import.meta.url).href)}); console.log(JSON.stringify([c.reporter, c.testMatch]))`;
    const [reporter, match] = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, E2E_PROD: "1" }, encoding: "utf8" }));
    assert.deepEqual(reporter, [["list"]], config);
    assert.deepEqual(match, [file], config);
  }
});

test("the committed score data is about tools and checks that exist", () => {
  const say = "Run npm run score -- noise prune.";
  assert.deepEqual(Object.values(loadInventory().gates).flat().filter(k => !currentKey(k)), [], say);
  assert.deepEqual(Object.entries(loadNoise().entries).filter(([k, e]) => !currentKey(k) && !drifts(e)).map(([k]) => k), [], say);
});

test("every inventoried key has five measured repeats or a documented exemption", () => {
  const rows = classify(loadInventory().gates, loadNoise());
  const missing = rows.filter(r => r.status === "missing");
  assert.equal(missing.length, 0, `${missing.length} keys need repeats. Run npm run score -- noise missing --all`);
});
