import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { example, report } from "../scripts/agent-report.mjs";
import { validateFinding } from "../scripts/loop/contracts.mjs";
import { findings, failing, findingId, rateSeverity, nextSteps, takeFindingFlags, ADVICE, DISCOVERY_MIN_REGRESSED }
  from "../scripts/analytics/findings.mjs";

// 100 synthetic runs; the first `cut` lose their ending (start only).
const window = (cut, total = 100) =>
  Array.from({ length: total }, () => example()).flatMap((rows, i) => (i < cut ? rows.slice(0, 4) : rows));

// Each example() run with its run_finished `ms` replaced, so the voice cold p95 moves.
const timed = (ms, total = 40) => Array.from({ length: total }, () => {
  const rows = example();
  rows[4].properties.ms = ms;
  return rows;
}).flat();

const miss = (n, intent = "speech") => example().slice(0, 1).flatMap(row => Array.from({ length: n }, () => ({
  ...structuredClone(row), uuid: randomUUID(),
  properties: { ...row.properties, $mcp_tool_name: "find_tool", outcome: "no_match", missing_capability: "no_match", intent },
})));

test("a rise in unfinished runs becomes a stable, valid, high-severity regressed finding", () => {
  const r = report(window(40), window(0));
  const f = r.findings.find(f => f.metric === "unfinished_rate");
  assert.ok(f, "expected an unfinished_rate finding");
  validateFinding(f);
  assert.deepEqual(f.cohort, { tool: "voice", surface: "panel" });
  assert.equal(f.direction, "regressed");
  assert.equal(f.source, "regressions");
  assert.equal(f.current, r.regression.regressions[0].current.rate);
  assert.equal(f.baseline, 0);
  assert.equal(f.lower, r.regression.regressions[0].lowerBound);
  assert.equal(f.upper, null);
  assert.equal(f.n, 100);
  assert.equal(f.severity, "high");
  assert.deepEqual(f.repro, { url_path: "/voice" });
  assert.ok(Date.parse(f.window.from) <= Date.parse(f.window.to));
  // Same problem, fresh random ids: the same finding id.
  assert.equal(report(window(40), window(0)).findings.find(f => f.metric === "unfinished_rate").id, f.id);
  assert.equal(f.id, findingId("unfinished_rate", { surface: "panel", tool: "voice" }));
  // next is derived from the finding and keeps the regression screen's advice.
  assert.ok(r.next.includes(r.regression.regressions[0].advice));
  assert.equal(JSON.stringify(f).includes("npm run qa"), false, "advice never serializes into the record");
  assert.deepEqual(failing(r.findings, "high").map(f => f.id), [f.id]);
});

test("without a baseline, current-only problems are new and never fail the gate", () => {
  const data = window(5, 20);
  for (const row of data.filter(e => e.event === "td_feedback").slice(0, 4)) row.properties.action = "unhelpful";
  const r = report([...data, ...miss(3)]);
  const byMetric = Object.fromEntries(r.findings.map(f => [f.metric, f]));
  for (const f of r.findings) validateFinding(f);
  assert.equal(byMetric.unfinished_rate.direction, "new");
  assert.equal(byMetric.unfinished_rate.baseline, null);
  assert.equal(byMetric.unfinished_rate.current, 0.25);
  assert.equal(byMetric.unhelpful_rate.direction, "new");
  assert.equal(byMetric.unhelpful_rate.n, 15);
  assert.equal(byMetric["discovery_miss.speech"].severity, "low");
  assert.deepEqual(byMetric["discovery_miss.speech"].cohort, {});
  assert.ok(r.next.some(s => s.startsWith("Check voice on panel for 5 unmatched starts")));
  assert.ok(r.next.some(s => s.startsWith("Reproduce voice with synthetic inputs. Compare 4 negative votes")));
  assert.ok(r.next.some(s => s.startsWith("Review speech discovery misses")));
  assert.deepEqual(failing(r.findings, "low"), []);

  // The same problems in the baseline are persistent: still advised, still not a gate failure.
  const again = report([...data, ...miss(3)], [...data, ...miss(3)]);
  const prior = Object.fromEntries(again.findings.map(f => [f.metric, f]));
  for (const metric of ["unfinished_rate", "unhelpful_rate", "discovery_miss.speech"]) {
    assert.equal(prior[metric].direction, "persistent", metric);
    assert.equal(prior[metric].id, byMetric[metric].id, "same problem, same id");
  }
  assert.equal(prior.unhelpful_rate.baseline, prior.unhelpful_rate.current);
  assert.ok(again.next.some(s => s.startsWith("Check voice on panel for 5 unmatched starts")));
  assert.deepEqual(failing(again.findings, "low"), []);
});

test("a steady baseline suppresses findings and an improvement is reported but not actionable", () => {
  const steady = report(window(10), window(10));
  assert.deepEqual(steady.findings.filter(f => f.metric === "unfinished_rate"), []);
  const better = report(window(0), window(40));
  // The regression screen only ranks rises, and with a comparable baseline the runs module defers to it.
  assert.deepEqual(better.findings.filter(f => f.direction === "regressed"), []);
  assert.deepEqual(nextSteps(better.findings), []);
});

test("discovery misses: small counts never regress; a real spike does, and stays low", () => {
  const data = window(0, 30);
  const dir = (now, before) => report([...data, ...miss(now)], [...data, ...miss(before)]).findings
    .find(f => f.metric === "discovery_miss.speech")?.direction ?? "none";
  // A clean audit control (same traffic, another seed) moved one category from 1 to 3: noise, not a regression.
  assert.equal(DISCOVERY_MIN_REGRESSED, 5);
  for (const [now, before] of [[3, 1], [4, 2], [4, 1], [3, 3], [6, 4], [9, 5]]) assert.equal(dir(now, before), "persistent", `${before} to ${now}`);
  assert.equal(dir(2, 1), "none", "below MIN_COUNT nothing is reported");
  assert.equal(dir(3, 0), "new");
  // At least five now and at least double: a regression.
  for (const [now, before] of [[5, 1], [5, 2], [12, 2], [10, 5]]) {
    const r = report([...data, ...miss(now)], [...data, ...miss(before)]);
    const f = r.findings.find(f => f.metric === "discovery_miss.speech");
    assert.deepEqual([f.direction, f.severity, f.current, f.baseline], ["regressed", "low", now, before], `${before} to ${now}`);
    assert.deepEqual(failing(r.findings, "medium"), [], "low severity never fails a medium gate");
  }
});

test("latency, experiment and hand-off comparisons map to findings", () => {
  const slow = report(timed(3000), timed(1500));
  const p95 = slow.findings.find(f => f.metric === "ms_p95.cold");
  assert.ok(p95, "expected a latency finding");
  assert.deepEqual([p95.current, p95.baseline, p95.direction, p95.severity, p95.lower], [3000, 1500, "regressed", "medium", null]);
  assert.deepEqual(p95.cohort, { tool: "voice", backend: "wasm" });

  const arm = (runs, failed) => ({ runs, missing: 0, fallback: 0, outcomes: { failed, timeout: 0, blocked: 0 },
    playback: { blocked_without_start: 0 } });
  const events = example();
  const list = findings({ events, experiments: { experiment: "voice_startup",
    variants: { control: arm(200, 2), treatment: arm(200, 30) } } });
  const exp = list.find(f => f.metric === "voice_startup.failed_rate");
  validateFinding(exp);
  assert.deepEqual(exp.cohort, { tool: "voice", variant: "treatment" });
  assert.deepEqual([exp.current, exp.baseline, exp.direction, exp.severity], [0.15, 0.01, "regressed", "high"]);
  assert.ok(exp.lower > 0.05 && exp.upper > exp.lower);
  assert.match(exp[ADVICE], /Hold the voice_startup treatment/);

  // Half of the offered panels never start in the current window; all started in the baseline.
  const offers = cut => Array.from({ length: 40 }, () => example()).flatMap((rows, i) => (i < cut ? rows.slice(0, 3) : rows));
  const handoff = report(offers(20), offers(0)).findings.find(f => f.metric === "handoff_no_start_rate");
  assert.ok(handoff, "expected a hand-off finding");
  assert.deepEqual(handoff.cohort, { client: "unknown", tool: "voice" });
  assert.deepEqual([handoff.current, handoff.baseline, handoff.n, handoff.direction], [0.5, 0, 40, "regressed"]);
});

test("ChatGPT playback blocked without a start is a finding with the existing advice", () => {
  const [, , , start, end] = example();
  const playback = { ...end, uuid: randomUUID(), event: "td_playback", properties: { ...end.properties, action: "blocked" } };
  for (const row of [start, end, playback]) Object.assign(row.properties, { client: "openai" });
  const r = report([start, end, playback]);
  const f = r.findings.find(f => f.metric === "playback_blocked_without_start_rate");
  assert.deepEqual([f.direction, f.n, f.current], ["new", 1, 1]);
  assert.deepEqual(f.cohort, { tool: "voice", surface: "panel", client: "openai" });
  assert.ok(r.next.some(s => s.startsWith("Reproduce ChatGPT Read Aloud playback. 1 ready runs")));
});

test("severity rule and fail-on ranking", () => {
  assert.equal(rateSeverity(0.06, 0.2, 0.1), "high");
  assert.equal(rateSeverity(0.02, 0.2, 0.17), "medium");
  assert.equal(rateSeverity(0.004, 0.02, 0.008), "medium", "a doubled rate is at least medium");
  assert.equal(rateSeverity(0.004, 0.02, 0.015), "low");
  const f = (severity, direction = "regressed") => ({ severity, direction });
  const list = [f("low"), f("medium"), f("high", "new"), f("high", "improved")];
  assert.equal(failing(list, "high").length, 0);
  assert.equal(failing(list, "medium").length, 1);
  assert.equal(failing(list, "low").length, 2);
  assert.throws(() => failing(list, "urgent"));
  const args = ["a.json", "--fail-on", "medium", "b.json", "--findings-out", "x.json"];
  assert.deepEqual(takeFindingFlags(args), { out: "x.json", failOn: "medium" });
  assert.deepEqual(args, ["a.json", "b.json"]);
  assert.throws(() => takeFindingFlags(["a.json", "--fail-on", "urgent"]));
  assert.throws(() => takeFindingFlags(["a.json", "--findings-out"]));
});

test("the CLI writes the findings file and exits 1 only for regressions at the chosen severity", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-findings-"));
  try {
    const cur = join(dir, "current.json"), base = join(dir, "baseline.json"), out = join(dir, "findings.json");
    writeFileSync(cur, JSON.stringify(window(40)));
    writeFileSync(base, JSON.stringify(window(0)));
    const run = (...extra) => spawnSync(process.execPath, ["scripts/agent-report.mjs", cur, base, ...extra], { encoding: "utf8" });

    const plain = run("--findings-out", out);
    assert.equal(plain.status, 0, plain.stderr);
    const file = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(file.v, 1);
    assert.ok(!Number.isNaN(Date.parse(file.generated_at)));
    assert.ok(file.window.from && file.baseline_window.to);
    assert.ok(file.findings.length >= 1);
    file.findings.forEach(validateFinding);
    assert.deepEqual(file.findings, JSON.parse(plain.stdout).findings);
    // The report's named causes ride along for loop:triage's briefs.
    assert.deepEqual(file.causes, JSON.parse(plain.stdout).causes);

    const gated = run("--fail-on", "high");
    assert.equal(gated.status, 1);
    assert.match(gated.stderr, /1 regressed finding\(s\) at or above high: unfinished_rate-[0-9a-f]{12}/);
    assert.ok(JSON.parse(gated.stdout).next.length, "the report still prints before failing");

    const quiet = spawnSync(process.execPath, ["scripts/agent-report.mjs", base, base, "--fail-on", "low"], { encoding: "utf8" });
    assert.equal(quiet.status, 0, quiet.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bad input exits 2 with its own reason last, and never prints the export back", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-report-bad-"));
  const file = (name, text) => { writeFileSync(join(dir, name), text); return join(dir, name); };
  const page = "<bakery>"; // short, because a JSON error quotes only the first characters
  try {
    const good = file("good.json", JSON.stringify(example())), at = "2026-01-01T00:00:00Z";
    file("sentry.meta.json", JSON.stringify({ complete: true, window: { from: at, to: at, baseline_from: at, baseline_to: at } }));
    const data = [
      [[join(dir, "missing.json")], /^Cannot read .*missing\.json \(ENOENT\)/],
      [[file("page.json", page)], /page\.json is not valid JSON/],
      [[good, file("cut.json", JSON.stringify({ results: [], hasMore: true }))], /^Expected a complete, bounded export/],
      [[file("row.json", JSON.stringify([{ ...example()[0], properties: page }]))], /^Incomplete export row/],
      [[good, "--sentry", file("sentry.json", page)], /sentry\.json is not valid JSON/],
    ];
    const mistakes = [
      [[], /^Name one export/],
      [[good, good, good], /^Name one export/],
      [[good, "--typo"], /^--typo is unknown or out of place/],
      [[good, "--sentry"], /^--sentry needs a file/],
      [[good, "--diagnostics"], /^--diagnostics goes last/],
      [[good, "--fail-on", "urgent"], /^Expected --fail-on high\|medium\|low/],
      [["--query", "--typo"], /^--query takes only --baseline/],
    ];
    // loop:triage keeps only the start of the last lines, so a reason about the data comes without the usage.
    for (const [cases, usage] of [[data, false], [mistakes, true]]) for (const [args, reason] of cases) {
      const r = spawnSync(process.execPath, ["scripts/agent-report.mjs", ...args], { encoding: "utf8" });
      assert.equal(r.status, 2, args.join(" ") + "\n" + r.stderr);
      assert.match(r.stderr.trimEnd().split("\n").at(-1), reason);
      assert.equal(r.stderr.startsWith("Usage:"), usage, args.join(" "));
      assert.doesNotMatch(r.stdout + r.stderr, /bakery/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: --findings-out and --fail-on combine with --diagnostics given last", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { example } = await import("../scripts/agent-report.mjs");
  const dir = mkdtempSync(join(tmpdir(), "report-flags-"));
  const cur = join(dir, "cur.json"), base = join(dir, "base.json"), diag = join(dir, "diag.json"), out = join(dir, "findings.json");
  writeFileSync(cur, JSON.stringify(example()));
  writeFileSync(base, JSON.stringify([]));
  writeFileSync(diag, JSON.stringify({ columns: [], results: [] }));
  execFileSync(process.execPath, ["scripts/agent-report.mjs", cur, base, "--findings-out", out, "--fail-on", "high", "--diagnostics", diag, diag],
    { stdio: "pipe" });
  assert.ok(Array.isArray(JSON.parse(readFileSync(out, "utf8")).findings));
});

test("a rise in card runs that went hidden and never finished becomes a finding with its stage", () => {
  // `cut` runs lose their ending and go hidden while the model loads.
  const hidden = (cut, total = 100) => Array.from({ length: total }, () => example()).flatMap((rows, i) => {
    if (i >= cut) return rows;
    const started = rows[3];
    return [...rows.slice(0, 4), { ...structuredClone(started), uuid: randomUUID(), event: "td_run_hidden",
      timestamp: rows[4].timestamp, properties: { ...started.properties, action: "load", heap_pct: 88 } }];
  });
  const r = report(hidden(30), hidden(0));
  const f = r.findings.find(f => f.metric === "vanished_hidden_rate");
  assert.ok(f, "expected a vanished_hidden_rate finding");
  validateFinding(f);
  assert.deepEqual(f.cohort, { tool: "voice", surface: "panel" });
  assert.equal(f.direction, "regressed");
  assert.equal(f.current, 0.3);
  assert.match(f[ADVICE], /stage load/);
  // No rise, no finding.
  assert.ok(!report(hidden(0), hidden(0)).findings.some(f => f.metric === "vanished_hidden_rate"));
});
