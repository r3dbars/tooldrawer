// Screen one file per shrink-model report offline. Print JSON to stdout.
// node scripts/new-tool/comparison.mjs --report path/to/report.json [--report another/report.json]
// Generate each report with .agents/skills/shrink-model/scripts/compare.mjs and a pinned local request.
// Sizes cover one payload only. Missing measurements stay null. No inference or weight changes.
import { readFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "../args.mjs";

const bytes = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
const delta = (before, after) => before == null || after == null ? null : before - after;

// The shrink-model mask judge scores baseline and candidate in the same target order.
function pairedQuality(truth, variant) {
  if (!Array.isArray(truth?.rows) || !Array.isArray(truth.targetSha256)) return null;
  const [base, ...rows] = truth.rows;
  const row = rows.find(r => r.variant === variant);
  const count = truth.targetSha256.length;
  if (!count || !truth.targetSha256.every(digest) || typeof row?.nonRegressing !== "boolean") return null;
  for (const run of [base, row]) {
    if (!Array.isArray(run?.pairs) || run.pairs.length !== count ||
        !run.pairs.every(p => [p?.iou, p?.mae, p?.edgeMae].every(Number.isFinite))) return null;
  }
  const summary = run => ({
    worstIou: Math.min(...run.pairs.map(p => p.iou)),
    meanMae: run.pairs.reduce((sum, p) => sum + p.mae, 0) / count,
  });
  return { count, nonRegressing: row.nonRegressing, baseline: summary(base), candidate: summary(row) };
}

export function comparison(report) {
  const { baseline, candidates, status, repo, revision, file, task } = report;
  if (!Array.isArray(candidates)) throw new Error("Expected a shrink-model report with candidates");
  const sha256 = digest(baseline?.sha256);
  const downloadBytes = bytes(baseline?.downloadBytes);
  const gzipBytes = bytes(candidates.find(c => c.variant === "gzip9")?.encodedBytes);
  const missing = [];
  if (bytes(baseline?.rawBytes) === null) missing.push("baseline.rawBytes");
  if (bytes(report.runtime?.additionalDownloadBytes) === null) missing.push("runtime.additionalDownloadBytes");
  if (!sha256) missing.push("baseline.sha256");
  if (downloadBytes === null) missing.push("baseline.downloadBytes");
  if (gzipBytes === null) missing.push("gzip9.encodedBytes");
  if (!candidates.length) missing.push("candidates");

  const rows = candidates.map(c => {
    const encoded = bytes(c.encodedBytes);
    const downloaded = bytes(c.downloadBytes);
    const decoded = digest(c.decodedSha256);
    const transport = c.kind === "transport";
    let exact = null;
    if (transport) {
      if (c.exact === false || (decoded && sha256 && decoded !== sha256)) exact = false;
      else if (decoded && sha256 && c.exact === true) exact = true;
    }
    const quality = pairedQuality(report.groundTruth, c.variant);
    const gaps = [];
    if (encoded === null) gaps.push("encodedBytes");
    if (downloaded === null) gaps.push("downloadBytes");
    if (transport && exact === null) gaps.push("exactDecode");
    if (!transport && !quality) gaps.push("pairedQuality");
    const failed = status === "blocked" || ["blocked", "rejected"].includes(c.status) ||
      exact === false || quality?.nonRegressing === false;
    return {
      variant: c.variant, sourceStatus: c.status ?? null,
      encodedBytes: encoded, fileSavedVsGzipBytes: delta(gzipBytes, encoded),
      downloadBytes: downloaded, savedVsBaselineDownloadBytes: c.variant === "lazy" ? null : delta(downloadBytes, downloaded),
      decodedSha256: decoded, exact, pairedQuality: quality, missing: gaps,
      evidence: failed ? "failed" : exact ? "exact" : quality && !transport ? "paired" : "missing",
    };
  });
  return {
    repo, revision, file, task, sourceStatus: status, missing,
    baseline: { sha256, rawBytes: bytes(baseline?.rawBytes), gzipBytes, downloadBytes,
      manifestGzipBytes: bytes(baseline?.manifestGzipBytes), compactBytes: bytes(baseline?.compactBytes) },
    additionalRuntimeBytes: bytes(report.runtime?.additionalDownloadBytes),
    candidates: rows,
  };
}

if (isMain(import.meta)) {
  const { report } = readArgs(null, import.meta, { report: { type: "string", multiple: true } });
  if (!report) refuse("Supply --report", import.meta);
  const files = report.map(path => comparison(JSON.parse(readFileSync(path, "utf8"))));
  console.log(JSON.stringify({ scope: "Individual files only. Download bytes are measured payloads.", files }, null, 2));
}
