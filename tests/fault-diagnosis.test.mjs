// Every fault in scripts/faults/catalog.mjs, injected through the real code path, must be named by
// the agent report with its fault label, cohort and stage, and nothing else may be blamed.
// The suite captures what the page, the Worker and the local package really send, pulls it with
// the real telemetry:pull against fake services in the pulled shapes, and runs the readers.
import test from "node:test";
import assert from "node:assert/strict";
import { runSuite } from "../scripts/faults/suite.mjs";
import { FAULTS as CATALOG } from "../scripts/faults/catalog.mjs";
import { SIGNATURES, FAULTS, SERVER_STAGES, DENOMINATORS, faultOfFinding, causesFromFindings, mergeCauses,
  concentratedCohort } from "../scripts/analytics/fault-signatures.mjs";
import { ERROR_CODES, ERROR_STAGES, FALLBACK_REASONS, CPU_REASONS, RUN_MARK_STAGES, COMPACT_OUTCOMES } from "../src/telemetry/vocab.js";
import { COHORT_KEYS, LABEL } from "../scripts/loop/contracts.mjs";
import { cachedModel } from "../src/tools/cached-model.js";
import { setTelemetrySink, storageNote } from "../src/tools/kokoro-js/telemetry.js";

let suite;
const matrix = async () => (suite ??= runSuite());

test("at least 20 faults, each traced to its fault, cohort and stage with no false cause", async () => {
  const m = await matrix();
  assert.ok(m.faults >= 20, "faults: " + m.faults);
  assert.deepEqual(m.control.causes, [], "the same mix in both windows names nothing");
  for (const r of m.matrix) {
    assert.ok(r.named, r.fault + ": not named");
    assert.equal(r.named.stage, r.expected.stage, r.fault + ": stage");
    for (const [k, v] of Object.entries(r.expected.cohort)) assert.equal(r.named.cohort[k], v, r.fault + ": cohort " + k);
    assert.deepEqual(r.false_causes, [], r.fault + ": blamed " + r.false_causes.join(", "));
    assert.ok(Object.values(r.checks).every(Boolean), r.fault + ": " + JSON.stringify(r.checks));
    assert.ok(r.emitted.length > 0, r.fault + ": emitted nothing");
    // Every pulled dataset is complete, as the readers require.
    for (const [name, meta] of Object.entries(r.pulled)) assert.equal(meta.complete, true, r.fault + " " + name);
  }
  const rpc = m.matrix.find(r => r.fault === "mcp_server_error");
  assert.deepEqual([...rpc.named.sources].sort(), ["edge", "sentry"]);
  assert.equal(m.traced_rate, 1);
  assert.deepEqual(m.matrix.filter(r => r.injection.method !== "real").map(r => r.fault), []);
});

test("named cohorts and evidence hold fixed labels only", async () => {
  const m = await matrix();
  for (const r of m.matrix) {
    for (const [k, v] of Object.entries(r.named.cohort)) {
      assert.ok(COHORT_KEYS.includes(k), r.fault + " " + k);
      assert.match(v, LABEL);
    }
    assert.match(r.named.stage, LABEL);
    for (const e of r.named.evidence) assert.match(e, /^(posthog|sentry|edge):[a-z0-9_.:-]+$/);
    for (const s of r.emitted) assert.doesNotMatch(s, /https?:|@|\/Users\//, r.fault);
  }
});

test("the catalog injects every signature, and every signature uses the vocabulary", () => {
  assert.deepEqual([...new Set(CATALOG.map(f => f.fault))].sort(), [...FAULTS].sort());
  assert.equal(new Set(FAULTS).size, FAULTS.length);
  const stages = new Set([...ERROR_STAGES, ...RUN_MARK_STAGES, ...SERVER_STAGES, "from_row"]);
  for (const s of SIGNATURES) {
    assert.match(s.fault, LABEL);
    assert.ok(stages.has(s.stage), s.fault + " stage " + s.stage);
    assert.ok(s.posthog || s.sentry || s.edge, s.fault + " has no source");
    if (s.posthog) {
      assert.ok(s.posthog.den === null || DENOMINATORS[s.posthog.den], s.fault + " denominator");
      for (const c of [s.posthog.num.err_code].flat().filter(c => typeof c === "string")) assert.ok(ERROR_CODES.includes(c), c);
      for (const r of [s.posthog.num.fallback_reason ?? []].flat()) assert.ok(FALLBACK_REASONS.includes(r), r);
      for (const r of [s.posthog.num.cpu_reason ?? []].flat()) assert.ok(CPU_REASONS.includes(r), r);
      for (const r of [s.posthog.num.compact ?? []].flat()) assert.ok(COMPACT_OUTCOMES.includes(r), r);
    }
    for (const c of [s.sentry?.err_code].flat().filter(c => typeof c === "string")) assert.ok(ERROR_CODES.includes(c), c);
  }
  for (const f of CATALOG) {
    const sig = SIGNATURES.find(s => s.fault === f.fault);
    if (sig.stage !== "from_row") assert.equal(f.stage, sig.stage, f.fault);
    else if (sig.posthog.num.event === "td_error") assert.ok(sig.posthog.num.action.includes(f.stage), f.fault);
    else assert.ok(RUN_MARK_STAGES.includes(f.stage), f.fault);
  }
});

const finding = (metric, cohort, direction = "regressed") => ({ id: "x", metric, cohort, direction });
test("Sentry and edge findings map to exactly one fault, or none", () => {
  assert.equal(faultOfFinding(finding("sentry.issue_events_per_day", { stage: "model_cache", err_code: "quota_exceeded" })), "storage_quota");
  assert.equal(faultOfFinding(finding("sentry.new_issue_events_per_day", { runtime: "worker", err_code: "fetch_failed" })), "worker_exception");
  assert.equal(faultOfFinding(finding("sentry.new_issue_events_per_day", { runtime: "worker", err_code: "http_503" })), "worker_5xx");
  assert.equal(faultOfFinding(finding("sentry.new_issue_events_per_day", { runtime: "worker", destination: "posthog" })), "posthog_down");
  // A GPU out-of-memory is not a session out-of-memory on the CPU.
  assert.equal(faultOfFinding(finding("sentry.issue_events_per_day", { stage: "model_session", err_code: "out_of_memory", backend: "webgpu" })), "gpu_out_of_memory");
  assert.equal(faultOfFinding(finding("sentry.issue_events_per_day", { stage: "model_session", err_code: "out_of_memory", backend: "wasm" })), "session_out_of_memory");
  assert.equal(faultOfFinding(finding("edge.discovery.server_errors_per_day", { runtime: "worker", err_code: "http_502" })), "worker_5xx");
  assert.equal(faultOfFinding(finding("mcp.tools_call.rejected_rate", { surface: "mcp", client: "openai" })), "mcp_invalid_params");
  assert.equal(faultOfFinding(finding("mcp.tools_call.error_rate", { surface: "mcp" })), "mcp_server_error");
  // A method the server does not answer is its own fault: a spec method it skips, or any other.
  assert.equal(faultOfFinding(finding("mcp.prompts_list.rejected_rate", { surface: "mcp", client: "cursor" })), "mcp_method_not_found");
  assert.equal(faultOfFinding(finding("mcp.unsupported.rejected_rate", { surface: "mcp" })), "mcp_method_not_found");
  assert.equal(faultOfFinding(finding("mcp.parse_error.rejected_rate", { surface: "mcp" })), "mcp_invalid_params");
  assert.equal(faultOfFinding(finding("mcp.other.rejected_rate", { surface: "mcp" })), "mcp_invalid_params");
  // Unknown patterns, improvements and other sources name nothing.
  assert.equal(faultOfFinding(finding("sentry.issue_events_per_day", { stage: "host", err_code: "host_timeout" })), null);
  assert.equal(faultOfFinding(finding("sentry.issue_events_per_day", { stage: "model_cache", err_code: "quota_exceeded" }, "improved")), null);
  assert.equal(faultOfFinding(finding("unfinished_rate", { tool: "voice" })), null);
});

test("merged causes keep the best source's cohort and drop a key two findings disagree on", () => {
  const edge = (client) => ({ fault: "mcp_invalid_params", stage: "mcp", cohort: { surface: "mcp", client }, source: "edge", evidence: [] });
  const [both] = mergeCauses([edge("openai"), edge("claude")]);
  assert.deepEqual(both.cohort, { surface: "mcp" });
  const sentry = causesFromFindings([finding("sentry.issue_events_per_day", { stage: "model_cache", err_code: "quota_exceeded", tool: "voice", host_app: "browser" })]);
  const posthog = { fault: "storage_quota", stage: "model_cache", cohort: { device_class: "iphone" }, source: "posthog", evidence: [] };
  const [one] = mergeCauses([...sentry, posthog]);
  assert.deepEqual(one.cohort, { device_class: "iphone" }, "Sentry adds evidence, not cohort keys, once PostHog named it");
  assert.deepEqual(one.sources, ["posthog", "sentry"]);
});

test("an MCP cause names the method the clients called, and unsupported for one outside the spec", () => {
  const [listed] = causesFromFindings([finding("mcp.prompts_list.rejected_rate", { surface: "mcp", client: "cursor" })]);
  assert.deepEqual([listed.fault, listed.cohort], ["mcp_method_not_found", { surface: "mcp", client: "cursor", method: "prompts_list" }]);
  const [other] = causesFromFindings([finding("mcp.unsupported.rejected_rate", { surface: "mcp" }, "new")]);
  assert.deepEqual([other.fault, other.cohort], ["mcp_method_not_found", { surface: "mcp", method: "unsupported" }]);
  for (const c of [listed, other]) for (const k of Object.keys(c.cohort)) assert.ok(COHORT_KEYS.includes(k), k);
});

test("a cause names the model variant, file and library where the fault concentrates", () => {
  const row = (fields, events) => ({ tool: "voice", model_id: "kokoro", backend: "wasm", host_app: "browser", surface: "web",
    browser: "safari", platform: "ios", model_rev: "kokoro-rev", runtime: "kokoro-js", model_variant: "compact", os_major: "18", major: "18",
    ...fields, events });
  // Every rejected compact file was the Q8 copy; most loads that tried one used it.
  const num = [row({ model_variant: "q8" }, 20)];
  const den = [row({ model_variant: "q8" }, 20), row({}, 180)];
  assert.deepEqual(concentratedCohort(num, den), { model_variant: "q8" });
  // One system version holds the failures and a third of the traffic.
  assert.deepEqual(concentratedCohort([row({ os_major: "26" }, 10)], [row({ os_major: "26" }, 100), row({}, 200)]), { os_major: "26" });
});

test("a cohort is named only where the fault concentrates and the traffic does not", () => {
  const row = (fields, events) => ({ tool: "voice", model_id: "kokoro", backend: "wasm", gpu_vendor: "none", host_app: "browser", client: "other",
    surface: "web", browser: "chrome", platform: "mac", device_class: "computer", app_build: "none", release: "abc1234", ...fields, events });
  const num = [row({ browser: "safari", platform: "ios", device_class: "iphone" }, 19), row({}, 1)];
  const den = [row({ browser: "safari", platform: "ios", device_class: "iphone" }, 300), row({}, 700)];
  // safari is 95% of the fault and 30% of the traffic; voice, wasm and the release are everyone.
  assert.deepEqual(concentratedCohort(num, den), { browser: "safari", platform: "ios", device_class: "iphone" });
  // Split evenly between the two groups: no dimension concentrates.
  assert.deepEqual(concentratedCohort([row({ browser: "safari", platform: "ios", device_class: "iphone" }, 10), row({}, 10)], den), {});
});

test("a storage failure the model cache swallows is reported as a recovered error with its code", async () => {
  const records = [];
  setTelemetrySink(r => records.push(r));
  const realCaches = globalThis.caches;
  globalThis.caches = { open: async () => ({ match: async () => undefined, delete: async () => true,
    put: async () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); } }) };
  try {
    const bytes = new Uint8Array([1, 2, 3]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const out = await cachedModel("https://example.com/model.bin", "sha256-" + btoa(String.fromCharCode(...digest)), 3, undefined,
      async () => bytes, "test-bucket", storageNote("kokoro", "weights"));
    assert.deepEqual([...out], [1, 2, 3], "the load goes on");
  } finally {
    globalThis.caches = realCaches;
    setTelemetrySink(null);
  }
  assert.equal(records.length, 1);
  assert.deepEqual([records[0].kind, records[0].model_id, records[0].stage, records[0].fields, records[0].err.code],
    ["error", "kokoro", "model_cache", { asset: "weights", fallback: true }, "quota_exceeded"]);
});

test("a lost device keeps the stage reported by the worker even with only Sentry evidence", () => {
  for (const stage of ["model_session", "model_infer", undefined]) {
    const [cause] = causesFromFindings([finding("sentry.issue_events_per_day", { err_code: "webgpu_device_lost", stage })]);
    assert.equal(cause.stage, stage ?? "run");
  }
});
