import test from "node:test";
import assert from "node:assert/strict";
import { report } from "../../scripts/agent-report.mjs";
import { columns } from "../../scripts/analytics/export.mjs";
import { eventSchema } from "../../src/worker/observability.js";
import { isDiagnostic } from "../../scripts/analytics/diagnostic-events.mjs";

// Synthetic private text for a fictional person. Any trace of it in the report is a leak.
const NAME = "Halvorsen";
const SECRET = /halvorsen|4417/i;
const FORMS = {
  sentence: `Priya ${NAME} biopsy results 4417`,
  token: `priya_${NAME.toLowerCase()}_4417`,
  numeric_prefix: `4417 ${NAME}`,
  array: [`${NAME}4417`],
  object: { [`${NAME}4417`]: `${NAME}4417` },
};

const T0 = Date.parse("2026-12-07T12:00:00Z");
// Deterministic UUID v4-shaped ids.
const counter = { n: 0 };
const id = () => `00000000-0000-4000-8000-${(++counter.n).toString(16).padStart(12, "0")}`;

// One window that reaches every report section and every `next` threshold:
// unconfirmed events, unmatched starts, negative votes, discovery misses and,
// against a clean baseline, a failure regression.
function window({ failing }) {
  const rows = [];
  const add = (event, distinct_id, properties) => rows.push({ event, distinct_id, properties: { release: "deadbeef", ...properties } });
  const session = id();
  for (const tool of ["voice", "redact"]) for (const surface of ["panel", "web"]) {
    const visit = id(), run = id(), call_id = id();
    add("$mcp_tool_call", session, { tool, $session_id: session, session_evidence: "continued", $mcp_tool_name: "find_tool",
      route: "search", outcome: "matches", top_match: tool, $mcp_client_name: "claude-code" });
    add("$mcp_tool_call", session, { tool, $session_id: session, session_evidence: "continued", $mcp_tool_name: "read_aloud",
      route: "direct", outcome: "panel_offered", call_id, $mcp_client_name: "claude-code", $mcp_is_error: false });
    const base = { tool, surface, client: "openai", run, call_id, experiment: "voice_startup", variant: "control", model: "fast",
      backend: "wasm", browser: "chrome", player: "media", check: "speech_word_times", items: 3, issues: 1, intent: "speech",
      return_band: "first", ms: 1200, first_ms: 300, load_ms: 500, heap_pct: 20, warm: false };
    // The export query leaves out diagnostic events (errors, model loads, panel, controls), so the
    // report never receives them; the fixture mirrors the export.
    for (const [name, actions] of Object.entries(eventSchema.actions))
      if (!isDiagnostic("td_" + name)) for (const action of actions) add("td_" + name, visit, { ...base, action });
  }
  for (let i = 0; i < 40; i++) {
    const visit = id(), run = id(), fail = i < failing;
    const p = { tool: "voice", surface: "panel", client: "openai", run };
    add("td_run_started", visit, { ...p, action: "script" });
    add("td_run_finished", visit, { ...p, action: fail ? "failed" : "ready", ms: 900, ...(fail && { problem: "timeout", browser: "chrome" }) });
  }
  for (let i = 0; i < 4; i++) {
    const visit = id(), run = id();
    add("td_run_started", visit, { tool: "redact", surface: "web", run, action: "file", missing_events: 2 });
    add("td_feedback", visit, { tool: "redact", surface: "web", run, action: "unhelpful" });
    add("td_action_taken", visit, { tool: "home", surface: "web", action: "search_empty", intent: "speech" });
    add("$mcp_tool_call", id(), { tool: "none", $mcp_tool_name: "find_tool", route: "search", outcome: "no_match",
      missing_capability: "no_match", intent: "speech", intent_source: "query" });
  }
  return rows.map((r, i) => ({ ...r, uuid: id(), timestamp: new Date(T0 + 1000 * i).toISOString() }));
}

const fixture = () => ({ current: window({ failing: 12 }), baseline: window({ failing: 0 }) });
const leaked = (r) => SECRET.test(JSON.stringify(r));

test("the synthetic fixture reaches every section and advice branch, so a clean pass means something", () => {
  const { current, baseline } = fixture();
  const r = report(current, baseline);
  assert.equal(r.coverage.skipped, 0);
  assert.equal(r.coverage.baseline_skipped, 0);
  const advice = r.next.join("\n");
  for (const pattern of [/could not confirm delivery/, /unmatched starts/, /negative votes/, /discovery misses/, /reproduce a failed run/])
    assert.match(advice, pattern);
  assert.ok(r.quality.checks.length && r.quality.feedback.length && r.demand.comparison.length);
  assert.ok(r.regression.regressions.length && r.experiments && r.navigation && r.performance);
  assert.ok(Object.keys(r.clients).length && r.handoffs.offered && r.journeys.searches);
  assert.equal(leaked(r), false);
});

// Every projected column plus the session fallback and the row-level fields that are free strings.
const KEYS = [...columns.filter((k) => !["uuid", "timestamp", "event"].includes(k)), "$session_id"];
const put = (row, key, value) => {
  if (key === "distinct_id") row.distinct_id = structuredClone(value);
  else row.properties[key] = structuredClone(value);
};

test("private text in any projected property, in any shape and either window, never reaches the report", () => {
  const failures = [];
  for (const key of KEYS) for (const [form, value] of Object.entries(FORMS)) for (const where of ["current", "baseline", "both"]) {
    const { current, baseline } = fixture();
    if (where !== "baseline") for (const row of current) put(row, key, value);
    if (where !== "current") for (const row of baseline) put(row, key, value);
    let r;
    try { r = report(current, baseline); } catch { continue; }
    if (leaked(r)) failures.push(`${key} ${form} ${where}`);
  }
  assert.deepEqual(failures, []);
});

test("private text on a single event of each kind never reaches the report or its advice", () => {
  const failures = [];
  const { current: template } = fixture();
  // One representative row per event name and action keeps the sweep bounded.
  const picks = [...new Map(template.map((row, i) => [row.event + "|" + row.properties.action + "|" + row.properties.outcome, i])).values()];
  // Numeric and boolean keys are swept in every shape above; here, the string-typed dimensions and ids.
  const strings = KEYS.filter((k) => !Object.hasOwn(eventSchema.numeric, k) && !eventSchema.binary.has(k));
  for (const i of picks) for (const key of strings) {
    const { current, baseline } = fixture();
    put(current[i], key, FORMS.sentence);
    let r;
    try { r = report(current, baseline); } catch { continue; }
    if (leaked(r)) failures.push(`${current[i].event}/${current[i].properties.action} ${key}`);
  }
  assert.deepEqual(failures, []);
});

test("unexpected properties, extra dimensions and row fields carrying private text are dropped", () => {
  const { current, baseline } = fixture();
  const secret = FORMS.sentence;
  for (const rows of [current, baseline]) for (const row of rows) {
    Object.assign(row.properties, {
      text: secret, query: secret, prompt: secret, arguments: { text: secret }, title: secret, email: `${NAME}@example.test`,
      $current_url: `https://example.test/?q=${NAME}`, $pathname: `/${NAME}`, $ip: "203.0.113.17", $set: { name: secret },
      [secret]: "voice", [`dimension_${NAME}`]: secret, category: secret, error: secret, stage: secret, format: secret,
      target: secret, platform: secret, layout: secret, edition: secret, requested: secret, execution: secret,
    });
    Object.assign(row, { person: { properties: { email: `${NAME}@example.test` } }, elements_chain: secret, [secret]: secret });
  }
  // Stored timestamps may carry a parenthesized comment that Date.parse ignores.
  current[0].timestamp = new Date(T0).toUTCString() + ` (${secret})`;
  const r = report(current, baseline);
  assert.equal(r.coverage.skipped, 0);
  assert.equal(leaked(r), false);
});

test("JSON-string properties with prototype keys and projected or connector columns keep private text out", () => {
  const secret = FORMS.sentence;
  const strung = fixture().current.map((row) => ({
    ...row,
    properties: JSON.stringify({ ...row.properties, text: secret }).replace(/^\{/, `{"__proto__":{"tool":"${secret}","surface":"${secret}"},`),
  }));
  assert.equal(leaked(report(strung)), false);

  const flat = fixture().current.map(({ properties, ...row }) => ({ ...row, ...properties }));
  const projected = [...new Set([...flat.flatMap(Object.keys), "text", secret])];
  const values = flat.map((row) => projected.map((k) => (k === "text" || k === secret ? secret : row[k] ?? null)));
  assert.equal(leaked(report({ columns: projected, results: values })), false);

  const connector = (mutate) => {
    const lines = flat.map((row) => { const out = { ...row }; mutate?.(out); return columns.map((k) => out[k] === false ? "False" : out[k] ?? "(null)").join("|"); });
    return { results: [`<taxonomy_warnings>${secret}</taxonomy_warnings>`, columns.join("|"), ...lines].join("\n") };
  };
  assert.equal(leaked(report(connector())), false);
  for (const key of ["surface", "client", "tool", "model", "backend", "browser", "check", "intent", "outcome", "$mcp_client_name", "$mcp_tool_name"])
    assert.equal(leaked(report(connector((row) => { row[key] = secret; }))), false, key);
});
