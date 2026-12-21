import test from "node:test";
import assert from "node:assert/strict";
import {
  performanceReport,
  TARGET_TOOLS,
  BACKENDS,
  TIMING_FIELDS,
} from "../scripts/analytics/performance.mjs";

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const at = (s) => new Date(Date.UTC(2026, 11, 14, 0, 0, s)).toISOString();

function finished(props = {}, overrides = {}) {
  const distinct_id = overrides.distinct_id ?? uuid();
  return {
    event: "td_run_finished",
    uuid: uuid(),
    distinct_id,
    timestamp: at(seq),
    properties: {
      tool: "voice",
      action: "ready",
      backend: "webgpu",
      warm: false,
      cache: false,
      distinct_id,
      ...props,
    },
    ...overrides,
  };
}

const findRow = (report, match) =>
  report.rows.find((r) => Object.entries(match).every(([k, v]) => r[k] === v));

test("aggregates p50, p95 and counts by tool, backend, warm and cache", () => {
  const voiceCold = Array.from({ length: 20 }, (_, i) =>
    finished({
      tool: "voice",
      backend: "webgpu",
      warm: false,
      cache: false,
      load_ms: (i + 1) * 100,
      download_ms: i < 5 ? (i + 1) * 50 : undefined,
      verify_ms: i < 5 ? (i + 1) * 10 : undefined,
      compute_ms: (i + 1) * 20,
      first_ms: (i + 1) * 120,
      ms: (i + 1) * 150,
    }),
  );
  const voiceCached = [
    finished({ tool: "voice", backend: undefined, warm: true, cache: true, ms: 4 }),
    finished({ tool: "voice", backend: undefined, warm: true, cache: true, ms: 8 }),
  ];
  const transcribeWarm = [
    finished({
      tool: "transcribe",
      backend: "wasm",
      warm: true,
      cache: undefined,
      compute_ms: 400,
      ms: 500,
      processed_ms: 10000,
    }),
    finished({
      tool: "transcribe",
      backend: "wasm",
      warm: true,
      cache: undefined,
      compute_ms: 600,
      ms: 700,
      processed_ms: 20000,
    }),
    finished({
      tool: "transcribe",
      backend: "wasm",
      warm: true,
      cache: undefined,
      compute_ms: 800,
      ms: 900,
      processed_ms: 30000,
    }),
  ];

  const report = performanceReport([...voiceCold, ...voiceCached, ...transcribeWarm]);
  assert.equal(report.rows.length, 3);
  assert.deepEqual(report.excluded, { invalid: 0, duplicate_events: 0, non_ready: 0, other_tools: 0 });

  const cold = findRow(report, { tool: "voice", backend: "webgpu", warm: false, cache: false });
  assert.equal(cold.runs, 20);
  assert.deepEqual(cold.timings.load_ms, { count: 20, p50: 1000, p95: 1900 });
  assert.deepEqual(cold.timings.download_ms, { count: 5, p50: 150, p95: 250 });
  assert.deepEqual(cold.timings.verify_ms, { count: 5, p50: 30, p95: 50 });
  assert.deepEqual(cold.timings.compute_ms, { count: 20, p50: 200, p95: 380 });
  assert.deepEqual(cold.timings.first_ms, { count: 20, p50: 1200, p95: 2280 });
  assert.deepEqual(cold.timings.ms, { count: 20, p50: 1500, p95: 2850 });
  assert.deepEqual(cold.timings.processed_ms, { count: 0, p50: null, p95: null });

  const cached = findRow(report, { tool: "voice", backend: null, warm: true, cache: true });
  assert.equal(cached.runs, 2);
  assert.deepEqual(cached.timings.ms, { count: 2, p50: 4, p95: 8 });
  for (const field of ["load_ms", "download_ms", "verify_ms", "compute_ms", "first_ms", "processed_ms"]) {
    assert.deepEqual(cached.timings[field], { count: 0, p50: null, p95: null });
  }

  const warmTx = findRow(report, { tool: "transcribe", backend: "wasm", warm: true, cache: null });
  assert.equal(warmTx.runs, 3);
  assert.deepEqual(warmTx.timings.load_ms, { count: 0, p50: null, p95: null });
  assert.deepEqual(warmTx.timings.first_ms, { count: 0, p50: null, p95: null });
  assert.deepEqual(warmTx.timings.compute_ms, { count: 3, p50: 600, p95: 800 });
  assert.deepEqual(warmTx.timings.ms, { count: 3, p50: 700, p95: 900 });
  assert.deepEqual(warmTx.timings.processed_ms, { count: 3, p50: 20000, p95: 30000 });
});

test("keeps zero timings distinct from missing and rejects out-of-range timings", () => {
  const report = performanceReport([
    finished({
      tool: "voice",
      backend: "other",
      warm: null,
      cache: null,
      load_ms: 0,
      download_ms: -5,
      verify_ms: 12.5,
      compute_ms: 86400000,
      first_ms: 86400001,
      ms: "100",
      processed_ms: Number.NaN,
    }),
  ]);
  assert.equal(report.rows.length, 1);
  const [row] = report.rows;
  assert.equal(row.backend, "other");
  assert.equal(row.warm, null);
  assert.equal(row.cache, null);
  assert.deepEqual(row.timings.load_ms, { count: 1, p50: 0, p95: 0 });
  assert.deepEqual(row.timings.compute_ms, { count: 1, p50: 86400000, p95: 86400000 });
  for (const field of ["download_ms", "verify_ms", "first_ms", "ms", "processed_ms"]) {
    assert.deepEqual(row.timings[field], { count: 0, p50: null, p95: null });
  }
});

test("deduplicates by uuid, ignores other events, and excludes non-ready and other tools", () => {
  const ok = finished({ tool: "transcribe", backend: "wasm", warm: false, cache: undefined, ms: 250 });
  const report = performanceReport([
    { event: "td_run_started", uuid: uuid(), distinct_id: uuid(), timestamp: at(1), properties: { tool: "voice" } },
    null,
    "garbage",
    ok,
    ok,
    finished({ tool: "voice", action: "failed", ms: 99999 }),
    finished({ tool: "voice", action: "timeout", ms: 45000 }),
    finished({ tool: "voice", action: "cancelled", ms: 5 }),
    finished({ tool: "transcribe", action: "empty", ms: 10 }),
    finished({ tool: "cutout", action: "ready", ms: 15 }),
  ]);

  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].runs, 1);
  assert.deepEqual(report.rows[0].timings.ms, { count: 1, p50: 250, p95: 250 });
  assert.deepEqual(report.excluded, {
    invalid: 0,
    duplicate_events: 1,
    non_ready: 4,
    other_tools: 1,
  });
});

test("enforces allowlists and leaks no ids, timestamps or raw strings", () => {
  const visit = uuid();
  const valid = finished(
    {
      tool: "voice",
      backend: "wasm",
      warm: true,
      cache: false,
      ms: 333,
      raw_text: "SECRET_TRANSCRIPT_CANARY",
      filename: "private-recording.wav",
      url: "https://secret.example/audio",
    },
    { distinct_id: visit },
  );
  const bad = [
    finished({ tool: "RAW_UNLISTED_TOOL" }),
    finished({ backend: "RAW_CUSTOM_GPU" }),
    finished({ warm: "yes-raw" }),
    finished({ cache: 1 }),
    finished({ action: "RAW_ACTION" }),
    finished({}, { timestamp: "not-a-timestamp" }),
    finished({}, { uuid: "" }),
    finished({}, { distinct_id: "" }),
    finished({ distinct_id: uuid() }, { distinct_id: visit }),
    { event: "td_run_finished", uuid: uuid(), distinct_id: visit, timestamp: at(99), properties: [] },
  ];

  const report = performanceReport([valid, ...bad]);
  assert.equal(report.rows.length, 1);
  assert.equal(report.excluded.invalid, bad.length);

  const json = JSON.stringify(report);
  for (const forbidden of [
    visit,
    valid.uuid,
    valid.timestamp,
    "SECRET_TRANSCRIPT_CANARY",
    "private-recording.wav",
    "https://secret.example/audio",
    "RAW_UNLISTED_TOOL",
    "RAW_CUSTOM_GPU",
    "yes-raw",
    "RAW_ACTION",
  ]) {
    assert.ok(!json.includes(forbidden), `output leaked ${forbidden}`);
  }

  const [row] = report.rows;
  assert.ok(TARGET_TOOLS.includes(row.tool));
  assert.ok(row.backend === null || BACKENDS.includes(row.backend));
  assert.ok(row.warm === null || typeof row.warm === "boolean");
  assert.ok(row.cache === null || typeof row.cache === "boolean");
  assert.deepEqual(Object.keys(row.timings), [...TIMING_FIELDS]);
});

test("sorts rows deterministically and tolerates non-array input", () => {
  const report = performanceReport([
    finished({ tool: "voice", backend: undefined, warm: undefined, cache: undefined, ms: 10 }),
    finished({ tool: "voice", backend: "webgpu", warm: true, cache: false, ms: 20 }),
    finished({ tool: "voice", backend: "webgpu", warm: false, cache: false, ms: 30 }),
    finished({ tool: "transcribe", backend: "wasm", warm: false, cache: undefined, ms: 40 }),
  ]);
  assert.deepEqual(
    report.rows.map((r) => [r.tool, r.backend, r.warm, r.cache]),
    [
      ["transcribe", "wasm", false, null],
      ["voice", "webgpu", false, false],
      ["voice", "webgpu", true, false],
      ["voice", null, null, null],
    ],
  );

  for (const empty of [null, undefined, "nope", 42, {}, []]) {
    assert.deepEqual(performanceReport(empty), {
      rows: [],
      excluded: { invalid: 0, duplicate_events: 0, non_ready: 0, other_tools: 0 },
    });
  }
});
