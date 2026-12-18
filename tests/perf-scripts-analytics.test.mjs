import test from "node:test";
import assert from "node:assert/strict";
import { analyzePcm16, DEFAULTS } from "../scripts/voice-wav.mjs";
import { errors, maskScores, snr, noisy, cleanupScores, audioStats } from "../scripts/bench/metrics.mjs";
import { parseIsoTimestamp, qselect } from "../scripts/analytics/journeys.mjs";
import { columns, connectorRows, normalizeProperties } from "../scripts/analytics/export.mjs";
import { report } from "../scripts/agent-report.mjs";
import { handoffs } from "../scripts/analytics/handoffs.mjs";
import { regressions } from "../scripts/analytics/regressions.mjs";
import { scoreRuns } from "../scripts/analytics/runs.mjs";
import { experiments } from "../scripts/analytics/experiments.mjs";
import { voiceOutcomes } from "../scripts/analytics/voice-outcomes.mjs";
import { voiceLatency } from "../scripts/analytics/voice-latency.mjs";
import { voiceCoverage } from "../scripts/analytics/voice-coverage.mjs";
import { panelVersions, voiceSummary } from "../scripts/analytics/voice.mjs";

function makeRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Naive reference oracle for analyzePcm16 using per-sample DataView reads.
function oracleAnalyzePcm16(view, rate, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const round = (n, d = 4) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
  const db = (amp) => round(20 * Math.log10(amp), 2);
  const n = view.byteLength >> 1, win = Math.max(1, Math.round(rate / 100));
  const floor = 32768 * 10 ** (o.floor_db / 20);
  let peak = 0, sumSq = 0, fullScale = 0, run = 0, clipRuns = 0, longestClip = 0;
  let windows = 0, silentWindows = 0, firstLoud = -1, lastLoud = -1, gap = 0, longestGap = 0, winPeak = 0;
  for (let i = 0; i < n; i++) {
    const s = view.getInt16(i * 2, true), a = Math.abs(s);
    if (a > peak) peak = a;
    if (a > winPeak) winPeak = a;
    sumSq += s * s;
    if (s >= 32767 || s <= -32767) {
      fullScale++;
      if (++run === o.clip_run) clipRuns++;
      if (run > longestClip) longestClip = run;
    } else run = 0;
    if ((i + 1) % win === 0 || i === n - 1) {
      windows++;
      if (winPeak < floor) { silentWindows++; gap++; }
      else {
        if (firstLoud < 0) firstLoud = windows - 1;
        else if (gap > longestGap) longestGap = gap;
        lastLoud = windows - 1;
        gap = 0;
      }
      winPeak = 0;
    }
  }
  const duration = n / rate;
  const tailStart = Math.max(0, n - win);
  let endPeak = 0;
  for (let i = tailStart; i < n; i++) endPeak = Math.max(endPeak, Math.abs(view.getInt16(i * 2, true)));
  const lead = firstLoud < 0 ? duration : Math.min(duration, firstLoud * win / rate);
  const tail = lastLoud < 0 ? duration : Math.max(0, duration - (lastLoud + 1) * win / rate);
  return {
    levels: {
      peak_dbfs: db(peak / 32768),
      rms_dbfs: n ? db(Math.sqrt(sumSq / n) / 32768) : null,
      silent_fraction: windows ? round(silentWindows / windows) : null,
    },
    silence: { lead_s: round(lead, 3), longest_gap_s: round(longestGap * win / rate, 3) },
    clipping: { full_scale_samples: fullScale, clipped_runs: clipRuns, longest_run: longestClip },
    tail: { tail_s: round(tail, 3), end_peak_dbfs: db(endPeak / 32768) },
  };
}

test("voice-wav analyzePcm16 matches per-sample oracle for aligned, unaligned, boundary clips and odd lengths", () => {
  const rate = 24000;
  const win = 240; // 10ms
  const cases = [
    new Int16Array(0),
    new Int16Array([0]),
    new Int16Array([-32768]),
    new Int16Array([32767, -32767, 32767]),
    (() => {
      // Odd sample count (non-multiple of win), clip spanning window boundary,
      // near-clip (run=2) cut off by next clean window, and loud tail partial window.
      const pcm = new Int16Array(win * 7 + 37);
      for (let i = win; i < win * 3; i++) pcm[i] = Math.round(Math.sin(i * 0.1) * 14000);
      // Clipping run of 4 spanning boundary between window 1 and window 2
      pcm[win * 2 - 2] = 32767;
      pcm[win * 2 - 1] = -32768;
      pcm[win * 2] = 32767;
      pcm[win * 2 + 1] = -32767;
      // Run of 2 at end of window 2 followed by clean window 3 (must reset run)
      pcm[win * 3 - 2] = 32767;
      pcm[win * 3 - 1] = 32767;
      // Window 5 loud, window 6 silent, partial tail loud
      for (let i = win * 5; i < win * 6; i++) pcm[i] = 10000;
      pcm[pcm.length - 5] = -20000;
      return pcm;
    })(),
  ];

  for (const pcm of cases) {
    const rawBytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    // Even-aligned view (Int16Array fast path)
    const aligned = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    // Odd-aligned view (Uint8Array fallback path)
    const padded = new Uint8Array(rawBytes.byteLength + 1);
    padded.set(rawBytes, 1);
    const unaligned = new DataView(padded.buffer, 1, rawBytes.byteLength);

    const expected = oracleAnalyzePcm16(aligned, rate);
    assert.deepEqual(analyzePcm16(aligned, rate), expected);
    assert.deepEqual(analyzePcm16(unaligned, rate), expected);
  }
});

// Naive O(m*n) Levenshtein oracle for fuzz-checking Myers bit-parallel edit distance.
function oracleLevenshtein(a, b) {
  const row = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (const token of b) {
    let prev = row[0]++;
    for (let i = 1; i <= a.length; i++) {
      const next = row[i];
      row[i] = Math.min(prev + Number(a[i - 1] !== token), next + 1, row[i - 1] + 1);
      prev = next;
    }
  }
  return row.at(-1);
}

test("bench/metrics errors() bit-parallel Myers matches naive DP across word boundaries and Unicode", () => {
  const rng = makeRng(2026);
  const lengths = [1, 2, 15, 31, 32, 33, 63, 64, 65, 95, 96, 97, 130];
  const alphabet = ["a", "b", "c", "d", "e", "é", "🎉", "李"];

  // Char mode across word-size boundaries (32, 64, 96, 128) including astral code points
  for (const m of lengths) {
    for (let trial = 0; trial < 4; trial++) {
      const n = Math.max(0, m + Math.floor(rng() * 19) - 9);
      const aArr = Array.from({ length: m }, () => alphabet[Math.floor(rng() * alphabet.length)]);
      const bArr = Array.from({ length: n }, () => alphabet[Math.floor(rng() * alphabet.length)]);
      const refStr = aArr.join("");
      const actStr = bArr.join("");
      const expectedEdits = oracleLevenshtein(aArr, bArr);
      const got = errors(refStr, actStr, "char");
      assert.equal(got.count, m);
      assert.equal(got.edits, expectedEdits, `char mismatch m=${m} n=${n}`);
      assert.equal(got.rate, expectedEdits / m);
    }
  }

  // Word mode across word-size boundaries with numeral normalization
  const vocab = ["alpha", "beta", "gamma", "delta", "12", "twelve", "3", "three", "zeta", "omega"];
  for (const m of [1, 31, 32, 33, 64, 65, 100]) {
    for (let trial = 0; trial < 4; trial++) {
      const n = Math.max(0, m + Math.floor(rng() * 15) - 7);
      const refWords = Array.from({ length: m }, () => vocab[Math.floor(rng() * vocab.length)]);
      const actWords = Array.from({ length: n }, () => vocab[Math.floor(rng() * vocab.length)]);
      const norm = (arr) => arr.map((w) => (w === "12" ? "twelve" : w === "3" ? "three" : w));
      const expectedEdits = oracleLevenshtein(norm(refWords), norm(actWords));
      const got = errors(refWords.join(" "), actWords.join(" "), "word");
      assert.equal(got.count, m);
      assert.equal(got.edits, expectedEdits, `word mismatch m=${m} n=${n}`);
    }
  }
});

test("bench/metrics maskScores, noisy, audioStats and cleanupScores preserve exact numeric parity", () => {
  const rng = makeRng(77);
  const len = 1027; // non-multiple of 4
  const u8Ref = new Uint8Array(len);
  const u8Act = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    u8Ref[i] = Math.floor(rng() * 256);
    u8Act[i] = Math.floor(rng() * 256);
  }
  assert.deepEqual(maskScores(u8Ref, u8Act), maskScores(Array.from(u8Ref), Array.from(u8Act)));

  const clean = new Float32Array(4800);
  for (let i = 0; i < clean.length; i++) clean[i] = Math.sin(i * 0.07) * 0.3;
  const mix = noisy(clean, 10);
  const delayed2 = new Float32Array(clean.length);
  delayed2.set(clean.subarray(0, -960), 960);

  const c = cleanupScores(clean, mix, delayed2, 480);
  const ref = clean.subarray(0, clean.length - 960);
  assert.equal(c.inputDb, snr(clean, mix));
  assert.equal(c.outputDb, snr(clean, delayed2));
  assert.equal(c.lagSamples, 960);
  assert.equal(c.alignedDb, snr(ref, delayed2.subarray(960, 960 + ref.length)));
  assert.equal(c.alignedGainDb, c.alignedDb - snr(ref, mix.subarray(0, ref.length)));
  assert.throws(() => cleanupScores(new Float32Array(960).fill(0.1), new Float32Array(960).fill(0.1), new Float32Array(960).fill(0.1), 480), /Too short for alignment/);
  assert.throws(() => cleanupScores(new Float32Array(960), new Float32Array(960), new Float32Array(960), 480), /Invalid audio pair/);
  assert.ok(audioStats(clean, 48000).rms > 0);
});

test("parseIsoTimestamp matches Date.parse across every Gregorian day 2000-2035 and edge formats", () => {
  const startDay = Date.UTC(2000, 0, 1);
  const endDay = Date.UTC(2036, 0, 1);
  for (let ms = startDay; ms < endDay; ms += 86400000) {
    const iso = new Date(ms + 45296789).toISOString();
    assert.equal(parseIsoTimestamp(iso), Date.parse(iso), iso);
  }
  const edgeStrings = [
    "2026-12-14T20:00:00Z",
    "2026-12-14T20:00:00.000Z",
    "2026-12-14 20:00:01.123456+00:00",
    "2026-02-29T00:00:00Z", // invalid leap day rolls over in Date.parse
    "2024-02-29T23:59:59.999Z",
    "2026-12-14T20:00:00-06:00",
    "1969-12-31T23:59:59.999Z",
    "not-a-timestamp",
    "",
  ];
  for (const s of edgeStrings) {
    const got = parseIsoTimestamp(s);
    const exp = Date.parse(s);
    assert.equal(Number.isNaN(got), Number.isNaN(exp), s);
    if (!Number.isNaN(exp)) assert.equal(got, exp, s);
  }
});

test("qselect matches sorted order statistics across random and adversarial arrays", () => {
  const rng = makeRng(9001);
  const datasets = [
    [42],
    [2, 1],
    [5, 5, 5, 5, 5],
    Array.from({ length: 100 }, (_, i) => 100 - i),
    Array.from({ length: 257 }, () => Math.floor(rng() * 10)),
    Array.from({ length: 500 }, () => Math.floor(rng() * 100000)),
  ];
  for (const data of datasets) {
    const sorted = [...data].sort((a, b) => a - b);
    for (const q of [0, 0.25, 0.5, 0.9, 0.95, 0.99, 1]) {
      const k = Math.min(data.length - 1, Math.max(0, Math.ceil(q * data.length) - 1));
      const copy = [...data];
      assert.equal(qselect(copy, k), sorted[k]);
    }
  }
});

test("analytics modules keep colliding run UUIDs isolated across visits/releases and preserve connector parity", () => {
  const sharedRun = "11111111-1111-4111-8111-111111111111";
  const visitA = "22222222-2222-4222-8222-222222222222";
  const visitB = "33333333-3333-4333-8333-333333333333";
  const callA = "44444444-4444-4444-8444-444444444444";
  const relA = "aaaaaaaa";
  const relB = "bbbbbbbb";
  const buildA = "abcdef012345";
  const buildB = "111111222222";
  let seq = 1;
  const uid = () => `55555555-5555-4555-8555-${String(++seq).padStart(12, "0")}`;
  const at = (s) => new Date(Date.UTC(2026, 11, 14, 12, 0, s)).toISOString();

  const events = [
    // Visit A / release A: ready + played + confirmed
    { uuid: uid(), event: "$mcp_tool_call", timestamp: at(0), distinct_id: visitA, properties: { release: relA, surface: "mcp", $session_id: visitA, session_evidence: "continued", $mcp_client_name: "openai", $mcp_tool_name: "read_aloud", route: "direct", outcome: "panel_offered", tool: "voice", call_id: callA } },
    { uuid: uid(), event: "td_host", timestamp: at(1), distinct_id: visitA, properties: { release: relA, tool: "voice", surface: "panel", client: "openai", action: "result", call_id: callA, app_build: buildA } },
    { uuid: uid(), event: "td_run_started", timestamp: at(2), distinct_id: visitA, properties: { release: relA, tool: "voice", surface: "panel", client: "openai", action: "script", run: sharedRun, workflow: sharedRun, call_id: callA, experiment: "voice_startup", variant: "control", app_build: buildA } },
    { uuid: uid(), event: "td_run_finished", timestamp: at(4), distinct_id: visitA, properties: { release: relA, tool: "voice", surface: "panel", client: "openai", action: "ready", run: sharedRun, workflow: sharedRun, ms: 400, first_ms: 200, backend: "webgpu", warm: true, chunks: 2, reused: 0, app_build: buildA } },
    { uuid: uid(), event: "td_playback", timestamp: at(5), distinct_id: visitA, properties: { release: relA, tool: "voice", surface: "panel", client: "openai", action: "started", run: sharedRun, ms: 300, player: "web_audio", app_build: buildA } },
    // Visit B / release B reusing the EXACT same run UUID: failed + blocked
    { uuid: uid(), event: "td_run_started", timestamp: at(10), distinct_id: visitB, properties: { release: relB, tool: "voice", surface: "panel", client: "openai", action: "script", run: sharedRun, workflow: sharedRun, experiment: "voice_startup", variant: "treatment", app_build: buildB } },
    { uuid: uid(), event: "td_run_finished", timestamp: at(12), distinct_id: visitB, properties: { release: relB, tool: "voice", surface: "panel", client: "openai", action: "failed", run: sharedRun, workflow: sharedRun, problem: "timeout", app_build: buildB } },
    // Visit A / release B reusing the EXACT same visit AND run UUID: ready, blocked playback
    { uuid: uid(), event: "td_run_started", timestamp: at(20), distinct_id: visitA, properties: { release: relB, tool: "voice", surface: "panel", client: "openai", action: "script", run: sharedRun, workflow: sharedRun, app_build: buildB } },
    { uuid: uid(), event: "td_run_finished", timestamp: at(22), distinct_id: visitA, properties: { release: relB, tool: "voice", surface: "panel", client: "openai", action: "ready", run: sharedRun, workflow: sharedRun, ms: 600, backend: "wasm", warm: false, chunks: 2, reused: 0, app_build: buildB } },
    { uuid: uid(), event: "td_playback", timestamp: at(23), distinct_id: visitA, properties: { release: relB, tool: "voice", surface: "panel", client: "openai", action: "blocked", run: sharedRun, player: "web_audio", app_build: buildB } },
  ];

  // Verify run-keyed collision chains keep all 3 runs cleanly separate
  assert.equal(voiceOutcomes(events).totals.attempts, 3);
  assert.equal(voiceLatency(events).rows.reduce((n, r) => n + r.runs, 0), 3);
  assert.equal(voiceCoverage(events).runs.started, 3);
  assert.equal(voiceSummary(events).runs, 3);
  const pv = panelVersions(events, buildA);
  assert.equal(pv.matching.runs, 1);
  assert.equal(pv.matching.started, 1);
  assert.equal(pv.stale_or_unknown.runs, 2);
  assert.equal(pv.stale_or_unknown.blocked_without_start, 1);
  assert.equal(scoreRuns(events.slice(0, 7)).rows[0].starts, 2);
  assert.equal(experiments(events.slice(0, 7)).variants.control.runs, 1);
  assert.equal(experiments(events.slice(0, 7)).variants.treatment.runs, 1);
  assert.equal(handoffs(events.slice(0, 5)).run_started, 1);
  assert.equal(handoffs(events).run_started, 0);
  assert.equal(handoffs(events).dropped.repeated_run, 1);
  assert.equal(regressions(events, events).compared, 0);

  // Verify object-array, column-array, and connector-text paths produce 100% identical reports!
  const asColumns = {
    columns,
    results: events.map((e) =>
      columns.map((k) => {
        if (k === "uuid") return e.uuid;
        if (k === "timestamp") return e.timestamp;
        if (k === "distinct_id") return e.distinct_id;
        if (k === "event") return e.event;
        if (k === "$mcp_session_id") return e.properties.$mcp_session_id ?? e.properties.$session_id ?? null;
        return e.properties[k] ?? null;
      }),
    ),
  };
  const connectorText = [
    columns.join("|"),
    ...asColumns.results.map((r) => r.map((v) => (v == null ? "(null)" : typeof v === "boolean" ? (v ? "True" : "False") : String(v))).join("|")),
  ].join("\n") + "\n";

  const repObj = report(events, events, { build: buildA });
  const repCol = report(asColumns, asColumns, { build: buildA });
  const repTxt = report({ results: connectorText }, { results: connectorText }, { build: buildA });
  assert.deepEqual(repCol, repObj);
  assert.deepEqual(repTxt, repObj);

  // Verify normalizeProperties preserves canonical key order and connectorRows keeps empty strings distinct from (null)
  const norm = normalizeProperties({ warm: "True", release: relA, ms: "123.0", tool: "voice" });
  assert.deepEqual(Object.keys(norm), ["release", "tool", "warm", "ms"]);
  assert.deepEqual(norm, { release: relA, tool: "voice", warm: true, ms: 123 });
  const parsed = connectorRows("a|b|c|d\n|(null)|(null)x|(nul)\n", ["a", "b", "c", "d"]);
  assert.deepEqual(parsed, [{ a: "", b: null, c: "(null)x", d: "(nul)" }]);
});
