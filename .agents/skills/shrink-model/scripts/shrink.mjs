#!/usr/bin/env node
// Judge smaller copies of any converted model and pick the smallest one that still does the
// job. compare.mjs stays the tool for exact transfer compression and for OR-MBG.
//
//   node shrink.mjs --variants out/variants.json --cases cases --out shrink.json
//        [--scorer score.mjs] [--host chrome | node] [--layers <peak bytes>]
//
// Each copy runs through match-model against the ORIGINAL model's answers, held-out cases
// included. Without a scorer for the tool's own job no changed copy can win: small numeric
// error can still be a wrong word. Writes the shrink.json that new-tool's review reads.
import { readFileSync, writeFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "../../../../scripts/args.mjs";
import { advise } from "../../convert-model/scripts/failures.mjs";
import { match, readCases } from "../../match-model/scripts/match.mjs";
import { budget } from "./budget.mjs";

// Loose on purpose: the scorer decides. This only stops a copy that is plainly broken.
const BROKEN = 0.2;

/** The smallest download that passes on the processor, since phones and fallbacks use it. */
export function pick(rows) {
  const full = rows.find(r => r.variant === "full");
  const good = rows.filter(r => r.pass && r.wire <= full.wire * 0.9).sort((a, b) => a.wire - b.wire);
  return good[0] ?? full;
}

export async function shrink({ variants, cases, scorer, host, layers = 0, run = match }) {
  const { model, revision, cases: list } = readCases(cases);
  if (!list.some(c => c.split === "holdout")) throw Error("Keep at least one case split holdout");
  const rows = [];
  for (const v of variants.variants) {
    const row = { variant: v.variant, file: v.file, sha256: v.sha256, bytes: v.bytes, wire: Math.min(v.gzip, v.bytes), changedWeights: v.changedWeights,
      budget: budget({ bytes: v.bytes, wire: Math.min(v.gzip, v.bytes), loaded: v.loaded, layers }) };
    rows.push(row);
    try {
      const report = await run({ model: v.file, cases, host, scorer: v.changedWeights ? scorer : undefined, changedWeights: v.changedWeights });
      const cpu = report.backends.wasm;
      Object.assign(row, { desktop: report.desktop, relative: cpu.worst?.relative ?? null, gaps: report.gaps,
        pass: report.onnx.sha256 === v.sha256 && cpu.pass === true && cpu.worst.relative <= BROKEN && (!v.changedWeights || Boolean(scorer)),
        ...(cpu.reason && { reason: cpu.reason }), webgpu: report.backends.webgpu?.pass ?? null });
      if (v.changedWeights && !scorer) row.reason = "no scorer for the tool's job";
    } catch (error) {
      Object.assign(row, { pass: false, reason: error.message });
    }
  }
  const full = rows.find(r => r.variant === "full");
  if (!full?.pass) return { model, revision, verdict: "blocked", reason: "The full copy does not match the original: " + full?.reason, candidates: rows, next: advise("match", full?.reason ?? "") };
  const best = pick(rows), changed = best.variant !== "full";
  const troubles = [...(changed ? [] : ["no variant passed"]), ...(best.budget.phone.startsWith("too big") ? [best.budget.phone] : [])];
  return { model, revision, verdict: best.gaps?.length > 1 ? "review" : "pass", recommendedVariant: best.variant, file: best.file, sha256: best.sha256,
    baseline: { sha256: full.sha256, bytes: full.bytes, wire: full.wire }, downloadBytes: best.wire, savedBytes: full.wire - best.wire,
    changedWeights: changed, approved: changed ? variants.approved : null, scorer: scorer ?? null, desktop: best.desktop, phone: "wasm", budget: best.budget,
    fallback: "The full file stays pinned beside the smaller one until a release proves it.", limitations: best.gaps ?? [], candidates: rows,
    next: troubles.flatMap(t => advise("shrink", t)) };
}

if (isMain(import.meta)) {
  const flag = { type: "string" };
  const o = readArgs(null, import.meta, { variants: flag, cases: flag, out: flag, scorer: flag, host: { type: "string", default: "chrome" }, layers: flag });
  if (!o.variants || !o.cases || !o.out) refuse("Name --variants, --cases and --out.", import.meta);
  const report = await shrink({ ...o, layers: Number(o.layers ?? 0), variants: JSON.parse(readFileSync(o.variants, "utf8")) });
  const text = JSON.stringify(report, (_, v) => (v === Infinity ? "infinite" : v), 2) + "\n";
  writeFileSync(o.out, text);
  console.log(text);
  process.exit(report.verdict === "blocked" ? 1 : 0);
}
