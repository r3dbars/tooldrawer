// Shared disposable checkout, CPU evidence and offline shims for generator tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const COPY_FILES = [
  "AGENTS.md", "package.json", "LICENSE",
  "scripts/args.mjs", "scripts/new-tool.mjs", "scripts/new-tool/art.mjs", "scripts/new-tool/plan.mjs", "scripts/new-tool/preflight.mjs", "scripts/new-tool/templates.mjs",
  "scripts/add-model.mjs", "scripts/pin-files.mjs", "scripts/sync-cli-shared.mjs", "scripts/model-labels.mjs",
  "scripts/check-fast.mjs", "scripts/bench/tool-metrics.mjs",
  "src/tools/drawers.js", "src/tools/limits.js", "src/tools/registry.js", "src/tools/studio.js",
  "src/tools/examples.js", "src/tools/model-files.json", "src/tools/delivery-policy.js", "src/tools/kokoro-voices.js", "src/tools/phonon-voice-ids.js",
  "src/guides.js", "src/examples.js", "src/website.js", "src/connectors.js", "src/ui/model-note.js",
  "src/worker/mcp.js", "src/worker/event-schema.js", "src/worker/local-events.js", "src/worker/catalog.js",
  "src/telemetry/vocab.js", "src/telemetry/model-labels.js", "src/telemetry/fallback.js", "src/telemetry/scrub.js",
  "tests/discovery-sets.mjs", "tests/catalog.test.mjs", "tests/mcp-smoke.mjs", "tests/mcp-client.mjs",
  "tests/model-bench.test.mjs", "tests/qa/embedded.spec.mjs",
  "packages/tooldrawer/package.json", "packages/tooldrawer/LICENSE", "packages/tooldrawer/bin/tooldrawer.mjs",
  "README.md", "public/install.html", "src/edition.js", "src/worker/install-md.js", "src/worker/discovery.js",
  "scripts/build-agent-skills.mjs", "scripts/qa-matrix.mjs", "scripts/qa/telemetry-coverage-cli.mjs", "scripts/connector-acceptance.mjs",
  ".github/workflows/local-package.yml", "packages/tooldrawer/test/cli-workflows.test.mjs", "packages/tooldrawer/test/receipt.test.mjs",
  "tests/qa-matrix.test.mjs", "tests/loopback-model-delivery.test.mjs", "tests/model-download.test.mjs",
  "src/tools/local-model-inventory.js", "src/tools/local-model-repair.js", "scripts/model-coverage.mjs",
];
const COPY_DIRS = ["public/.well-known/agent-skills", ".agents/skills/new-tool/scripts", "packages/tooldrawer/src"];

function makeRepoCopy(t, prefix, { linkPackageDeps = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const rel of COPY_FILES) {
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(REPO, rel), dest);
  }
  for (const rel of COPY_DIRS) {
    cpSync(join(REPO, rel), join(dir, rel), { recursive: true });
  }
  if (linkPackageDeps) {
    const srcMods = join(REPO, "packages/tooldrawer/node_modules");
    if (existsSync(srcMods)) symlinkSync(srcMods, join(dir, "packages/tooldrawer/node_modules"), "dir");
  }
  return dir;
}

function makeExtDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function auditEnv(cacheDir, extra = {}) {
  return {
    ...process.env,
    TOOLDRAWER_DIAGNOSTICS: "audit",
    TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10),
    ...(cacheDir ? { TOOLDRAWER_CACHE_DIR: cacheDir } : {}),
    ...extra,
  };
}

function runNode(scriptPath, args, { cwd, env, timeout = 30000 } = {}) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd, env: env ?? auditEnv(), encoding: "utf8", timeout,
  });
  return { ...res, out: (res.stdout ?? "") + (res.stderr ?? "") };
}

function setupTrialFixture(t, { withScaffoldedTool = false } = {}) {
  const repo = makeRepoCopy(t, "tr-repo-", { linkPackageDeps: withScaffoldedTool });
  const trialDir = makeExtDir(t, "tr-dir-");
  const binDir = makeExtDir(t, "tr-bin-");
  const id = "tag-note";
  const model = "example/tagger";
  const revision = "c".repeat(40);

  const put = (name, data) => {
    const p = join(trialDir, name);
    writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    return p;
  };
  const digest = (p) => sha(readFileSync(p));

  const intake = put("intake.json", {
    model, revision,
    source: `https://huggingface.co/api/models/${model}/revision/${revision}?blobs=true`,
    card: `https://huggingface.co/${model}/tree/${revision}`,
    outcome: "Tag notes into JSON",
    license: "mit", terms: {}, notices: [],
    graphs: [{ file: "model.onnx", bytes: 4096, tensors: [], graphBytes: 4096 }],
    external: [], support: [], blocked: [], review: [], status: "candidate",
  });
  const terms = put("LICENSE.txt", "MIT license fixture text");
  const license = put("license.json", {
    model, revision, card: `https://huggingface.co/${model}/tree/${revision}`,
    file: terms, licenseSha256: digest(terms),
    terms: "MIT license verified on pinned revision",
    dependencies: "No restricted upstream tokenizer or weights",
    trainingData: "Synthetic public dataset cleared for testing",
    flags: [], resolutions: [],
  });
  const weights = put("model.onnx", "W".repeat(4096));
  const c0In = put("case0-in.txt", "apple");
  const c0Exp = put("case0-exp.json", '{"tag":"fruit"}\n');
  const c1In = put("case1-in.txt", "chair");
  const c1Exp = put("case1-exp.json", '{"tag":"object"}\n');
  const c1Out = put("case1-cpu-out.json", '{"tag":"object"}\n');
  const modelOff = put("case1-off.json", '{"tag":"none"}\n');
  const quality = put("quality.md", "Independent quality notes for both synthetic cases.");

  put("rights.json", {
    model, revision, rights: "pass", licenseEvidence: license,
    brief: {
      original: "Tag plain-text notes and save deterministic JSON labels.",
      requirements: [
        { instruction: "Save JSON labels for each note", check: "Exported JSON matches expected label bytes", mandatory: true },
      ],
    },
    pins: [{ name: "model.onnx", file: weights, sha256: digest(weights) }],
    cases: [{ input: c0In, expected: c0Exp }, { input: c1In, expected: c1Exp }],
  });
  const cpu = put("cpu.json", {
    model, revision, id, backend: "cpu", elapsedMs: 5,
    input: c1In, expected: c1Exp,
    inputSha256: digest(c1In), outputSha256: digest(c1Out),
    licenseSha256: digest(license), modelFile: weights, modelSha256: digest(weights),
  });
  const checks = put("checks.json", {
    model, revision, id, rights: "pass", cpu: "pass",
    licenseEvidence: license, cpuEvidence: cpu, outputEvidence: c1Out,
    modelOff, qualityEvidence: quality, gaps: "synthetic regression fixture",
  });

  if (withScaffoldedTool) {
    const scaffold = join(repo, ".agents/skills/new-tool/scripts/scaffold.mjs");
    const applied = runNode(scaffold, [
      intake, id, "Tag Note", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
    ], { cwd: repo });
    assert.equal(applied.status, 0, applied.out);
    const adapterPath = join(repo, `packages/tooldrawer/src/tools/${id}.mjs`);
    writeFileSync(
      adapterPath,
      readFileSync(adapterPath, "utf8").replace(
        'async function infer() {\n  throw new ToolError("Model adapter pending.");',
        'async function infer(path) {\n  const fs = await import("node:fs");\n  if (process.env.TD_FAIL_ADAPTER === "1") throw new ToolError("Simulated mid-proof failure");\n  const txt = fs.readFileSync(path, "utf8");\n  return Buffer.from(txt.includes("apple") ? "{\\"tag\\":\\"fruit\\"}\\n" : "{\\"tag\\":\\"object\\"}\\n");',
      ),
    );
    const panelPath = join(repo, `src/tools/${id}.js`);
    writeFileSync(panelPath, readFileSync(panelPath, "utf8").replace(/Model adapter pending/g, "Simulated panel adapter"));
  }

  const logFile = join(trialDir, "invocations.log");
  const commitFile = join(trialDir, "fake-head.txt");
  writeFileSync(commitFile, "1111111111111111111111111111111111111111\n");

  const gitShim = join(binDir, "git");
  writeFileSync(gitShim, `#!/bin/sh
if [ "$1" = "--no-optional-locks" ]; then shift; fi
case "$1" in
  status) exit 0 ;;
  grep) exit 1 ;;
  rev-parse) cat "${commitFile}"; exit 0 ;;
  *) exit 0 ;;
esac
`);
  chmodSync(gitShim, 0o755);

  const npmShim = join(binDir, "npm");
  writeFileSync(npmShim, `#!/bin/sh
echo "npm $*" >> "${logFile}"
if [ -n "$TD_TRIAL_EXPORT" ] && [ -n "$TD_TRIAL_EXPECTED" ]; then
  if [ "$TD_PARTIAL_WEB" = "1" ]; then
    printf '{"tag":' > "$TD_TRIAL_EXPORT"
    exit 130
  fi
  cp "$TD_TRIAL_EXPECTED" "$TD_TRIAL_EXPORT"
fi
exit 0
`);
  chmodSync(npmShim, 0o755);

  const env = (extra = {}) => auditEnv(join(trialDir, "cache"), {
    PATH: `${binDir}:${process.env.PATH}`, QA_PORT: "8991", ...extra,
  });
  return { repo, trialDir, id, intake, logFile, commitFile, c0In, c0Exp, env };
}

export { REPO, auditEnv, makeExtDir, makeRepoCopy, runNode, setupTrialFixture, sha };
