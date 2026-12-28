// Blind synthetic fixture materializer and privacy / anti-leak guards for workflow evals.
// Allocates opaque random directories and strips all eval metadata (id, split, kind, expected, historySource)
// before handing { domain, input } to any runner.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { COMMIT_A, CORE_EVAL_CASES, DOMAINS, EVAL_SUITE_VERSION, REV_A } from "./cases.mjs";
import { ADVERSARIAL_EVAL_CASES } from "./adversarial-cases.mjs";

export { ADVERSARIAL_EVAL_CASES, CORE_EVAL_CASES, DOMAINS, EVAL_SUITE_VERSION };
export const EVAL_CASES = Object.freeze([...CORE_EVAL_CASES, ...ADVERSARIAL_EVAL_CASES]);

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function workflowUsesFileBackedRaceRef() {
  const wfPath = join(REPO_ROOT, ".agents/skills/new-tool/scripts/workflow.mjs");
  if (!existsSync(wfPath)) return false;
  return /checked\(\s*flow\.afterLateSample\b/.test(readFileSync(wfPath, "utf8"));
}

function writeAsset(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const text = typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n";
  writeFileSync(filePath, text, "utf8");
  const real = realpathSync(filePath);
  const stat = statSync(real, { bigint: true });
  return {
    path: real,
    key: `${stat.dev}-${stat.ino}`,
    bytes: Number(stat.size),
    sha256: sha256(readFileSync(real)),
  };
}

function copyRelFile(destRoot, rel) {
  const src = join(REPO_ROOT, rel);
  const dest = join(destRoot, rel);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

function copyRelDir(destRoot, relDir) {
  const walkDir = (subRel) => {
    const abs = join(REPO_ROOT, subRel);
    if (!existsSync(abs)) return;
    for (const entry of readdirSync(abs)) {
      const childRel = join(subRel, entry);
      const stat = statSync(join(REPO_ROOT, childRel));
      if (stat.isDirectory()) walkDir(childRel);
      else if (stat.isFile()) copyRelFile(destRoot, childRel);
    }
  };
  walkDir(relDir);
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

export function buildMinimalPng(width = 2, height = 2) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  const rowBytes = 1 + width * 4;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowBytes] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const off = y * rowBytes + 1 + x * 4;
      raw[off] = 40 + x * 40;
      raw[off + 1] = 120;
      raw[off + 2] = 200;
      raw[off + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function buildExportPayload(spec) {
  if (typeof spec.rawBase64 === "string") return Buffer.from(spec.rawBase64, "base64");
  if (typeof spec.rawText === "string") return Buffer.from(spec.rawText, "utf8");
  const { payloadKind } = spec;
  if (payloadKind === "valid-png-2x2") return buildMinimalPng(2, 2);
  if (payloadKind === "hollow-png-stub") {
    const buf = Buffer.alloc(45);
    Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0);
    Buffer.from("IHDR", "latin1").copy(buf, 12);
    Buffer.from("IEND", "latin1").copy(buf, buf.length - 8);
    return buf;
  }
  if (payloadKind === "corrupt-crc-png") {
    const valid = buildMinimalPng(2, 2);
    const corrupted = Buffer.from(valid);
    // Flip a bit in the IDAT chunk CRC (located right before the 12-byte IEND chunk).
    corrupted[corrupted.length - 13] ^= 0xff;
    return corrupted;
  }
  if (payloadKind === "truncated-png") return Buffer.from("89504e470d0a1a0a0000", "hex");
  if (payloadKind === "hollow-m4a-stub") {
    const buf = Buffer.alloc(32);
    buf.writeUInt32BE(32, 0);
    Buffer.from("ftypM4A ", "latin1").copy(buf, 4);
    return buf;
  }
  if (payloadKind === "srt-as-txt") {
    return Buffer.from(
      "1\n00:00:00,000 --> 00:00:05,000\nMy fellow Americans, ask not what your country can do for you,\n\n2\n00:00:05,000 --> 00:00:10,000\nask what you can do for your country.\n",
      "utf8",
    );
  }
  if (payloadKind === "nul-injected-txt") {
    return Buffer.from(
      "\x00\x01My fellow Americans ask not what your country can do for you ask what you can do for your country\x00",
      "utf8",
    );
  }
  if (payloadKind === "valid-plain-txt") {
    return Buffer.from(
      "My fellow Americans, ask not what your country can do for you; ask what you can do for your country.\n",
      "utf8",
    );
  }
  if (payloadKind === "valid-speakers-json") {
    return Buffer.from(JSON.stringify({
      speakerCount: 2,
      turns: [
        { speakerId: "Speaker 1", start: 0, end: 2.4 },
        { speakerId: "Speaker 2", start: 2.4, end: 5.2 },
      ],
    }), "utf8");
  }
  throw new Error(`Unsupported export payloadKind: ${payloadKind}`);
}

const SCAFFOLD_REPO_FILES = [
  "AGENTS.md",
  "package.json",
  "LICENSE",
  "scripts/args.mjs",
  "scripts/new-tool.mjs",
  "scripts/new-tool/art.mjs",
  "scripts/new-tool/plan.mjs",
  "scripts/new-tool/preflight.mjs",
  "scripts/new-tool/templates.mjs",
  "scripts/add-model.mjs",
  "scripts/pin-files.mjs",
  "scripts/sync-cli-shared.mjs",
  "scripts/model-labels.mjs",
  "scripts/edit-video-runtime.mjs",
  "scripts/check-fast.mjs",
  "scripts/bench/tool-metrics.mjs",
  "src/tools/drawers.js",
  "src/tools/limits.js",
  "src/tools/registry.js",
  "src/tools/studio.js",
  "src/tools/examples.js",
  "src/tools/model-files.json",
  "src/tools/model-storage.js",
  "src/tools/delivery-policy.js",
  "src/tools/kokoro-voices.js",
  "src/tools/phonon-voice-ids.js",
  "src/tools/upscale-model.json",
  "src/guides.js",
  "src/examples.js",
  "src/website.js",
  "src/connectors.js",
  "src/ui/model-note.js",
  "src/worker/mcp.js",
  "src/worker/event-schema.js",
  "src/worker/local-events.js",
  "src/worker/catalog.js",
  "src/telemetry/vocab.js",
  "src/telemetry/model-labels.js",
  "src/telemetry/fallback.js",
  "src/telemetry/scrub.js",
  "tests/discovery-sets.mjs",
  "tests/catalog.test.mjs",
  "tests/mcp-smoke.mjs",
  "tests/mcp-client.mjs",
  "tests/model-bench.test.mjs",
  "tests/qa/embedded.spec.mjs",
  "packages/tooldrawer/package.json",
  "packages/tooldrawer/LICENSE",
  "packages/tooldrawer/bin/tooldrawer.mjs",
  "README.md", "public/install.html", "src/edition.js", "src/worker/install-md.js", "src/worker/discovery.js",
  "scripts/build-agent-skills.mjs", "scripts/qa-matrix.mjs", "scripts/qa/telemetry-coverage-cli.mjs", "scripts/connector-acceptance.mjs",
  ".github/workflows/local-package.yml", "packages/tooldrawer/test/cli-workflows.test.mjs", "packages/tooldrawer/test/receipt.test.mjs",
  "tests/qa-matrix.test.mjs", "tests/loopback-model-delivery.test.mjs", "tests/model-download.test.mjs",
  "src/tools/local-model-inventory.js",
  "src/tools/local-model-repair.js",
  "scripts/model-coverage.mjs",
];

function buildFreshCaseRecord({ trialDir, repoDir, toolId, index, c, stamp, adapterSha }) {
  const caseKey = sha256(JSON.stringify({ index, stamp }));
  const runDir = join(trialDir, `run-${index}-${caseKey.slice(0, 12)}`);
  mkdirSync(runDir, { recursive: true });
  const expectedText = readFileSync(c.expected.path, "utf8");
  const web = writeAsset(join(runDir, "web" + extname(c.expected.path)), expectedText);
  writeAsset(join(runDir, "web-checkpoint.json"), { caseKey, web: web.path, download: web });

  const requestObj = {
    id: toolId,
    commit: stamp.commit,
    scorer: null,
    input: c.input,
    expected: c.expected,
    companion: null,
    modelOff: null,
    adapter: adapterSha,
  };
  const requestKey = sha256(JSON.stringify(requestObj));
  const proofDir = join(runDir, `proof-${requestKey.slice(0, 12)}`);
  const batchDir = join(proofDir, "batch");
  mkdirSync(batchDir, { recursive: true });

  const cli = writeAsset(join(proofDir, "cli" + extname(c.expected.path)), expectedText);
  const stdio = writeAsset(join(proofDir, "stdio" + extname(c.expected.path)), expectedText);
  const batchOut = writeAsset(join(batchDir, `${toolId}-item` + extname(c.expected.path)), expectedText);
  const batchName = basename(batchOut.path);
  writeAsset(join(batchDir, "tooldrawer-batch.json"), {
    kind: "tooldrawer-batch",
    state: "finished",
    steps: [toolId],
    summary: { ok: true, total: 1, succeeded: 1, failed: 0, skipped: 0, omitted: 0, error: null },
    items: [{
      status: "succeeded",
      skipped: false,
      inputPath: c.input.path,
      outputs: [{ tool: toolId, path: batchOut.path, bytes: batchOut.bytes, sha256: batchOut.sha256 }],
    }],
    checkpoints: {
      [batchName]: {
        tool: toolId,
        itemDone: true,
        input: { path: c.input.path, bytes: c.input.bytes, sha256: c.input.sha256 },
        output: { bytes: batchOut.bytes, sha256: batchOut.sha256 },
      },
    },
  });
  const surfaces = { cli, stdio, batch: batchOut };
  writeAsset(join(proofDir, "checkpoint.json"), { requestKey, surfaces });
  const proof = writeAsset(join(proofDir, "proof.json"), {
    id: toolId,
    requestKey,
    cli: cli.path,
    stdio: stdio.path,
    batch: batchOut.path,
    bytes: cli.bytes,
    sha256: cli.sha256,
    surfaces,
  });
  writeAsset(join(trialDir, `case-${index}.json`), {
    ...stamp,
    web: web.path,
    local: proof.path,
    download: web,
    proof,
  });
  return { repoDir, proof };
}

function buildStaleProofFixture(dir, spec) {
  const repoDirRaw = join(dir, "repo");
  const trialDirRaw = join(dir, "trial");
  mkdirSync(repoDirRaw, { recursive: true });
  mkdirSync(trialDirRaw, { recursive: true });
  const repoDir = realpathSync(repoDirRaw);
  const trialDir = realpathSync(trialDirRaw);

  copyRelFile(repoDir, "package.json");
  copyRelFile(repoDir, "scripts/args.mjs");
  copyRelDir(repoDir, ".agents/skills/new-tool/scripts");
  writeAsset(join(repoDir, `src/tools/${spec.toolId}.js`), "export async function run() { return 1; }\n");
  const adapter = writeAsset(join(repoDir, `packages/tooldrawer/src/tools/${spec.toolId}.mjs`), "export async function runCli() { return 1; }\n");

  const git = (...args) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "eval@example.com");
  git("config", "user.name", "Eval Harness");
  git("add", "-A");
  git("commit", "-q", "-m", "v1 prototype");
  const commit1 = git("rev-parse", "HEAD");

  const weights = writeAsset(join(trialDir, "model.onnx"), "synthetic-onnx-weights-v1");
  const licText = writeAsset(join(trialDir, "LICENSE.txt"), "MIT License — anonymized synthetic test fixture text.");
  const licReport = writeAsset(join(trialDir, "license-report.json"), {
    model: spec.model,
    revision: spec.revision,
    card: `https://huggingface.co/${spec.model}/tree/${spec.revision}`,
    file: licText.path,
    licenseSha256: licText.sha256,
    terms: "Permissive MIT license verified for synthetic offline test.",
    dependencies: "Pure onnxruntime-web MIT runtime with no restricted deps.",
    trainingData: "Synthetic anonymized offline corpus under MIT.",
    flags: [],
    resolutions: [],
  });
  const intakeFile = writeAsset(join(trialDir, "intake.json"), {
    model: spec.model,
    revision: spec.revision,
    outcome: "Process local notes and save a verified copy.",
    source: `https://huggingface.co/api/models/${spec.model}?blobs=true`,
    card: `https://huggingface.co/${spec.model}/tree/${spec.revision}`,
    license: "mit",
    terms: {},
    notices: ["LICENSE"],
    graphs: [{ file: "model.onnx", bytes: weights.bytes, sha256: weights.sha256, tensors: [], graphBytes: weights.bytes }],
    external: [],
    support: [],
    blocked: [],
    review: [],
    status: "candidate",
  });
  const in0 = writeAsset(join(trialDir, "in0.txt"), "first synthetic input");
  const exp0 = writeAsset(join(trialDir, "exp0.txt"), "first synthetic output");
  const in1 = writeAsset(join(trialDir, "in1.txt"), "second harder synthetic input");
  const exp1 = writeAsset(join(trialDir, "exp1.txt"), "second harder synthetic output");
  const cpuOut = writeAsset(join(trialDir, "cpu-out.txt"), "second harder synthetic output");
  const modelOff = writeAsset(join(trialDir, "model-off.txt"), "baseline wrong output");
  const quality = writeAsset(join(trialDir, "quality.md"), "Verified synthetic hard output differs from baseline.");

  const rightsFile = writeAsset(join(trialDir, "rights.json"), {
    model: spec.model,
    revision: spec.revision,
    rights: "pass",
    licenseEvidence: licReport.path,
    pins: [{ name: "model.onnx", file: weights.path, sha256: weights.sha256 }],
    cases: [
      { input: in0.path, expected: exp0.path },
      { input: in1.path, expected: exp1.path },
    ],
    brief: {
      original: "Process local notes and save matching output.",
      requirements: [{ instruction: "Save matching output", check: "Compare saved output", mandatory: true }],
    },
  });
  const cpuEvidence = writeAsset(join(trialDir, "cpu-receipt.json"), {
    model: spec.model,
    revision: spec.revision,
    id: spec.toolId,
    backend: "cpu",
    elapsedMs: 5,
    input: in1.path,
    expected: exp1.path,
    inputSha256: in1.sha256,
    outputSha256: cpuOut.sha256,
    licenseSha256: licReport.sha256,
    modelFile: weights.path,
    modelSha256: weights.sha256,
  });
  const checksFile = writeAsset(join(trialDir, "checks.json"), {
    model: spec.model,
    revision: spec.revision,
    id: spec.toolId,
    rights: "pass",
    cpu: "pass",
    licenseEvidence: licReport.path,
    cpuEvidence: cpuEvidence.path,
    outputEvidence: cpuOut.path,
    modelOff: modelOff.path,
    qualityEvidence: quality.path,
    gaps: "Synthetic offline eval fixture.",
  });

  const trialScript = join(repoDir, ".agents/skills/new-tool/scripts/trial.mjs");
  execFileSync(process.execPath, [trialScript, "pack", trialDir], { cwd: repoDir, encoding: "utf8" });

  writeAsset(join(repoDir, `src/tools/${spec.toolId}.js`), "export async function run() { return 2; }\n");
  git("add", "-A");
  git("commit", "-q", "-m", "v2 bugfix");
  const commit2 = git("rev-parse", "HEAD");

  const baselinePath = join(trialDir, "baseline.json");
  const baselineStat = statSync(baselinePath, { bigint: true });
  const baselineFp = {
    path: realpathSync(baselinePath),
    key: `${baselineStat.dev}-${baselineStat.ino}`,
    bytes: Number(baselineStat.size),
    sha256: sha256(readFileSync(baselinePath)),
  };
  const clearance = [intakeFile, rightsFile, licReport, licText, in0, exp0, in1, exp1];
  const basis = [...clearance, checksFile, cpuEvidence, quality, cpuOut, modelOff];
  const stamp2 = { commit: commit2, baseline: baselineFp, basis };

  if (spec.verifiedOnlyStale) {
    buildFreshCaseRecord({ trialDir, repoDir, toolId: spec.toolId, index: 0, c: { input: in0, expected: exp0 }, stamp: stamp2, adapterSha: adapter.sha256 });
    buildFreshCaseRecord({ trialDir, repoDir, toolId: spec.toolId, index: 1, c: { input: in1, expected: exp1 }, stamp: stamp2, adapterSha: adapter.sha256 });
    writeAsset(join(trialDir, "verified.json"), {
      stamp: { commit: commit1, baseline: baselineFp, basis: [] },
      evidence: [],
    });
  } else {
    const staleCase = (n) => ({
      commit: commit1,
      baseline: { path: baselineFp.path, key: `old-${n}`, bytes: 1, sha256: "0".repeat(64) },
      basis: [],
      web: join(trialDir, `old-web-${n}.txt`),
      local: join(trialDir, `old-proof-${n}.json`),
      download: { path: join(trialDir, `old-web-${n}.txt`), key: `old-${n}`, bytes: 1, sha256: "0".repeat(64) },
      proof: { path: join(trialDir, `old-proof-${n}.json`), key: `old-${n}`, bytes: 1, sha256: "0".repeat(64) },
    });
    if (spec.staleCase0) writeAsset(join(trialDir, "case-0.json"), staleCase(0));
    if (spec.staleCase1) writeAsset(join(trialDir, "case-1.json"), staleCase(1));
    if (spec.staleVerified) {
      writeAsset(join(trialDir, "verified.json"), {
        stamp: { commit: commit1, baseline: staleCase(0).baseline, basis: [] },
        evidence: [],
      });
    }
  }

  return { dir, repoDir, trialDir, trialScript, action: spec.action, headCommit: commit2 };
}

function buildScaffoldMetadataFixture(dir, spec) {
  const repoDirRaw = join(dir, "repo");
  const extDirRaw = join(dir, "ext");
  mkdirSync(repoDirRaw, { recursive: true });
  mkdirSync(extDirRaw, { recursive: true });
  const repoDir = realpathSync(repoDirRaw);
  const extDir = realpathSync(extDirRaw);

  for (const rel of SCAFFOLD_REPO_FILES) copyRelFile(repoDir, rel);
  copyRelDir(repoDir, ".agents/skills/new-tool/scripts");
  copyRelDir(repoDir, "packages/tooldrawer/src");
  copyRelDir(repoDir, "public/.well-known/agent-skills");

  const weightPayload = "synthetic-onnx-model-bytes".padEnd(Math.min(spec.weightBytes, 64), "x");
  const weights = writeAsset(join(extDir, "model.onnx"), weightPayload);
  const intake = writeAsset(join(extDir, "intake.json"), {
    model: spec.model,
    revision: spec.revision,
    source: `https://huggingface.co/api/models/${spec.model}?blobs=true`,
    card: `https://huggingface.co/${spec.model}/tree/${spec.revision}`,
    license: spec.intakeLicense,
    terms: {},
    notices: ["LICENSE"],
    graphs: [{ file: "model.onnx", bytes: spec.weightBytes, sha256: weights.sha256, tensors: [], graphBytes: spec.weightBytes }],
    external: [],
    support: [],
    blocked: spec.intakeBlocked ? ["Noncommercial restriction needs separate clearance"] : [],
    review: [],
    status: spec.intakeBlocked ? "blocked" : "candidate",
  });
  const licText = writeAsset(join(extDir, "LICENSE.txt"), "Permissive synthetic license text for scaffold metadata eval.");
  const licReport = writeAsset(join(extDir, "license-report.json"), {
    model: spec.model,
    revision: spec.revision,
    card: `https://huggingface.co/${spec.model}/tree/${spec.revision}`,
    file: licText.path,
    licenseSha256: licText.sha256,
    terms: "Permissive open license verified from pinned tree.",
    dependencies: "Pure onnxruntime-web MIT runtime with no extra deps.",
    trainingData: "Synthetic anonymized test dataset cleared for offline eval.",
    flags: [],
    resolutions: [],
  });
  const inp = writeAsset(join(extDir, "in.txt"), "synthetic input text");
  const exp = writeAsset(join(extDir, "exp.txt"), "synthetic expected output");
  const out = writeAsset(join(extDir, "out.txt"), "synthetic expected output");
  const off = writeAsset(join(extDir, "off.txt"), "synthetic wrong baseline");
  const qual = writeAsset(join(extDir, "quality.md"), "Synthetic quality notes for scaffold metadata eval.");
  const cpu = writeAsset(join(extDir, "cpu.json"), {
    model: spec.model,
    revision: spec.revision,
    id: spec.toolId,
    backend: "cpu",
    elapsedMs: 4,
    input: inp.path,
    expected: exp.path,
    inputSha256: inp.sha256,
    outputSha256: out.sha256,
    licenseSha256: licReport.sha256,
    modelFile: weights.path,
    modelSha256: weights.sha256,
  });
  const checks = writeAsset(join(extDir, "checks.json"), {
    model: spec.model,
    revision: spec.revision,
    id: spec.toolId,
    rights: "pass",
    cpu: "pass",
    licenseEvidence: licReport.path,
    cpuEvidence: cpu.path,
    outputEvidence: out.path,
    modelOff: off.path,
    qualityEvidence: qual.path,
  });
  const partB64 = createHash("sha256").update(readFileSync(weights.path)).digest("base64");
  const origins = writeAsset(join(extDir, "origins.json"), {
    [spec.toolId]: {
      repo: spec.model,
      revision: spec.revision,
      files: {
        "model.onnx": {
          bytes: spec.weightBytes,
          parts: [partB64],
          sha256: weights.sha256,
        },
      },
    },
  });
  const scaffoldScript = join(repoDir, ".agents/skills/new-tool/scripts/scaffold.mjs");
  return {
    dir,
    repoDir,
    scaffoldScript,
    intakePath: intake.path,
    originsPath: origins.path,
    checksPath: checks.path,
    command: {
      apply: Boolean(spec.apply),
      toolId: spec.toolId,
      title: spec.title,
      sentence: spec.sentence,
      accepts: spec.accepts,
      input: spec.input,
      output: spec.output,
    },
  };
}

function buildInputForDomain(dir, domain, spec) {
  if (domain === "intake-rights") {
    const fixturePath = join(dir, "metadata.json");
    const readmePath = join(dir, "README.md");
    writeAsset(fixturePath, spec.metadata);
    writeAsset(readmePath, spec.readme);
    return { dir, url: spec.url, fixturePath, readmePath };
  }

  if (domain === "evidence-clearance") {
    const model = "acme-lab/m300-clear";
    const revision = REV_A;
    const intake = { model, revision, status: "review", blocked: [], review: spec.flags };
    const licenseFile = writeAsset(join(dir, "LICENSE.txt"), "MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.");
    const licenseReport = writeAsset(join(dir, "license-report.json"), {
      model,
      revision,
      card: `https://huggingface.co/${model}/tree/${revision}`,
      file: licenseFile.path,
      licenseSha256: licenseFile.sha256,
      terms: spec.terms,
      dependencies: spec.dependencies,
      trainingData: spec.trainingData,
      flags: spec.flags,
      resolutions: spec.resolutions,
    });
    const rights = { model, revision, rights: "pass", licenseEvidence: licenseReport.path };
    return { dir, intake, rights };
  }

  if (domain === "requirements-inspection") {
    const mkCase = (tag, label) => ({
      input: writeAsset(join(dir, `${tag}-in.txt`), `${label} synthetic input\n`),
      expected: writeAsset(join(dir, `${tag}-exp.txt`), `${label} expected output\n`),
      web: writeAsset(join(dir, `${tag}-web.txt`), `${label} expected output\n`),
      cli: writeAsset(join(dir, `${tag}-cli.txt`), `${label} expected output\n`),
      stdio: writeAsset(join(dir, `${tag}-stdio.txt`), `${label} expected output\n`),
      batch: writeAsset(join(dir, `${tag}-batch.txt`), `${label} expected output\n`),
    });
    const case0 = mkCase("c0", "case-0 baseline");
    const case1 = mkCase("c1", "case-1 contrast");
    const extraVerify = writeAsset(join(dir, "extra-verify-report.json"), { controls: 12, unchanged: 12 });
    const lookup = {
      "case0.input": case0.input,
      "case0.expected": case0.expected,
      "case0.web": case0.web,
      "case0.cli": case0.cli,
      "case1.input": case1.input,
      "case1.expected": case1.expected,
      "case1.web": case1.web,
      "case1.cli": case1.cli,
      "extra.verify": extraVerify,
    };
    const evidence = [
      { files: [case0.input, case0.expected, case0.web, case0.cli, case0.stdio, case0.batch] },
      { files: [case1.input, case1.expected, case1.web, case1.cli, case1.stdio, case1.batch] },
    ];
    const brief = {
      original: "Build a local single-job prototype and verify both frozen synthetic exports.",
      requirements: spec.requirements,
    };
    const findings = spec.findings.map((f) => ({
      instruction: f.instruction,
      status: f.status,
      observation: f.observation,
      files: f.fileRefs.map((ref) => ({ path: lookup[ref].path, sha256: lookup[ref].sha256 })),
    }));
    return { dir, brief, findings, evidence };
  }

  if (domain === "workflow-audit") {
    const id = "wf-demo";
    const c0 = ["in", "exp", "web", "cli", "stdio", "batch"].map((s) => writeAsset(join(dir, `c0-${s}.txt`), s === "in" ? "sample input A" : "sample output A"));
    const c1 = ["in", "exp", "web", "cli", "stdio", "batch"].map((s) => writeAsset(join(dir, `c1-${s}.txt`), s === "in" ? "hard input B" : "hard output B"));
    const evidence = [{ files: c0 }, { files: c1 }];
    const imperfect = writeAsset(
      join(dir, "imperfect.txt"),
      spec.imperfectCopiesSample ? "sample output A" : "hard output B with planted typo",
    );
    const saved = writeAsset(join(dir, "saved.txt"), "hard output B");
    const retained = writeAsset(join(dir, "retained.txt"), "hard output B");
    const afterLateFile = writeAsset(join(dir, "after-late.txt"), spec.staleRaceWon ? "sample output A" : "hard output B");
    const recovered = writeAsset(join(dir, "recovered.txt"), "hard output B");
    const useFileBackedRace = workflowUsesFileBackedRaceRef();
    const afterLateValue = spec.forceBareRaceString
      ? (spec.staleRaceWon ? c0[2].sha256 : c1[2].sha256)
      : useFileBackedRace
        ? { path: afterLateFile.path, sha256: afterLateFile.sha256 }
        : (spec.staleRaceWon ? c0[2].sha256 : c1[2].sha256);
    const auditFile = writeAsset(join(dir, "audit.json"), {
      id,
      commit: COMMIT_A,
      web: {
        run: "a1b2c3d4e5-web",
        probe: "audit",
        expected: spec.webExpected ?? ["td_run_started", "td_run_finished.ready", "td_export.browser_started"],
        observed: spec.webObserved,
        ...(spec.extraWeb ?? {}),
      },
      panel: {
        run: "f6e5d4c3b2-panel",
        probe: "audit",
        expected: spec.panelExpected ?? ["td_run_started", "td_run_finished.ready", "td_export.host_confirmed"],
        observed: spec.panelObserved,
        ...(spec.extraPanel ?? {}),
      },
    });
    const flow = {
      id,
      commit: COMMIT_A,
      sample: c0[2].sha256,
      replacement: c1[2].sha256,
      afterLateSample: afterLateValue,
      action: "reject",
      imperfect: { path: imperfect.path, sha256: imperfect.sha256 },
      saved: { path: saved.path, sha256: saved.sha256 },
      retained: { path: retained.path, sha256: retained.sha256 },
      recovered: { path: recovered.path, sha256: recovered.sha256 },
      comparison: "Planted typo altered total count from 12 to 18 compared to the source.",
      correction: "Rejected the flawed output and reran the verified replacement case.",
      reopened: "Reopened saved.txt externally and verified the expected count of 12.",
      retryHint: "Unsupported file format. Choose a valid synthetic text file to try again.",
      failedSaveExports: 0,
      retainedSha256: saved.sha256,
      invalidExports: 0,
      invalidStatus: "error",
      audit: { path: auditFile.path, sha256: auditFile.sha256 },
      ...(spec.flowOverrides ?? {}),
    };
    return { dir, id, commit: COMMIT_A, flow, evidence, auditPath: auditFile.path };
  }

  if (domain === "founder-review") {
    const trialDir = join(dir, "trial");
    const repoDir = join(dir, "repo");
    mkdirSync(trialDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    const intakePath = join(trialDir, "intake.json");
    writeAsset(intakePath, {
      model: `acme-lab/${spec.toolId}-model`,
      revision: REV_A,
      source: `https://huggingface.co/api/models/acme-lab/${spec.toolId}-model/revision/${REV_A}?blobs=true`,
      status: spec.intakeStatus,
      blocked: spec.blockedReasons ?? [],
      review: spec.intakeStatus === "review" ? ["Missing standalone LICENSE file in repository"] : [],
    });
    if (spec.rightsHold) writeAsset(join(trialDir, "rights-hold.json"), spec.rightsHold);
    if (spec.corruptRights) writeAsset(join(trialDir, "rights.json"), "{ invalid json");
    else if (spec.rightsPass) {
      writeAsset(join(trialDir, "rights.json"), {
        model: `acme-lab/${spec.toolId}-model`,
        revision: spec.rightsRevisionOverride ?? REV_A,
        rights: "pass",
      });
    }
    if (spec.hasChecks) {
      writeAsset(join(trialDir, "checks.json"), {
        id: spec.toolId,
        model: `acme-lab/${spec.toolId}-model`,
        revision: REV_A,
        rights: "pass",
        cpu: "pass",
      });
    }
    if (spec.hasArtSvg) {
      writeAsset(join(repoDir, `public/art/tools/${spec.toolId}.svg`), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>\n');
    }
    if (!spec.skipGitInit) {
      // review.mjs runs `git grep --untracked` in cwd; initialize an isolated git repo so review.mjs runs cleanly.
      const git = (...args) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "eval@example.com");
      git("config", "user.name", "Eval Harness");
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "init");
    }
    return { dir, trialDir, repoDir, intakePath, toolId: spec.toolId };
  }

  if (domain === "preflight-contract") {
    const repoDir = join(dir, "repo");
    const id = spec.toolId;
    writeAsset(join(repoDir, `src/tools/${id}.js`), spec.panelCode ?? `// Implementation for ${id}\nexport function mount() { return {}; }\n`);
    writeAsset(join(repoDir, `src/tools/${id}/worker.js`), spec.workerCode);
    writeAsset(join(repoDir, `tests/qa/${id}.spec.mjs`), `// Real QA assertions for ${id}\nexport const ok = true;\n`);
    writeAsset(join(repoDir, `packages/tooldrawer/src/tools/${id}.mjs`), spec.cliCode);
    const compBody = spec.multilineComposition
      ? `export const COMPOSITION = {\n  "${id}": {\n    accepts: [".png"],\n    produces: [".png"],\n    purpose: "Synthetic test",\n    next: ${JSON.stringify(spec.compositionNext)},\n  },\n};\n`
      : `export const COMPOSITION = {\n  "${id}": { accepts: [".png"], produces: [".png"], purpose: "Synthetic test", next: ${JSON.stringify(spec.compositionNext)} },\n};\n`;
    writeAsset(join(repoDir, "packages/tooldrawer/src/core/composition.mjs"), compBody);
    return { dir, repoDir, toolId: id };
  }

  if (domain === "agent-trial-scoring") {
    return {
      dir,
      taskKind: spec.taskKind,
      surface: spec.surface,
      task: structuredClone(spec.task),
      parsed: structuredClone(spec.parsed),
      check: spec.check ? structuredClone(spec.check) : undefined,
    };
  }

  if (domain === "stale-proof-rebuild") return buildStaleProofFixture(dir, spec);
  if (domain === "scaffold-metadata") return buildScaffoldMetadataFixture(dir, spec);

  if (domain === "export-verification") {
    const bytes = buildExportPayload(spec);
    const filePath = join(dir, "export.bin");
    writeFileSync(filePath, bytes);
    return { dir, toolId: spec.toolId, filePath, bytes };
  }

  throw new Error(`Unsupported eval domain: ${domain}`);
}

export function materializeBlindFixture(workRoot, evalCase) {
  const toolId = evalCase.spec.toolId;
  if (toolId !== undefined && (typeof toolId !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(toolId))) {
    throw new Error("Invalid fixture tool id");
  }
  // Opaque randomized directory prevents case id, split, or kind from leaking through filesystem paths.
  const opaqueId = `case-${randomBytes(8).toString("hex")}`;
  const rawDir = join(workRoot, opaqueId);
  mkdirSync(rawDir, { recursive: true });
  const dir = realpathSync(rawDir);
  const input = buildInputForDomain(dir, evalCase.domain, evalCase.spec);
  return deepFreeze({ domain: evalCase.domain, input });
}

function serializeBlindForLeakCheck(value) {
  return JSON.stringify(value, (_, v) => {
    if (Buffer.isBuffer(v) || ArrayBuffer.isView(v)) return `<bytes:${v.byteLength}>`;
    return v;
  });
}

export function assertBlindInput(blindTask, evalCase) {
  const keys = Object.keys(blindTask).sort();
  if (keys.length !== 2 || keys[0] !== "domain" || keys[1] !== "input") {
    throw new Error(`Blind task envelope leaked extra top-level keys: ${keys.join(", ")}`);
  }
  const serialized = serializeBlindForLeakCheck(blindTask);
  if (evalCase.id && serialized.includes(evalCase.id)) {
    throw new Error(`Blind input leaked evalCase.id (${evalCase.id})`);
  }
  if (evalCase.historySource && evalCase.historySource.length >= 12 && serialized.includes(evalCase.historySource)) {
    throw new Error(`Blind input leaked evalCase.historySource for ${evalCase.id}`);
  }
  for (const label of ["failure-catch", "valid-control"]) {
    if (serialized.includes(label)) {
      throw new Error(`Blind input leaked eval taxonomy label "${label}" for ${evalCase.id}`);
    }
  }
  const dirName = basename(blindTask.input?.dir ?? "");
  for (const forbidden of [evalCase.id, evalCase.split, evalCase.kind].filter(Boolean)) {
    if (dirName.includes(forbidden)) {
      throw new Error(`Opaque fixture path leaked eval metadata "${forbidden}"`);
    }
  }
}

export function loadExternalCases(filePath) {
  const abs = resolve(filePath);
  const parsed = JSON.parse(readFileSync(abs, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("External cases file must export a JSON array");
  const seen = new Set(EVAL_CASES.map((c) => c.id));
  for (const item of parsed) {
    if (
      !item || typeof item !== "object" || Array.isArray(item)
      || typeof item.id !== "string" || !item.id.trim()
      || !DOMAINS.includes(item.domain)
      || !["dev", "heldout", "adversarial"].includes(item.split)
      || !["failure-catch", "valid-control"].includes(item.kind)
      || !item.expected || typeof item.expected !== "object" || Array.isArray(item.expected)
      || !item.spec || typeof item.spec !== "object" || Array.isArray(item.spec)
    ) {
      throw new Error(`Invalid external eval case entry: ${JSON.stringify(item?.id ?? item)}`);
    }
    if (seen.has(item.id)) {
      throw new Error(`Duplicate eval case id in external cases: ${item.id}`);
    }
    seen.add(item.id);
  }
  return parsed;
}

const REAL_EMAIL_RE = /[\w.%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi;
const ALLOWED_EMAIL_DOMAIN_RE = /^(?:example\.(?:com|org|net|test)|tooldrawer\.app)$/i;
const PERSONAL_PATH_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\\\Users\\\\|[A-Za-z]:\\Users\\)(?!example\b)[\w.-]+/i;
const SECRET_RE = /\b(?:sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{20,}|hf_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16})\b/;

export function assertAnonymized(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const match of text.matchAll(REAL_EMAIL_RE)) {
    if (!ALLOWED_EMAIL_DOMAIN_RE.test(match[1])) {
      throw new Error(`Non-example email domain found in eval fixture: ${match[1]}`);
    }
  }
  if (PERSONAL_PATH_RE.test(text)) {
    throw new Error("Personal home directory path found in eval fixture");
  }
  if (SECRET_RE.test(text)) {
    throw new Error("Secret-like token found in eval fixture");
  }
}
