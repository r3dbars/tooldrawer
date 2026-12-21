import test from "node:test";
import assert from "node:assert/strict";
import { report } from "../../scripts/agent-report.mjs";
import { columns } from "../../scripts/analytics/export.mjs";
import { TIMING_FIELDS } from "../../scripts/analytics/performance.mjs";

// Synthetic pipe-delimited connector export: string cells, "(null)" for absent
// properties, "True"/"False" booleans and timings as strings, as the connector
// returns them. Everything goes through the production normalization path.
const RELEASE = "deadbeef";
let seq = 0;
const id = () => `0193c2a4-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
const stamp = (n) => `2026-12-13T10:${String(n % 60).padStart(2, "0")}:00.123000Z`;

function line(props) {
  const n = ++seq;
  const values = {
    uuid: props.uuid ?? id(),
    timestamp: stamp(n),
    distinct_id: `visit-${n}`,
    event: "td_run_finished",
    release: RELEASE,
    surface: "panel",
    action: "ready",
    ...props,
  };
  return columns.map((k) => (values[k] === undefined ? "(null)" : String(values[k]))).join("|");
}
const exportText = (lines) =>
  ["Warning: some properties are not in the taxonomy", columns.join("|"), ...lines].join("\n");

const empty = { count: 0, p50: null, p95: null };
const cold = { tool: "voice", backend: "webgpu", warm: "False", cache: "False" };

function fixture() {
  const a1 = line({ ...cold, load_ms: "0", ms: "1500.0", first_ms: "900", compute_ms: "300" });
  return {
    a1,
    lines: [
      // Cold WebGPU voice: zero, "0.0", missing, empty and fractional cells side by side.
      a1,
      line({ ...cold, load_ms: "(null)", ms: "2100", first_ms: "1100", compute_ms: "500" }),
      line({ ...cold, load_ms: "0.0", ms: "1800", compute_ms: "400" }),
      line({ ...cold, load_ms: "800", ms: "2400", first_ms: "1300", compute_ms: "0" }),
      line({ ...cold, load_ms: "1200", ms: "3000", first_ms: "1600", compute_ms: "600" }),
      line({ ...cold, load_ms: "", ms: "2700", first_ms: "1400" }),
      line({ ...cold, load_ms: "400", ms: "1650.5", first_ms: "1000", compute_ms: "200" }),
      // Warm cached voice: the model was already loaded, so load is a measured zero.
      ...["350", "420", "380"].map((ms) =>
        line({ tool: "voice", backend: "webgpu", warm: "True", cache: "True", load_ms: "0", ms }),
      ),
      // Warm WASM voice with no cache flag: load was never reported.
      ...["900", "600"].map((ms) => line({ tool: "voice", backend: "wasm", warm: "True", ms })),
      line({ tool: "transcribe", backend: "wasm", warm: "False", load_ms: "2500", ms: "8000", processed_ms: "60000.0" }),
      // Exclusions.
      line({ ...cold, action: "failed", load_ms: "0", ms: "99999" }),
      line({ tool: "cutout", backend: "wasm", warm: "False", ms: "50" }),
      line({ ...cold, release: "local", load_ms: "0", ms: "1" }),
    ],
  };
}

const row = (perf, tool, backend, warm, cache) =>
  perf.rows.find((r) => r.tool === tool && r.backend === backend && r.warm === warm && r.cache === cache);

test("connector timings reach performanceReport with zero load distinct from missing load", () => {
  const { a1, lines } = fixture();
  const out = report({ results: exportText([...lines, a1]) });
  const perf = out.performance;

  assert.equal(out.coverage.accepted, 15);
  assert.equal(out.coverage.skipped, 2, "duplicate uuid and local release are dropped before aggregation");
  assert.deepEqual(perf.excluded, { invalid: 0, duplicate_events: 0, non_ready: 1, other_tools: 1 });
  assert.deepEqual(
    perf.rows.map((r) => [r.tool, r.backend, r.warm, r.cache, r.runs]),
    [
      ["transcribe", "wasm", false, null, 1],
      ["voice", "wasm", true, null, 2],
      ["voice", "webgpu", false, false, 7],
      ["voice", "webgpu", true, true, 3],
    ],
  );

  const c = row(perf, "voice", "webgpu", false, false);
  assert.deepEqual(c.timings.load_ms, { count: 5, p50: 400, p95: 1200 }, '"0" and "0.0" count; "(null)" and "" do not');
  assert.deepEqual(c.timings.ms, { count: 6, p50: 2100, p95: 3000 }, '"1500.0" parses; "1650.5" is rejected');
  assert.deepEqual(c.timings.first_ms, { count: 6, p50: 1100, p95: 1600 });
  assert.deepEqual(c.timings.compute_ms, { count: 6, p50: 300, p95: 600 });

  const zeroLoad = row(perf, "voice", "webgpu", true, true);
  assert.deepEqual(zeroLoad.timings.load_ms, { count: 3, p50: 0, p95: 0 });
  assert.deepEqual(zeroLoad.timings.ms, { count: 3, p50: 380, p95: 420 });

  const missingLoad = row(perf, "voice", "wasm", true, null);
  assert.deepEqual(missingLoad.timings.load_ms, empty);
  assert.deepEqual(missingLoad.timings.ms, { count: 2, p50: 600, p95: 900 });

  const tx = row(perf, "transcribe", "wasm", false, null);
  assert.deepEqual(tx.timings.load_ms, { count: 1, p50: 2500, p95: 2500 });
  assert.deepEqual(tx.timings.ms, { count: 1, p50: 8000, p95: 8000 });
  assert.deepEqual(tx.timings.processed_ms, { count: 1, p50: 60000, p95: 60000 });

  for (const r of perf.rows) {
    assert.deepEqual(Object.keys(r.timings), [...TIMING_FIELDS]);
    for (const f of ["import_ms", "init_ms", "read_ms", "decode_ms", "blocked_ms", "download_ms", "verify_ms"])
      assert.deepEqual(r.timings[f], empty, `${r.tool}/${r.backend} ${f} was never exported`);
  }
});

test("every performance timing is in the export projection and row order does not change results", () => {
  for (const f of TIMING_FIELDS) assert.ok(columns.includes(f), `${f} is not exported, so it can never be aggregated`);

  const { lines } = fixture();
  const forward = report({ results: exportText(lines) }).performance;
  const reversed = report({ results: exportText([...lines].reverse()) }).performance;
  assert.deepEqual(reversed, forward);
  assert.ok(!JSON.stringify(forward).includes("visit-"), "no distinct ids in the report");
  assert.ok(!JSON.stringify(forward).includes("0193c2a4"), "no uuids in the report");
});
