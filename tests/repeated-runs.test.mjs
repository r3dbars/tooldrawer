import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FLOWS,
  detectBottlenecks,
  formatMarkdownReport,
  median,
  summarizeFlow,
  validatePngOutput,
  validateWavOutput,
} from "../scripts/proof/repeated-report.mjs";
import { isLoopbackUrl, parseOptions } from "../scripts/proof/repeated-runs.mjs";

function makePng(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test("parseOptions enforces loopback-only base, valid flows, and >= 2 runs", () => {
  const defaults = parseOptions({});
  assert.equal(defaults.soundOff, false);
  assert.equal(parseOptions({ "sound-off": true }).soundOff, true);
  assert.deepEqual(defaults.flows, DEFAULT_FLOWS);
  assert.equal(defaults.runs, 3);
  assert.equal(isLoopbackUrl("http://127.0.0.1:57623"), true);
  assert.equal(isLoopbackUrl("https://tooldrawer.app"), false);
  assert.throws(() => parseOptions({ base: "https://tooldrawer.app" }), /loopback/);
  assert.throws(() => parseOptions({ runs: "1" }), />= 2/);
  assert.throws(() => parseOptions({ flows: "unknown-tool" }), /Unknown flow/);
});

test("PNG validation requires transparency and WAV validation rejects empty exports", () => {
  const pngOk = validatePngOutput(makePng(680, 440), { transparentRatio: 0.4, opaqueRatio: 0.5 }, { width: 680, height: 440 });
  assert.equal(pngOk.valid, true);
  const pngOpaque = validatePngOutput(makePng(680, 440), { transparentRatio: 0, opaqueRatio: 1 }, { width: 680, height: 440 });
  assert.equal(pngOpaque.valid, false);
  assert.equal(validateWavOutput(Buffer.alloc(0)).valid, false);

});

test("summarizeFlow and detectBottlenecks rank measured UI blocking, cold start, workers, and retained memory", () => {
  assert.equal(median([10, 30, 20]), 20);
  const snap = (heap, rss, gpu, workers, nested, urls, audio) => ({
    total_heap_mb: heap,
    renderer_mb: rss,
    gpu_mb: gpu,
    peak_total_mb: rss + gpu + 40,
    workers_top: workers,
    workers_nested: nested,
    total_wasm_mb: 16,
    page: { urls: { n: urls, mb: urls * 0.5 }, audio_contexts: { open: audio, created: audio, closed: 0 } },
  });
  const flowA = {
    id: "clean-audio",
    name: "Clean Up Audio",
    category: "audio",
    baseline: snap(20, 120, 30, 0, 0, 0, 0),
    runs: [
      { run: 1, phase: "cold", job_ms: 900, export_ms: 40, ui: { blocked_ms: 340, longest_task_ms: 190, max_raf_gap_ms: 210 }, export_ui: { blocked_ms: 10, longest_task_ms: 60 }, workers_created_delta: 0, output: { valid: true }, after: snap(30, 150, 30, 0, 0, 1, 1) },
      { run: 2, phase: "warm", job_ms: 320, export_ms: 35, ui: { blocked_ms: 140, longest_task_ms: 110, max_raf_gap_ms: 120 }, export_ui: { blocked_ms: 0, longest_task_ms: 20 }, workers_created_delta: 0, output: { valid: true }, after: snap(34, 155, 30, 0, 0, 1, 1) },
      { run: 3, phase: "warm", job_ms: 340, export_ms: 35, ui: { blocked_ms: 150, longest_task_ms: 115, max_raf_gap_ms: 125 }, export_ui: { blocked_ms: 0, longest_task_ms: 22 }, workers_created_delta: 0, output: { valid: true }, after: snap(36, 158, 30, 0, 0, 1, 1) },
    ],
    after_leave: snap(24, 130, 30, 0, 0, 0, 0),
  };
  const flowB = {
    id: "cutout",
    name: "Background Remover",
    category: "image",
    baseline: snap(25, 130, 40, 0, 0, 0, 0),
    runs: [
      { run: 1, phase: "cold", job_ms: 2400, export_ms: 80, ui: { blocked_ms: 40, longest_task_ms: 70, max_raf_gap_ms: 75 }, export_ui: { blocked_ms: 20, longest_task_ms: 65 }, workers_created_delta: 1, output: { valid: true }, after: snap(40, 200, 140, 1, 2, 1, 0) },
      { run: 2, phase: "warm", job_ms: 400, export_ms: 70, ui: { blocked_ms: 15, longest_task_ms: 55, max_raf_gap_ms: 60 }, export_ui: { blocked_ms: 10, longest_task_ms: 55 }, workers_created_delta: 0, output: { valid: true }, after: snap(44, 210, 150, 1, 2, 1, 0) },
      { run: 3, phase: "warm", job_ms: 420, export_ms: 75, ui: { blocked_ms: 18, longest_task_ms: 58, max_raf_gap_ms: 62 }, export_ui: { blocked_ms: 12, longest_task_ms: 58 }, workers_created_delta: 1, output: { valid: true }, after: snap(52, 230, 170, 2, 2, 2, 0) },
    ],
    after_leave: snap(48, 220, 160, 1, 2, 1, 0),
  };
  const summary = [summarizeFlow(flowA), summarizeFlow(flowB)];
  const bottlenecks = detectBottlenecks(summary);
  assert.equal(bottlenecks.find(b => b.kind === "ui_blocking").flow, "clean-audio");
  assert.equal(bottlenecks.find(b => b.kind === "cold_start_overhead").flow, "cutout");
  assert.equal(bottlenecks.find(b => b.kind === "worker_retention").flow, "cutout");
  assert.equal(bottlenecks.find(b => b.kind === "worker_retention").growth_across_warm, 1);
  assert.equal(bottlenecks.find(b => b.kind === "retained_memory").flow, "cutout");

  const md = formatMarkdownReport({
    timestamp: "2026-12-24T00:00:00.000Z",
    options: { flows: ["clean-audio", "cutout"], runs: 3, offWebgpu: false },
    integrity: { all_outputs_valid: true, page_errors: [], external_blocked: [], audit_events_count: 8 },
    summary,
    bottlenecks,
    flows: [flowA, flowB],
    download_cleanup: { matched: 2, pending: 2, remaining: 1, before: 3, after: 2, revocation_ms: [60001, null] },
  });
  assert.match(md, /Repeated-Runs One-Tab Performance Diagnostic/);
  assert.match(md, /Measured Bottlenecks/);
  assert.match(md, /Matched 2\/6 downloads.*2 pending at final exit, 1 still live/);
  assert.match(md, /3 at final exit, 2 at recheck.*60001, unobserved/);
});
