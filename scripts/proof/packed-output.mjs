#!/usr/bin/env node
// Offline proof of the ToolDrawer CLI and stdio MCP server using either existing
// local installed dependencies or a prepacked CLI tarball of matching SHA.
//
// Usage:
//   node scripts/proof/packed-output.mjs [options]
//
// Options:
//   --mode <local-source|packaged>  Proof target mode (default: packaged with --tarball, else local-source)
//   --tarball <file.tgz>            Prepacked npm tarball to extract and verify offline
//   --tarball-sha256 <hex>          Optional expected 64-hex SHA-256 of the tarball bytes
//   --expected-version <x.y.z>      Expected package version (default: packages/tooldrawer/package.json)
//   --expected-commit <sha>         Optional expected Git commit SHA (prefix or 40-hex; default: HEAD)
//   --model-dir <dir>               Existing local model directory (default: dist/qa-models)
//   --out-dir <dir>                 New or empty directory for report and reopened artifacts
//   --report <file>                 JSON report path (default: <out-dir>/report.json)
//   --keep                          Keep scratch directories on pass (kept when --out-dir is set or on failure)
//
// Runs entirely offline (network blocked via tests/local-package/no-network.mjs),
// performs no npm install and no publishing, uses real saved authorized fixtures only
// (no speech, music or audio synthesis), reopens every artifact from disk, rejects wrong
// package versions, and explicitly distinguishes local-source proof from packaged proof.
//
// Exit codes: 0 all checks passed, 1 a check failed, 2 bad arguments.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, readArgs, refuse } from "../args.mjs";
import { check, verdict } from "./contract.mjs";
import {
  SRT_RANGE,
  VTT_RANGE,
  parseWav,
  readTarGz,
  sha256Hex,
  tarballProblems,
  versionProblems,
} from "../../tests/local-package/checks.mjs";
import { REQUIRED_TOOLS } from "../../tests/local-package/fixtures.mjs";
import { StdioMcpClient } from "../../tests/local-package/stdio-client.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PRELOAD = fileURLToPath(new URL("../../tests/local-package/no-network.mjs", import.meta.url));
const BATCH_TOOL = "run_batch";
const CONTENT_FIELDS = ["text", "segments", "srt", "vtt"];
const MAX_RECEIPT_CHARS = 4000;
const SOURCE_ROOT_FILES = new Set(["package.json", "README.md", "LICENSE"]);

// ------------------------------------------------------------------ git & digests

function gitOutput(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
}

function repoGitState(repoRoot = REPO_ROOT) {
  const commit = gitOutput(repoRoot, ["rev-parse", "HEAD"]) || "unknown";
  const dirty = gitOutput(repoRoot, ["status", "--porcelain"]).length > 0;
  return { commit, dirty };
}

function isIncludedSourceRel(rel) {
  if (!rel || rel.endsWith("/.DS_Store") || rel === ".DS_Store") return false;
  if (rel.startsWith("node_modules/") || rel.startsWith("src/video-runtime/")) return false;
  return SOURCE_ROOT_FILES.has(rel) || rel.startsWith("bin/") || rel.startsWith("src/");
}

async function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (rel === "node_modules" || rel === "src/video-runtime") continue;
      out.push(...(await listFiles(full, rel)));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

export async function sourceFileHashesFromDir(pkgDir) {
  const files = new Map();
  for (const rel of (await listFiles(pkgDir)).filter(isIncludedSourceRel).sort()) {
    files.set(rel, sha256Hex(await readFile(path.join(pkgDir, rel))));
  }
  return files;
}

export function sourceFileHashesFromEntries(entries) {
  const files = new Map();
  for (const entry of entries) {
    if (entry.type !== "file" || !entry.path.startsWith("package/")) continue;
    const rel = entry.path.slice("package/".length);
    if (!isIncludedSourceRel(rel)) continue;
    files.set(rel, sha256Hex(entry.data));
  }
  return new Map([...files.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function digestFileMap(fileMap) {
  const lines = [...fileMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rel, digest]) => `${rel}\0${digest}\n`)
    .join("");
  return sha256Hex(Buffer.from(lines, "utf8"));
}

export function compareSourceFileMaps(expected, observed) {
  const missing = [];
  const extra = [];
  const changed = [];
  for (const [rel, digest] of expected) {
    if (!observed.has(rel)) missing.push(rel);
    else if (observed.get(rel) !== digest) changed.push(rel);
  }
  for (const rel of observed.keys()) {
    if (!expected.has(rel)) extra.push(rel);
  }
  return {
    match: missing.length === 0 && extra.length === 0 && changed.length === 0,
    expectedSha256: digestFileMap(expected),
    observedSha256: digestFileMap(observed),
    missing,
    extra,
    changed,
  };
}

// ------------------------------------------------------------------ target & version rules

export function classifyProofTarget({ mode, tarball, tarballSha256, repoRoot = REPO_ROOT }) {
  if (mode !== undefined && !["local-source", "packaged"].includes(mode)) {
    throw new Error("--mode must be local-source or packaged.");
  }
  if (mode === "local-source" && (tarball || tarballSha256)) {
    throw new Error("Tarball options require packaged mode.");
  }
  if (mode === "packaged" || tarball || tarballSha256) {
    return {
      proofKind: "packaged",
      packaged: true,
      targetKind: "prepacked-tarball",
      tarballPath: tarball ? path.resolve(tarball) : null,
      packageDir: null,
      distinction: "Requires a prepacked tarball matching checkout sources. Uses installed dependencies offline.",
    };
  }
  return {
    proofKind: "local-source",
    packaged: false,
    targetKind: "local-source",
    tarballPath: null,
    packageDir: path.resolve(repoRoot, "packages/tooldrawer"),
    distinction: "Exercises checkout sources with installed dependencies. No package was tested.",
  };
}

export function verifyVersionContract({ expectedVersion, packageVersion, cliPlain, cliJson, listJson, mcpVersion }) {
  const mismatches = [];
  if (packageVersion !== expectedVersion) mismatches.push(`package.json=${packageVersion} (expected ${expectedVersion})`);
  if (cliPlain !== expectedVersion) mismatches.push(`cli --version=${cliPlain} (expected ${expectedVersion})`);
  if (cliJson !== expectedVersion) mismatches.push(`cli --version --json=${cliJson} (expected ${expectedVersion})`);
  if (listJson !== undefined && listJson !== expectedVersion) mismatches.push(`cli list --json=${listJson} (expected ${expectedVersion})`);
  if (mcpVersion !== expectedVersion) mismatches.push(`mcp serverInfo.version=${mcpVersion} (expected ${expectedVersion})`);
  return { ok: mismatches.length === 0, mismatches };
}

// ------------------------------------------------------------------ subprocesses

function runProcess(command, args, { cwd, env = process.env, input, timeoutMs = 180_000 } = {}) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const ms = Math.round(performance.now() - start);
      if (timedOut) {
        reject(new Error(`${path.basename(command)} ${args.join(" ")} timed out after ${timeoutMs} ms.\nstderr:\n${stderr.slice(-2000)}`));
      } else {
        resolve({ code, signal, stdout, stderr, ms });
      }
    });
    child.stdin.end(input ?? "");
  });
}

function buildOfflineEnv({ cacheDir, modelDir, netLog }) {
  return {
    PATH: process.env.PATH,
    HOME: cacheDir,
    TOOLDRAWER_DIAGNOSTICS: "audit",
    TOOLDRAWER_QA_RUN: `packed-${process.pid}-${Date.now()}`,
    TOOLDRAWER_CACHE_DIR: cacheDir,
    QA_MODEL_DIR: modelDir,
    DO_NOT_TRACK: "1",
    TD_VERIFY_NET_LOG: netLog,
    TD_VERIFY_NET_MODE: "block",
    NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}`,
  };
}

async function readNetLog(file) {
  const text = await readFile(file, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function receiptProblems(name, reply) {
  const problems = [];
  for (const field of CONTENT_FIELDS) {
    if (field in reply) problems.push(`${name} leaked ${field} in saved-file receipt`);
  }
  const size = JSON.stringify(reply).length;
  if (size > MAX_RECEIPT_CHARS) problems.push(`${name} receipt is ${size} chars (limit ${MAX_RECEIPT_CHARS})`);
  return problems;
}

async function readVerifiedArtifact(reply, expectedPath) {
  if (path.resolve(reply.path) !== path.resolve(expectedPath)) {
    throw new Error(`Reported path ${reply.path} differs from expected ${expectedPath}`);
  }
  const bytes = await readFile(reply.path);
  if (reply.bytes !== bytes.length) {
    throw new Error(`Reported bytes ${reply.bytes} differs from disk bytes ${bytes.length}`);
  }
  const actualSha = sha256Hex(bytes);
  if (reply.sha256 !== actualSha) {
    throw new Error(`Reported sha256 ${reply.sha256} differs from disk sha256 ${actualSha}`);
  }
  return { bytes, sha256: actualSha };
}

async function extractTarEntries(entries, destDir) {
  for (const entry of entries) {
    if (entry.type !== "file" || !entry.path.startsWith("package/")) continue;
    const rel = entry.path.slice("package/".length);
    if (rel.includes("\\") || rel.split("/").some((part) => !part || part === "." || part === "..")) throw new Error(`Unsafe tarball entry: ${entry.path}`);
    const outPath = path.join(destDir, rel);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, entry.data, { flag: "wx" });
    if (rel.startsWith("bin/")) await chmod(outPath, 0o755);
  }
}

async function linkExistingNodeModules(sourceNodeModules, parentDir) {
  const dest = path.join(parentDir, "node_modules");
  if (!existsSync(dest)) await symlink(sourceNodeModules, dest, "dir");
}

async function prepareWrongVersionCopy({ sourcePkgDir, sourceNodeModules, baseDir, wrongVersion }) {
  const pkgDir = path.join(baseDir, "package");
  await mkdir(pkgDir, { recursive: true });
  const pkg = JSON.parse(await readFile(path.join(sourcePkgDir, "package.json"), "utf8"));
  pkg.version = wrongVersion;
  await writeFile(path.join(pkgDir, "package.json"), JSON.stringify(pkg, null, 2));
  await cp(path.join(sourcePkgDir, "bin"), path.join(pkgDir, "bin"), { recursive: true });
  await cp(path.join(sourcePkgDir, "src"), path.join(pkgDir, "src"), {
    recursive: true,
    filter: (srcPath) => !srcPath.includes(`${path.sep}video-runtime`),
  });
  await linkExistingNodeModules(sourceNodeModules, baseDir);
  const binRel = typeof pkg.bin === "string" ? pkg.bin : Object.values(pkg.bin)[0];
  return { pkgDir, bin: path.join(pkgDir, binRel), version: wrongVersion };
}

async function inspectCutoutPng(sharp, bytes, expectedWidth, expectedHeight) {
  const meta = await sharp(bytes).metadata();
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  const corners = [
    at(10, 10)[3],
    at(info.width - 11, 10)[3],
    at(10, info.height - 11)[3],
    at(info.width - 11, info.height - 11)[3],
  ];
  const centerAlpha = at(Math.floor(info.width / 2), Math.floor(info.height / 2))[3];
  let transparent = 0;
  const total = info.width * info.height;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 32) transparent++;
  return {
    format: meta.format,
    width: info.width,
    height: info.height,
    exactSize: info.width === expectedWidth && info.height === expectedHeight,
    cornersMaxAlpha: Math.max(...corners),
    centerAlpha,
    transparentRatio: Number((transparent / total).toFixed(4)),
  };
}

// ------------------------------------------------------------------ main proof

export async function runPackedOutputProof(opts = {}) {
  const repoRoot = path.resolve(opts.repoRoot ?? REPO_ROOT);
  const log = opts.log ?? ((line) => process.stderr.write(`${line}\n`));
  const git = repoGitState(repoRoot);
  const localSourceDir = path.join(repoRoot, "packages/tooldrawer");
  const localNodeModules = path.join(localSourceDir, "node_modules");
  const localPkg = JSON.parse(await readFile(path.join(localSourceDir, "package.json"), "utf8"));
  const rootPkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  const serverJson = JSON.parse(await readFile(path.join(repoRoot, "server.json"), "utf8"));
  const expectedVersion = opts.expectedVersion ?? localPkg.version;
  const expectedCommit = (opts.expectedCommit ?? git.commit).toLowerCase();
  const modelDir = path.resolve(opts.modelDir ?? path.join(repoRoot, "dist/qa-models"));

  const target = classifyProofTarget({
    mode: opts.mode,
    tarball: opts.tarball,
    tarballSha256: opts.tarballSha256,
    repoRoot,
  });

  // Resolve default packaged tarball path if --mode packaged was asked without an explicit path.
  if (target.packaged && !target.tarballPath && !target.packageDir) {
    target.tarballPath = path.join(repoRoot, "dist", `tooldrawer-${expectedVersion}.tgz`);
  }

  const persistentOut = Boolean(opts.outDir);
  const workDir = path.resolve(opts.outDir ?? (await mkdtemp(path.join(os.tmpdir(), "td-packed-output-"))));
  if (existsSync(workDir) && (await readdir(workDir)).length) {
    throw new Error("Use an empty --out-dir to prevent stale evidence or overwrites.");
  }
  const dirs = {
    cache: path.join(workDir, "cache"),
    run: path.join(workDir, "run"),
    inputs: path.join(workDir, "inputs"),
    artifacts: path.join(workDir, "artifacts"),
    packaged: path.join(workDir, "packaged"),
    wrongVersion: path.join(workDir, "wrong-version"),
  };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  const netLog = path.join(workDir, "network.jsonl");

  const checks = [];
  const artifacts = {};
  const sourceHashes = await sourceFileHashesFromDir(localSourceDir);
  const checkoutSourceSha256 = digestFileMap(sourceHashes);

  const report = {
    startedAt: new Date().toISOString(),
    proofKind: target.proofKind,
    packaged: target.packaged,
    targetKind: target.targetKind,
    distinction: target.distinction,
    policy: {
      offline: true,
      noInstall: true,
      noPublish: true,
      realSavedFixturesOnly: true,
      noAudioSynthesis: true,
      releaseScoresUntouched: true,
    },
    git: { commit: git.commit, dirty: git.dirty, expectedCommit },
    target: {
      expectedVersion,
      checkoutSourceSha256,
      tarballPath: target.tarballPath,
      packageDir: target.packageDir,
      modelDir,
    },
    checks,
    artifacts,
    network: { blockedCount: 0, blocked: [] },
  };

  log(`ToolDrawer offline packed-output proof (${target.proofKind})`);
  log(`Distinction: ${target.distinction}`);
  log(`Commit: ${git.commit.slice(0, 12)}${git.dirty ? " (dirty)" : ""} | Expected version: ${expectedVersion}`);

  const commitOk = /^[a-f0-9]{40}$/.test(git.commit) && git.commit.startsWith(expectedCommit);
  const packageClean = execFileSync("git", ["status", "--porcelain", "--", "packages/tooldrawer"], { cwd: repoRoot }).length === 0;
  checks.push(check("CLI sources match HEAD", packageClean, true, packageClean));
  checks.push(check("checkout commit matches expected SHA", commitOk, expectedCommit, git.commit));

  const hasNodeModules = existsSync(localNodeModules);
  checks.push(check("existing local installed dependencies present (no install)", hasNodeModules, true, hasNodeModules));

  const hasModels = existsSync(modelDir);
  checks.push(check("existing local model cache present (offline)", hasModels, true, hasModels));

  const repoVersionIssues = versionProblems({
    packageVersion: localPkg.version,
    rootVersion: rootPkg.version,
    serverJson,
  });
  checks.push(check("repository package.json and server.json versions agree", repoVersionIssues.length === 0, "0 mismatches", repoVersionIssues.length ? repoVersionIssues.join("; ") : "ok"));

  let targetDir = null;
  let targetBin = null;
  let targetPkg = null;

  if (target.targetKind === "prepacked-tarball") {
    const exists = Boolean(target.tarballPath && existsSync(target.tarballPath));
    checks.push(check("prepacked tarball exists (no fallback to local source)", exists, true, exists ? target.tarballPath : `missing: ${target.tarballPath}`));
    if (exists) {
      const tarBytes = await readFile(target.tarballPath);
      const tarSha = sha256Hex(tarBytes);
      report.target.tarballBytes = tarBytes.length;
      report.target.tarballSha256 = tarSha;
      if (opts.tarballSha256) {
        const want = opts.tarballSha256.toLowerCase();
        checks.push(check("prepacked tarball SHA-256 matches expected", tarSha === want, want, tarSha));
      }
      const entries = readTarGz(tarBytes);
      const problems = tarballProblems(entries, { packedBytes: tarBytes.length });
      checks.push(check("prepacked tarball structure valid", problems.length === 0, "0 problems", problems.length ? problems.slice(0, 5).join("; ") : `${entries.length} entries`));

      const tarHashes = sourceFileHashesFromEntries(entries);
      const diff = compareSourceFileMaps(sourceHashes, tarHashes);
      report.target.targetSourceSha256 = diff.observedSha256;
      report.target.sourceDiff = { missing: diff.missing.length, extra: diff.extra.length, changed: diff.changed.length };
      checks.push(check(
        "prepacked tarball matches checkout source SHA",
        diff.match,
        checkoutSourceSha256,
        diff.match ? diff.observedSha256 : `${diff.observedSha256} (changed:${diff.changed.length} missing:${diff.missing.length} extra:${diff.extra.length})`,
      ));

      if (checks.every((item) => item.pass)) {
        const extractDir = path.join(dirs.packaged, "package");
        await extractTarEntries(entries, extractDir);
        await linkExistingNodeModules(localNodeModules, dirs.packaged);
        targetDir = extractDir;
      }
    }
  } else {
    report.target.targetSourceSha256 = checkoutSourceSha256;
    targetDir = localSourceDir;
    const syncRes = await runProcess(process.execPath, [path.join(repoRoot, "scripts/sync-cli-shared.mjs"), "--check"], { cwd: repoRoot });
    checks.push(check("local source shared files in sync", syncRes.code === 0, 0, syncRes.code));
  }

  if (targetDir && existsSync(path.join(targetDir, "package.json"))) {
    targetPkg = JSON.parse(await readFile(path.join(targetDir, "package.json"), "utf8"));
    const binRel = typeof targetPkg.bin === "string" ? targetPkg.bin : Object.values(targetPkg.bin ?? {})[0];
    targetBin = binRel ? path.join(targetDir, binRel) : null;
    report.target.resolvedDir = targetDir;
    report.target.resolvedBin = targetBin;
    report.target.observedPackageVersion = targetPkg.version;
    checks.push(check("target package.json matches expected version", targetPkg.version === expectedVersion, expectedVersion, targetPkg.version));
  }

  const canExecute = Boolean(checks.every((item) => item.pass) && targetBin && existsSync(targetBin) && hasNodeModules && hasModels);
  const env = buildOfflineEnv({ cacheDir: dirs.cache, modelDir, netLog });

  const runCli = async (args, { expectExit = 0, timeoutMs = 180_000 } = {}) => {
    const res = await runProcess(process.execPath, [targetBin, ...args], { cwd: dirs.run, env, timeoutMs });
    let json = null;
    if (args.includes("--json") || args[0] === "schema") {
      try {
        json = JSON.parse(res.stdout.trim());
      } catch {
        json = null;
      }
    }
    return { ...res, json, okExit: res.code === expectExit };
  };

  if (canExecute) {
    const requireFromPkg = createRequire(path.join(localSourceDir, "package.json"));
    const sharp = requireFromPkg("sharp");

    // Copy real saved authorized fixtures from public/examples/ so repo files are never mutated.
    const fixtureJfkSrc = path.join(repoRoot, "public/examples/jfk.wav");
    const fixtureDaisySrc = path.join(repoRoot, "public/examples/daisy.png");
    const jfkIn = path.join(dirs.inputs, "jfk.wav");
    const daisyIn = path.join(dirs.inputs, "daisy.png");
    await copyFile(fixtureJfkSrc, jfkIn);
    await copyFile(fixtureDaisySrc, daisyIn);
    const jfkInSha = sha256Hex(await readFile(jfkIn));
    const daisyInSha = sha256Hex(await readFile(daisyIn));
    const jfkOrigWav = parseWav(await readFile(jfkIn));
    const daisyOrigMeta = await sharp(daisyIn).metadata();

    // ---------------------------------------------------------------- CLI contract & version
    const verPlain = await runCli(["--version"]);
    const verJson = await runCli(["--version", "--json"]);
    const listRes = await runCli(["list", "--json"]);
    const catalog = listRes.json?.tools ?? [];
    const missingTools = REQUIRED_TOOLS.filter((name) => !catalog.some((tool) => tool.mcpName === name));
    checks.push(check("CLI catalog includes all required tools", listRes.okExit && listRes.json?.ok === true && missingTools.length === 0, REQUIRED_TOOLS.length, missingTools.length ? `missing: ${missingTools.join(",")}` : catalog.length));

    const badFlag = await runCli(["clean-audio", "--definitely-not-a-flag", "--json"], { expectExit: 2 });
    checks.push(check("CLI rejects unknown flag with exit 2", badFlag.okExit && badFlag.json?.ok === false && badFlag.json?.error?.code === "invalid_input", "exit 2 invalid_input", `exit ${badFlag.code} ${badFlag.json?.error?.code ?? "none"}`));

    // ---------------------------------------------------------------- CLI real artifact round trips
    const cliCleanOut = path.join(dirs.artifacts, "cli-jfk-clean.wav");
    const cliClean = await runCli(["clean-audio", jfkIn, "-o", cliCleanOut, "--offline", "--json"]);
    let cliCleanOk = false;
    if (cliClean.okExit && cliClean.json?.ok === true) {
      const receiptIssues = receiptProblems("cli clean-audio", cliClean.json);
      const { bytes, sha256 } = await readVerifiedArtifact(cliClean.json, cliCleanOut);
      const wav = parseWav(bytes);
      const durDiff = Math.abs(wav.durationSec - jfkOrigWav.durationSec);
      cliCleanOk = receiptIssues.length === 0 && wav.sampleRate === 48000 && wav.channels === 1 && durDiff < 0.05 && wav.rms > 0.02;
      artifacts.cliCleanAudio = { path: cliCleanOut, bytes: bytes.length, sha256, sampleRate: wav.sampleRate, durationSec: Number(wav.durationSec.toFixed(2)), rms: Number(wav.rms.toFixed(4)) };
      checks.push(check("CLI clean-audio artifact reopened and verified", cliCleanOk, "48kHz mono WAV matching duration, rms > 0.02", receiptIssues.length ? receiptIssues.join("; ") : `${wav.sampleRate}Hz ${wav.channels}ch ${wav.durationSec.toFixed(2)}s rms=${wav.rms.toFixed(4)}`));
    } else {
      checks.push(check("CLI clean-audio artifact reopened and verified", false, "exit 0 ok:true", `exit ${cliClean.code}: ${cliClean.stderr.slice(-200)}`));
    }

    const cliSrtOut = path.join(dirs.artifacts, "cli-jfk-clean.srt");
    const cliSrt = await runCli(["transcribe", cliCleanOut, "--format", "srt", "-o", cliSrtOut, "--offline", "--json"]);
    if (cliSrt.okExit && cliSrt.json?.ok === true) {
      const receiptIssues = receiptProblems("cli transcribe", cliSrt.json);
      const { bytes, sha256 } = await readVerifiedArtifact(cliSrt.json, cliSrtOut);
      const srtText = bytes.toString("utf8");
      const hasRanges = SRT_RANGE.test(srtText);
      const hasWords = /fellow/i.test(srtText) && /ask not what your country can do for you/i.test(srtText);
      const ok = cliCleanOk && receiptIssues.length === 0 && hasRanges && hasWords && cliSrt.json.wordCount >= 15 && cliSrt.json.segmentCount >= 1;
      artifacts.cliTranscribe = { path: cliSrtOut, bytes: bytes.length, sha256, wordCount: cliSrt.json.wordCount, segmentCount: cliSrt.json.segmentCount, hasRanges, hasWords };
      checks.push(check("CLI transcribe chained from clean-audio, SRT reopened", ok, "SRT timecodes + JFK words + short receipt", receiptIssues.length ? receiptIssues.join("; ") : `words=${cliSrt.json.wordCount} ranges=${hasRanges} match=${hasWords}`));
    } else {
      checks.push(check("CLI transcribe chained from clean-audio, SRT reopened", false, "exit 0 ok:true", `exit ${cliSrt.code}: ${cliSrt.stderr.slice(-200)}`));
    }

    const cliCutoutOut = path.join(dirs.artifacts, "cli-daisy-cutout.png");
    const cliCutout = await runCli(["cutout", daisyIn, "-o", cliCutoutOut, "--offline", "--json"]);
    if (cliCutout.okExit && cliCutout.json?.ok === true) {
      const receiptIssues = receiptProblems("cli cutout", cliCutout.json);
      const { bytes, sha256 } = await readVerifiedArtifact(cliCutout.json, cliCutoutOut);
      const img = await inspectCutoutPng(sharp, bytes, daisyOrigMeta.width, daisyOrigMeta.height);
      const ok = receiptIssues.length === 0 && img.format === "png" && img.exactSize && img.cornersMaxAlpha < 32 && img.centerAlpha > 200 && img.transparentRatio > 0.05 && img.transparentRatio < 0.95;
      artifacts.cliCutout = { path: cliCutoutOut, bytes: bytes.length, sha256, ...img };
      checks.push(check("CLI cutout artifact reopened and verified", ok, `${daisyOrigMeta.width}x${daisyOrigMeta.height} PNG transparent corners + opaque subject`, receiptIssues.length ? receiptIssues.join("; ") : `${img.width}x${img.height} cornersMaxA=${img.cornersMaxAlpha} centerA=${img.centerAlpha} ratio=${img.transparentRatio}`));
    } else {
      checks.push(check("CLI cutout artifact reopened and verified", false, "exit 0 ok:true", `exit ${cliCutout.code}: ${cliCutout.stderr.slice(-200)}`));
    }

    // ---------------------------------------------------------------- Stdio MCP real round trip
    const client = new StdioMcpClient({ command: process.execPath, args: [targetBin, "mcp"], cwd: dirs.run, env, name: "tooldrawer-packed-output-proof", version: "1.0.0" });
    client.start();
    let mcpVersion = null;
    try {
      const init = await client.initialize({ timeoutMs: 30_000 });
      mcpVersion = init.serverInfo?.version ?? null;
      checks.push(check("stdio MCP initialize declares tools capability", Boolean(init.capabilities?.tools), true, Boolean(init.capabilities?.tools)));

      const versionCheck = verifyVersionContract({
        expectedVersion,
        packageVersion: targetPkg?.version,
        cliPlain: verPlain.stdout.trim(),
        cliJson: verJson.json?.version,
        listJson: listRes.json?.version,
        mcpVersion,
      });
      checks.push(check("CLI and stdio MCP report exact expected package version", verPlain.okExit && verJson.okExit && versionCheck.ok, expectedVersion, versionCheck.ok ? expectedVersion : versionCheck.mismatches.join("; ")));

      const mcpTools = (await client.listTools()).map((t) => t.name).sort();
      const expectedTools = [...catalog.map((t) => t.mcpName), BATCH_TOOL].sort();
      checks.push(check("stdio MCP tools/list matches CLI catalog", JSON.stringify(mcpTools) === JSON.stringify(expectedTools), expectedTools.length, `${mcpTools.length} tools`));

      const unknownOutcome = await client.callTool("clean_audio", { definitelyNotAnArgument: true }, { timeoutMs: 30_000 })
        .then((res) => (res.isError ? "isError" : "accepted"), (err) => (err.rpc ? "rpc-error" : "error"));
      checks.push(check("stdio MCP rejects unknown tool arguments", unknownOutcome === "isError" || unknownOutcome === "rpc-error", "isError or rpc-error", unknownOutcome));

      const callMcp = async (name, args) => {
        const res = await client.callTool(name, args, { timeoutMs: 180_000 });
        if (res.isError) throw new Error(`${name} isError: ${JSON.stringify(res.content).slice(0, 300)}`);
        if (!res.structuredContent) throw new Error(`${name} missing structuredContent`);
        if (res.content?.[0]?.type !== "text") throw new Error(`${name} missing text content`);
        if (JSON.stringify(JSON.parse(res.content[0].text)) !== JSON.stringify(res.structuredContent)) {
          throw new Error(`${name} text content differs from structuredContent`);
        }
        return res;
      };

      const mcpCleanOut = path.join(dirs.artifacts, "mcp-jfk-clean.wav");
      const mcpClean = await callMcp("clean_audio", { inputPath: jfkIn, outputPath: mcpCleanOut, offline: true });
      const mcpCleanLink = mcpClean.content.find((item) => item.type === "resource_link");
      const mcpCleanReceipt = receiptProblems("mcp clean_audio", mcpClean.structuredContent);
      const mcpCleanFile = await readVerifiedArtifact(mcpClean.structuredContent, mcpCleanOut);
      const mcpCleanWav = parseWav(mcpCleanFile.bytes);
      const mcpCleanLinkOk = Boolean(mcpCleanLink && mcpCleanLink.mimeType === "audio/wav" && path.resolve(fileURLToPath(mcpCleanLink.uri)) === path.resolve(mcpCleanOut));
      const mcpCleanOk = mcpCleanReceipt.length === 0 && mcpCleanLinkOk && mcpCleanWav.sampleRate === 48000 && mcpCleanWav.channels === 1 && Math.abs(mcpCleanWav.durationSec - jfkOrigWav.durationSec) < 0.05 && mcpCleanWav.rms > 0.02;
      artifacts.mcpCleanAudio = { path: mcpCleanOut, bytes: mcpCleanFile.bytes.length, sha256: mcpCleanFile.sha256, sampleRate: mcpCleanWav.sampleRate, durationSec: Number(mcpCleanWav.durationSec.toFixed(2)), rms: Number(mcpCleanWav.rms.toFixed(4)) };
      checks.push(check("stdio MCP clean_audio artifact reopened and verified", mcpCleanOk, "48kHz mono WAV + resource_link + short receipt", `${mcpCleanWav.sampleRate}Hz ${mcpCleanWav.durationSec.toFixed(2)}s rms=${mcpCleanWav.rms.toFixed(4)} link=${mcpCleanLinkOk}`));

      const mcpVttOut = path.join(dirs.artifacts, "mcp-jfk-clean.vtt");
      const mcpVtt = await callMcp("transcribe", { inputPath: mcpCleanOut, outputPath: mcpVttOut, format: "vtt", offline: true });
      const mcpVttLink = mcpVtt.content.find((item) => item.type === "resource_link");
      const mcpVttReceipt = receiptProblems("mcp transcribe", mcpVtt.structuredContent);
      const mcpVttFile = await readVerifiedArtifact(mcpVtt.structuredContent, mcpVttOut);
      const vttText = mcpVttFile.bytes.toString("utf8");
      const vttWords = /fellow/i.test(vttText) && /ask not what your country can do for you/i.test(vttText);
      const vttOk = mcpVttReceipt.length === 0 && Boolean(mcpVttLink && fileURLToPath(mcpVttLink.uri) === mcpVttOut) && vttText.startsWith("WEBVTT") && VTT_RANGE.test(vttText) && vttWords && mcpVtt.structuredContent.wordCount >= 15;
      artifacts.mcpTranscribe = { path: mcpVttOut, bytes: mcpVttFile.bytes.length, sha256: mcpVttFile.sha256, wordCount: mcpVtt.structuredContent.wordCount, segmentCount: mcpVtt.structuredContent.segmentCount };
      checks.push(check("stdio MCP transcribe chained from clean_audio, VTT reopened", vttOk, "WEBVTT + VTT timecodes + JFK words + short receipt", `words=${mcpVtt.structuredContent.wordCount} webvtt=${vttText.startsWith("WEBVTT")} ranges=${VTT_RANGE.test(vttText)} match=${vttWords}`));

      const mcpCutoutOut = path.join(dirs.artifacts, "mcp-daisy-cutout.png");
      const mcpCutout = await callMcp("cutout", { inputPath: daisyIn, outputPath: mcpCutoutOut, offline: true });
      const mcpCutoutLink = mcpCutout.content.find((item) => item.type === "resource_link");
      const mcpCutoutReceipt = receiptProblems("mcp cutout", mcpCutout.structuredContent);
      const mcpCutoutFile = await readVerifiedArtifact(mcpCutout.structuredContent, mcpCutoutOut);
      const mcpImg = await inspectCutoutPng(sharp, mcpCutoutFile.bytes, daisyOrigMeta.width, daisyOrigMeta.height);
      const mcpCutoutLinkOk = Boolean(mcpCutoutLink && mcpCutoutLink.mimeType === "image/png" && path.resolve(fileURLToPath(mcpCutoutLink.uri)) === path.resolve(mcpCutoutOut));
      const mcpCutoutOk = mcpCutoutReceipt.length === 0 && mcpCutoutLinkOk && mcpImg.format === "png" && mcpImg.exactSize && mcpImg.cornersMaxAlpha < 32 && mcpImg.centerAlpha > 200 && mcpImg.transparentRatio > 0.05 && mcpImg.transparentRatio < 0.95;
      artifacts.mcpCutout = { path: mcpCutoutOut, bytes: mcpCutoutFile.bytes.length, sha256: mcpCutoutFile.sha256, ...mcpImg };
      checks.push(check("stdio MCP cutout artifact reopened and verified", mcpCutoutOk, `${daisyOrigMeta.width}x${daisyOrigMeta.height} PNG + resource_link`, `${mcpImg.width}x${mcpImg.height} cornersMaxA=${mcpImg.cornersMaxAlpha} centerA=${mcpImg.centerAlpha} ratio=${mcpImg.transparentRatio} link=${mcpCutoutLinkOk}`));

      checks.push(check("stdio MCP stdout carries only JSON-RPC", client.stdoutNoise.length === 0, 0, client.stdoutNoise.length));
    } finally {
      const exit = await client.close({ timeoutMs: 10_000 });
      checks.push(check("stdio MCP server exits cleanly on stdin close", !exit.forced && exit.code === 0, "clean exit 0", `code=${exit.code} forced=${exit.forced}`));
    }

    // ---------------------------------------------------------------- Wrong package version rejection
    const wrongVer = expectedVersion === "0.0.0-wrong" ? "9.9.9-wrong" : "0.0.0-wrong";
    try {
      const badPkg = await prepareWrongVersionCopy({
        sourcePkgDir: targetDir,
        sourceNodeModules: localNodeModules,
        baseDir: dirs.wrongVersion,
        wrongVersion: wrongVer,
      });
      const badPlain = await runProcess(process.execPath, [badPkg.bin, "--version"], { cwd: dirs.run, env, timeoutMs: 30_000 });
      const badJson = await runProcess(process.execPath, [badPkg.bin, "--version", "--json"], { cwd: dirs.run, env, timeoutMs: 30_000 });
      const badClient = new StdioMcpClient({ command: process.execPath, args: [badPkg.bin, "mcp"], cwd: dirs.run, env, name: "tooldrawer-wrong-version-check", version: "1.0.0" });
      badClient.start();
      let badMcpVer = null;
      try {
        badMcpVer = (await badClient.initialize({ timeoutMs: 30_000 })).serverInfo?.version ?? null;
      } finally {
        await badClient.close({ timeoutMs: 10_000 });
      }
      const parsedBadJson = JSON.parse(badJson.stdout.trim());
      const rejection = verifyVersionContract({
        expectedVersion,
        packageVersion: wrongVer,
        cliPlain: badPlain.stdout.trim(),
        cliJson: parsedBadJson.version,
        mcpVersion: badMcpVer,
      });
      const rejectedAll = badPlain.code === 0 && badJson.code === 0 && parsedBadJson.version === wrongVer && !rejection.ok && rejection.mismatches.length === 4 && badPlain.stdout.trim() === wrongVer && badMcpVer === wrongVer;
      checks.push(check("wrong package version rejected across package.json, CLI and stdio MCP", rejectedAll, `reject ${wrongVer} != ${expectedVersion} (4 mismatches)`, `${rejection.mismatches.length} mismatches (${badPlain.stdout.trim()} / ${badMcpVer})`));
    } finally {
      await rm(dirs.wrongVersion, { recursive: true, force: true }).catch(() => {});
    }

    // Input fixtures must remain untouched.
    const inputsIntact = sha256Hex(await readFile(jfkIn)) === jfkInSha && sha256Hex(await readFile(daisyIn)) === daisyInSha;
    checks.push(check("saved input fixtures remained unchanged", inputsIntact, true, inputsIntact));
  } else {
    checks.push(check("preconditions for offline round trip met", false, "resolved bin + local node_modules + local model dir", `bin=${Boolean(targetBin)} nm=${hasNodeModules} models=${hasModels}`));
  }

  // ---------------------------------------------------------------- Offline network audit
  const blocked = (await readNetLog(netLog)).filter((entry) => entry.mode === "block");
  report.network = { blockedCount: blocked.length, blocked: blocked.slice(0, 20).map(({ kind }) => kind) };
  checks.push(check("zero outbound network attempts while offline", blocked.length === 0, 0, blocked.length));

  report.finishedAt = new Date().toISOString();
  report.verdict = verdict({ checks });
  report.summary = {
    passed: checks.filter((c) => c.pass).length,
    failed: checks.filter((c) => !c.pass).length,
    total: checks.length,
    skipped: 0,
  };

  const reportPath = path.resolve(opts.report ?? path.join(workDir, "report.json"));
  const mdPath = reportPath.replace(/\.json$/i, "") + ".md";
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  await writeFile(mdPath, formatMarkdown(report));
  report.reportPath = reportPath;
  report.markdownPath = mdPath;

  for (const c of checks) {
    log(`  ${c.pass ? "PASS" : "FAIL"} ${c.name} (expected: ${c.expected}; observed: ${c.observed})`);
  }
  log(`\nResult: ${report.verdict.toUpperCase()} (${report.summary.passed}/${report.summary.total} passed, 0 skipped) [${report.proofKind}]`);
  log(`Report: ${reportPath}`);

  if (!persistentOut && !opts.keep && report.verdict === "pass") {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
  return report;
}

function formatMarkdown(report) {
  const lines = [
    `# ToolDrawer offline packed-output proof — ${report.verdict.toUpperCase()}`,
    "",
    `- **Proof kind**: \`${report.proofKind}\` (packaged: \`${report.packaged}\`, target: \`${report.targetKind}\`)`,
    `- **Distinction**: ${report.distinction}`,
    `- **Commit**: \`${report.git.commit.slice(0, 12)}\`${report.git.dirty ? " (dirty)" : ""} (expected \`${report.git.expectedCommit.slice(0, 12)}\`)`,
    `- **Expected version**: \`${report.target.expectedVersion}\` | **Checkout source SHA-256**: \`${report.target.checkoutSourceSha256.slice(0, 16)}\``,
    `- **Checks**: ${report.summary.passed}/${report.summary.total} passed, ${report.summary.failed} failed, 0 skipped`,
    `- **Network blocked attempts**: ${report.network.blockedCount}`,
    "",
    "| Check | Result | Expected | Observed |",
    "| --- | --- | --- | --- |",
  ];
  for (const c of report.checks) {
    const clean = (v) => String(v ?? "").replace(/\|/g, "\\|");
    lines.push(`| ${clean(c.name)} | ${c.pass ? "PASS" : "FAIL"} | ${clean(c.expected)} | ${clean(c.observed)} |`);
  }
  return lines.join("\n") + "\n";
}

if (isMain(import.meta)) {
  const options = readArgs(null, import.meta, {
    mode: { type: "string" },
    tarball: { type: "string" },
    "tarball-sha256": { type: "string" },
    "expected-version": { type: "string" },
    "expected-commit": { type: "string" },
    "model-dir": { type: "string" },
    "out-dir": { type: "string" },
    report: { type: "string" },
    keep: { type: "boolean", default: false },
  });
  if (options["tarball-sha256"] && !/^[0-9a-f]{64}$/i.test(options["tarball-sha256"])) {
    refuse("--tarball-sha256 must be a 64-character hex SHA-256.", import.meta);
  }
  if (options["expected-commit"] && !/^[0-9a-f]{7,40}$/i.test(options["expected-commit"])) {
    refuse("--expected-commit must be 7 to 40 hex characters.", import.meta);
  }
  try {
    classifyProofTarget({ mode: options.mode, tarball: options.tarball, tarballSha256: options["tarball-sha256"] });
  } catch (error) {
    refuse(error.message, import.meta);
  }
  const report = await runPackedOutputProof({
    mode: options.mode,
    tarball: options.tarball,
    tarballSha256: options["tarball-sha256"],
    expectedVersion: options["expected-version"],
    expectedCommit: options["expected-commit"],
    modelDir: options["model-dir"],
    outDir: options["out-dir"],
    report: options.report,
    keep: options.keep,
  });
  process.exit(report.verdict === "pass" ? 0 : 1);
}
