import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkSearchGrowth, scoreGrowth } from "../scripts/check-search-growth.mjs";

// Invented review. Ten jobs become possible at 25, one becomes debatable at 50.
// This leaves exactly 50 definite negatives for testing the 98% boundary.
function fixture() {
  const catalogs = [11, 25, 50, 100].map(size => Array.from({ length: size }, (_, i) => "item-" + i));
  const labels = Array.from({ length: 61 }, (_, i) => ({
    row: i + 1,
    digest: createHash("sha256").update("synthetic-" + i).digest("hex"),
    witness: i < 10 ? "item-15" : i === 10 ? "item-38" : "-",
    labels: i < 10 ? ["U", "D", "D", "D"] : i === 10 ? ["U", "U", "A", "A"] : ["U", "U", "U", "U"],
  }));
  const predictions = catalogs.map((ids, index) => ({
    size: ids.length, ids: ids.toReversed(),
    rows: labels.map(({ row, digest }) => {
      const offer = index > 0 && row <= 10;
      return { row, digest, refused: !offer, first: offer ? "item-15" : null };
    }),
  }));
  return [{ catalogs, labels }, predictions];
}

test("a newly supported job must switch from refusal to the correct first tool", () => {
  const [review, predictions] = fixture();
  const report = scoreGrowth(review, predictions);
  assert.equal(report.definitePass, true);
  assert.deepEqual(report.sizes.map(s => s.definite.supported), [0, 10, 10, 10]);
  assert.deepEqual(report.sizes.map(s => s.historicalNegatives.pass), [true, false, false, false]);
  for (const s of report.sizes) {
    assert.equal(s.definite.unsupported + s.definite.supported + s.ambiguous.total, 61);
    assert.equal(s.total, 61);
  }
  assert.doesNotMatch(JSON.stringify(report), /item-|digest|witness|synthetic/);
  for (const [refused, first] of [[true, null], [true, "item-15"], [false, null], [false, "item-2"]]) {
    Object.assign(predictions[1].rows[0], { refused, first });
    const failed = scoreGrowth(review, predictions);
    assert.equal(failed.definitePass, false);
    assert.deepEqual(failed.sizes[1].definite, { rejected: 51, unsupported: 51, correct: 9, supported: 10, pass: false });
  }
});

test("only a refusal with no live match counts and the unsupported floor applies at every size", () => {
  const [review, predictions] = fixture();
  const rows = predictions[3].rows;
  rows[12].refused = false;
  const atFloor = scoreGrowth(review, predictions);
  assert.equal(atFloor.definitePass, true);
  assert.equal(atFloor.sizes[3].definite.rejected, 49);
  rows[13].first = "item-1";
  const below = scoreGrowth(review, predictions);
  assert.equal(below.definitePass, false);
  assert.equal(below.sizes[3].definite.rejected, 48);
});

test("ambiguity is separate with both interpretations, including neither being right", () => {
  const [review, predictions] = fixture();
  const rows = predictions[2].rows;
  rows[11].refused = false;
  for (const [refused, first, rejected, correct] of [
    [true, null, 1, 0], [false, "item-38", 0, 1], [false, "item-2", 0, 0],
  ]) {
    Object.assign(rows[10], { refused, first });
    const s = scoreGrowth(review, predictions).sizes[2];
    assert.deepEqual(s.definite, { rejected: 49, unsupported: 50, correct: 10, supported: 10, pass: true });
    assert.deepEqual(s.ambiguous, { total: 1, rejected, correctFirst: correct });
    assert.deepEqual(s.asUnsupported, { rejected: 49 + rejected, unsupported: 51, correct: 10, supported: 10, pass: !!rejected });
    assert.deepEqual(s.asSupported, { rejected: 49, unsupported: 50, correct: 10 + correct, supported: 11, pass: !!correct });
  }
});

test("missing, duplicate, out-of-scope and malformed data never produce partial scores", () => {
  for (const mutate of [
    (r, p) => p.pop(),
    (r, p) => p.push(p[0]),
    (r, p) => { p[3] = p[2]; },
    (r, p) => { p[2].size = "50"; },
    (r, p) => { p[1].ids[0] = "item-60"; },
    (r, p) => { delete p[1].ids[0]; },
    (r, p) => { p[0].ids[0] = p[0].ids[1]; },
    (r, p) => p[3].rows.pop(),
    (r, p) => p[1].rows.push(p[1].rows[0]),
    (r, p) => { p[2].rows[3] = p[2].rows[4]; },
    (r, p) => { p[2].rows[0].digest = r.labels[1].digest; },
    (r, p) => { p[1].rows[0].first = "item-38"; },
    (r, p) => { p[1].rows[2].refused = "false"; },
    (r, p) => { delete p[1].rows[1].first; },
    (r, p) => { p[0].rows[0].text = "unexpected"; },
    r => r.labels.pop(),
    r => { r.labels[0] = r.labels[1]; },
    r => { r.labels[1].digest = r.labels[0].digest; },
    r => { r.labels[0].labels[0] = "D"; },
    r => { r.labels[0].labels[2] = "unknown"; },
    r => { r.labels[0].witness = "unknown"; },
    r => { r.catalogs[1][0] = "item-99"; },
  ]) {
    const args = fixture();
    mutate(...args);
    assert.throws(() => scoreGrowth(...args), Error, String(mutate));
  }
});

test("the public entry points reject unfrozen reviews without printing inputs", t => {
  const dir = mkdtempSync(join(tmpdir(), "growth-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [review, predictions] = fixture();
  const evidencePath = join(dir, "private-review.json");
  const result = join(dir, "private-results.json");
  writeFileSync(evidencePath, JSON.stringify(review));
  writeFileSync(result, JSON.stringify(predictions));
  assert.throws(() => checkSearchGrowth({ evidencePath, predictions }), /fingerprint mismatch/);
  const script = fileURLToPath(new URL("../scripts/check-search-growth.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const flags = ["--evidence", evidencePath, "--predictions", result];
  for (const args of [[], flags, [...flags, "--evidence", evidencePath]]) {
    const { status, stdout, stderr } = run(...args);
    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.doesNotMatch(stderr, /private-review|private-results|item-15/);
  }
  writeFileSync(result, "private-invalid-json");
  const invalid = run(...flags);
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /private-invalid-json/);
});
