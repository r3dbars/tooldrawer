// Test traffic is defined once, in scripts/posthog-scope.mjs. These tests fail when a script
// writes its own copy of the exclusions, and check that the definition covers local builds,
// audit marks, debug browsers and the historical QA windows for every tool.
import test from "node:test";
import { randomUUID } from "node:crypto";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { diagnosticsQuery } from "../scripts/analytics/diagnostics-summary.mjs";
import { agentExport, diagnosticsAggregate } from "../scripts/faults/shapes.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADOPTION_SQL, ADOPTION_FILTERS, NOT_DEBUG_SQL, QA_WINDOWS, adoptionSql, adoptionFilters, outsideQa, qaWindow,
  isTestTraffic, isTestRow,
} from "../scripts/posthog-scope.mjs";
import * as voiceDashboard from "../scripts/analytics/voice-dashboard.mjs";
import { exportQuery } from "../scripts/analytics/export.mjs";
import { health as appHealth } from "../scripts/app-health.mjs";
import { health as voiceHealth } from "../scripts/analytics/voice-health.mjs";
import { funnelQuery } from "../scripts/analytics/funnel.mjs";
import { channelsQuery } from "../scripts/analytics/channels.mjs";
import { agentsQuery } from "../scripts/analytics/agents.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const SCOPE = "scripts/posthog-scope.mjs";

// Pieces of the filter that only posthog-scope.mjs may write.
const PATTERNS = {
  local_sql: /release\s*!=\s*'local'/,
  audit_sql: /audit_release\s+IS\s+NULL/i,
  audit_filter: /key:\s*["']audit_release["'][^}]*is_not_set/,
  debug_sql: /toString\(properties\.debug\)/,
  qa_windows: /\bQA_WINDOWS\s*=\s*(?:Object\.freeze\()?\[/,
  qa_span_sql: /toUnixTimestamp\(timestamp\)\s*>=\s*\$\{/,
  local_js: /\.release\s*(?:===|!==)\s*["']local["']/,
  audit_js: /\.audit_release\s*(?:\|\||&&|\)|;|\?)/,
  debug_js: /\.debug\s*===\s*(?:true|["']true["'])/,
};

// Scripts that select test traffic on purpose, or one release, rather than excluding it.
const ALLOWED = {
  // Per-release check of signed-in QA sessions: it reads exactly the traffic adoption drops.
  "scripts/analytics/voice.mjs": ["audit_sql"],
  // Matches Sentry receipts for audit probes and production separately.
  "scripts/analytics/sentry-receipts.mjs": ["local_js"],
  // Finds the probe's own audit events.
  "scripts/voice/probe.mjs": ["local_js"],
  // A lookup tool whose --release, --no-local and --debug flags select traffic by hand.
  "scripts/analytics/sessions.mjs": ["local_js", "debug_js"],
  // The live proof counts test traffic straight from PostHog with its own rule, so a change to the
  // shared filter shows up as a mismatch instead of moving both sides at once. One of its
  // mutations quotes the shared filter to remove part of it.
  "scripts/proof/proofs/live-detection.mjs": ["local_sql", "audit_sql", "debug_sql", "qa_span_sql", "local_js"],
};

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : files(path);
    return /\.(?:mjs|js|cjs)$/.test(name) ? [path] : [];
  });
}

test("no script writes its own copy of the test-traffic filter", () => {
  const stray = [];
  for (const path of files(join(root, "scripts/"))) {
    const file = relative(root, path).split("\\").join("/");
    if (file === SCOPE) continue;
    const text = readFileSync(path, "utf8");
    for (const [name, re] of Object.entries(PATTERNS))
      if (re.test(text) && !ALLOWED[file]?.includes(name)) stray.push(file + ": " + name);
  }
  assert.deepEqual(stray, [], "Import the exclusions from " + SCOPE + " instead");
});

test("every allowance still matches, so a stale one cannot hide a copy", () => {
  for (const [file, names] of Object.entries(ALLOWED)) {
    const text = readFileSync(join(root, file), "utf8");
    for (const name of names) assert.ok(PATTERNS[name].test(text), file + " no longer has " + name);
  }
});

test("the one definition drops local builds, audit marks, debug browsers and QA windows", () => {
  for (const part of ["properties.release != 'local'", "properties.audit_release IS NULL", NOT_DEBUG_SQL, outsideQa(QA_WINDOWS)])
    assert.ok(ADOPTION_SQL.includes(part), part);
  assert.equal(adoptionSql(), ADOPTION_SQL);
  assert.deepEqual(adoptionFilters(), ADOPTION_FILTERS);
  assert.deepEqual(ADOPTION_FILTERS.map((f) => f.key), ["release", "audit_release", NOT_DEBUG_SQL, outsideQa(QA_WINDOWS)]);
  assert.ok(Object.isFrozen(QA_WINDOWS) && QA_WINDOWS.every(Object.isFrozen));
  const added = qaWindow("2026-12-16T10:00:00Z/2026-12-16T10:05:00Z");
  assert.ok(adoptionSql({ qaWindows: [added] }).includes(outsideQa([...QA_WINDOWS, added])));
  assert.equal(adoptionFilters({ qaWindows: [added] })[3].key, outsideQa([...QA_WINDOWS, added]));
  // Older callers still find the windows where they were.
  assert.equal(voiceDashboard.QA_WINDOWS, QA_WINDOWS);
  assert.equal(voiceDashboard.outsideQa, outsideQa);
});

test("every query that counts real use applies the whole filter, QA windows on all tools", () => {
  const queries = {
    export: exportQuery(),
    baseline: exportQuery(true),
    funnel: funnelQuery({ days: 7 }),
    channels: channelsQuery(),
    agents: agentsQuery({ days: 28 }),
    ...Object.fromEntries([...appHealth, ...voiceHealth].map((t) => [t.name, t.query.source.query])),
  };
  for (const [name, q] of Object.entries(queries)) assert.ok(q.includes(ADOPTION_SQL), name);
  // The export no longer limits QA windows to one tool.
  assert.doesNotMatch(exportQuery(), /properties\.tool != 'voice'/);
});

test("rows already exported are judged by the same rule", () => {
  const live = { release: "abc1234" };
  assert.equal(isTestTraffic(live, "2026-12-01T00:00:00Z"), false);
  assert.equal(isTestTraffic({ release: "local" }), true);
  assert.equal(isTestTraffic({ ...live, audit_release: "abc1234" }), true);
  assert.equal(isTestTraffic({ ...live, audit_release: "" }), true);
  for (const debug of [true, "true", "True", "TRUE", "tRuE"]) assert.equal(isTestTraffic({ ...live, debug }), true, String(debug));
  assert.equal(isTestTraffic({ ...live, debug: false }), false);
  // Half-open UTC seconds, the same as the HogQL spans, in every timestamp form PostHog returns.
  for (const at of ["2026-12-14T20:13:00Z", "2026-12-14T20:13:00.000000+00:00", "2026-12-14 20:13:00", "2026-12-14T20:19:09.999Z", "2026-12-15T00:30:00Z"])
    assert.equal(isTestTraffic(live, at), true, at);
  for (const at of ["2026-12-14T20:12:59.999Z", "2026-12-14T20:19:10Z", "2026-12-14T12:00:00Z", "2026-12-16T20:14:00Z", "not a time"])
    assert.equal(isTestTraffic(live, at), false, at);
  assert.equal(isTestTraffic(null), false);
  for (const missing of [null, undefined, ""]) assert.equal(isTestTraffic(missing, QA_WINDOWS[0].from), true);
  assert.match(NOT_DEBUG_SQL, /lower\(ifNull\(toString\(properties.debug\), ''\)\) != 'true'/);
  assert.equal(isTestRow("abc1234", null, undefined, "2026-12-14T21:30:00Z"), true);
});

test("both weekly windows filter load labels before aggregation as well as the outer events", () => {
  for (const previous of [false, true]) {
    for (const query of [exportQuery(previous), diagnosticsQuery(previous)]) {
      const [join, outer] = query.split("GROUP BY load_id");
      assert.ok(join.includes(ADOPTION_SQL));
      assert.ok(outer.includes(ADOPTION_SQL));
    }
    assert.ok(exportQuery(previous, { count: true }).includes(ADOPTION_SQL));
  }
});

test("excluded loads cannot replace the retained model label in offline exports", () => {
  const load = randomUUID(), qa_run = newQaRun();
  const event = (event, props) => ({ event, properties: { load, release: "abcdef1", ...props } });
  const posthog = [
    event("td_model_load", { runtime: "wasm" }),
    ...[{ release: "local", audit_release: "abcdef1", qa_run }, { debug: "TRUE" }, { audit_release: "" }, {}]
      .map((p, i) => ({ ...event("td_model_load", { runtime: "webgpu", ...p }), timestamp: i === 3 ? QA_WINDOWS[0].from : undefined })),
    event("td_run_started", {}),
  ];
  for (const read of [diagnosticsAggregate, agentExport]) {
    const { columns, results } = read([["case", 1]], new Map([["case", { posthog }]]));
    const run = results.find(r => r[columns.indexOf("event")] === "td_run_started");
    assert.equal(run[columns.indexOf("runtime")], "wasm");
    assert.equal(results.length, read === agentExport ? 1 : 2);
  }
});
