import { createRequire } from "node:module";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { pack } from "./tdk.mjs";
import { prove } from "./cutout.mjs";

const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const alpha = path => sharp(path).extractChannel(3).raw().toBuffer({ resolveWithObject: true });

async function trial(dir, port, mode, raw, body, fixtures) {
  mkdirSync(dir);
  const cache = join(dir, "cache");
  const requests = [];
  const server = createServer((req, res) => {
    res.setHeader("Content-Length", body.length);
    if (mode !== "tdk") res.setHeader("Content-Encoding", "gzip");
    res.on("finish", () => requests.push(body.length));
    res.end(body);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  try {
    const pin = hash(raw), packedPin = hash(body);
    const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, "trial.mjs"),
      dir, String(port), mode, pin, String(raw.length), packedPin, ...fixtures.map(f => resolve(f))], {
      timeout: 300000, env: { ...process.env, QA_MODEL_DIR: cache, TOOLDRAWER_CACHE_DIR: cache,
        TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID() },
    });
    assert.deepEqual(requests, mode === "lazy" ? [] : [body.length]);
    return { variant: mode, sha256: pin, packedSha256: packedPin, rawBytes: raw.length,
      downloadBytes: requests[0] ?? 0, ...JSON.parse(stdout) };
  } finally {
    server.close();
  }
}

export async function evaluate(input, report, dir, bodies) {
  report.build = JSON.parse(readFileSync(join(dir, "build.json")));
  const { fixtures, port } = input;
  const bad = Buffer.from(bodies.raw);
  bad[0] ^= 1;
  const { brotliCompressSync, constants } = await import("node:zlib");
  bodies.bad = brotliCompressSync(bad, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
  const proof = await prove(dir, port, resolve(fixtures[0]), report.baseline.sha256, bodies, input.alphaChecks?.[0] ?? []);
  report.runs = [proof];
  report.fallback = "Baseline adapter corruption rejected, raw retry and offline verified. Variant fallback pending.";
  report.candidates[0].downloadBytes = proof.gzip.downloadBytes;
  report.candidates[1].downloadBytes = proof.br.downloadBytes;
  const run = (mode, raw, body) => trial(join(dir, mode), port, mode, raw, body, fixtures);
  Object.assign(report.baseline, await run("baseline", bodies.raw, bodies.gzip));
  assert.equal(report.baseline.outputs[0].sha256, proof.gzip.png);
  const refs = await Promise.all(report.baseline.outputs.map(o => alpha(o.path)));
  report.baseline.quality = await score(report.baseline, refs, input);
  for (const mode of ["quantized", "mixed", "gptq", "tdk", "pruned", "distilled", "lazy"]) {
    try {
      const raw = mode === "lazy" ? Buffer.alloc(0) :
        readFileSync(join(dir, (mode === "tdk" ? "gptq" : mode) + ".onnx"));
      const body = mode === "tdk" ? await pack(raw, JSON.parse(readFileSync(join(dir, "offsets.json")))) :
        mode === "lazy" ? raw : gzipSync(raw, { level: 9 });
      if (mode === "tdk") writeFileSync(join(dir, "gptq.tdk"), body);
      const result = await run(mode, raw, body);
      result.quality = await score(result, refs, input);
      report.candidates.push(result);
    } catch (err) {
      report.candidates.push({ variant: mode, status: "blocked", error: err.message });
    }
    writeFileSync(join(dir, "progress.json"), JSON.stringify(report, null, 2));
  }
  finish(report);
}

export function metrics(ref, actual, width, checks) {
  assert.equal(actual.length, ref.length);
  let union = 0, intersection = 0, error = 0, edges = 0, edgeError = 0, lost = 0;
  for (let i = 0; i < ref.length; i++) {
    const a = ref[i] >= 128, b = actual[i] >= 128;
    if (a || b) union++;
    if (a && b) intersection++;
    if (a && !b) lost++;
    const diff = Math.abs(ref[i] - actual[i]);
    error += diff;
    if ((i % width && a !== (ref[i-1] >= 128)) || (i >= width && a !== (ref[i-width] >= 128))) {
      edges++;
      edgeError += diff;
    }
  }
  const probes = checks.map(([x,y,target]) => {
    assert(Number.isInteger(x) && x >= 0 && x < width);
    assert(Number.isInteger(y) && y >= 0 && y < actual.length / width && [0,255].includes(target));
    const alpha = actual[y*width+x];
    return { x, y, target, alpha, pass: Math.abs(alpha-target) < 15 };
  });
  return { iou: union ? intersection / union : 0, lostForegroundPixels: lost,
    mae: error / (255 * actual.length), edgeMae: edges ? edgeError / (255 * edges) : null, probes };
}

async function score(run, refs, input) {
  const pairs = [];
  for (const [i, output] of run.outputs.entries()) {
    const { data, info } = await alpha(output.path);
    const ref = refs[i];
    assert.equal(info.width, ref.info.width);
    pairs.push(metrics(ref.data, data, info.width, input.alphaChecks?.[i] ?? []));
  }
  const errors = pairs.map(p => p.mae).sort((a,b) => a-b);
  return { pairs, meanMae: errors.reduce((a,b) => a+b) / errors.length,
    p95Mae: errors[Math.ceil(.95 * errors.length)-1], worstIou: Math.min(...pairs.map(p => p.iou)),
    failedProbes: pairs.flatMap(p => p.probes).filter(p => !p.pass).length };
}

export function finish(report) {
  const trials = report.candidates.filter(c => c.outputs);
  const teacher = report.baseline;
  for (const c of trials) {
    const parity = c.outputs.every((o,i) => o.sha256 === teacher.outputs[i].sha256);
    c.exactOutput = parity;
    c.savedBytes = teacher.downloadBytes - c.downloadBytes;
    c.status = c.variant === "lazy" ? "conditional" : parity ? "exact" : "review";
  }
  report.shortlist = trials.filter(c => c.status === "exact" && c.savedBytes > 0)
    .sort((a,b) => a.downloadBytes-b.downloadBytes).map(c => c.variant);
  report.quality = "Paired alpha vs shipped CLI and expected probes. Human review pending.";
  report.deviceGates["desktop-cpu"] = trials.length === 7 ? "pass" : "review";
  report.status = "review";
  report.next = "Inspect worst masks and repeat on independent representative data before promotion.";
  report.limitations.push("Research-only loopback payloads with process-local candidate pins. TDK decodes in an adapter. Lazy uses the flat artwork path only. First export is cold. Later exports reuse the session. No physical phone, browser or live proof.");
}
