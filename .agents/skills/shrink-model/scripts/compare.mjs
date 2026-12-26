import { readFileSync, statSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import * as z from "node:zlib";
import assert from "node:assert/strict";
import manifest from "../../../../src/tools/model-files.json" with { type: "json" };

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const br = bytes => z.brotliCompressSync(bytes, { params: { [z.constants.BROTLI_PARAM_QUALITY]: 6 } });

export function identify(input) {
  assert(typeof input.model === "string", "Supply model ID or URL");
  const match = /^(?:https:\/\/huggingface\.co\/)?(?:([\w.-]+)\/)?([\w.-]+)(?:\/(tree|resolve|blob)\/([\w.-]+)(?:\/(.+))?)?\/?$/.exec(input.model);
  assert(match, "Expected HF model ID or URL");
  const [, owner, key, kind, ref, path] = match;
  const repo = owner ? owner + "/" + key : "onnx-community/" + key;
  const model = Object.hasOwn(manifest, key) && manifest[key];
  const known = model && !model.npm && repo === (model.repo || "onnx-community/" + key);
  const files = known ? model.files : {};
  const name = input.file || path || Object.keys(files).sort((a,b) => files[b].bytes - files[a].bytes)[0];
  assert(!kind || kind === "tree" || path === name, "Conflicting file");
  const revision = input.revision || ref || (known ? model.revision : null);
  assert(!ref || ref === revision, "Conflicting revision");
  const asset = known && revision === model.revision && Object.hasOwn(files, name) ? files[name] : null;
  return { repo, revision, name, asset, inventory: Object.keys(files) };
}

async function compare(input, report, dir) {
  const { repo, revision, name, asset, inventory } = identify(input);
  Object.assign(report, { repo, revision, file: name, inventory });
  assert(typeof input.task === "string" && input.task && Array.isArray(input.devices) && input.devices.length, "Supply task and devices");
  assert(name && /^[a-f0-9]{40}$/.test(revision), "Pin an immutable revision and select one file");
  const pin = asset?.sha256 || input.sha256;
  assert(/^[a-f0-9]{64}$/.test(pin) && (!input.sha256 || pin === input.sha256), "Supply matching SHA-256");
  const file = input.local || join(homedir(), ".cache/tooldrawer", pin + ".bin");
  const size = statSync(file).size;
  assert(size && size <= 384 * 1024 ** 2, "Use streaming inspection for large files");
  const raw = readFileSync(file);
  assert(hash(raw) === pin && (!asset || size === asset.bytes), "Baseline integrity failed");
  report.baseline = { sha256: pin, rawBytes: size, manifestGzipBytes: asset?.gzip ?? null,
    compactBytes: asset?.compact?.bytes ?? null, downloadBytes: null };
  const gzip = z.gzipSync(raw, { level: 9 });
  const brotli = br(raw);
  const codecs = [
    ["gzip9", gzip, z.gunzipSync],
    ["br6", brotli, z.brotliDecompressSync],
    ["zstd9", z.zstdCompressSync(raw, { params: { [z.constants.ZSTD_c_compressionLevel]: 9 } }), z.zstdDecompressSync],
  ];
  for (const [variant, data, decode] of codecs) {
    const start = performance.now();
    const decoded = decode(data, { maxOutputLength: size });
    const decodeMs = performance.now() - start;
    assert.equal(decoded.length, size);
    const decodedSha256 = hash(decoded);
    assert.equal(decodedSha256, pin);
    assert(decoded.equals(raw), "Decoded bytes differ from the original");
    report.candidates.push({ variant, encodedBytes: data.length, decodeMs, kind: "transport", decodedSha256, exact: true, downloadBytes: null });
  }
  const reference = asset?.compact?.bytes ?? asset?.gzip ?? size;
  report.fileShortlist = report.candidates.filter(c => c.encodedBytes < reference).sort((a,b) => a.encodedBytes - b.encodedBytes).map(c => c.variant);
  report.shortlist = [];
  report.next = "Verify unchanged model bytes, runtime costs and output on each requested device";
  report.recommendedVariant = "baseline";
  if (!(asset && repo === "onnx-community/ormbg-ONNX" && name === "onnx/model_quantized.onnx" &&
    input.task === "cutout" && input.devices.includes("desktop-cpu") && input.fixtures?.length && input.port)) {
    if (input.sweep) {
      report.pending = ["quantized", "mixed", "gptq", "tdk", "pruned", "distilled", "lazy", "cache"];
      report.limitations.push("Full sweep requires pinned OR-MBG Q8, task cutout, desktop-cpu, fixtures and a port");
    }
    report.limitations.push("File screening only. App transfer, quality, fallback and devices pending");
    report.status = "review";
    return;
  }
  const { prove } = await import("./cutout.mjs");
  const damaged = Buffer.from(raw);
  damaged[0] ^= 1;
  const early = br(damaged);
  damaged[0] ^= 1;
  damaged[damaged.length - 1] ^= 1;
  const bodies = { raw, gzip, br: brotli, early, late: br(damaged) };
  report.runs = [];
  for (const [i, fixture] of input.fixtures.entries()) {
    report.runs.push(await prove(mkdtempSync(join(dir, "case-")), input.port, resolve(fixture), pin, bodies, input.alphaChecks?.[i] ?? []));
  }
  const first = report.runs[0];
  report.baseline.downloadBytes = first.gzip.downloadBytes;
  report.candidates[0].downloadBytes = first.gzip.downloadBytes;
  report.candidates[1].downloadBytes = first.br.downloadBytes;
  report.savedVsManifestBytes = reference - first.br.downloadBytes;
  const checked = report.runs.every(r => r.checks.length && r.checks.every(c => c.pass));
  report.quality = { parity: "exact exported PNG and RGBA", alphaChecks: checked ? "pass" :
    report.runs.some(r => r.checks.some(c => !c.pass)) ? "fail" : "pending" };
  if (!checked) report.limitations.push("Review expected alpha on baseline and candidate before using the output");
  report.fallback = "Early and late corruption recovered via raw retry. Poisoned cache repaired. Empty offline and wrong pin rejected.";
  report.runtime = { additionalDownloadBytes: 0, decoder: "Installed Node HTTP stack", timing: "processMs includes startup through child exit" };
  assert(report.quality.alphaChecks !== "fail", "Baseline alpha probe failed");
  if (input.targets) {
    const { judge } = await import("./judge.mjs");
    report.baseline.outputs = report.runs.map(r => ({ path: r.gzip.outputPath, sha256: r.gzip.png }));
    report.baseline.quality = { pairs: report.runs.map(r => ({
      probes: r.checks.map(c => ({ ...c, target: c.expected })),
    })) };
    report.groundTruth = await judge(report, input.targets);
  }
  report.shortlist = report.candidates.filter(c => c.downloadBytes && c.downloadBytes < report.baseline.downloadBytes &&
    c.decodedSha256 === pin).map(c => c.variant);
  if (input.sweep === true) {
    assert(input.allowWeightChanges === true, "Separate allowWeightChanges opt-in required");
    assert(checked, "Supply baseline probes for each fixture");
    const { sweep } = await import("./sweep.mjs");
    return sweep(input, report, dir, file, bodies);
  }
  report.deviceGates["desktop-cpu"] = "pass";
  report.limitations.push("Loopback HTTP body bytes, regenerated gzip and prototype br response at gzip URL. No browser, live mirror or physical phone proof. One latency and RSS sample per case.");
  report.status = checked && Object.values(report.deviceGates).every(g => g === "pass") ? "pass" : "review";
}

if (process.argv[1] === import.meta.filename) {
  const request = resolve(process.argv[2]);
  const dir = mkdtempSync(join(dirname(request), "comparison-"));
  const report = { status: "blocked", baseline: null, candidates: [], recommendedVariant: null,
    quality: "pending", fallback: "pending", deviceGates: {}, limitations: [], evidence: dir };
  try {
    const input = JSON.parse(readFileSync(request));
    assert(Array.isArray(input.devices) && input.devices.every(d => typeof d === "string" && d.trim()), "Supply device names");
    report.deviceGates = Object.fromEntries(input.devices.map(d => [d, "pending"]));
    report.task = input.task;
    await compare(input, report, dir);
  } catch (error) {
    report.status = "blocked";
    report.shortlist = [];
    report.recommendedVariant = null;
    report.limitations.push(error.message);
    process.exitCode = 1;
  }
  const json = JSON.stringify(report, null, 2);
  writeFileSync(join(dir, "report.json"), json);
  console.log(json);
}
