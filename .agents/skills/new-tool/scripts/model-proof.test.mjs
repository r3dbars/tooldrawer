// Focused offline tests for static screening, weight-format validation,
// workflow/PNG/audit verification, raw requirements evidence, and fail-closed
// review behavior (genuine ONNX & non-ONNX, nondeterminism, PNG exact, B1-B7).
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { fingerprint } from "./evidence.mjs";
import { localRequest } from "./local-evidence.mjs";
import { assess } from "./requirements.mjs";
import { inspect } from "./trial.mjs";
import { workflowReview } from "./workflow.mjs";
import {
  hasCorrectionAsModelProofText,
  hasMadeUpResultText,
  comparePngPixels,
  decodePngRgba,
  hasScriptedCorrectionText,
  hasStubInferenceText,
  inspectCandidateCode,
  inspectCpuEvidence,
  screenModelEvidence,
  stripJsComments,
  verifyModelProof,
  verifyModelWeightFile,
} from "./model-proof.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const TRIAL_SCRIPT = fileURLToPath(new URL("./trial.mjs", import.meta.url));
const REVIEW_SCRIPT = fileURLToPath(new URL("./review.mjs", import.meta.url));
const sha = (v) => createHash("sha256").update(v).digest("hex");

function makeWork(t, prefix = "model-proof-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, Buffer.isBuffer(data) ? data : typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    return file;
  };
  return { dir, put };
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba, { channels = 4, level = 6, chunksAfterIdat = [] } = {}) {
  const colorType = channels === 4 ? 6 : 2;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const stride = width * channels;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = y * (1 + stride) + 1 + x * channels;
      raw[di] = rgba[si];
      raw[di + 1] = rgba[si + 1];
      raw[di + 2] = rgba[si + 2];
      if (channels === 4) raw[di + 3] = rgba[si + 3];
    }
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level })),
    ...chunksAfterIdat,
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makePattern(w, h, base) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (base + x * 13) % 256;
      buf[i + 1] = (base + y * 17) % 256;
      buf[i + 2] = (base + (x + y) * 7) % 256;
      buf[i + 3] = 255;
    }
  }
  return buf;
}

function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function pbBytes(fieldNum, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

function pbVarint(fieldNum, value) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function makeValidOnnx() {
  const node = Buffer.concat([pbBytes(1, "x"), pbBytes(2, "y"), pbBytes(4, "Identity")]);
  const initializer = Buffer.concat([pbBytes(8, "w"), pbVarint(2, 1), pbBytes(9, Buffer.from([0, 0, 128, 63]))]);
  const input = pbBytes(1, "x");
  const output = pbBytes(1, "y");
  const graph = Buffer.concat([pbBytes(1, node), pbBytes(2, "g"), pbBytes(5, initializer), pbBytes(11, input), pbBytes(12, output)]);
  const opset = pbVarint(2, 17);
  return Buffer.concat([pbVarint(1, 9), pbBytes(8, opset), pbBytes(7, graph)]);
}

function makeConstantNodeOnnx() {
  // Paddle2ONNX-style graph: zero field-5 initializers; weights live in Constant node attributes.
  const constNode = Buffer.concat([pbBytes(2, "w"), pbBytes(4, "Constant"), pbBytes(5, Buffer.concat([pbBytes(1, "value"), pbBytes(5, Buffer.from([1, 2, 3, 4]))]))]);
  const addNode = Buffer.concat([pbBytes(1, "x"), pbBytes(1, "w"), pbBytes(2, "y"), pbBytes(4, "Add")]);
  const graph = Buffer.concat([pbBytes(1, constNode), pbBytes(1, addNode), pbBytes(2, "g"), pbBytes(11, pbBytes(1, "x")), pbBytes(12, pbBytes(1, "y"))]);
  return Buffer.concat([pbVarint(1, 9), pbBytes(8, pbVarint(2, 17)), pbBytes(7, graph)]);
}

function makeWeightlessIdentityOnnx() {
  const node = Buffer.concat([pbBytes(1, "x"), pbBytes(2, "y"), pbBytes(4, "Identity")]);
  const graph = Buffer.concat([pbBytes(1, node), pbBytes(2, "g"), pbBytes(11, pbBytes(1, "x")), pbBytes(12, pbBytes(1, "y"))]);
  return Buffer.concat([pbVarint(1, 9), pbBytes(8, pbVarint(2, 17)), pbBytes(7, graph)]);
}

function makeEmptyGraphOnnx(padBytes = 4096) {
  const graph = pbBytes(2, "g");
  const header = Buffer.concat([pbVarint(1, 9), pbBytes(7, graph)]);
  const pad = Buffer.alloc(Math.max(16, padBytes - header.length - 4), 0x20);
  return Buffer.concat([header, pbBytes(6, pad)]);
}

function makeValidSafetensors() {
  const data = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) data.writeFloatLE(i + 1.5, i * 4);
  const header = Buffer.from(JSON.stringify({
    __metadata__: { format: "pt" },
    "layer.weight": { dtype: "F32", shape: [2, 2], data_offsets: [0, 16] },
  }), "utf8");
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(header.length), 0);
  return Buffer.concat([len, header, data]);
}

function makeValidWasm() {
  // Valid WASM v1 module with Type(1), Function(3), and Code(10) sections.
  return Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b,
  ]);
}

function makeValidGguf() {
  const hdr = Buffer.alloc(24);
  hdr.write("GGUF", 0, "ascii");
  hdr.writeUInt32LE(3, 4);
  hdr.writeBigUInt64LE(2n, 8);
  hdr.writeBigUInt64LE(1n, 16);
  const payload = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  return Buffer.concat([hdr, payload]);
}

function makeValidTflite() {
  const buf = Buffer.alloc(32);
  buf.writeUInt32LE(16, 0);
  buf.write("TFL3", 4, "ascii");
  // Structural fixture only. A one-field root table declares schema version 3.
  buf.writeUInt16LE(6, 8);
  buf.writeUInt16LE(8, 10);
  buf.writeUInt16LE(4, 12);
  buf.writeInt32LE(8, 16);
  buf.writeUInt32LE(3, 20);
  return buf;
}

function buildEndToEndTrial(t, { id, weightsName, weightsBuf, intakeGraphs = [], writeCode, workflowExtra = {}, extraPins = [] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "td-e2e-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const trialDir = join(root, "trial");
  const binDir = join(root, "bin");
  mkdirSync(join(repo, "src/tools", id), { recursive: true });
  mkdirSync(join(repo, "packages/tooldrawer/src/tools"), { recursive: true });
  mkdirSync(join(repo, "packages/tooldrawer/src/shared"), { recursive: true });
  mkdirSync(join(repo, "tests/qa"), { recursive: true });
  mkdirSync(join(repo, "public/art/tools"), { recursive: true });
  writeFileSync(join(repo, `public/art/tools/${id}.svg`), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>\n');
  mkdirSync(trialDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeCode(repo);

  const commit = "3".repeat(40);
  const gitShim = join(binDir, "git");
  writeFileSync(gitShim, `#!/bin/sh
if [ "$1" = "--no-optional-locks" ]; then shift; fi
case "$1" in
  status) exit 0 ;;
  grep) exit 1 ;;
  rev-parse) echo "${commit}"; exit 0 ;;
  *) exit 0 ;;
esac
`);
  chmodSync(gitShim, 0o755);

  const put = (name, data) => {
    const p = join(trialDir, name);
    writeFileSync(p, Buffer.isBuffer(data) ? data : typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    return p;
  };
  const model = "example/demo-model", revision = "b".repeat(40);
  const weights = put(weightsName, weightsBuf);
  const extraPinEntries = extraPins.map(({ name, data }) => {
    const file = put(name, data);
    return { name, file, sha256: fingerprint(file).sha256, bytes: readFileSync(file).length };
  });
  const intakePath = put("intake.json", {
    model, revision,
    source: `https://huggingface.co/api/models/${model}/revision/${revision}?blobs=true`,
    card: `https://huggingface.co/${model}/tree/${revision}`,
    outcome: "Classify notes locally",
    license: "mit", terms: {}, notices: ["LICENSE"],
    graphs: intakeGraphs.map((g) => ({ ...g, sha256: g.sha256 ?? fingerprint(weights).sha256 })),
    external: [],
    support: extraPinEntries.map(({ name, bytes }) => ({ file: name, bytes })),
    blocked: [], review: [], status: "candidate",
  });
  const terms = put("LICENSE.txt", "MIT License verified text fixture");
  const license = put("license.json", {
    model, revision, card: `https://huggingface.co/${model}/tree/${revision}`,
    file: terms, licenseSha256: fingerprint(terms).sha256,
    terms: "MIT license verified on pinned revision",
    dependencies: "No external non-MIT weights required",
    trainingData: "Public domain corpus verified for testing",
    flags: [], resolutions: [],
  });
  const c0In = put("c0-in.txt", "apple"), c0Exp = put("c0-exp.json", '{"tag":"fruit"}\n');
  const c1In = put("c1-in.txt", "chair"), c1Exp = put("c1-exp.json", '{"tag":"object"}\n');
  const c1Out = put("c1-out.json", '{"tag":"object"}\n');
  const modelOff = put("c1-off.json", '{"tag":"none"}\n');
  const quality = put("quality.md", "Verified synthetic outputs on CPU (2/2 vs rule-based fallback baseline 0/2). Not a stub adapter.");
  const rightsObj = {
    model, revision, rights: "pass", licenseEvidence: license,
    brief: {
      original: "Classify notes locally with the pinned model and save JSON labels.",
      requirements: [{ instruction: "Save matching JSON labels", check: "Inspect both JSON exports", mandatory: true }],
    },
    pins: [
      { name: weightsName, file: weights, sha256: fingerprint(weights).sha256 },
      ...extraPinEntries.map(({ name, file, sha256 }) => ({ name, file, sha256 })),
    ],
    cases: [{ input: c0In, expected: c0Exp }, { input: c1In, expected: c1Exp }],
  };
  put("rights.json", rightsObj);
  const cpuObj = {
    model, revision, id, backend: "cpu", runtime: "pure-js", elapsedMs: 12,
    command: "node scripts/run-eval.mjs --cpu",
    notes: "Evaluated with label lookup table on CPU.",
    input: c1In, expected: c1Exp, inputSha256: fingerprint(c1In).sha256, outputSha256: fingerprint(c1Out).sha256,
    licenseSha256: fingerprint(license).sha256, modelFile: weights, modelSha256: fingerprint(weights).sha256,
  };
  const cpuPath = put("cpu.json", cpuObj);
  const checksPath = put("checks.json", {
    model, revision, id, rights: "pass", cpu: "pass",
    licenseEvidence: license, cpuEvidence: cpuPath, outputEvidence: c1Out,
    modelOff, qualityEvidence: quality, gaps: "Measured on synthetic results; real photos untested.",
  });

  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  const packRes = spawnSync(process.execPath, [TRIAL_SCRIPT, "pack", trialDir], { cwd: repo, env, encoding: "utf8" });
  assert.equal(packRes.status, 0, packRes.stderr);

  const baseline = JSON.parse(readFileSync(join(trialDir, "baseline.json"), "utf8"));
  const basis = [...baseline.clearance, ...[checksPath, cpuPath, quality, c1Out, modelOff].map(fingerprint)];
  const stamp = { commit, baseline: fingerprint(join(trialDir, "baseline.json")), basis };

  const prevCwd = process.cwd();
  process.chdir(repo);
  const evidence = [];
  try {
    for (const [i, c] of rightsObj.cases.entries()) {
      const caseKey = sha(JSON.stringify({ index: i, stamp }));
      const runDir = join(trialDir, "run-" + i + "-" + caseKey.slice(0, 12));
      mkdirSync(runDir, { recursive: true });
      const val = i === 0 ? '{"tag":"fruit"}\n' : '{"tag":"object"}\n';
      const web = join(runDir, "web.json");
      writeFileSync(web, val);
      const dl = fingerprint(web);
      writeFileSync(join(runDir, "web-checkpoint.json"), JSON.stringify({ caseKey, web, download: dl }));

      const reqKey = localRequest(id, c, commit);
      const pDir = join(runDir, "proof-" + reqKey.slice(0, 12));
      mkdirSync(join(pDir, "batch"), { recursive: true });
      const cliP = join(pDir, "cli.json"); writeFileSync(cliP, val);
      const stdioP = join(pDir, "stdio.json"); writeFileSync(stdioP, val);
      const batchP = join(pDir, "batch", "out.json"); writeFileSync(batchP, val);
      const cliF = fingerprint(cliP), stdioF = fingerprint(stdioP), batchF = fingerprint(batchP), inF = fingerprint(c.input);
      writeFileSync(join(pDir, "batch/tooldrawer-batch.json"), JSON.stringify({
        kind: "tooldrawer-batch", state: "finished", steps: [id],
        summary: { ok: true, total: 1, succeeded: 1, failed: 0, skipped: 0 },
        items: [{ status: "succeeded", skipped: false, inputPath: c.input, outputs: [{ tool: id, path: batchP, sha256: batchF.sha256, bytes: batchF.bytes }] }],
        checkpoints: { "out.json": { tool: id, itemDone: true, input: { path: c.input, bytes: inF.bytes, sha256: inF.sha256 }, output: { bytes: batchF.bytes, sha256: batchF.sha256 } } },
      }));
      const surfaces = { cli: cliF, stdio: stdioF, batch: batchF };
      writeFileSync(join(pDir, "checkpoint.json"), JSON.stringify({ requestKey: reqKey, surfaces }));
      const local = join(pDir, "proof.json");
      writeFileSync(local, JSON.stringify({ id, requestKey: reqKey, cli: cliP, stdio: stdioP, batch: batchP, bytes: cliF.bytes, sha256: cliF.sha256, surfaces }));
      const proofF = fingerprint(local);
      writeFileSync(join(trialDir, `case-${i}.json`), JSON.stringify({ ...stamp, web, local, download: dl, proof: proofF }));
      evidence.push({ files: [c.input, c.expected, web, cliP, stdioP, batchP].map(fingerprint), receipt: proofF });
    }
  } finally {
    process.chdir(prevCwd);
  }
  put("verified.json", { stamp, evidence });
  put("findings.json", [{
    instruction: "Save matching JSON labels", status: "pass",
    observation: "Reopened synthetic outputs and confirmed real model beat rule-based fallback.",
    files: evidence.map((e) => e.files[2]),
  }]);
  const labels = ["td_run_started", "td_run_finished.step_complete", "td_export.browser_started"];
  const auditP = put("audit.json", {
    id, commit,
    web: { probe: "audit", run: "0123456789", expected: labels, observed: labels },
    panel: { probe: "audit", run: "abcdef1234", expected: labels, observed: labels },
  });
  const savedP = put("retry.json", '{"tag":"edited"}\n');
  const retainedP = put("retained.json", '{"tag":"edited"}\n');
  put("workflow.json", {
    id, commit,
    sample: evidence[0].files[2].sha256,
    replacement: evidence[1].files[2].sha256,
    afterLateSample: fingerprint(put("late.json", '{"tag":"object"}\n')),
    comparison: "Source note says edited, preview showed wrong",
    correction: "Changed wrong to edited in the editor",
    reopened: "Reopened JSON tag reads edited",
    retryHint: "Choose a valid UTF-8 text note",
    action: "edit",
    imperfect: fingerprint(put("mistake.json", '{"tag":"wrong"}\n')),
    corrected: fingerprint(put("target.json", '{"tag":"edited"}\n')),
    failedSaveExports: 0,
    retained: fingerprint(retainedP),
    retainedSha256: fingerprint(retainedP).sha256,
    saved: fingerprint(savedP),
    invalidExports: 0,
    invalidStatus: "error",
    recovered: fingerprint(put("recovered.json", '{"tag":"object"}\n')),
    audit: fingerprint(auditP),
    ...workflowExtra,
  });

  return { repo, trialDir, intakePath, env };
}

test("stripJsComments handles regex literals (/[/*]/, /'/), nested templates, and division without hiding stubs or blocking real tools", (t) => {
  const { dir } = makeWork(t, "lexer-");
  const stripped = stripJsComments('const re = /[/*]/;\nconst q = /\'s|\'t/;\nconst d = a / b / c;\nexport const x = "Model adapter pending";\n');
  assert.match(stripped, /Model adapter pending/);
  assert.match(stripped, /const d = a \/ b \/ c;/);

  const tpl = stripJsComments('const s = `prefix ${/* comment */ "a/b"} /* kept in template */`; // tail comment\nconst after = 1;');
  assert.doesNotMatch(tpl, /tail comment/);
  assert.match(tpl, /const after = 1;/);

  for (const prefix of ["if (ok) /[/*]/.test(s);", "export default /[/*]/;"]) {
    assert.match(stripJsComments(prefix + ' const marker = "Model adapter pending";'), /Model adapter pending/);
  }
  assert(hasScriptedCorrectionText("Used page.evaluate(() => {}) to rewrite output"));
  assert(hasScriptedCorrectionText("Output is not empty, scripted correction applied"));
  assert(hasStubInferenceText("No errors found using stub inference"));
  assert(!hasStubInferenceText("The model-off baseline runs without loading the model and scores 0/9."));
  assert(!hasScriptedCorrectionText("Playwright script captured the web download and verified bytes."));
  const id = "regex-real";
  mkdirSync(join(dir, "src/tools", id), { recursive: true });
  mkdirSync(join(dir, "packages/tooldrawer/src/tools"), { recursive: true });
  mkdirSync(join(dir, "tests/qa"), { recursive: true });
  writeFileSync(join(dir, "src/tools", `${id}.js`), 'const re = /[/*]/;\nexport function mount() { return new Worker("./worker.js"); }\n');
  writeFileSync(join(dir, "packages/tooldrawer/src/tools", `${id}.mjs`),
    'const re = /[/*]/;\nimport * as ort from "onnxruntime-node";\nimport { fetchOriginModel } from "../core/origin-assets.mjs";\nexport async function run() { return ort.InferenceSession.create((await fetchOriginModel()).bytes); }\n');
  writeFileSync(join(dir, "tests/qa", `${id}.spec.mjs`),
    'import { test } from "./fixture.mjs";\nconst re = /[/*]/;\ntest("@regex-real", async ({ page }) => { await page.goto("/regex-real"); const dl = await page.waitForEvent("download"); await dl.saveAs(process.env.TD_TRIAL_EXPORT); });\n');
  assert.deepEqual(inspectCandidateCode(dir, id), []);
});

test("B1 end-to-end stub bypass is shut: dead tokens, typeof WebAssembly, 4096 B empty ONNX, indirect copy spec, and nested scripted meta all fail", (t) => {
  const id = "stub-bypass";
  const fakeOnnx = makeEmptyGraphOnnx(4096);
  const { repo, trialDir, intakePath, env } = buildEndToEndTrial(t, {
    id,
    weightsName: "model.onnx",
    weightsBuf: fakeOnnx,
    intakeGraphs: [{ file: "model.onnx", bytes: fakeOnnx.length, tensors: [], graphBytes: fakeOnnx.length }],
    workflowExtra: { meta: { scripted: true, driver: "playwright-evaluate" } },
    writeCode: (r) => {
      writeFileSync(join(r, `src/tools/${id}.js`),
        `import "./${id}/worker.js";\nexport const _unusedRef = "origins.json";\nexport async function run() { return new Blob(['{"tag":"object"}\\n']); }\n`);
      writeFileSync(join(r, `src/tools/${id}/worker.js`),
        `const _unusedRuntime = typeof WebAssembly;\nexport function infer() { return '{"tag":"object"}\\n'; }\n`);
      writeFileSync(join(r, `packages/tooldrawer/src/tools/${id}.mjs`),
        `import ort from "onnxruntime-node";\nconst _dead = ["origins.json", "onnxruntime-node"];\nexport async function stubBypass() { return '{"tag":"object"}\\n'; }\n`);
      writeFileSync(join(r, `tests/qa/${id}.spec.mjs`),
        'import { copyFileSync } from "node:fs";\nconst src = process.env["TD_TRIAL_" + "EXPECTED"];\ncopyFileSync(src, process.env.TD_TRIAL_EXPORT);\nexport function _neverCalled(page) { return page.waitForEvent("download"); }\n');
    },
  });

  const rev = spawnSync(process.execPath, [TRIAL_SCRIPT, "review", trialDir], { cwd: repo, env, encoding: "utf8" });
  assert.equal(rev.status, 2, rev.stdout + rev.stderr);
  assert.match(rev.stdout, /"complete": false/);
  assert.match(rev.stdout, /"provesInference": false/);
  assert.match(rev.stdout, /"staticChecks": \{\s*"pass": false/);
  assert.match(rev.stdout, /lacks executable nodes, initializers, inputs, or outputs/);
  assert.match(rev.stdout, /workflow\.meta\.scripted/);

  const ws = spawnSync(process.execPath, [REVIEW_SCRIPT, intakePath, id], { cwd: repo, env, encoding: "utf8" });
  assert.equal(ws.status, 0, ws.stderr);
  assert.match(ws.stdout, /\[BLOCKED — static screening\]/);
  assert.match(ws.stdout, /Static screening blockers — /);
});

test("non-ONNX structural fixtures and simulated trial receipts pass screening without claiming inference", (t) => {
  const { put } = makeWork(t, "non-onnx-");

  // Valid formats pass weight screening.
  const goodOnnx = put("good.onnx", makeValidOnnx());
  const goodConstOnnx = put("good-const.onnx", makeConstantNodeOnnx());
  const goodSafe = put("good.safetensors", makeValidSafetensors());
  const goodWasm = put("good.wasm", makeValidWasm());
  const goodGguf = put("good.gguf", makeValidGguf());
  const goodTflite = put("good.tflite", makeValidTflite());
  const goodTfjs = put("model.json", { modelTopology: { class_name: "Sequential" }, weightsManifest: [{ paths: ["shard.bin"] }] });
  // Binary shard with a 4096-byte zero-padded header followed by real weights must NOT false-positive.
  const paddedBin = put("shard.bin", Buffer.concat([Buffer.alloc(4096, 0), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])]));
  const tokJson = put("tokenizer_config.json", { model_max_length: 512, placeholder_token: "[DUMMY]", pad_token: "<pad>" });

  const blob = put("weights-blob", "0123456789abcdef");
  assert.ok(inspectCpuEvidence({
    intake: { graphs: [{ file: "model.onnx" }] },
    rights: { pins: [{ name: "model.onnx", file: blob }] },
    checks: {}, run: { modelFile: blob },
  }).some(reason => /ONNX/.test(reason)));
  assert.ok(verifyModelWeightFile(put("broken.wasm", Buffer.from("0061736d010000000a02ffff", "hex"))));
  assert.equal(verifyModelWeightFile(goodOnnx), null);
  assert.equal(verifyModelWeightFile(goodConstOnnx), null);
  assert.equal(verifyModelWeightFile(goodSafe), null);
  assert.equal(verifyModelWeightFile(goodWasm), null);
  assert.equal(verifyModelWeightFile(goodGguf), null);
  assert.equal(verifyModelWeightFile(goodTflite), null);
  assert.equal(verifyModelWeightFile(goodTfjs, null, { isPrimaryModel: true }), null);
  assert.equal(verifyModelWeightFile(paddedBin), null);
  assert.equal(verifyModelWeightFile(tokJson), null);

  // Fake / stub non-ONNX & ONNX weight files fail.
  const badMetaOnlySafe = (() => {
    const h = Buffer.from(JSON.stringify({ __metadata__: { note: "no tensors" } }));
    const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(h.length), 0);
    return put("bad-meta.safetensors", Buffer.concat([l, h]));
  })();
  const badEmptyWasm = put("bad-empty.wasm", Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  const badTinyGguf = put("bad-tiny.gguf", Buffer.from("GGUF0000"));
  const badTflite = put("bad.tflite", Buffer.from("NOT_A_TFLITE_MODEL_PAYLOAD_1234"));
  const badAllZeroBin = put("zeros.bin", Buffer.alloc(4096, 0));
  const badStubJson = put("bad-model.json", { stub: true, modelTopology: {} });
  const badNoInitOnnx = put("bad-empty.onnx", makeEmptyGraphOnnx(256));
  const badWeightlessOnnx = put("bad-weightless.onnx", makeWeightlessIdentityOnnx());

  for (const bad of [badMetaOnlySafe, badEmptyWasm, badTinyGguf, badTflite, badAllZeroBin, badNoInitOnnx, badWeightlessOnnx]) {
    assert.ok(verifyModelWeightFile(bad), `Expected fake weight ${bad} to fail`);
  }
  assert.ok(verifyModelWeightFile(badStubJson, null, { isPrimaryModel: true }));

  // Simulated pure-JS safetensors trial exercises review only. No model runs.
  const id = "safe-tag";
  const { repo, trialDir, intakePath, env } = buildEndToEndTrial(t, {
    id,
    weightsName: "model.safetensors",
    weightsBuf: makeValidSafetensors(),
    intakeGraphs: [],
    extraPins: [{ name: "tokenizer_config.json", data: { model_max_length: 512, placeholder_token: "[DUMMY]", pad_token: "<pad>" } }],
    writeCode: (r) => {
      writeFileSync(join(r, `src/tools/${id}.js`),
        `import { videoWorker } from "./video-worker.js";\nexport async function run(ctx, [file]) { return [ctx, file, videoWorker("${id}-worker.js")]; }\n`);
      writeFileSync(join(r, `src/tools/${id}/worker.js`),
        `import { runSafetensors } from "./runtime.js";\nself.onmessage = async ({ data }) => self.postMessage(await runSafetensors(data));\n`);
      writeFileSync(join(r, `src/tools/${id}/runtime.js`),
        `import { cachedModel } from "../cached-model.js";\nexport async function runSafetensors(input) { const buf = await cachedModel("https://example.com/model.safetensors", "sha256-x", 64); const view = new DataView(buf); return new Float32Array(view.buffer); }\n`);
      writeFileSync(join(r, `packages/tooldrawer/src/tools/${id}.mjs`),
        `import { runLocalEngine } from "../shared/${id}-engine.js";\nexport async function safeTag(opts) { return runLocalEngine(opts); }\n`);
      writeFileSync(join(r, `packages/tooldrawer/src/shared/${id}-engine.js`),
        `import { readFile } from "node:fs/promises";\nexport async function runLocalEngine({ modelPath }) { const buf = await readFile(modelPath); const weights = new Float32Array(buf.buffer); return weights; }\n`);
      writeFileSync(join(r, `tests/qa/${id}.spec.mjs`),
        `import { readFile, writeFile } from "node:fs/promises";\nimport { test, expect, download } from "./fixture.mjs";\ntest("@${id} saves output", async ({ page }) => { const { TD_TRIAL_INPUT, TD_TRIAL_EXPECTED, TD_TRIAL_EXPORT } = process.env; const expected = await readFile(TD_TRIAL_EXPECTED); await page.goto("/${id}?td_probe=audit"); await page.locator('input[type="file"]').setInputFiles(TD_TRIAL_INPUT); const saved = await download(page, page.getByRole("button", { name: "Save JSON" }), /\\.json$/); if (TD_TRIAL_EXPORT) await writeFile(TD_TRIAL_EXPORT, saved, { flag: "wx" }); expect(saved.equals(expected)).toBe(true); });\n`);
    },
  });

  // Unimported decoy file must not rescue a stub, while modular imports are recognized.
  assert.deepEqual(inspectCandidateCode(repo, id), []);

  const rev = spawnSync(process.execPath, [TRIAL_SCRIPT, "review", trialDir], { cwd: repo, env, encoding: "utf8" });
  assert.equal(rev.status, 0, rev.stdout + rev.stderr);
  assert.match(rev.stdout, /"complete": true/);
  assert.match(rev.stdout, /"staticChecks": \{[\s\S]*"pass": true[\s\S]*"provesInference": false/);
  assert.match(rev.stdout, /static screening cannot prove inference/);
  assert.doesNotMatch(rev.stdout, /"modelProof":/);

  const ws = spawnSync(process.execPath, [REVIEW_SCRIPT, intakePath, id], { cwd: repo, env, encoding: "utf8" });
  assert.equal(ws.status, 0, ws.stderr);
  assert.match(ws.stdout, /Static screening blockers — none detected \(static screening only — does not prove model inference\)/);

  const direct = screenModelEvidence({
    id, cwd: repo,
    intake: JSON.parse(readFileSync(intakePath, "utf8")),
    rights: JSON.parse(readFileSync(join(trialDir, "rights.json"), "utf8")),
    checks: JSON.parse(readFileSync(join(trialDir, "checks.json"), "utf8")),
    run: JSON.parse(readFileSync(join(trialDir, "cpu.json"), "utf8")),
  });
  assert.equal(direct.pass, true);
  assert.equal(direct.provesInference, false);
  assert.equal(direct.kind, "static-screening-only");
  assert.equal(verifyModelProof, screenModelEvidence);

  const spec = join(repo, `tests/qa/${id}.spec.mjs`);
  const source = readFileSync(spec, "utf8");
  writeFileSync(spec, source + '\nconst dst = process.env.TD_TRIAL_EXPORT; const buf = await readFile(process.env.TD_TRIAL_EXPECTED); await writeFile(dst, buf);');
  assert.ok(inspectCandidateCode(repo, id).some(r => /copies expected/.test(r)));
  writeFileSync(spec, source + '\npage.context().route(/worker/, r => r.fulfill({path: "worker.js"}));');
  assert.ok(inspectCandidateCode(repo, id).some(r => /mocks or scripts/.test(r)));
  writeFileSync(spec, source);

  // Unimported decoy in src/tools/<id>/decoy.js cannot rescue a stub panel.
  writeFileSync(join(repo, `src/tools/${id}/decoy.js`), 'export function x() { return new Worker("./worker.js"); }\n');
  writeFileSync(join(repo, `src/tools/${id}.js`), 'export async function run() { return new Blob(["stub"]); }\n');
  assert.ok(inspectCandidateCode(repo, id).some((r) => /does not load pinned model weights/.test(r)));
});

test("B3 & B4: valid CPU/quality metadata and real shipped voice, transcribe, and add-captions spec do not false-fail", (t) => {
  const { put } = makeWork(t, "shipped-fp-");
  const onnxPath = put("model.onnx", makeValidOnnx());
  const tokPath = put("tokenizer_config.json", { model_max_length: 512, placeholder_token: "[DUMMY]", pad_token: "<pad>" });
  const qualPath = put("quality.md", "# Quality\n- Verified synthetic outputs on CPU (9/9 vs rule-based fallback baseline 4/9).\n- Not a stub adapter; ran real runtime.\n");
  const cpuReasons = inspectCpuEvidence({
    intake: {
      graphs: [{ file: "model.onnx", bytes: readFileSync(onnxPath).length }],
      external: [],
      support: [{ file: "tokenizer_config.json", bytes: readFileSync(tokPath).length }],
    },
    rights: { pins: [{ name: "model.onnx", file: onnxPath }, { name: "tokenizer_config.json", file: tokPath }] },
    checks: { qualityEvidence: qualPath, gaps: "Measured on synthetic results only; no synthetic outputs were fabricated." },
    run: { modelFile: onnxPath, runtime: "onnxruntime-node", command: "node scripts/run-eval.mjs --cpu", notes: "Evaluated with label lookup table on CPU." },
  });
  assert.deepEqual(cpuReasons, []);

  // Real shipped voice & transcribe panels and add-captions spec have zero false positives on their checked rules.
  assert.equal(inspectCandidateCode(REPO_ROOT, "voice").some((r) => /src\/tools\/voice\.js does not load/.test(r)), false);
  assert.equal(inspectCandidateCode(REPO_ROOT, "transcribe").some((r) => /src\/tools\/transcribe\.js does not load/.test(r)), false);
  assert.equal(inspectCandidateCode(REPO_ROOT, "add-captions").some((r) => /mocks or scripts inference/.test(r)), false);
});

test("B5: PNG exact vs png-rmse nondeterminism, CRC32/IEND/blank/no-copy enforcement, and multi-run/PII/blocked audit rules", (t) => {
  const { dir, put } = makeWork(t, "png-audit-");
  const writePng = (name, w, h, rgba, opts) => {
    const p = join(dir, name + ".png");
    writeFileSync(p, encodePng(w, h, rgba, opts));
    return fingerprint(p);
  };

  const page = (name, shade, count) => {
    const pixels = Buffer.alloc(100 * 100 * 4, 255);
    for (let i = 0; i < pixels.length; i += 4) pixels.fill(shade, i, i + 3);
    for (let i = 0; i < count; i++) {
      const offset = (20 + i * 12) * 400;
      pixels.fill(Buffer.from([10, 70, 200, 255]), offset, offset + 400);
    }
    return writePng(name, 100, 100, pixels, { channels: 4, level: 3 }).path;
  };
  const truth = page("truth", 255, 5);
  const ruled = { mode: "ruled-page" };
  assert(comparePngPixels(page("aligned", 230, 5), truth, ruled).match);
  assert(!comparePngPixels(page("missing-rule", 230, 4), truth, ruled).match);

  const sampleIn = makePattern(8, 6, 10), sampleOut = makePattern(8, 6, 40);
  const hardIn = makePattern(8, 6, 90), hardOut = makePattern(8, 6, 150);
  const imperfectPx = makePattern(8, 6, 210);
  const evFor = (mode) => [
    {
      files: [
        writePng(`c0-in-${mode}`, 8, 6, sampleIn), writePng(`c0-exp-${mode}`, 8, 6, sampleOut, { channels: 3, level: 9 }),
        writePng(`c0-web-${mode}`, 8, 6, sampleOut, { channels: 4, level: 1 }), writePng(`c0-cli-${mode}`, 8, 6, sampleOut, { channels: 4, level: 6 }),
        writePng(`c0-stdio-${mode}`, 8, 6, sampleOut, { channels: 4, level: 5 }), writePng(`c0-batch-${mode}`, 8, 6, sampleOut, { channels: 4, level: 4 }),
      ],
      ...(mode ? { score: { mode } } : {}),
    },
    {
      files: [
        writePng(`c1-in-${mode}`, 8, 6, hardIn), writePng(`c1-exp-${mode}`, 8, 6, hardOut, { channels: 3, level: 9 }),
        writePng(`c1-web-${mode}`, 8, 6, hardOut, { channels: 4, level: 1 }), writePng(`c1-cli-${mode}`, 8, 6, hardOut, { channels: 4, level: 6 }),
        writePng(`c1-stdio-${mode}`, 8, 6, hardOut, { channels: 4, level: 5 }), writePng(`c1-batch-${mode}`, 8, 6, hardOut, { channels: 4, level: 4 }),
      ],
      ...(mode ? { score: { mode } } : {}),
    },
  ];

  const id = "rotate-scan", commit = "a".repeat(40);
  const labels = ["td_run_started", "td_run_finished.step_complete", "td_export.requested", "td_export.browser_started"];
  const makeAudit = (name, patch = {}) => fingerprint(put(name, {
    id, commit,
    web: { probe: "audit", run: "a1b2c3d4e5", expected: labels, observed: labels, url: "https://tooldrawer.app/rotate-scan?td_probe=audit", ...patch.web },
    panel: { probe: "audit", run: "f6a7b8c9d0", expected: labels, observed: labels, ...patch.panel },
    ...patch.root,
  }));

  const evExactPng = evFor("png-rgba-exact");
  const evRmsePng = evFor("png-rmse");
  const evByteExact = evFor(null);
  const saved = writePng("saved", 8, 6, hardOut, { channels: 4, level: 1 });
  const corrected = writePng("corrected", 8, 6, hardOut, { channels: 3, level: 9 });
  assert.notEqual(saved.sha256, corrected.sha256);

  const baseFlow = (ev) => ({
    id, commit,
    sample: ev[0].files[2].sha256,
    replacement: ev[1].files[2].sha256,
    afterLateSample: writePng("late-" + Math.random().toString(36).slice(2), 8, 6, hardOut, { channels: 4, level: 2 }),
    comparison: "Baseline left page rotated upside down",
    correction: "Rotated page upright before saving",
    reopened: "Reopened PNG shows upright heading and grid",
    retryHint: "Choose a valid PNG image file",
    action: "edit",
    imperfect: writePng("imp-" + Math.random().toString(36).slice(2), 8, 6, imperfectPx, { channels: 4, level: 3 }),
    corrected,
    failedSaveExports: 0,
    retained: writePng("ret-" + Math.random().toString(36).slice(2), 8, 6, hardOut, { channels: 4, level: 3 }),
    saved,
    invalidExports: 0,
    invalidStatus: "error",
    recovered: writePng("rec-" + Math.random().toString(36).slice(2), 8, 6, hardOut, { channels: 4, level: 2 }),
    audit: makeAudit("audit-ok-" + Math.random().toString(36).slice(2) + ".json"),
  });

  // 1. Cross-encoder png-rgba-exact passes (and safe audit URL passes), while byte-exact mode rejects container mismatch!
  assert.deepEqual(workflowReview(baseFlow(evExactPng), evExactPng, id, commit), { output: { pass: true }, localAudit: { pass: true } });
  assert.equal(workflowReview(baseFlow(evByteExact), evByteExact, id, commit).output.pass, false);

  // 2. png-rmse accepts 1-pixel +/-2 antialiased diff (RMSE << 12), while png-rgba-exact rejects maxDiff=2!
  const antialiasPx = Buffer.from(hardOut);
  antialiasPx[0] = Math.max(0, antialiasPx[0] - 2);
  const savedAa = writePng("saved-aa", 8, 6, antialiasPx, { channels: 4, level: 1 });
  const retAa = writePng("ret-aa", 8, 6, antialiasPx, { channels: 4, level: 2 });
  assert.equal(workflowReview({ ...baseFlow(evRmsePng), saved: savedAa, retained: retAa }, evRmsePng, id, commit).output.pass, true);
  assert.equal(workflowReview({ ...baseFlow(evExactPng), saved: savedAa, retained: retAa }, evExactPng, id, commit).output.pass, false);

  // 3. Corrupt IDAT CRC32, trailing bytes after IEND, blank solid PNG, verbatim byte copy of corrected, and nondeterministic flags all FAIL!
  const rawGood = Buffer.from(encodePng(8, 6, hardOut, { channels: 4, level: 1 }));
  const idatIdx = rawGood.indexOf(Buffer.from("IDAT"));
  const crcOff = idatIdx + 4 + rawGood.readUInt32BE(idatIdx - 4);
  const badCrcBuf = Buffer.from(rawGood);
  badCrcBuf[crcOff] ^= 0xff;
  const badCrcPath = put("bad-crc.png", badCrcBuf);
  assert.throws(() => decodePngRgba(badCrcPath), /CRC32/);

  const trailingPath = put("trailing.png", Buffer.concat([rawGood, Buffer.from("TRAILING")]));
  assert.throws(() => decodePngRgba(trailingPath), /trailing bytes/);

  const solidWhite = Buffer.alloc(8 * 6 * 4, 255);
  const blankA = writePng("blank-a", 8, 6, solidWhite, { channels: 4, level: 1 });
  const blankB = writePng("blank-b", 8, 6, solidWhite, { channels: 3, level: 9 });
  assert.equal(comparePngPixels(blankA.path, blankB.path).match, false);
  assert.equal(workflowReview({ ...baseFlow(evExactPng), saved: blankA, retained: writePng("blank-r", 8, 6, solidWhite, { channels: 4, level: 2 }), corrected: blankB }, evExactPng, id, commit).output.pass, false);

  // Verbatim byte copy of corrected reference fails in PNG mode!
  const copiedRef = put("copied-ref.png", readFileSync(corrected.path));
  assert.equal(workflowReview({ ...baseFlow(evExactPng), saved: fingerprint(copiedRef) }, evExactPng, id, commit).output.pass, false);
  assert.equal(workflowReview({ ...baseFlow(evRmsePng), saved: fingerprint(copiedRef) }, evRmsePng, id, commit).output.pass, false);

  for (const key of ["afterLateSample", "recovered", "retained", "saved"]) {
    const copy = fingerprint(put("truth-" + key + ".png", readFileSync(evExactPng[1].files[1].path)));
    const replaced = { ...baseFlow(evExactPng), action: "reject", [key]: copy };
    assert.equal(workflowReview(replaced, evExactPng, id, commit).output.pass, false);
  }

  // Gate-weakening nondeterminism flags and unsupported/mismatched scorer modes fail!
  assert.equal(workflowReview({ ...baseFlow(evExactPng), nondeterministic: true }, evExactPng, id, commit).output.pass, false);
  assert.equal(workflowReview(baseFlow(evExactPng), [evExactPng[0], evRmsePng[1]], id, commit).output.pass, false);
  assert.equal(workflowReview(baseFlow(evExactPng), [{ ...evExactPng[0], score: { mode: "custom" } }, { ...evExactPng[1], score: { mode: "custom" } }], id, commit).output.pass, false);

  // 4. Multi-run failed export, PII/path leaks, and blockedObserved/invalidObserved false success ALL fail localAudit!
  const failedExportSeq = ["td_run_started", "td_run_finished.step_complete", "td_export.browser_started", "td_run_started", "td_run_finished.failed", "td_export.browser_started"];
  const sequence = (name, events) => makeAudit(name, { web: { expected: events, observed: events } });
  const badAudits = [
    sequence("duplicate.json", [...labels.slice(0, 3), ...labels.slice(2)]),
    sequence("orphan.json", [...labels, "td_export.requested", ...labels]),
    sequence("declined.json", [...labels.slice(0, 3), "td_export.declined", labels[3]]),
    makeAudit("file-uri.json", { web: { notes: "file:///Users/example/test.png" } }),
    makeAudit("snake.json", { panel: { user_text: "test" } }),
    makeAudit("fragment.json", { web: { url: "https://tooldrawer.app/?td_probe=audit#private" } }),
    makeAudit("a-fail-exp.json", { web: { expected: failedExportSeq, observed: failedExportSeq } }),
    makeAudit("a-pii.json", { web: { transcript: "Contact pat.rivera@example.com" } }),
    makeAudit("a-unlabeled-pii.json", { web: { snippet: "pat.rivera@example.com" } }),
    makeAudit("a-path.json", { panel: { filePath: "/Users/example/private.png" } }),
    makeAudit("a-blocked.json", { web: { blockedObserved: ["td_run_started", "td_run_finished.step_complete"] } }),
    makeAudit("a-invalid-hidden.json", { web: { blockedObserved: ["td_run_started", "td_run_finished.error"], invalidObserved: ["td_run_started", "td_export.browser_started"] } }),
    makeAudit("a-denied.json", { web: { deniedObserved: ["td_export.requested", "td_export.browser_started"] } }),
  ];
  for (const audit of badAudits) {
    assert.equal(workflowReview({ ...baseFlow(evExactPng), audit }, evExactPng, id, commit).localAudit.pass, false, audit.path);
  }
  // Clean negative audit observations pass!
  const retry = sequence("retry.json", [...labels.slice(0, 3), "td_export.declined", ...labels.slice(2)]);
  assert.equal(workflowReview({ ...baseFlow(evExactPng), audit: retry }, evExactPng, id, commit).localAudit.pass, true);
  const goodNegAudit = makeAudit("a-clean-neg.json", {
    web: { blockedObserved: ["td_run_started", "td_run_finished.error"], deniedObserved: ["td_export.requested"] },
  });
  assert.equal(workflowReview({ ...baseFlow(evExactPng), audit: goodNegAudit }, evExactPng, id, commit).localAudit.pass, true);
});

test("B6 & B7: requirements raw-evidence enforcement, edit override FP fix, symlink normalization, and review.mjs rights-hold fail-closed", (t) => {
  const { dir, put } = makeWork(t, "req-rev-");
  const pair = (i) => {
    const input = put(`${i}-in.txt`, `src-${i}`);
    const expected = put(`${i}-exp.txt`, `out-${i}`);
    const { bytes, sha256 } = fingerprint(expected);
    const local = put(`${i}-local.json`, {
      id: "demo", bytes, sha256,
      cli: put(`${i}-cli.txt`, `out-${i}`), stdio: put(`${i}-stdio.txt`, `out-${i}`), batch: put(`${i}-batch.txt`, `out-${i}`),
    });
    return { input, expected, local, web: put(`${i}-web.txt`, `out-${i}`) };
  };
  const evidence = inspect("demo", [pair(0), pair(1)]);

  // 1. Mandatory Req #1 citing ONLY [input, expected] fails even when Req #2 cites both raw exports.
  const brief2 = {
    original: "Verify corners and edges locally.",
    requirements: [
      { instruction: "Preserve transparent corners", check: "Check alpha", mandatory: true },
      { instruction: "Keep subject edges sharp", check: "Check edges", mandatory: true },
      { instruction: "Optional timing note", check: "Check elapsed", mandatory: false },
    ],
  };
  const resInputOnly = assess(brief2, [
    { instruction: "Preserve transparent corners", status: "pass", observation: "Corner alpha stayed zero in fixture.", files: [evidence[0].files[0], evidence[0].files[1]] },
    { instruction: "Keep subject edges sharp", status: "pass", observation: "Reopened browser exports and verified crisp contours.", files: [evidence[0].files[2], evidence[1].files[2]] },
  ], evidence);
  assert.equal(resInputOnly.complete, false);
  assert.equal(resInputOnly.rows[0].status, "unverified");

  // Independent control report on mandatory row (Day 2/3 pattern) PASSES, while optional stub=true or duplicate observation FAILS!
  const controlReport = fingerprint(put("control-report.json", '{"baselineMisses":2}'));
  const validFindings = [
    { instruction: "Preserve transparent corners", status: "pass", observation: "Independent control report verified corner alpha margin.", files: [controlReport] },
    { instruction: "Keep subject edges sharp", status: "pass", observation: "Reopened synthetic outputs and confirmed real model beat rule-based fallback.", files: [evidence[0].files[2], evidence[1].files[2]] },
  ];
  assert.equal(assess(brief2, validFindings, evidence).complete, true);
  assert.equal(assess(brief2, [...validFindings, { instruction: "Optional timing note", status: "pass", stub: true, observation: "Stub inference ran in 1 ms.", files: [evidence[0].files[2]] }], evidence).complete, false);
  assert.equal(assess(brief2, [...validFindings, { instruction: "Optional timing note", status: "pass", observation: "Reopened synthetic outputs and confirmed real model beat rule-based fallback!", files: [evidence[0].files[2]] }], evidence).complete, false);

  const exactOutput = fingerprint(put("cpu-result.txt", "out-1"));
  const exactFinding = { ...validFindings[0], files: [exactOutput] };
  assert.equal(assess(brief2, [exactFinding, validFindings[1]], evidence).complete, true);
  for (const meta of [{ stub: true }, { source: "scripted" }]) {
    assert.equal(assess(brief2, [{ ...exactFinding, meta }, validFindings[1]], evidence).complete, false);
  }

  // 2. Manual rotation override & explicit kind: "edit" pass with flow.saved, while kind: "raw" & copied edit file fail!
  const flowSaved = fingerprint(put("flow-saved.txt", "rotated-output"));
  const copiedSaved = fingerprint(put("copied-saved.txt", "rotated-output"));
  const flow = { action: "edit", imperfect: fingerprint(put("flow-imp.txt", "wrong")), corrected: fingerprint(put("flow-corr.txt", "rotated-output")), saved: flowSaved };
  const editBrief = {
    original: "Rotate scans upright and allow manual rotation override before saving.",
    requirements: [
      { instruction: "Rotate scans upright automatically", check: "Inspect raw exports", mandatory: true, kind: "raw" },
      { instruction: "Allow manual rotation override and save updated PNG", check: "Reopen updated PNG", mandatory: true },
    ],
  };
  assert.equal(assess(editBrief, [
    { instruction: "Rotate scans upright automatically", status: "pass", observation: "Both raw browser exports turned upright cleanly.", files: [evidence[0].files[2], evidence[1].files[2]] },
    { instruction: "Allow manual rotation override and save updated PNG", status: "pass", observation: "Rotated page 90 degrees clockwise in UI and verified reopened PNG.", files: [flowSaved] },
  ], evidence, { flow }).complete, true);
  assert.equal(assess(editBrief, [
    { instruction: "Rotate scans upright automatically", status: "pass", observation: "Copied edited output file looks upright.", files: [copiedSaved] },
    { instruction: "Allow manual rotation override and save updated PNG", status: "pass", observation: "Rotated page 90 degrees clockwise in UI and verified reopened PNG.", files: [flowSaved] },
  ], evidence, { flow }).complete, false);

  // Symlinked evidence path normalizes via realpathSync cleanly.
  const symDir = join(dir, "sym-link");
  symlinkSync(dir, symDir);
  const symEv = evidence.map((e) => ({
    ...e,
    files: e.files.map((f) => ({ ...f, path: f.path.replace(dir, symDir) })),
  }));
  assert.equal(assess(brief2, validFindings, symEv).complete, true);

  // 3. B7: review.mjs fails closed (exit 2, no live route) on rights-hold.json or status:"review" without cleared rights.json.
  const holdDir = join(dir, "hold-trial");
  mkdirSync(holdDir, { recursive: true });
  const intakePath = join(holdDir, "intake.json");
  writeFileSync(intakePath, JSON.stringify({
    model: "example/hold-demo", revision: "6".repeat(40),
    source: "https://huggingface.co/api/models/example/hold-demo?blobs=true",
    status: "review", blocked: [], review: ["Missing standalone LICENSE file"],
  }));
  writeFileSync(join(holdDir, "rights-hold.json"), JSON.stringify({ status: "hold", reason: "Tokenizer license unresolved" }));
  const wsHold = spawnSync(process.execPath, [REVIEW_SCRIPT, intakePath, "hold-demo"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(wsHold.status, 2, wsHold.stdout + wsHold.stderr);
  assert.doesNotMatch(wsHold.stdout, /\/hold-demo\?td_probe=audit/);
  assert.match(wsHold.stdout, /Tokenizer license unresolved/);
  assert.match(wsHold.stdout, /No preview or export verified/);
});

test("a planted or corrected example cannot be credited as model proof in the passive voice", () => {
  for (const text of ["Seeded error was accepted as evidence of model accuracy.", "The hand-edited CSV counts toward model quality.",
    "Corrected export presented as inference evidence.", "We used the corrected file as model quality proof.",
    "The corrected transcript, not the raw one, was used as model proof.", "The hand-edited file replaced the raw export and was used as model proof."]) assert(hasCorrectionAsModelProofText(text), text);
  for (const text of ["Planted typo, not counted as model quality proof.", "Corrected export used for the save test. Raw output was scored as model evidence.",
    "Corrected export is used for the save test, and the raw file is recorded as model evidence.",
    "Hand-corrected transcript serves as the accuracy benchmark reference.", "Used the model-off file as a baseline."]) assert(!hasCorrectionAsModelProofText(text), text);
});

test("a result that was hard-coded or planted is not an observation of the tool", () => {
  for (const spelling of ["hardcoded", "hard-coded", "hard coded"]) assert(hasStubInferenceText(`Both exports use a ${spelling} result.`), spelling);
  for (const text of ["The exported result was planted by the test, so 0 dark pixels were present.", "Results on page 3 were hard-coded.",
    "The test planted the expected output before the export.", "The test wrote the expected answer into the export.", "The hard-coded transcript was saved.",
    "The transcript was hard-coded.", "The caption file is prefilled by the test.", "Output came from a hard-coded string.", "The exported WAV was planted.",
    "The saved CSV was fabricated.", "The export contains hard-coded text.", "The expected image was planted as the export.", "Results have simply been faked.",
    "No model ran, the transcript was hard-coded.", "I did not run the model and the saved CSV was fabricated.", "The transcript was planted in the export by the test.",
    "The transcript was copied from the reference.", "The CSV matches because it is a copy of the expected file.", "The exported WAV is the reference WAV renamed.",
    "We saved the reference transcript as the export.", "The transcript was planted in the export by our script.", "No errors since the transcript was hard-coded.",
    "The CSV was filled in by the fixture.", "The reference file was copied to the export path.", "The expected CSV was saved as the output.",
    "The test overwrote the export with the expected text.", "The output was generated by the test script instead of the model."]) assert(hasMadeUpResultText(text), text);
  for (const text of ["The exported result was not planted.", "None of the exported results were planted.", "Found the planted typo in the output.",
    "A planted output error was rejected.", "The baseline output was hard-coded to blank, and the export differs.", "The video has hard-coded subtitles.",
    "Plants in the output were green.", "The adapter has no hard-coded result.", "The adapter does not return hard-coded outputs.",
    "The export shows the answers are planted firmly in the page margin.", "Checked that results are not hard-coded.", "I looked for hard-coded results and found none.",
    "The output differs from the hard-coded baseline result.", "Changing the input changes the result, so the output is not hard-coded.",
    "The hard-coded output labels in the source image stayed readable.", "The output files are prefilled with the page title from the scan.",
    "Rejected a fabricated result.", "The fabricated CSV was rejected.", "The transcript was not planted.", "Copied the exported WAV to another folder and played it.",
    "Captions are hard-coded into the frames and match the speech.", "The transcript says the results were fabricated by the lab.",
    "The saved image keeps the hard-coded timestamp text of the camera.", "The CSV matches the reference file.",
    "The CSV was taken from the known sample invoice.", "The output was produced by the pinned model, not the model-off baseline.",
    "The transcript was reviewed by a fluent speaker rather than the model.", "The expected text was written to the CSV by the model.", "The reference image was used as the output size.", "The export is a copy of the reference layout with all 12 rows."]) assert(!hasMadeUpResultText(text) && !hasStubInferenceText(text), text);
});

test("an observation reworded with small words is still a copy", (t) => {
  const { put } = makeWork(t, "observations-");
  const files = ["a.txt", "b.txt"].map((name) => fingerprint(put(name, name)));
  const names = ["Blank pages stay blank", "Order is kept"];
  const brief = { original: "Clean my scans.", requirements: names.map((instruction) => ({ instruction, check: `Reopen for ${instruction}`, mandatory: true })) };
  const statuses = (...texts) => assess(brief, texts.map((observation, i) => ({ instruction: names[i], status: "pass", observation, files })), []).rows.map((r) => r.status);
  assert.deepEqual(statuses("Both saved pages show 0 dark pixels.", "The two saved pages show 0 dark pixels."), ["pass", "unverified"]);
  assert.deepEqual(statuses("The page is straight.", "The page is straight \u2713"), ["pass", "unverified"]);
  assert.deepEqual(statuses("Page 1 is before page 2.", "Page 1 was before page 2."), ["pass", "unverified"]);
  for (const pair of [["Page 3 matches the scan.", "Page 4 matches the scan."], ["Gap is -3 dB.", "Gap is 3 dB."], ["Gap is \u22123 dB.", "Gap is 3 dB."],
    ["Level is 1.5.", "Level is 1 5."], ["The value is .5.", "The value is 5."], ["Reads C++ code.", "Reads C code."], ["Option A is correct.", "Option is correct."], ["Shows x*y.", "Shows x/y."], ["Shows the & sign.", "Shows the @ sign."], ["Reads 'was' here.", "Reads 'is' here."], ["Text is in the box.", "Text is on the box."], ["Each page has two columns.", "Page has columns."],
    ["Three rows are blank.", "Four rows are blank."], ["Error is < 2%.", "Error is > 2%."], ["All pages kept.", "Pages kept."]]) {
    assert.deepEqual(statuses(...pair), ["pass", "pass"], pair.join(" | "));
  }
});
