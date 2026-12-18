import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatScorecard, quality } from "../scripts/bench/scorecard.mjs";

const SCORECARD_CLI = fileURLToPath(new URL("../scripts/bench/scorecard.mjs", import.meta.url));

function runCli(report) {
  const dir = mkdtempSync(join(tmpdir(), "tooldrawer-scorecard-"));
  try {
    const file = join(dir, "results.json");
    writeFileSync(file, JSON.stringify(report));
    return spawnSync(process.execPath, [SCORECARD_CLI, file], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("preserves valid formatting across all five benchmark tasks", () => {
  const report = {
    results: [
      {
        task: "voice", id: "kokoro", coldBytes: 96891677, firstMs: 20841.2, medianMs: 3871.8, deltaMiB: 810.1,
        scores: [
          { name: "sentence-0", wer: { edits: 0, count: 8, rate: 0 } },
          { name: "sentence-1", wer: { edits: 0, count: 9, rate: 0 } },
          { name: "sentence-2", wer: { edits: 0, count: 8, rate: 0 } },
        ],
      },
      {
        task: "transcribe", id: "moonshine", coldBytes: 37831983, firstMs: 4395, medianMs: 177, deltaMiB: null,
        scores: [
          { name: "clean", rate: 0 },
          { name: "10dB", rate: 0 },
          { name: "0dB", rate: 0.5 },
        ],
      },
      {
        task: "ocr", id: "best-int", coldBytes: 4121639, firstMs: 799, medianMs: 88, deltaMiB: 175,
        scores: [
          { name: "invoice-1", edits: 0, count: 85, rate: 0 },
          { name: "invoice-0.5", edits: 2, count: 85, rate: 2 / 85 },
        ],
      },
      {
        task: "cutout", id: "ormbg", coldBytes: 50080012, firstMs: 13753, medianMs: 7395, deltaMiB: 1403,
        scores: [
          { name: "plain", iou: 1, alphaMAE: 0.002 },
          { name: "striped", iou: 0.998, alphaMAE: 0.003 },
        ],
      },
      {
        task: "cleanup", id: "rnnoise", coldBytes: 3163438, firstMs: 597, medianMs: 203, deltaMiB: 45,
        scores: [
          { name: "10dB", alignedGainDb: 5.7 },
          { name: "0dB", alignedGainDb: -1.2 },
        ],
      },
    ],
  };

  const expected = [
    "| Task | Adapter | Cold bytes | First ms | Repeat ms | RSS Δ MiB | Quality |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- |",
    "| voice | kokoro | 96891677 | 20841 | 3872 | 810 | Round-trip WER 0.0% (0/25) |",
    "| transcribe | moonshine | 37831983 | 4395 | 177 | — | WER 0.0 / 0.0 / 50.0% |",
    "| ocr | best-int | 4121639 | 799 | 88 | 175 | CER 1.2% (2/170) |",
    "| cutout | ormbg | 50080012 | 13753 | 7395 | 1403 | IoU 0.999, MAE 0.0025 |",
    "| cleanup | rnnoise | 3163438 | 597 | 203 | 45 | Aligned gain 5.7 / -1.2 dB |",
  ].join("\n");

  assert.equal(formatScorecard(report), expected);
  assert.equal(quality({ task: "transcribe", id: "insertions", scores: [{ rate: 2 }] }), "WER 200.0%");
  assert.equal(quality({ task: "cleanup", id: "flat", scores: [{ alignedGainDb: 0 }] }), "Aligned gain 0.0 dB");

  const cli = runCli(report);
  assert.equal(cli.status, 0);
  assert.equal(cli.stdout.trim(), expected);
});

test("rejects null and non-numeric transcribe rates that previously coerced to 0.0%", () => {
  const badValues = [null, undefined, NaN, Infinity, -Infinity, "", "0", false, true, [], {}, -0.01];
  for (const rate of badValues) {
    assert.throws(
      () => quality({ task: "transcribe", id: "synthetic", scores: [{ name: "clean", rate: 0 }, { name: "0dB", rate }] }),
      /Invalid rate|Out-of-range rate|Missing rate/,
      `expected reject for rate=${String(rate)}`,
    );
  }
  assert.throws(() => quality({ task: "transcribe", id: "synthetic", scores: [{ name: "clean" }] }), /Missing rate/);
  assert.throws(
    () => quality({ task: "transcribe", id: "synthetic", scores: [{ rate: 0, edits: null, count: 12 }] }),
    /Invalid edits/,
  );
  assert.throws(
    () => quality({ task: "transcribe", id: "synthetic", scores: [{ rate: 0, edits: 0, count: 0 }] }),
    /Out-of-range count/,
  );
});

test("rejects null, coerced, and out-of-range cutout scores that could look perfect", () => {
  const cases = [
    { iou: 1, alphaMAE: null },
    { iou: null, alphaMAE: 0 },
    { iou: true, alphaMAE: false },
    { iou: "1", alphaMAE: "0" },
    { iou: NaN, alphaMAE: 0 },
    { iou: 1, alphaMAE: Infinity },
    { iou: 1.01, alphaMAE: 0 },
    { iou: -0.01, alphaMAE: 0 },
    { iou: 0.9, alphaMAE: -0.01 },
    { iou: 0.9, alphaMAE: 1.1 },
    { iou: 0.9 },
  ];
  for (const score of cases) {
    assert.throws(
      () => quality({ task: "cutout", id: "synthetic", scores: [score] }),
      /Invalid|Out-of-range|Missing/,
    );
  }
});

test("rejects null, zero-count, and non-integer edits/counts in voice and ocr", () => {
  const badPairs = [
    { edits: null, count: 25 },
    { edits: false, count: 25 },
    { edits: "", count: 25 },
    { edits: "0", count: 25 },
    { edits: 0, count: null },
    { edits: 0, count: 0 },
    { edits: -1, count: 25 },
    { edits: 0.5, count: 25 },
    { edits: 0, count: 25.5 },
    { edits: NaN, count: 25 },
    { edits: 0, count: Infinity },
    { edits: 0, count: 25, rate: null },
    { edits: 0, count: 25, rate: -0.1 },
  ];
  for (const item of badPairs) {
    assert.throws(() => quality({ task: "ocr", id: "fast", scores: [item] }), /Invalid|Out-of-range|Missing/);
    assert.throws(() => quality({ task: "voice", id: "kokoro", scores: [{ wer: item }] }), /Invalid|Out-of-range|Missing/);
  }
  assert.throws(() => quality({ task: "voice", id: "kokoro", scores: [{ wer: null }] }), /Missing Voice grading pass/);
  assert.throws(() => quality({ task: "ocr", id: "fast", scores: [null] }), /Invalid score entry/);
});

test("rejects null and non-finite cleanup gains", () => {
  for (const alignedGainDb of [null, undefined, NaN, Infinity, -Infinity, "5.0", false]) {
    assert.throws(
      () => quality({ task: "cleanup", id: "rnnoise", scores: [{ alignedGainDb }] }),
      /Invalid alignedGainDb/,
    );
  }
  assert.throws(() => quality({ task: "cleanup", id: "rnnoise", scores: [{}] }), /Missing alignedGainDb/);
});

test("rejects unknown tasks, empty or sparse scores, invalid metrics, and table injection", () => {
  assert.throws(() => quality({ task: "unknown", id: "x", scores: [{ edits: 0, count: 1 }] }), /Unknown benchmark task/);
  assert.throws(() => quality({ task: null, id: "x", scores: [{ edits: 0, count: 1 }] }), /Unknown benchmark task/);
  assert.throws(() => quality({ task: "transcribe", id: "x", scores: [] }), /Missing or empty scores/);
  assert.throws(() => quality({ task: "transcribe", id: "x", scores: null }), /Missing or empty scores/);

  const sparse = [];
  sparse[1] = { rate: 0 };
  assert.throws(() => quality({ task: "transcribe", id: "x", scores: sparse }), /Invalid score entry \[0\]/);

  assert.throws(() => formatScorecard({ results: [] }), /Invalid or empty benchmark results/);
  assert.throws(() => formatScorecard({ results: null }), /Invalid or empty benchmark results/);
  assert.throws(
    () => formatScorecard({
      results: [{ task: "transcribe", id: "bad | 0 | 0", coldBytes: 1, firstMs: 1, medianMs: 1, deltaMiB: 1, scores: [{ rate: 0 }] }],
    }),
    /Invalid adapter id/,
  );
  assert.throws(
    () => formatScorecard({
      results: [{ task: "transcribe", id: "x", coldBytes: NaN, firstMs: 1, medianMs: 1, deltaMiB: 1, scores: [{ rate: 0 }] }],
    }),
    /Invalid coldBytes/,
  );
  assert.throws(
    () => formatScorecard({
      results: [{ task: "transcribe", id: "x", coldBytes: 1, firstMs: -1, medianMs: 1, deltaMiB: 1, scores: [{ rate: 0 }] }],
    }),
    /Out-of-range firstMs/,
  );
});

test("CLI fails atomically with empty stdout on malformed or partially valid reports", () => {
  const nullRateRow = {
    task: "transcribe", id: "synthetic", coldBytes: 1, firstMs: 1, medianMs: 1, deltaMiB: 1,
    scores: [
      { name: "clean", rate: 0 },
      { name: "10dB", rate: 0 },
      { name: "0dB", rate: null },
    ],
  };
  const single = runCli({ results: [nullRateRow] });
  assert.notEqual(single.status, 0);
  assert.equal(single.stdout, "");
  assert.match(single.stderr, /Invalid rate in transcribe\/synthetic scores\[2\].*null/);

  const validRow = {
    task: "ocr", id: "fast", coldBytes: 100, firstMs: 10, medianMs: 5, deltaMiB: 2,
    scores: [{ name: "invoice-1", edits: 0, count: 100, rate: 0 }],
  };
  const partial = runCli({ results: [validRow, nullRateRow] });
  assert.notEqual(partial.status, 0);
  assert.equal(partial.stdout, "");
  assert.match(partial.stderr, /Invalid rate/);
});
