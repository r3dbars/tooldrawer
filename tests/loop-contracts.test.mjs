import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { score, validateScore, appendScores, readScores, verdictFor, validateFinding, scoreKey } from "../scripts/loop/contracts.mjs";

const git = { commit: "abcdef1", dirty: false };

test("score fills verdict from threshold", () => {
  const r = score({ check: "discovery", metric: "top1_rate", value: 0.93, unit: "ratio", better: "higher", threshold: { op: ">=", value: 0.9 }, git });
  assert.equal(r.verdict, "pass");
  assert.equal(score({ check: "discovery", metric: "top1_rate", value: 0.8, unit: "ratio", threshold: { op: ">=", value: 0.9 }, git }).verdict, "fail");
  assert.equal(score({ check: "bench", metric: "wer", value: 0.02, unit: "ratio", git }).verdict, "info");
  assert.equal(score({ check: "bench", metric: "wer", value: null, unit: "ratio", git }).verdict, "skip");
  assert.equal(verdictFor(1, { op: "==", value: 1 }), "pass");
});

test("score rejects free text and unknown keys", () => {
  const ok = score({ check: "x", metric: "m", value: 1, unit: "count", git });
  assert.throws(() => validateScore({ ...ok, metric: "Jane Doe said hi" }));
  assert.throws(() => validateScore({ ...ok, note: "anything" }));
  assert.throws(() => validateScore({ ...ok, value: NaN }));
  assert.throws(() => validateScore({ ...ok, value: null, verdict: "pass" }));
});

test("append and read round trip by commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "scores-"));
  const a = score({ check: "x", metric: "m", value: 1, unit: "count", git });
  const file = appendScores([a, { ...a, metric: "n" }], { dir });
  assert.ok(file.endsWith("abcdef1.jsonl"));
  const back = readScores({ commit: "abcdef1", dir });
  assert.equal(back.length, 2);
  assert.notEqual(scoreKey(back[0]), scoreKey(back[1]));
  assert.deepEqual(readScores({ commit: "1234567", dir }), []);
});

test("finding validates cohort labels and repro", () => {
  const f = { v: 1, id: "voice-decode-iphone", metric: "run_failed_rate", cohort: { tool: "voice", host_app: "grok", backend: "webgpu" },
    current: 0.2, baseline: 0.05, lower: 0.12, upper: 0.3, n: 140, severity: "high", direction: "regressed",
    window: { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" }, repro: { qa_flow: "voice-quick", url_path: "/voice" } };
  assert.equal(validateFinding(f), f);
  assert.throws(() => validateFinding({ ...f, cohort: { person: "x" } }));
  assert.throws(() => validateFinding({ ...f, repro: { url_path: "/voice?text=hello" } }));
});
