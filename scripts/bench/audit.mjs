// Replay the synthetic counterexamples without inference or a network connection.
// Observations can change as the app improves. Do not assert that bugs must persist.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { errors, audioStats, maskScores } from "./metrics.mjs";
import { maskedLines, receipt, tableRows } from "../../src/tools/formats.js";

const scorecard = path => execFileSync(process.execPath,
  [fileURLToPath(new URL("./scorecard.mjs", import.meta.url)), path], { encoding: "utf8", stdio: "pipe" });
const [reportPath, cachePath] = process.argv.slice(2);
if (reportPath) {
  const docs = readFileSync(new URL("../../docs/model-benchmarks.md", import.meta.url), "utf8");
  const { results } = JSON.parse(readFileSync(reportPath, "utf8"));
  assert.equal(results.length, 10);
  assert.ok(docs.includes(scorecard(reportPath).trim()), "Report differs from the historical scorecard");
  console.log("Reproduced all ten historical rows.");
}

// These two lines come from the original 240 px invoice. No OCR blocks were retained.
for (const text of ["rileydexample.con", "riley@example.com"]) {
  console.log("Email line", text, "flagged", maskedLines([{ text }]).length === 1);
}
const plain = "River Market\nTotal  $11.75", split = plain.replace("  ", "\n");
console.log("Split total", errors(plain, split, "char"), [plain, split].map(text => receipt({ text }).at(-1)));
for (const gap of [13, 12]) {
  const words = ["Pens", "12", "$3.50"].map((text, i) => ({
    text, bbox: { x0: [0, 30 + gap, 100][i], x1: [30, 70, 140][i], y0: 0, y1: 10 },
  }));
  console.log("Gap in px", gap, tableRows({ lines: [{ words }] }));
}

const dir = mkdtempSync(join(tmpdir(), "tooldrawer-audit-"));
try {
  const path = join(dir, "invalid.json");
  const scores = ["clean", "10dB", "0dB"].map((name, i) => ({ name, rate: i === 2 ? null : 0 }));
  const row = { task: "transcribe", id: "synthetic", coldBytes: 1, firstMs: 1, medianMs: 1, deltaMiB: 1, scores };
  writeFileSync(path, JSON.stringify({ results: [row] }));
  try {
    console.log("Malformed report accepted", scorecard(path).trim().split("\n").at(-1));
  } catch (error) {
    if (!error.status) throw error;
    console.log("Malformed report exited", error.status, error.stderr.trim());
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

for (const [a, b] of [["three", "3"], ["four", "4"], ["李 can’t go", "can’t go"]]) {
  console.log("WER", a, b, errors(a, b).rate);
}
// Simulate the PCM16 packing in engine.js without loading a voice.
const tiny = new Float32Array(24000).fill(2e-5);
const pcm = new DataView(new ArrayBuffer(tiny.length * 2));
tiny.forEach((v, i) => pcm.setInt16(i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
console.log("Float peak", audioStats(tiny, 24000).peak, "nonzero PCM16", new Uint8Array(pcm.buffer).some(Boolean));

const masks = Array.from({ length: 30 }, (_, i) => maskScores([255, 0], i ? [255, 0] : [0, 0]));
for (const key of ["iou", "alphaMAE"]) {
  console.log("One empty mask in 30, mean", key, masks.reduce((sum, m) => sum + m[key], 0) / masks.length);
}

if (cachePath) {
  const manifest = JSON.parse(readFileSync(new URL("../../src/tools/model-files.json", import.meta.url), "utf8"));
  const files = Object.values(manifest).flatMap(m => Object.values(m.files));
  let verified = 0;
  for (const { sha256 } of files) {
    try {
      const bytes = readFileSync(join(cachePath, sha256 + ".bin"));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
      verified++;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  console.log("Verified cached manifest files", verified, "of", files.length);
}
