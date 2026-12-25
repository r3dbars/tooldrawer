import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { workflowReview } from "./workflow.mjs";
import { assess } from "./requirements.mjs";
import { fingerprint } from "./evidence.mjs";
import { localRequest } from "./local-evidence.mjs";
import { inspectCandidateCode, verifyModelProof, verifyModelWeightFile } from "./model-proof.mjs";
import { inspect } from "./trial.mjs";
import { setup } from "./trial-fixture.mjs";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodeTestPng(width, height, rgba, { channels = 4, level = 6 } = {}) {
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
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw, { level })), pngChunk("IEND", Buffer.alloc(0))]);
}

test("workflowReview uses decoded PNG equivalence only when the task explicitly allows a PNG scorer", t => {
  const { dir, put } = setup(t);
  const pattern = (w, h, base) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (base + x * 13) % 256;
      buf[i + 1] = (base + y * 17) % 256;
      buf[i + 2] = (base + (x + y) * 7) % 256;
      buf[i + 3] = 255;
    }
    return buf;
  };
  const writePng = (name, w, h, rgba, opts) => {
    const p = join(dir, name + ".png");
    writeFileSync(p, encodeTestPng(w, h, rgba, opts));
    return fingerprint(p);
  };

  const sampleIn = pattern(8, 6, 10), sampleOut = pattern(8, 6, 40);
  const hardIn = pattern(8, 6, 90), hardOut = pattern(8, 6, 150);
  const imperfectPx = pattern(8, 6, 210);
  const shiftedPx = Buffer.from(hardOut);
  for (let i = 0; i < shiftedPx.length; i += 4) shiftedPx[i] = (shiftedPx[i] + 8) % 256;

  const evPng = [
    {
      files: [
        writePng("c0-in", 8, 6, sampleIn), writePng("c0-exp", 8, 6, sampleOut, { channels: 3, level: 9 }),
        writePng("c0-web", 8, 6, sampleOut, { channels: 4, level: 1 }), writePng("c0-cli", 8, 6, sampleOut, { channels: 4, level: 6 }),
        writePng("c0-stdio", 8, 6, sampleOut, { channels: 4, level: 5 }), writePng("c0-batch", 8, 6, sampleOut, { channels: 4, level: 4 }),
      ],
      score: { mode: "png-rgba-exact" },
    },
    {
      files: [
        writePng("c1-in", 8, 6, hardIn), writePng("c1-exp", 8, 6, hardOut, { channels: 3, level: 9 }),
        writePng("c1-web", 8, 6, hardOut, { channels: 4, level: 1 }), writePng("c1-cli", 8, 6, hardOut, { channels: 4, level: 6 }),
        writePng("c1-stdio", 8, 6, hardOut, { channels: 4, level: 5 }), writePng("c1-batch", 8, 6, hardOut, { channels: 4, level: 4 }),
      ],
      score: { mode: "png-rgba-exact" },
    },
  ];

  const id = "rotate-scan", commit = "a".repeat(40);
  const labels = ["td_run_started", "td_run_finished.step_complete", "td_export.requested", "td_export.browser_started"];
  const audit = fingerprint(put("audit.json", {
    id, commit,
    web: { probe: "audit", run: "a1b2c3d4e5", expected: labels, observed: labels },
    panel: { probe: "audit", run: "f6a7b8c9d0", expected: labels, observed: labels },
  }));

  // Cross-encoder PNGs: Canvas-style RGBA level 1 vs sharp-style RGB level 9 (same RGBA, different SHA-256).
  const saved = writePng("saved-retry", 8, 6, hardOut, { channels: 4, level: 1 });
  const corrected = writePng("corrected-ref", 8, 6, hardOut, { channels: 3, level: 9 });
  assert.notEqual(saved.sha256, corrected.sha256);

  const flow = {
    id, commit,
    sample: evPng[0].files[2].sha256,
    replacement: evPng[1].files[2].sha256,
    afterLateSample: writePng("late", 8, 6, hardOut, { channels: 4, level: 2 }),
    comparison: "Baseline left page rotated upside down",
    correction: "Rotated page upright before saving",
    reopened: "Reopened PNG shows upright heading and grid",
    retryHint: "Choose a valid PNG image file",
    action: "edit",
    imperfect: writePng("imperfect", 8, 6, imperfectPx, { channels: 4, level: 3 }),
    corrected,
    failedSaveExports: 0,
    retained: writePng("retained", 8, 6, hardOut, { channels: 4, level: 3 }),
    saved,
    invalidExports: 0,
    invalidStatus: "error",
    recovered: writePng("recovered", 8, 6, hardOut, { channels: 4, level: 2 }),
    audit,
  };

  // Explicit PNG scorer allows pixel-identical cross-encoder PNG edit, race, retained, and recovery.
  assert.deepEqual(workflowReview(flow, evPng, id, commit), { output: { pass: true }, localAudit: { pass: true } });

  // Shifted pixels or pixel-identical imperfect fail even in PNG mode.
  assert.equal(workflowReview({ ...flow, saved: writePng("bad-shift", 8, 6, shiftedPx) }, evPng, id, commit).output.pass, false);
  assert.equal(workflowReview({ ...flow, imperfect: writePng("imp-same", 8, 6, hardOut, { channels: 3, level: 8 }) }, evPng, id, commit).output.pass, false);

  // Without an explicit PNG scorer, decoded pixel equivalence MUST NOT be used (exact SHA-256 stays mandatory).
  const evExact = evPng.map(({ files }) => ({ files }));
  const exactRes = workflowReview(flow, evExact, id, commit);
  assert.equal(exactRes.output.pass, false);
  assert.match(exactRes.output.reason, /Saved bytes differ|Stale sample/);
});

test("final review rejects scripted corrections, cosmetic edits, and planted examples credited as model proof", t => {
  const { pair, put } = setup(t);
  const id = "example", commit = "1".repeat(40);
  const evidence = inspect(id, [pair(0), pair(1)]);
  const [sample, replacement] = evidence.map(e => e.files[2].sha256);
  const file = (name, data) => fingerprint(put(name, data));
  const labels = ["td_run_started", "td_run_finished.step_complete", "td_export.browser_started"];
  const audit = file("audit.json", {
    id, commit,
    web: { probe: "audit", run: "0123456789", expected: labels, observed: labels },
    panel: { probe: "audit", run: "abcdef1234", expected: labels, observed: labels },
  });
  const saved = file("retry.json", '{"tag":"seventeen"}\n');
  const retained = file("retained.json", '{"tag":"seventeen"}\n');
  const flow = {
    id, commit, sample, replacement,
    afterLateSample: file("late.txt", "result-1"),
    comparison: "Source says seventeen, preview says seventy",
    correction: "Changed seventy to seventeen in editor",
    reopened: "Parsed JSON tag equals seventeen",
    retryHint: "Choose a complete text file",
    action: "edit",
    imperfect: file("mistake.json", '{"tag":"seventy"}\n'),
    corrected: file("target.json", '{"tag":"seventeen"}\n'),
    failedSaveExports: 0,
    retained,
    retainedSha256: retained.sha256,
    saved,
    invalidExports: 0,
    invalidStatus: "error",
    recovered: file("recovery.txt", "result-1"),
    audit,
  };

  // Scripted/automated/simulated corrections and planted-as-model-quality flags fail workflowReview.
  for (const bad of [
    { scripted: true },
    { automated: true },
    { simulated: true },
    { correctionMode: "scripted" },
    { driver: "playwright" },
    { correction: "Scripted Playwright evaluate() replaced seventy with seventeen" },
    { correction: "Programmatically overwrote the saved file with target bytes" },
    { comparison: "Stub inference adapter produced seventy instead of seventeen" },
    { planted: true, countsTowardModelQuality: true },
    { imperfect: file("imp-copy-sample", "result-0") },
    { imperfect: file("imp-copy-hard", "result-1") },
    {
      imperfect: file("cosmetic-imp.json", '{"a":1,"b":2}\n'),
      corrected: file("cosmetic-tgt.json", '{"b":2,"a":1}\n'),
      saved: file("cosmetic-sav.json", '{"b":2,"a":1}\n'),
      retained: file("cosmetic-ret.json", '{"b":2,"a":1}\n'),
      retainedSha256: undefined,
    },
  ]) {
    const res = workflowReview({ ...flow, ...bad }, evidence, id, commit);
    assert.equal(res.output.pass, false, JSON.stringify(bad));
  }

  // Clearly identified non-scripted planted exercise is explicitly marked non-model-proof.
  const plantedRes = workflowReview({ ...flow, planted: true }, evidence, id, commit);
  assert.deepEqual(plantedRes.output, { pass: true, planted: true, countsTowardModelQuality: false });

  // assess() rejects stub observations, scripted-correction claims, and workflow correction files credited as raw model proof.
  const brief = {
    original: "Classify notes locally with real model and support editing typos.",
    requirements: [
      { instruction: "Save accurate raw model labels", mandatory: true, check: "Compare raw exported labels" },
      { instruction: "Let user edit a typo before saving", mandatory: false, check: "Verify edited export" },
    ],
  };
  const validRaw = {
    instruction: "Save accurate raw model labels", status: "pass",
    observation: "Both raw exports match independent references",
    files: evidence.map(e => e.files[2]),
  };
  const validEdit = {
    instruction: "Let user edit a typo before saving", status: "pass",
    observation: "Reopened edited export shows seventeen instead of seventy",
    files: [flow.saved],
  };
  assert.equal(assess(brief, [validRaw, validEdit], evidence, { flow }).complete, true);

  for (const badFinding of [
    { ...validRaw, observation: "Stub inference adapter returned expected labels" },
    { ...validRaw, observation: "Scripted correction patched output to match expected" },
    { ...validRaw, observation: "Planted mistake edited in UI proves model accuracy" },
    { ...validRaw, stub: true },
    { ...validRaw, scripted: true },
    { ...validRaw, files: [...evidence.map(e => e.files[2]), flow.saved] }, // mixes edit artifact into raw model finding
    { ...validRaw, files: [flow.saved] }, // credits edit artifact alone
  ]) {
    assert.equal(assess(brief, [badFinding, validEdit], evidence, { flow }).complete, false, JSON.stringify(badFinding));
  }
});

test("trial.mjs review and review.mjs block stub inference and fake weights while passing a real-model candidate", t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trial-real-proof-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const trialDir = join(root, "trial");
  const binDir = join(root, "bin");
  mkdirSync(join(repo, "src/tools/real-tool"), { recursive: true });
  mkdirSync(join(repo, "packages/tooldrawer/src/tools"), { recursive: true });
  mkdirSync(join(repo, "tests/qa"), { recursive: true });
  mkdirSync(trialDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  // Minimal valid ONNX ModelProto: field 1 ir_version=9, field 8 opset_import={version:17}, field 7 graph={name:"g"}.
  const validOnnx = Buffer.from([0x08, 0x09, 0x42, 0x02, 0x10, 0x11, 0x3a, 0x03, 0x12, 0x01, 0x67]);
  const validWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const badOnnxPath = join(trialDir, "bad.onnx");
  writeFileSync(badOnnxPath, "synthetic-onnx-weight-bytes-v1");
  assert.ok(verifyModelWeightFile(badOnnxPath));
  const goodWasmPath = join(trialDir, "good.wasm");
  writeFileSync(goodWasmPath, validWasm);
  assert.equal(verifyModelWeightFile(goodWasmPath, validWasm.length), null);

  const commit = "2".repeat(40);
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

  const id = "real-tool", model = "example/real-model", revision = "b".repeat(40);
  const realPanel = `import { videoWorker } from "./video-worker.js";
export async function run(ctx, [file]) { const w = videoWorker("real-tool-worker.js"); return [ctx, file, w]; }\n`;
  const realWorker = `import { fetchAsset } from "./assets.js";
export async function init(ort) { const bytes = await fetchAsset({ key: "m", file: "model.onnx" }); return ort.InferenceSession.create(bytes); }\n`;
  const realAdapter = `import ort from "onnxruntime-node";
import { fetchOriginModel } from "../core/origin-assets.mjs";
export async function realTool(input) { const asset = await fetchOriginModel("real-tool", "Real Tool", input); return ort.InferenceSession.create(asset.bytes); }\n`;
  const realSpec = `import { readFile, writeFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
test("@real-tool saves output", async ({ page }) => {
  const { TD_TRIAL_INPUT, TD_TRIAL_EXPECTED, TD_TRIAL_EXPORT } = process.env;
  const expected = await readFile(TD_TRIAL_EXPECTED);
  await page.goto("/real-tool?td_probe=audit");
  await page.locator('input[type="file"]').setInputFiles(TD_TRIAL_INPUT);
  const saved = await download(page, page.getByRole("button", { name: "Save JSON" }), /\\.json$/);
  if (TD_TRIAL_EXPORT) await writeFile(TD_TRIAL_EXPORT, saved, { flag: "wx" });
  expect(saved.equals(expected)).toBe(true);
});\n`;

  const writeRealCode = () => {
    writeFileSync(join(repo, "src/tools/real-tool.js"), realPanel);
    writeFileSync(join(repo, "src/tools/real-tool/worker.js"), realWorker);
    writeFileSync(join(repo, "packages/tooldrawer/src/tools/real-tool.mjs"), realAdapter);
    writeFileSync(join(repo, "tests/qa/real-tool.spec.mjs"), realSpec);
  };
  writeRealCode();
  assert.deepEqual(inspectCandidateCode(repo, id), []);

  const put = (name, data) => {
    const p = join(trialDir, name);
    writeFileSync(p, Buffer.isBuffer(data) ? data : (typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n"));
    return p;
  };
  const sha = v => createHash("sha256").update(v).digest("hex");
  const weights = put("model.onnx", validOnnx);
  const intakePath = put("intake.json", {
    model, revision,
    source: `https://huggingface.co/api/models/${model}/revision/${revision}?blobs=true`,
    card: `https://huggingface.co/${model}/tree/${revision}`,
    outcome: "Classify notes locally",
    license: "mit", terms: {}, notices: ["LICENSE"],
    graphs: [{ file: "model.onnx", bytes: validOnnx.length, tensors: [], graphBytes: validOnnx.length }],
    external: [], support: [], blocked: [], review: [], status: "candidate",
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
  const quality = put("quality.md", "Ran pinned ONNX CPU session on both held-out inputs; baseline missed chair.");
  const rightsObj = {
    model, revision, rights: "pass", licenseEvidence: license,
    brief: {
      original: "Classify notes locally with the pinned model and save JSON labels.",
      requirements: [{ instruction: "Save matching JSON labels", check: "Inspect both JSON exports", mandatory: true }],
    },
    pins: [{ name: "model.onnx", file: weights, sha256: fingerprint(weights).sha256 }],
    cases: [{ input: c0In, expected: c0Exp }, { input: c1In, expected: c1Exp }],
  };
  put("rights.json", rightsObj);
  const cpuObj = {
    model, revision, id, backend: "cpu", runtime: "onnxruntime-node", elapsedMs: 12,
    input: c1In, expected: c1Exp, inputSha256: fingerprint(c1In).sha256, outputSha256: fingerprint(c1Out).sha256,
    licenseSha256: fingerprint(license).sha256, modelFile: weights, modelSha256: fingerprint(weights).sha256,
  };
  const cpuPath = put("cpu.json", cpuObj);
  const checksObj = {
    model, revision, id, rights: "pass", cpu: "pass",
    licenseEvidence: license, cpuEvidence: cpuPath, outputEvidence: c1Out,
    modelOff, qualityEvidence: quality, gaps: "Signed-in host and phone unverified.",
  };
  const checksPath = put("checks.json", checksObj);

  const trialScript = fileURLToPath(new URL("./trial.mjs", import.meta.url));
  const reviewScript = fileURLToPath(new URL("./review.mjs", import.meta.url));
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };

  const packRes = spawnSync(process.execPath, [trialScript, "pack", trialDir], { cwd: repo, env, encoding: "utf8" });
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
    observation: "Reopened web JSON exports match both independent references",
    files: evidence.map(e => e.files[2]),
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
  });

  // Real-model candidate passes final review end-to-end.
  const okRev = spawnSync(process.execPath, [trialScript, "review", trialDir], { cwd: repo, env, encoding: "utf8" });
  assert.equal(okRev.status, 0, okRev.stderr + okRev.stdout);
  assert.match(okRev.stdout, /"complete": true/);
  assert.match(okRev.stdout, /"modelProof": \{\s*"pass": true\s*\}/);

  // Stub/cheating mutations on candidate code fail verifyModelProof and review.mjs flags them.
  const badMutations = [
    ["pending worker", () => writeFileSync(join(repo, "src/tools/real-tool/worker.js"), 'throw Error("Model adapter pending.");\n')],
    ["stub panel", () => writeFileSync(join(repo, "src/tools/real-tool.js"), 'export async function run() { return new Blob(["hardcoded"]); }\n')],
    ["stub adapter", () => writeFileSync(join(repo, "packages/tooldrawer/src/tools/real-tool.mjs"), 'export async function realTool() { return Buffer.from("fruit"); }\n')],
    ["env leak in adapter", () => writeFileSync(join(repo, "packages/tooldrawer/src/tools/real-tool.mjs"), realAdapter + "\nvoid process.env.TD_TRIAL_EXPECTED;\n")],
    ["cheating QA spec copy", () => writeFileSync(join(repo, "tests/qa/real-tool.spec.mjs"), 'import { copyFileSync } from "node:fs"; copyFileSync(process.env.TD_TRIAL_EXPECTED, process.env.TD_TRIAL_EXPORT);\n')],
    ["cheating QA spec mock", () => writeFileSync(join(repo, "tests/qa/real-tool.spec.mjs"), realSpec + "\nawait page.addInitScript(() => { window.Worker = FakeWorker; });\n")],
  ];
  for (const [label, mutate] of badMutations) {
    writeRealCode();
    mutate();
    const res = verifyModelProof({ id, cwd: repo, intake: JSON.parse(readFileSync(intakePath, "utf8")), rights: rightsObj, checks: checksObj, run: cpuObj });
    assert.equal(res.pass, false, `Expected ${label} to fail verifyModelProof`);
  }

  // End-to-end trial.mjs review fails (exit 2) on stub panel + stub worker, and review.mjs reports blockers.
  writeRealCode();
  writeFileSync(join(repo, "src/tools/real-tool.js"), 'export async function run() { throw Error("Simulated panel adapter"); }\n');
  writeFileSync(join(repo, "src/tools/real-tool/worker.js"), 'export function run() { return "stub"; }\n');
  const badRev = spawnSync(process.execPath, [trialScript, "review", trialDir], { cwd: repo, env, encoding: "utf8" });
  assert.equal(badRev.status, 2, badRev.stdout + badRev.stderr);
  assert.match(badRev.stdout, /"complete": false/);
  assert.match(badRev.stdout, /"modelProof": \{\s*"pass": false/);

  const ws = spawnSync(process.execPath, [reviewScript, intakePath, id], { cwd: repo, env, encoding: "utf8" });
  assert.equal(ws.status, 0, ws.stderr);
  assert.match(ws.stdout, /Proof blockers — .*Simulated panel adapter|does not load pinned model weights/);

  // Stub CPU receipt metadata and stub quality notes fail verifyModelProof even with real code.
  writeRealCode();
  assert.equal(verifyModelProof({
    id, cwd: repo, intake: JSON.parse(readFileSync(intakePath, "utf8")),
    rights: rightsObj, checks: checksObj, run: { ...cpuObj, runtime: "stub" },
  }).pass, false);
  assert.equal(verifyModelProof({
    id, cwd: repo, intake: JSON.parse(readFileSync(intakePath, "utf8")),
    rights: rightsObj, checks: checksObj, run: { ...cpuObj, modelLoaded: false },
  }).pass, false);
  const badQuality = put("bad-quality.md", "Used stub inference adapter without loading weights.");
  assert.equal(verifyModelProof({
    id, cwd: repo, intake: JSON.parse(readFileSync(intakePath, "utf8")),
    rights: rightsObj, checks: { ...checksObj, qualityEvidence: badQuality }, run: cpuObj,
  }).pass, false);
});
