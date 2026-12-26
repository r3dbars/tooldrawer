// Check find_tool on the 61 historical negatives as the catalog grows. Supplemental only.
// node scripts/check-search-growth.mjs --evidence evidence.json --predictions predictions.json
//
// Keep both files private. Use the independent review frozen at 54e90050. Predictions are
// compact JSON.stringify output, one {size, ids, rows} per catalog in ascending order.
// ids lists all live tool IDs. Each row in measurement order has a one-based row number,
// digest (SHA-256 of the request), refused (Boolean of boundary) and first (the first
// live match ID, or null for no matches). No request text or examples are needed.
//
// Exit 2 for invalid input, 1 if any definite case misses its requirement, otherwise 0.
// Ambiguous cases earn no credit. Both interpretations are reported separately.
// This does not run, replace or change the strict scale regression checks.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "./args.mjs";

const EVIDENCE_SHA256 = "d207f5deeaed11270da1bbcd933b5cb4904d2b61c62e17af6e47346209379997";
const SIZES = [11, 25, 50, 100];
const TOTAL = 61;

function requireInput(valid, reason) {
  if (!valid) throw new Error(reason);
}

function fields(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function list(value, count) {
  return Array.isArray(value) && value.length === count;
}

function validateReview({ catalogs, labels }) {
  requireInput(list(catalogs, SIZES.length) && list(labels, TOTAL), "Incomplete review");
  for (const [i, size] of SIZES.entries()) {
    const ids = catalogs[i];
    requireInput(list(ids, size) && new Set(ids).size === size
      && [...ids].every(id => typeof id === "string" && /^[a-z0-9-]+$/.test(id))
      && (!i || catalogs[i - 1].every(id => ids.includes(id))), "Invalid reviewed catalog");
  }
  const seen = new Set();
  for (const [i, entry] of labels.entries()) {
    const { row, digest, witness, labels: decisions } = entry;
    requireInput(row === i + 1 && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)
      && !seen.has(digest) && list(decisions, SIZES.length), "Invalid review row");
    seen.add(digest);
    // A witness is the first sufficient (D) or plausible (A) tool. Until it appears
    // the job is unsupported (U). The reviewer alone selects the witness.
    const decision = decisions.at(-1);
    requireInput(witness === "-" ? decision === "U"
      : catalogs.at(-1).includes(witness) && ["D", "A"].includes(decision), "Invalid witness");
    for (const [j, ids] of catalogs.entries()) {
      requireInput(decisions[j] === (ids.includes(witness) ? decision : "U"), "Inconsistent review");
    }
  }
}

function verdict(rejected, unsupported, correct, supported) {
  return { rejected, unsupported, correct, supported,
    pass: rejected * 100 >= unsupported * 98 && correct === supported };
}

function scoreSize({ catalogs, labels }, prediction, index) {
  const size = SIZES[index];
  requireInput(fields(prediction, ["size", "ids", "rows"]), "Invalid prediction format");
  const { ids, rows } = prediction;
  requireInput(prediction.size === size && list(ids, size)
    && catalogs[index].every(id => ids.includes(id)), "Catalog membership mismatch");
  requireInput(list(rows, TOTAL), "Incomplete predictions");
  let historical = 0, unsupported = 0, rejected = 0, supported = 0, correct = 0;
  let ambiguous = 0, ifUnsupported = 0, ifSupported = 0;
  for (const [i, result] of rows.entries()) {
    const review = labels[i];
    requireInput(fields(result, ["row", "digest", "refused", "first"])
      && result.row === review.row && result.digest === review.digest
      && typeof result.refused === "boolean" && (result.first === null || ids.includes(result.first)),
      "Invalid prediction or request fingerprint");
    const rejection = result.refused && result.first === null;
    const match = !result.refused && result.first === review.witness;
    if (rejection) historical++;
    switch (review.labels[index]) {
      case "U":
        unsupported++;
        if (rejection) rejected++;
        break;
      case "D":
        supported++;
        if (match) correct++;
        break;
      case "A":
        ambiguous++;
        if (rejection) ifUnsupported++;
        if (match) ifSupported++;
        break;
    }
  }
  requireInput(unsupported + supported + ambiguous === TOTAL && unsupported > 0, "Invalid totals");
  return {
    size, total: TOTAL,
    historicalNegatives: { rejected: historical, total: TOTAL, pass: historical * 100 >= TOTAL * 98 },
    definite: verdict(rejected, unsupported, correct, supported),
    ambiguous: { total: ambiguous, rejected: ifUnsupported, correctFirst: ifSupported },
    asUnsupported: verdict(rejected + ifUnsupported, unsupported + ambiguous, correct, supported),
    asSupported: verdict(rejected, unsupported, correct + ifSupported, supported + ambiguous),
  };
}

// Pure scoring for synthetic tests. Use checkSearchGrowth for measured results.
export function scoreGrowth(review, predictions) {
  validateReview(review);
  requireInput(list(predictions, SIZES.length), "Expected all four catalogs");
  const sizes = SIZES.map((_, i) => scoreSize(review, predictions[i], i));
  return { definitePass: sizes.every(s => s.definite.pass), sizes };
}

// Pin the complete review, including all four catalogs, the ordered request
// fingerprints and every decision. Return only aggregate counts to callers.
export function checkSearchGrowth({ evidencePath, predictions }) {
  let bytes;
  try {
    bytes = readFileSync(evidencePath);
  } catch {
    throw new Error("Cannot read the frozen review");
  }
  requireInput(createHash("sha256").update(bytes).digest("hex") === EVIDENCE_SHA256, "Review fingerprint mismatch");
  return { evidenceSha256: EVIDENCE_SHA256, ...scoreGrowth(JSON.parse(bytes), predictions) };
}

if (isMain(import.meta)) {
  const file = { type: "string", multiple: true };
  const { evidence, predictions } = readArgs(null, import.meta, { evidence: file, predictions: file });
  if (!list(evidence, 1) || !list(predictions, 1)) refuse("Supply each file exactly once.", import.meta);
  try {
    const text = readFileSync(predictions[0], "utf8").trim();
    const data = JSON.parse(text);
    // Reject duplicate JSON keys, including conflicting refusal flags hidden by JSON.parse.
    requireInput(JSON.stringify(data) === text, "Expected compact JSON predictions");
    const report = checkSearchGrowth({ evidencePath: evidence[0], predictions: data });
    console.log(JSON.stringify(report, null, 2));
    if (!report.definitePass) process.exitCode = 1;
  } catch {
    // JSON and filesystem errors can include private input. Never echo them.
    console.error("Invalid search growth input. Check the frozen evidence, catalog membership and prediction format.");
    process.exitCode = 2;
  }
}
