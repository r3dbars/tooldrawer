// Output checks and measured comparisons for repeated-runs.mjs.
import { createHash } from "node:crypto";

export const DEFAULT_FLOWS = ["cutout", "clean-audio"];
export const FLOW_SPECS = {
  cutout: {
    id: "cutout",
    name: "Background Remover",
    category: "image",
    fixtures: [
      { path: "public/examples/daisy.png", width: 680, height: 440 },
    ],
  },
  "clean-audio": {
    id: "clean-audio",
    name: "Clean Up Audio",
    category: "audio",
    fixtures: [
      { path: "public/examples/original.mp3", durationS: 4.735 },
    ],
  },
};

const round1 = n => Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
const roundInt = n => Number.isFinite(n) ? Math.round(n) : null;

export function median(values) {
  const nums = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = nums.length >> 1;
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

// ---- Output validators (pure, tested independently) ----

export function validatePngOutput(bytes, rgbaStats, expectedSize = {}) {
  const reasons = [];
  if (!(bytes instanceof Uint8Array) || bytes.length < 32) {
    return { valid: false, reasons: ["PNG output missing or truncated"], bytes: bytes?.length ?? 0 };
  }
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = buf.subarray(0, 8).toString("hex");
  if (sig !== "89504e470d0a1a0a") reasons.push("invalid PNG signature");
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!(width > 0 && height > 0)) reasons.push("zero PNG dimensions");
  if (expectedSize.width && width !== expectedSize.width) reasons.push(`width ${width} != ${expectedSize.width}`);
  if (expectedSize.height && height !== expectedSize.height) reasons.push(`height ${height} != ${expectedSize.height}`);
  const transparentRatio = rgbaStats?.transparentRatio ?? 0;
  const opaqueRatio = rgbaStats?.opaqueRatio ?? 0;
  if (!(transparentRatio > 0.05)) reasons.push(`transparent ratio too low (${round1(transparentRatio * 100)}%)`);
  if (!(opaqueRatio > 0.05)) reasons.push(`opaque subject ratio too low (${round1(opaqueRatio * 100)}%)`);
  return {
    valid: reasons.length === 0,
    reasons,
    bytes: buf.length,
    width,
    height,
    transparent_ratio: +transparentRatio.toFixed(4),
    opaque_ratio: +opaqueRatio.toFixed(4),
    sha256: createHash("sha256").update(buf).digest("hex").slice(0, 12),
  };
}

export function validateWavOutput(bytes, expectedDurationS = null) {
  const reasons = [];
  if (!(bytes instanceof Uint8Array) || bytes.length < 48) {
    return { valid: false, reasons: ["WAV output missing or truncated"], bytes: bytes?.length ?? 0 };
  }
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    reasons.push("invalid RIFF/WAVE header");
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize !== buf.length - 8) reasons.push(`RIFF size ${riffSize} != ${buf.length - 8}`);
  const format = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const byteRate = buf.readUInt32LE(28);
  const bitsPerSample = buf.readUInt16LE(34);
  const dataSize = buf.readUInt32LE(40);
  if (buf.toString("ascii", 12, 16) !== "fmt " || buf.toString("ascii", 36, 40) !== "data") reasons.push("missing PCM chunks");
  if (sampleRate !== 48000 || channels !== 1 || byteRate !== sampleRate * 2 || dataSize % 2) reasons.push("invalid clean audio format");
  if (format !== 1) reasons.push(`non-PCM format ${format}`);
  if (bitsPerSample !== 16) reasons.push(`expected 16-bit PCM, got ${bitsPerSample}`);
  if (dataSize !== buf.length - 44) reasons.push(`data chunk ${dataSize} != ${buf.length - 44}`);
  const samples = Math.floor((buf.length - 44) / 2);
  let sumSq = 0;
  for (let i = 44; i + 1 < buf.length; i += 2) {
    const s = buf.readInt16LE(i) / 32768;
    sumSq += s * s;
  }
  const rms = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
  const durationS = byteRate > 0 ? (buf.length - 44) / byteRate : 0;
  if (!(rms > 0.001)) reasons.push(`silent WAV (rms=${rms.toFixed(5)})`);
  if (!(durationS > 1.0)) reasons.push(`too short (${durationS.toFixed(2)}s)`);
  if (expectedDurationS && Math.abs(durationS - expectedDurationS) > 0.5) {
    reasons.push(`duration ${durationS.toFixed(2)}s differs from ${expectedDurationS.toFixed(2)}s`);
  }
  return {
    valid: reasons.length === 0,
    reasons,
    bytes: buf.length,
    channels,
    sample_rate: sampleRate,
    duration_s: +durationS.toFixed(3),
    rms: +rms.toFixed(5),
    sha256: createHash("sha256").update(buf).digest("hex").slice(0, 12),
  };
}

export function summarizeFlow(flow) {
  const runs = flow.runs || [];
  const cold = runs[0] ?? null;
  const warm = runs.slice(1);
  const warmMs = warm.map(r => r.job_ms);
  const warmMed = median(warmMs);
  const coldMs = cold?.job_ms ?? null;
  const exportMed = median(runs.map(r => r.export_ms));
  const warmBlockedMed = median(warm.map(r => r.ui?.blocked_ms));
  const maxBlocked = Math.max(0, ...runs.map(r => r.ui?.blocked_ms ?? 0));
  const maxLongestTask = Math.max(0, ...runs.map(r => r.ui?.longest_task_ms ?? 0));
  const maxRafGap = Math.max(0, ...runs.map(r => r.ui?.max_raf_gap_ms ?? 0));
  const exportMaxBlocked = Math.max(0, ...runs.map(r => r.export_ui?.blocked_ms ?? 0));
  const exportMaxTask = Math.max(0, ...runs.map(r => r.export_ui?.longest_task_ms ?? 0));

  const baseSnap = flow.baseline;
  const firstWarmSnap = warm[0]?.after ?? cold?.after;
  const lastWarmSnap = warm.at(-1)?.after ?? cold?.after;
  const leaveSnap = flow.after_leave;

  const workersAfterCold = cold?.after?.workers_top ?? 0;
  const workersAfterFirstWarm = firstWarmSnap?.workers_top ?? 0;
  const workersAfterLastWarm = lastWarmSnap?.workers_top ?? 0;
  const workersAfterWarmMax = Math.max(0, ...warm.map(r => r.after?.workers_top ?? 0));
  const workersAfterLeave = leaveSnap?.workers_top ?? 0;
  const nestedAfterLeave = leaveSnap?.workers_nested ?? 0;
  const workerGrowthWarm = workersAfterLastWarm - workersAfterFirstWarm;
  const workersCreated = runs.reduce((s, r) => s + (r.workers_created_delta ?? 0), 0);

  const delta = (a, b) => (Number.isFinite(a) && Number.isFinite(b)) ? round1(a - b) : null;
  const footprint = snap => (Number.isFinite(snap?.renderer_mb) && Number.isFinite(snap?.gpu_mb))
    ? snap.renderer_mb + snap.gpu_mb : null;

  const warmHeapDelta = delta(lastWarmSnap?.total_heap_mb, firstWarmSnap?.total_heap_mb);
  const leaveHeapDelta = delta(leaveSnap?.total_heap_mb, baseSnap?.total_heap_mb);
  const warmFootprintDelta = delta(footprint(lastWarmSnap), footprint(firstWarmSnap));
  const leaveFootprintDelta = delta(footprint(leaveSnap), footprint(baseSnap));
  const peakFootprint = Math.max(0, ...runs.map(r => r.after?.peak_total_mb ?? 0)) || null;
  const urlsAfterLastWarm = lastWarmSnap?.page?.urls?.n ?? 0;
  const urlsAfterLeave = leaveSnap?.page?.urls?.n ?? 0;
  const audioOpenAfterLeave = leaveSnap?.page?.audio_contexts?.open ?? 0;
  const wasmAfterLeave = leaveSnap?.total_wasm_mb ?? 0;

  return {
    id: flow.id,
    name: flow.name,
    category: flow.category,
    total_runs: runs.length,
    valid_runs: runs.filter(r => r.output?.valid === true).length,
    all_outputs_valid: runs.length > 0 && runs.every(r => r.output?.valid === true),
    cold_ms: roundInt(coldMs),
    warm_median_ms: roundInt(warmMed),
    warm_min_ms: warmMs.length ? roundInt(Math.min(...warmMs)) : null,
    warm_max_ms: warmMs.length ? roundInt(Math.max(...warmMs)) : null,
    cold_overhead_ms: (Number.isFinite(coldMs) && Number.isFinite(warmMed)) ? roundInt(coldMs - warmMed) : null,
    warm_speedup: (Number.isFinite(coldMs) && Number.isFinite(warmMed) && warmMed > 0) ? +(coldMs / warmMed).toFixed(2) : null,
    warm_drift_ms: warmMs.length >= 2 ? roundInt(warmMs.at(-1) - warmMs[0]) : null,
    export_median_ms: roundInt(exportMed),
    cold_blocked_ms: roundInt(cold?.ui?.blocked_ms ?? 0),
    warm_blocked_median_ms: roundInt(warmBlockedMed ?? 0),
    max_blocked_ms: roundInt(maxBlocked),
    max_longest_task_ms: roundInt(maxLongestTask),
    max_raf_gap_ms: roundInt(maxRafGap),
    export_max_blocked_ms: roundInt(exportMaxBlocked),
    export_max_task_ms: roundInt(exportMaxTask),
    workers_created_total: workersCreated,
    workers_after_cold: workersAfterCold,
    workers_after_warm_max: workersAfterWarmMax,
    workers_after_last_warm: workersAfterLastWarm,
    workers_after_leave: workersAfterLeave,
    nested_threads_after_leave: nestedAfterLeave,
    worker_growth_across_warm: workerGrowthWarm,
    baseline_heap_mb: round1(baseSnap?.total_heap_mb),
    post_cold_heap_mb: round1(cold?.after?.total_heap_mb),
    post_last_warm_heap_mb: round1(lastWarmSnap?.total_heap_mb),
    post_leave_heap_mb: round1(leaveSnap?.total_heap_mb),
    warm_heap_delta_mb: warmHeapDelta,
    leave_heap_delta_mb: leaveHeapDelta,
    warm_footprint_delta_mb: warmFootprintDelta,
    leave_footprint_delta_mb: leaveFootprintDelta,
    peak_footprint_mb: roundInt(peakFootprint),
    urls_after_last_warm: urlsAfterLastWarm,
    urls_after_leave: urlsAfterLeave,
    audio_contexts_open_after_leave: audioOpenAfterLeave,
    wasm_mb_after_leave: round1(wasmAfterLeave),
    backend: runs.at(-1)?.backend ?? cold?.backend ?? null,
  };
}

export function detectBottlenecks(summaries) {
  const list = [];
  if (!summaries.length) return list;

  // 1. Main-thread UI blocking hotspots (ranked by longest single task & blocked ms).
  const byBlocking = [...summaries].sort((a, b) =>
    (b.max_blocked_ms + b.export_max_blocked_ms) - (a.max_blocked_ms + a.export_max_blocked_ms) ||
    b.max_longest_task_ms - a.max_longest_task_ms);
  const topBlock = byBlocking[0];
  if (topBlock && (topBlock.max_blocked_ms > 0 || topBlock.export_max_blocked_ms > 0 || topBlock.max_longest_task_ms >= 50)) {
    list.push({
      kind: "ui_blocking",
      flow: topBlock.id,
      metric_ms: Math.max(topBlock.max_blocked_ms, topBlock.export_max_blocked_ms, topBlock.max_longest_task_ms),
      detail: `${topBlock.id} had the largest main-thread UI stall: up to ${topBlock.max_blocked_ms} ms blocked during job (longest task ${topBlock.max_longest_task_ms} ms, max rAF gap ${topBlock.max_raf_gap_ms} ms) and ${topBlock.export_max_blocked_ms} ms blocked during export (longest ${topBlock.export_max_task_ms} ms).`,
      ranking: byBlocking.map(s => ({
        flow: s.id,
        job_blocked_ms: s.max_blocked_ms,
        longest_task_ms: s.max_longest_task_ms,
        max_raf_gap_ms: s.max_raf_gap_ms,
        export_blocked_ms: s.export_max_blocked_ms,
      })),
    });
  }

  // 2. Cold-start overhead vs warm steady-state.
  const byCold = [...summaries].filter(s => Number.isFinite(s.cold_overhead_ms)).sort((a, b) => b.cold_overhead_ms - a.cold_overhead_ms);
  const topCold = byCold[0];
  if (topCold?.cold_overhead_ms > 0) {
    list.push({
      kind: "cold_start_overhead",
      flow: topCold.id,
      metric_ms: topCold.cold_overhead_ms,
      detail: `${topCold.id} had the largest cold-start overhead: cold ${topCold.cold_ms} ms vs warm median ${topCold.warm_median_ms} ms (+${topCold.cold_overhead_ms} ms, ${topCold.warm_speedup}x warm speedup).`,
      ranking: byCold.map(s => ({
        flow: s.id,
        cold_ms: s.cold_ms,
        warm_median_ms: s.warm_median_ms,
        cold_overhead_ms: s.cold_overhead_ms,
        warm_speedup: s.warm_speedup,
      })),
    });
  }

  // 3. Slowest warm steady-state & export time.
  const byWarm = [...summaries].filter(s => Number.isFinite(s.warm_median_ms)).sort((a, b) => b.warm_median_ms - a.warm_median_ms);
  if (byWarm[0]) {
    const s = byWarm[0];
    list.push({
      kind: "warm_steady_state",
      flow: s.id,
      metric_ms: s.warm_median_ms,
      detail: `${s.id} had the slowest warm repeat: median ${s.warm_median_ms} ms (range ${s.warm_min_ms}-${s.warm_max_ms} ms, export median ${s.export_median_ms} ms, drift ${s.warm_drift_ms ?? 0} ms).`,
      ranking: byWarm.map(x => ({
        flow: x.id,
        warm_median_ms: x.warm_median_ms,
        warm_drift_ms: x.warm_drift_ms,
        export_median_ms: x.export_median_ms,
      })),
    });
  }

  // 4. Worker lifecycle / leaks across warm repeats and after leaving a tool.
  const workerSignals = summaries.filter(s => s.worker_growth_across_warm > 0 || s.workers_after_leave > 0 || s.nested_threads_after_leave > 0);
  if (workerSignals.length) {
    const sorted = [...workerSignals].sort((a, b) =>
      b.worker_growth_across_warm - a.worker_growth_across_warm ||
      (b.workers_after_leave + b.nested_threads_after_leave) - (a.workers_after_leave + a.nested_threads_after_leave));
    const top = sorted[0];
    list.push({
      kind: "worker_retention",
      flow: top.id,
      growth_across_warm: top.worker_growth_across_warm,
      workers_after_leave: top.workers_after_leave,
      nested_after_leave: top.nested_threads_after_leave,
      detail: `${top.id} retained ${top.workers_after_leave} top-level worker(s) and ${top.nested_threads_after_leave} nested WASM thread(s) after leaving the tool (warm run worker delta: ${top.worker_growth_across_warm >= 0 ? "+" : ""}${top.worker_growth_across_warm}, total created: ${top.workers_created_total}).`,
      flows: sorted.map(s => ({
        flow: s.id,
        created: s.workers_created_total,
        warm_growth: s.worker_growth_across_warm,
        after_last_warm: s.workers_after_last_warm,
        after_leave: s.workers_after_leave,
        nested_after_leave: s.nested_threads_after_leave,
      })),
    });
  }

  // 5. Retained memory & resource handles (heap, footprint, object URLs, AudioContexts, WASM).
  const byMem = [...summaries].sort((a, b) =>
    ((b.leave_footprint_delta_mb ?? b.leave_heap_delta_mb ?? 0) - (a.leave_footprint_delta_mb ?? a.leave_heap_delta_mb ?? 0)));
  const topMem = byMem[0];
  if (topMem && (topMem.leave_footprint_delta_mb ?? topMem.leave_heap_delta_mb) > 0) {
    list.push({
      kind: "retained_memory",
      flow: topMem.id,
      leave_heap_delta_mb: topMem.leave_heap_delta_mb,
      leave_footprint_delta_mb: topMem.leave_footprint_delta_mb,
      peak_footprint_mb: topMem.peak_footprint_mb,
      detail: `${topMem.id} retained the most memory after leaving: JS heap delta ${topMem.leave_heap_delta_mb ?? "n/a"} MB (warm delta ${topMem.warm_heap_delta_mb ?? "n/a"} MB), OS footprint delta ${topMem.leave_footprint_delta_mb ?? "n/a"} MB (peak ${topMem.peak_footprint_mb ?? "n/a"} MB), page URLs at exit ${topMem.urls_after_leave}, open AudioContexts ${topMem.audio_contexts_open_after_leave}, WASM ${topMem.wasm_mb_after_leave} MB.`,
      ranking: byMem.map(s => ({
        flow: s.id,
        warm_heap_delta_mb: s.warm_heap_delta_mb,
        leave_heap_delta_mb: s.leave_heap_delta_mb,
        warm_footprint_delta_mb: s.warm_footprint_delta_mb,
        leave_footprint_delta_mb: s.leave_footprint_delta_mb,
        peak_footprint_mb: s.peak_footprint_mb,
        urls_after_leave: s.urls_after_leave,
        audio_contexts_open: s.audio_contexts_open_after_leave,
        wasm_mb_after_leave: s.wasm_mb_after_leave,
      })),
    });
  }

  return list;
}

export function formatMarkdownReport(report) {
  const lines = [
    "# Repeated-Runs One-Tab Performance Diagnostic",
    "",
    `- Generated: ${report.timestamp}`,
    `- Flows: ${report.options.flows.join(", ")} (${report.options.runs} runs/flow in one tab)`,
    `- UI sound effects: ${report.options.soundOff ? "off" : "site default"}`,
    `- WebGPU: ${report.options.offWebgpu ? "disabled (--off-webgpu)" : "browser default"}`,
    `- Integrity: valid_outputs=${report.integrity.all_outputs_valid}, page_errors=${report.integrity.page_errors.length}, unexpected_external_requests=${report.integrity.external_blocked.length}, audit_events_captured=${report.integrity.audit_events_count}`,
    "",
    "Cold includes opening the tool in the drawer. Warm starts after reset. JSON also records file-to-ready time.",
    "Blocked time sums the portion of each main-thread task over 50 ms. Worker retention is a signal, not proof of a leak.",
    "Memory compares the same idle panel before and after each flow. Footprint covers renderer and GPU processes on macOS.",
    "",
    "## Cold vs Warm & Blocked UI Time",
    "",
    "| Flow | Valid | Cold (ms) | Warm med (ms) | Warm range (ms) | Speedup | Export med (ms) | Max UI blocked (ms) | Longest task (ms) | Max rAF gap (ms) | Export blocked (ms) |",
    "| --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const s of report.summary) {
    lines.push(`| ${s.id} | ${s.valid_runs}/${s.total_runs} | ${s.cold_ms ?? "-"} | ${s.warm_median_ms ?? "-"} | ${s.warm_min_ms ?? "-"}-${s.warm_max_ms ?? "-"} | ${s.warm_speedup ?? "-"}x | ${s.export_median_ms ?? "-"} | ${s.max_blocked_ms} | ${s.max_longest_task_ms} | ${s.max_raf_gap_ms} | ${s.export_max_blocked_ms} |`);
  }
  lines.push(
    "",
    "## Workers & Retained Memory (Post-GC)",
    "",
    "| Flow | Created | Warm growth | Live after leave (top+threads) | Warm heap Δ (MB) | Leave heap Δ (MB) | Leave footprint Δ (MB) | Peak footprint (MB) | Page URLs at exit (cumulative) | AudioCtx open | WASM left (MB) |",
    "| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const s of report.summary) {
    lines.push(`| ${s.id} | ${s.workers_created_total} | ${s.worker_growth_across_warm} | ${s.workers_after_leave}+${s.nested_threads_after_leave} | ${s.warm_heap_delta_mb ?? "-"} | ${s.leave_heap_delta_mb ?? "-"} | ${s.leave_footprint_delta_mb ?? "-"} | ${s.peak_footprint_mb ?? "-"} | ${s.urls_after_leave} | ${s.audio_contexts_open_after_leave} | ${s.wasm_mb_after_leave} |`);
  }
  const cleanup = report.download_cleanup;
  if (cleanup) {
    const expected = report.options.flows.length * report.options.runs;
    lines.push("", "## Browser download cleanup", "",
      `Matched ${cleanup.matched}/${expected} downloads to page object URLs. ${cleanup.pending} pending at final exit, ${cleanup.remaining} still live after the save grace period.`,
      `Page URLs: ${cleanup.before} at final exit, ${cleanup.after} at recheck. Click to revocation (ms): ${cleanup.revocation_ms.map(ms => ms ?? "unobserved").join(", ") || "unobserved"}.`);
  }
  lines.push("", "## Measured Bottlenecks", "");
  for (const b of report.bottlenecks) {
    lines.push(`- **${b.kind}** (${b.flow}): ${b.detail}`);
  }
  if (!report.integrity.all_outputs_valid || report.integrity.page_errors.length || report.integrity.external_blocked.length) {
    lines.push("", "## Integrity Findings", "");
    if (report.integrity.page_errors.length) lines.push(`- Page errors: ${JSON.stringify(report.integrity.page_errors)}`);
    if (report.integrity.external_blocked.length) lines.push(`- Blocked external requests: ${JSON.stringify(report.integrity.external_blocked)}`);
    for (const f of report.flows) {
      for (const r of f.runs) {
        if (!r.output?.valid) lines.push(`- Invalid output in ${f.id} run ${r.run}: ${JSON.stringify(r.output?.reasons)}`);
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}
