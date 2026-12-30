#!/usr/bin/env node
// Pre-release verification of the `tooldrawer` npm package as people get it.
//
// Packs packages/tooldrawer (or takes --tarball), installs the tarball into an
// empty project outside the repository, then checks:
//   Requires ffmpeg to generate a short spoken sample in the scratch directory.
//   1. the tarball contents, versions and shared-file sync
//   2. the CLI contract (version, help, list, schema, errors, exit codes, bin shim, imports)
//   3. offline behaviour on an empty cache, with the network blocked
//   4. model downloads into a fresh cache: hosts, hashes, concurrent prepares,
//      warm reuse, corruption repair and clearing
//   3b. `npx -y <tarball>` and `npx -y <tarball> mcp` from an empty npm cache,
//      the way agents and MCP clients start it
//   5. every tool through the CLI and through a real stdio MCP connection,
//      with the network blocked, checking the output files themselves. The
//      video tools need Google Chrome on a Mac or Windows computer, or FFmpeg
//      with the right parts. Anywhere else this checks that they say so. A saved file must answer with a short
//      receipt, and a batch must survive a bad file and resume.
//   6. timings against budgets
//   7b. upscale's faster routes match the CPU, and a failed one falls back to it
//   7c. ONNX Runtime's own usage reports stay off: no report files or device ID
//      after CLI and MCP runs, while the bare library does leave them
//
// Usage:
//   node scripts/verify-local-package.mjs [options]
//
// Options:
//   --tarball <file>          Verify this .tgz instead of packing packages/tooldrawer
//   --package-dir <dir>       Package to pack (default: packages/tooldrawer)
//   --release                 Strict: version mismatches fail instead of warning
//                             and Reframe Video must also save a six-minute video
//   --skip-models             Skip downloads and model-backed scenarios (quick check)
//   --perf <fail|warn>        What an over-budget timing does (default: fail)
//   --perf-scale <n>          Multiply every budget, for slow runners (default: 1,
//                             or $TD_VERIFY_PERF_SCALE)
//   --allow-host <host>       Extra host model downloads may contact (repeatable)
//   --allow-missing-fixtures  Warn instead of failing when a tool has no fixture
//   --allow-unsupported-video Warn instead of failing when this computer cannot run
//                             a video tool: Chrome cannot save an MP4 and FFmpeg lacks a
//                             part. Only that tool's scenarios are then skipped.
//   --npm-cache <dir>         npm cache for the install (use an empty dir for a cold install)
//   --work-dir <dir>          Scratch directory with no existing cache (default: a new temp directory)
//   --keep                    Keep the scratch directory (it is kept on failure)
//   --report <file>           JSON report path (default: dist/local-package/report-<os>-<arch>.json)
//
// Exit codes: 0 all checks passed, 1 a check failed, 2 bad arguments.
// No publishing, no secrets: the only network use is `npm install` and the
// public model sources.
import { readGitState } from "./loop/contracts.mjs";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_BUDGETS,
  classifyPrepareProbe,
  coverageProblems,
  encodeWav16,
  evaluateBudget,
  hostOf,
  parseWav,
  readTarGz,
  sha256Hex,
  syntheticVoice,
  tarballProblems,
  unexpectedHosts,
  versionProblems,
} from "../tests/local-package/checks.mjs";
import { FIXTURES, REQUIRED_TOOLS } from "../tests/local-package/fixtures.mjs";
import { readArgs, refuse } from "./args.mjs";
import { CONTROL, personEnv, reportTraces } from "../tests/local-package/runtime-reports.mjs";
import { StdioMcpClient } from "../tests/local-package/stdio-client.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRELOAD = fileURLToPath(new URL("../tests/local-package/no-network.mjs", import.meta.url));
const MODEL_HOSTS = ["models.tooldrawer.app"];
// Publishers of the video tools' models, and where each may redirect a download.
const VIDEO_HOSTS = new Map([["huggingface.co", ".hf.co"], ["files.pythonhosted.org", null]]);
const IS_WINDOWS = process.platform === "win32";
// MCP tools beside the catalog. run_batch runs catalog tools over many files.
const BATCH_TOOL = "run_batch";
const mcpNames = (catalog) => [...catalog.map((tool) => tool.mcpName), BATCH_TOOL].sort();
// What a saved file says stays in the file unless the caller asks for the full result.
const CONTENT_FIELDS = ["text", "segments", "srt", "vtt"];
const MAX_RECEIPT_CHARS = 4000;

// ------------------------------------------------------------------ options

const options = readArgs("verify:local-package", import.meta, {
  tarball: { type: "string" },
  "package-dir": { type: "string" },
  release: { type: "boolean", default: false },
  "skip-models": { type: "boolean", default: false },
  perf: { type: "string", default: "fail" },
  "perf-scale": { type: "string" },
  "allow-host": { type: "string", multiple: true, default: [] },
  "allow-missing-fixtures": { type: "boolean", default: false },
  "allow-unsupported-video": { type: "boolean", default: false },
  "npm-cache": { type: "string" },
  "work-dir": { type: "string" },
  keep: { type: "boolean", default: false },
  report: { type: "string" },
});
const perfScale = Number(options["perf-scale"] ?? process.env.TD_VERIFY_PERF_SCALE ?? 1);
if (!["fail", "warn"].includes(options.perf) || !(perfScale > 0))
  refuse("--perf must be fail or warn, and --perf-scale a positive number.", import.meta);
const allowedHosts = new Set([...MODEL_HOSTS, ...options["allow-host"]]);
const packageDir = path.resolve(options["package-dir"] ?? path.join(REPO_ROOT, "packages/tooldrawer"));

// ------------------------------------------------------------------ report

const report = {
  git: readGitState(REPO_ROOT),
  startedAt: new Date().toISOString(),
  options: { ...options, perfScale },
  environment: {
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    node: process.version,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    ci: Boolean(process.env.CI),
  },
  package: {},
  checks: [],
  perf: [],
  downloads: [],
  network: { blocked: [], observed: [] },
  warnings: [],
};

class Abort extends Error {}

function log(line) {
  process.stderr.write(line + "\n");
}

function firstLine(error) {
  const text = error?.stack && !(error instanceof Abort) ? String(error.message) : String(error?.message ?? error);
  return text.length > 2000 ? text.slice(0, 2000) + " …" : text;
}

async function check(phase, name, fn, { critical = false } = {}) {
  const start = performance.now();
  try {
    const detail = await fn();
    const ms = Math.round(performance.now() - start);
    report.checks.push({ phase, name, status: "pass", ms, ...(detail === undefined ? {} : { detail }) });
    log(`  ✓ ${name} (${ms} ms)`);
    return detail;
  } catch (error) {
    const ms = Math.round(performance.now() - start);
    report.checks.push({ phase, name, status: "fail", ms, error: firstLine(error) });
    log(`  ✗ ${name} (${ms} ms)\n${indent(firstLine(error))}`);
    if (critical) throw new Abort(`${name} failed; later phases depend on it.`);
    return undefined;
  }
}

function skip(phase, name, reason) {
  report.checks.push({ phase, name, status: "skip", reason });
  log(`  - ${name} (skipped: ${reason})`);
}

function warn(message) {
  report.warnings.push(message);
  log(`  ! ${message}`);
}

function indent(text) {
  return text.split("\n").map((line) => `      ${line}`).join("\n");
}

// Records a timing. An overrun is its own failed check (or a warning with
// --perf warn), so a slow step never hides or aborts the correctness checks.
function measure(key, value) {
  const result = evaluateBudget(key, value, { budgets: DEFAULT_BUDGETS, scale: perfScale });
  const rounded = key.endsWith(".rtf") ? Math.round(value * 100) / 100 : Math.round(value);
  report.perf.push({ ...result, value: rounded });
  if (result.ok) return;
  const unit = key.endsWith(".rtf") ? "× real time" : " ms";
  const message = `${key} took ${rounded}${unit}, over the budget of ${result.budget}${unit}.`;
  if (options.perf === "warn") {
    warn(message);
    return;
  }
  report.checks.push({ phase: "perf", name: `${key} within budget`, status: "fail", error: message });
  log(`  ✗ ${message}`);
}

// ------------------------------------------------------------------ processes

function run(command, args, { cwd, env = process.env, input, timeoutMs = 300_000, shell = false } = {}) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(command, args, { cwd, env, shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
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
      const ms = performance.now() - start;
      if (timedOut) reject(new Error(`${path.basename(command)} ${args.join(" ")} timed out after ${timeoutMs} ms.\nstderr:\n${stderr.slice(-4000)}`));
      else resolve({ code, signal, stdout, stderr, ms });
    });
    child.stdin.end(input ?? "");
  });
}

// npm through node + npm-cli.js avoids shell quoting on Windows.
function npmCommand() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
    path.join(path.dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
  ];
  const cli = candidates.find((file) => file && /npm-cli\.js$/.test(file) && existsSync(file));
  if (cli) return { command: process.execPath, prefix: [cli], shell: false };
  return { command: IS_WINDOWS ? "npm.cmd" : "npm", prefix: [], shell: IS_WINDOWS };
}

// npx the same way: node + npx-cli.js, so Windows needs no shell.
function npxCommand() {
  const { command, prefix, shell } = npmCommand();
  if (prefix.length) return { command, prefix: [prefix[0].replace(/npm-cli\.js$/, "npx-cli.js")], shell };
  return { command: IS_WINDOWS ? "npx.cmd" : "npx", prefix: [], shell };
}

async function npm(args, opts = {}) {
  const { command, prefix, shell } = npmCommand();
  const result = await run(command, [...prefix, ...args], { timeoutMs: 900_000, ...opts, shell });
  if (result.code !== 0 && !opts.allowFailure) {
    throw new Error(`npm ${args.join(" ")} exited ${result.code}.\n${(result.stderr || result.stdout).slice(-4000)}`);
  }
  return result;
}

// ------------------------------------------------------------------ main

let work;
let failed = false;
try {
  await main();
} catch (error) {
  if (!(error instanceof Abort)) {
    report.checks.push({ phase: "verifier", name: "verifier crashed", status: "fail", error: error?.stack ?? String(error) });
    log(`\nVerifier crashed:\n${error?.stack ?? error}`);
  } else {
    log(`\nStopped: ${error.message}`);
  }
} finally {
  failed = report.checks.some((entry) => entry.status === "fail");
  report.finishedAt = new Date().toISOString();
  report.result = failed ? "fail" : "pass";
  await finish();
}
process.exit(failed ? 1 : 0);

async function main() {
  work = path.resolve(options["work-dir"] ?? (await mkdtemp(path.join(os.tmpdir(), "tooldrawer-verify-"))));
  const dirs = {
    pack: path.join(work, "pack"),
    project: path.join(work, "project"),
    run: path.join(work, "run"),
    files: path.join(work, "files"),
    cache: path.join(work, "cache"),
    speech: path.join(work, "speech"),
    npxCache: path.join(work, "npx-cache"),
    npxRun: path.join(work, "npx-run"),
  };
  // The corruption and clear checks must own the cache. Recursive mkdir would
  // accept a link to shared QA models, and the empty-cache check is nonfatal.
  await mkdir(work, { recursive: true });
  if ((await lstat(work)).isSymbolicLink()) refuse("Choose a new --work-dir without a symlink.", import.meta);
  try {
    await mkdir(dirs.cache);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    refuse("Choose a new --work-dir. Its cache folder already exists.", import.meta);
  }
  for (const dir of Object.values(dirs)) if (dir !== dirs.cache) await mkdir(dir, { recursive: true });
  const netLog = path.join(work, "network.jsonl");
  report.workDir = work;
  log(`ToolDrawer package verification on ${process.platform}-${process.arch}, Node ${process.version}`);
  log(`Scratch directory: ${work}`);

  // ---------------------------------------------------------------- 1. pack
  log("\n1. Package");
  const tarballPath = await check("pack", options.tarball ? "copy the given tarball" : "npm pack", async () => {
    if (options.tarball) {
      const target = path.join(dirs.pack, path.basename(options.tarball));
      await copyFile(path.resolve(options.tarball), target);
      return target;
    }
    // npm 10 prints the prepack banner to stdout even in JSON mode.
    const { stdout } = await npm(["pack", "--silent", "--json", "--pack-destination", dirs.pack], { cwd: packageDir });
    const [info] = JSON.parse(stdout);
    return path.join(dirs.pack, info.filename);
  }, { critical: true });

  const tarBytes = await readFile(tarballPath);
  const entries = readTarGz(tarBytes);
  const pkgEntry = entries.find((entry) => entry.path === "package/package.json");
  if (!pkgEntry) {
    report.checks.push({ phase: "pack", name: "tarball has package/package.json", status: "fail", error: "Not an npm package tarball." });
    throw new Abort("The tarball has no package/package.json.");
  }
  const packedPkg = JSON.parse(pkgEntry.data.toString("utf8"));
  Object.assign(report.package, {
    name: packedPkg.name,
    version: packedPkg.version,
    tarball: path.basename(tarballPath),
    tarballBytes: tarBytes.length,
    tarballSha256: sha256Hex(tarBytes),
    unpackedBytes: entries.reduce((sum, entry) => sum + entry.size, 0),
    fileCount: entries.filter((entry) => entry.type === "file").length,
  });

  await check("pack", "tarball contents", () => {
    const problems = tarballProblems(entries, { packedBytes: tarBytes.length });
    if (problems.length) throw new Error(problems.join("\n"));
    return { files: report.package.fileCount, bytes: tarBytes.length };
  });

  await check("pack", "Node satisfies engines", () => {
    const floor = /(\d+)\.(\d+)\.(\d+)/.exec(packedPkg.engines?.node ?? "");
    if (!floor) throw new Error(`package.json engines.node is "${packedPkg.engines?.node}".`);
    const have = process.versions.node.split(".").map(Number);
    const need = floor.slice(1).map(Number);
    const cmp = have[0] - need[0] || have[1] - need[1] || have[2] - need[2];
    if (cmp < 0) throw new Error(`Node ${process.versions.node} is below engines ${packedPkg.engines.node}.`);
    return packedPkg.engines.node;
  });

  const inRepo = !options.tarball && existsSync(path.join(REPO_ROOT, "server.json")) &&
    path.resolve(packageDir) === path.resolve(REPO_ROOT, "packages/tooldrawer");
  if (inRepo) {
    await check("pack", "versions agree", async () => {
      const rootPkg = JSON.parse(await readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
      const serverJson = JSON.parse(await readFile(path.join(REPO_ROOT, "server.json"), "utf8"));
      const problems = versionProblems({ packageVersion: packedPkg.version, rootVersion: rootPkg.version, serverJson });
      if (problems.length && options.release) throw new Error(problems.join("\n"));
      problems.forEach(warn);
      return packedPkg.version;
    });
    await check("pack", "shared web files are in sync", async () => {
      const result = await run(process.execPath, [path.join(REPO_ROOT, "scripts/sync-cli-shared.mjs"), "--check"], { cwd: REPO_ROOT });
      if (result.code !== 0) throw new Error((result.stdout + result.stderr).trim());
    });
  } else {
    skip("pack", "versions agree / shared files in sync", "not packing from this repository");
  }

  // ---------------------------------------------------------------- 2. install
  log("\n2. Clean install");
  await writeFile(path.join(dirs.project, "package.json"), JSON.stringify({ name: "tooldrawer-verify", private: true, type: "module" }, null, 2));
  const npmCacheArgs = options["npm-cache"] ? ["--cache", path.resolve(options["npm-cache"])] : [];
  // --engine-strict: every dependency must also accept this Node version.
  await check("install", "npm install <tarball> into an empty project", async () => {
    const result = await npm(["install", tarballPath, "--engine-strict", "--no-audit", "--no-fund", "--loglevel=error", ...npmCacheArgs], { cwd: dirs.project });
    report.perf.push({ key: "npm.install", value: Math.round(result.ms), budget: null, ok: true });
    return { ms: Math.round(result.ms) };
  }, { critical: true });

  const installedDir = path.join(dirs.project, "node_modules", packedPkg.name);
  const bin = path.join(installedDir, typeof packedPkg.bin === "string" ? packedPkg.bin : Object.values(packedPkg.bin)[0]);

  await check("install", "dependency tree is complete", async () => {
    const result = await npm(["ls", "--all", "--json"], { cwd: dirs.project, allowFailure: true });
    if (result.code !== 0) throw new Error(`npm ls exited ${result.code}.\n${result.stdout.slice(0, 3000)}`);
  });

  await check("install", "bundled dependencies come from the tarball, not npm", async () => {
    const { packages } = JSON.parse(await readFile(path.join(dirs.project, "package-lock.json"), "utf8"));
    const installed = Object.entries(packages).filter(([dir]) => dir);
    const fetched = installed.filter(([, entry]) => /^https?:/.test(entry.resolved ?? "")).length;
    const loose = (packedPkg.bundleDependencies ?? []).filter((name) => !packages[`node_modules/${packedPkg.name}/node_modules/${name}`]?.inBundle);
    if (loose.length) throw new Error(`Resolved outside the bundle: ${loose.join(", ")}.`);
    return { packages: installed.length, fetched };
  });

  await check("install", "installed files match the tarball", async () => {
    const expected = entries.filter((entry) => entry.type === "file").map((entry) => entry.path.slice("package/".length))
      .filter((file) => !file.startsWith("node_modules/")).sort();
    const actual = (await listFiles(installedDir)).filter((file) => !file.startsWith("node_modules/")).sort();
    const missing = expected.filter((file) => !actual.includes(file));
    const extra = actual.filter((file) => !expected.includes(file));
    if (missing.length || extra.length) throw new Error(`Missing: ${missing.join(", ") || "none"}. Extra: ${extra.join(", ") || "none"}.`);
    return { files: actual.length };
  });

  const requireFromProject = createRequire(path.join(dirs.project, "package.json"));
  const sharp = await check("install", "native image library loads (sharp)", async () => {
    const mod = requireFromProject("sharp");
    await mod({ create: { width: 2, height: 2, channels: 4, background: "#000" } }).png().toBuffer();
    return mod;
  }, { critical: true });

  // ---------------------------------------------------------------- shared env
  const baseEnv = { ...process.env };
  for (const key of Object.keys(baseEnv)) {
    if (/^npm_/i.test(key) || /^(QA_MODEL_DIR|TOOLDRAWER_DIAGNOSTICS|XDG_CACHE_HOME|TD_SPEECH_DIR|TOOLDRAWER_CACHE_DIR|NODE_OPTIONS)$/i.test(key)) {
      delete baseEnv[key];
    }
  }
  Object.assign(baseEnv, { TOOLDRAWER_CACHE_DIR: dirs.cache, TD_SPEECH_DIR: dirs.speech, DO_NOT_TRACK: "1", TD_VERIFY_NET_LOG: netLog });
  const preloadArg = `--import=${pathToFileURL(PRELOAD).href}`;
  const envFor = (network) => ({ ...baseEnv, NODE_OPTIONS: preloadArg, TD_VERIFY_NET_MODE: network === "observe" ? "observe" : "block" });

  const cli = async (args, { network = "block", input, expectExit = 0, budget, timeoutMs = 300_000 } = {}) => {
    const result = await run(process.execPath, [bin, ...args], { cwd: dirs.run, env: envFor(network), input, timeoutMs });
    const trimmed = result.stdout.trim();
    let json;
    if (args.includes("--json") || args[0] === "schema") {
      try {
        json = JSON.parse(trimmed);
      } catch {
        throw new Error(`stdout is not one JSON object for ${JSON.stringify(args)} (exit ${result.code}).\nstdout:\n${result.stdout.slice(0, 2000)}\nstderr:\n${result.stderr.slice(-2000)}`);
      }
    }
    if (result.code !== expectExit) {
      throw new Error(`Expected exit ${expectExit}, got ${result.code} for ${JSON.stringify(args)}.\nstdout:\n${result.stdout.slice(0, 2000)}\nstderr:\n${result.stderr.slice(-2000)}`);
    }
    if (json && expectExit === 0 && json.ok !== true) throw new Error(`ok is not true: ${trimmed.slice(0, 2000)}`);
    if (json && expectExit !== 0 && (json.ok !== false || json.error?.exitCode !== expectExit)) {
      throw new Error(`Error JSON does not match exit ${expectExit}: ${trimmed.slice(0, 2000)}`);
    }
    if (typeof json?.path === "string" && args.includes("--json") && !args.includes("--full")) assertReceipt(args[0], json);
    if (budget) measure(budget, result.ms);
    return { ...result, json };
  };
  const bestOf = async (times, fn) => {
    let best = Infinity;
    for (let i = 0; i < times; i++) best = Math.min(best, (await fn()).ms);
    return best;
  };

  // ---------------------------------------------------------------- 3. CLI contract
  log("\n3. CLI contract (network blocked)");
  await check("cli", "--version prints the packed version", async () => {
    const plain = await cli(["--version"]);
    if (plain.stdout.trim() !== packedPkg.version) throw new Error(`Printed "${plain.stdout.trim()}", expected ${packedPkg.version}.`);
    const json = await cli(["--version", "--json"]);
    if (json.json.version !== packedPkg.version) throw new Error(`--json says ${json.json.version}.`);
    measure("cli.version", await bestOf(3, () => cli(["--version"])));
  });

  const catalog = await check("cli", "list --json describes every tool", async () => {
    const { json, ms } = await cli(["list", "--json"]);
    measure("cli.list", ms);
    if (json.count !== json.tools.length) throw new Error(`count ${json.count} but ${json.tools.length} tools.`);
    if (json.version !== packedPkg.version) throw new Error(`list reports version ${json.version}.`);
    return json.tools;
  }, { critical: true });
  report.package.tools = catalog.map((tool) => tool.mcpName);

  await check("cli", `catalog keeps the ${REQUIRED_TOOLS.length} required tools and each tool has a fixture`, () => {
    const problems = coverageProblems(catalog, FIXTURES, REQUIRED_TOOLS);
    const missingFixture = problems.filter((problem) => problem.includes("has no fixture"));
    const hard = options["allow-missing-fixtures"] ? problems.filter((problem) => !missingFixture.includes(problem)) : problems;
    if (options["allow-missing-fixtures"]) missingFixture.forEach(warn);
    if (hard.length) throw new Error(hard.join("\n"));
    return { tools: catalog.length };
  });

  await check("cli", "--help names every command", async () => {
    const { stdout, ms } = await cli(["--help"]);
    measure("cli.help", ms);
    const missing = [...catalog.map((tool) => tool.cliName), "batch"].filter((name) => !stdout.includes(name));
    if (missing.length) throw new Error(`Help omits ${missing.join(", ")}.`);
  });

  await check("cli", "schema prints every tool's contract", async () => {
    const all = await cli(["schema"]);
    measure("cli.schema", all.ms);
    for (const tool of catalog) {
      const { json } = await cli(["schema", tool.cliName]);
      if (json.mcpName !== tool.mcpName || json.input?.type !== "object") throw new Error(`schema ${tool.cliName} is malformed.`);
      const viaMcpName = await cli(["schema", tool.mcpName]);
      if (viaMcpName.json.cliName !== tool.cliName) throw new Error(`schema ${tool.mcpName} does not resolve the MCP name.`);
    }
  });

  await check("cli", "each command has help and rejects unknown flags with exit 2", async () => {
    for (const tool of catalog) {
      const help = await cli([tool.cliName, "--help"]);
      if (!help.stdout.includes(tool.cliName)) throw new Error(`${tool.cliName} --help does not name the command.`);
      const bad = await cli([tool.cliName, "--definitely-not-a-flag", "--json"], { expectExit: 2 });
      if (bad.json.error.code !== "invalid_input") throw new Error(`${tool.cliName}: error code ${bad.json.error.code}.`);
    }
    const noSteps = await cli(["batch", "recordings", "-o", "finished", "--json"], { expectExit: 2 });
    if (noSteps.json.error.code !== "invalid_input") throw new Error(`batch without steps: error code ${noSteps.json.error.code}.`);
    const unknown = await cli(["no-such-command", "--json"], { expectExit: 2 });
    if (!unknown.json.error.message) throw new Error("Unknown command has no message.");
  });

  await check("cli", "npm bin shim runs", async () => {
    const shim = path.join(dirs.project, "node_modules", ".bin", IS_WINDOWS ? `${packedPkg.name}.cmd` : packedPkg.name);
    // cmd.exe needs the shim path quoted when it contains spaces.
    const result = await run(IS_WINDOWS ? `"${shim}"` : shim, ["--version"], { cwd: dirs.run, env: envFor("block"), shell: IS_WINDOWS });
    if (result.code !== 0 || result.stdout.trim() !== packedPkg.version) throw new Error(`exit ${result.code}: ${result.stdout}${result.stderr}`);
    measure("cli.bin-shim", result.ms);
  });

  await check("cli", "package exports import", async () => {
    const script = [
      `const main = await import(${JSON.stringify(packedPkg.name)});`,
      `const mcp = await import(${JSON.stringify(packedPkg.name + "/mcp")});`,
      `const cli = await import(${JSON.stringify(packedPkg.name + "/cli")});`,
      "const fns = ['upscale','editVideo','reframeVideo','runCli','createMcpServer','prepareCache','listCache','clearCache'].filter((k) => typeof main[k] !== 'function');",
      "if (fns.length) throw new Error('missing exports: ' + fns.join(', '));",
      "if (typeof mcp.startMcpServer !== 'function' || typeof cli.runCli !== 'function') throw new Error('subpath exports are incomplete');",
      "console.log(JSON.stringify({ tools: main.LOCAL_TOOLS.length }));",
    ].join("\n");
    const result = await run(process.execPath, ["--input-type=module", "-e", script], { cwd: dirs.project, env: envFor("block") });
    if (result.code !== 0) throw new Error(result.stderr.slice(-3000));
    const { tools } = JSON.parse(result.stdout);
    if (tools !== catalog.length) throw new Error(`LOCAL_TOOLS has ${tools} entries; list says ${catalog.length}.`);
  });

  // ---------------------------------------------------------------- 3b. npx -y
  // Agents and MCP clients start the package with `npx -y tooldrawer` and
  // `npx -y tooldrawer mcp`. Run the tarball the same way, from an empty npm
  // cache, outside any project. The network is open: npx installs from npm.
  log("\n3b. npx -y from an empty npm cache");
  const npx = npxCommand();
  const npxSpec = "file:" + tarballPath.replace(/\\/g, "/");
  const npxArgs = (...args) => [...npx.prefix, "-y", "--cache", dirs.npxCache, npxSpec, ...args];
  const npxEnv = { ...baseEnv };
  // npx says little on failure; its debug log says why.
  const npxLogTail = async () => {
    try {
      const logs = path.join(dirs.npxCache, "_logs");
      const last = (await readdir(logs)).filter((name) => name.endsWith(".log")).sort().pop();
      return last ? (await readFile(path.join(logs, last), "utf8")).split("\n").filter((line) => !/ (silly|http) /.test(line)).slice(-40).join("\n") : "(no log)";
    } catch (error) {
      return `(no log: ${error.message})`;
    }
  };
  await check("npx", "npx -y <tarball> --version", async () => {
    const result = await run(npx.command, npxArgs("--version"), { cwd: dirs.npxRun, env: npxEnv, shell: npx.shell, timeoutMs: 900_000 });
    if (result.code !== 0 || result.stdout.trim().split(/\r?\n/).pop() !== packedPkg.version) {
      throw new Error(`exit ${result.code}, stdout "${result.stdout.trim()}".\nstderr:\n${result.stderr.slice(-3000)}\nnpm log:\n${await npxLogTail()}`);
    }
    report.perf.push({ key: "npx.cold-version", value: Math.round(result.ms), budget: null, ok: true });
    return { ms: Math.round(result.ms) };
  }, { critical: true });
  await check("npx", "npx -y <tarball> list --json", async () => {
    const result = await run(npx.command, npxArgs("list", "--json"), { cwd: dirs.npxRun, env: npxEnv, shell: npx.shell });
    const json = JSON.parse(result.stdout.trim());
    if (result.code !== 0 || json.count !== catalog.length) throw new Error(`exit ${result.code}, count ${json.count}.`);
    return { tools: json.count };
  });
  await check("npx", "npx -y <tarball> mcp answers initialize and tools/list", async () => {
    const npxClient = new StdioMcpClient({ command: npx.command, args: npxArgs("mcp"), cwd: dirs.npxRun, env: npxEnv });
    npxClient.start();
    try {
      const init = await npxClient.initialize({ timeoutMs: 180_000 });
      if (init.serverInfo?.version !== packedPkg.version) throw new Error(`serverInfo.version is ${init.serverInfo?.version}.`);
      const names = (await npxClient.listTools()).map((tool) => tool.name).sort();
      const expected = mcpNames(catalog);
      if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error(`npx mcp lists ${names.join(", ")}.`);
      if (npxClient.stdoutNoise.length) throw new Error(`Non-protocol lines on stdout:\n${npxClient.stdoutNoise.slice(0, 10).join("\n")}`);
      return { tools: names.length, protocolVersion: init.protocolVersion };
    } finally {
      await npxClient.close({ timeoutMs: 10_000 });
    }
  });

  // ---------------------------------------------------------------- 4. offline, empty cache
  log("\n4. Offline on an empty cache (network blocked)");
  const ctx = {
    dir: dirs.files,
    speechDir: dirs.speech,
    state: {},
    sharp,
    measure,
    warn,
    cli: (args, opts) => cli(args, opts),
    mcp: null,
  };
  const fixtures = FIXTURES.filter((fixture) => catalog.some((tool) => tool.cliName === fixture.cliName));
  const withModels = !options["skip-models"];
  // Tools this computer cannot run, and why. Never a silent pass: the refusal is
  // checked, the scenarios are reported as skipped, and a full run fails unless
  // --allow-unsupported-video says the gap is expected.
  const blockers = new Map();
  for (const fixture of fixtures) {
    if (!fixture.blocker) continue;
    const { json } = await cli(["doctor", "--offline", "--json"]);
    const blocker = fixture.blocker(json.checks.video.chrome, json.checks.video);
    if (blocker) blockers.set(fixture.cliName, blocker);
  }

  await check("offline", "fresh cache is empty and ignores repository caches", async () => {
    const { json } = await cli(["cache", "status", "--json"]);
    if (path.resolve(json.cacheDir) !== path.resolve(dirs.cache)) throw new Error(`cacheDir is ${json.cacheDir}.`);
    if (json.fileCount !== 0) throw new Error(`Expected 0 files, found ${json.fileCount}.`);
    if (json.fallbackDirs?.length) throw new Error(`Fallback caches leak into a clean install: ${json.fallbackDirs.join(", ")}.`);
  });

  const needsDownload = [];
  await check("offline", "cache prepare --offline classifies every tool", async () => {
    const kinds = {};
    for (const tool of catalog) {
      const raw = await run(process.execPath, [bin, "cache", "prepare", tool.cliName, "--offline", "--json"], { cwd: dirs.run, env: envFor("block") });
      let json;
      try {
        json = JSON.parse(raw.stdout.trim());
      } catch {
        throw new Error(`cache prepare ${tool.cliName} printed non-JSON:\n${raw.stdout}\n${raw.stderr}`);
      }
      const kind = classifyPrepareProbe(raw.code, json);
      if (kind.kind === "unexpected") throw new Error(`cache prepare ${tool.cliName} --offline: ${kind.detail}`);
      kinds[tool.cliName] = kind.kind;
      if (kind.kind === "download") needsDownload.push(tool.cliName);
    }
    return kinds;
  });

  for (const [name, blocker] of blockers) {
    const fixture = fixtures.find((f) => f.cliName === name);
    await check("offline", `${name} ${blocker.fallback ? "uses FFmpeg" : "says what is missing"} (${blocker.reason})`, () => fixture.refusal(ctx, blocker));
    if (blocker.runs) {
      // FFmpeg does the work here, so the real exports below are required, with or without --allow-unsupported-video.
      blockers.delete(name);
      log(`    ${name} runs through FFmpeg here (${blocker.reason}), so its exports are tested.`);
      continue;
    }
    if (withModels && !options["allow-unsupported-video"]) {
      await check("offline", `${name} can run on this computer`, () => {
        throw new Error(`${blocker.reason}, so ${name} was not tested. Run this on a Mac or Windows computer with Google Chrome, or accept the gap with --allow-unsupported-video.`);
      });
    } else warn(`${name} was not tested here: ${blocker.reason}.`);
  }
  for (const fixture of fixtures.filter((f) => f.offlineMiss && !blockers.has(f.cliName))) {
    await check("offline", `${fixture.cliName} --offline fails with exit 3 before download`, async () => {
      const args = await fixture.offlineMiss(ctx);
      const { json } = await cli(args, { expectExit: 3 });
      if (json.error.code !== "network_error") throw new Error(`error code ${json.error.code}.`);
      if (!json.error.hint) throw new Error("The error has no hint for the person.");
    });
  }
  for (const fixture of fixtures.filter((f) => f.offline)) {
    await check("offline", `${fixture.cliName} checks that need no models and no network`, () => fixture.offline(ctx));
  }

  // ---------------------------------------------------------------- 5. downloads
  // Walk the same model checks in quick mode, recording their names without
  // executing any download, cache or network callback.
  const modelCheck = (name, fn, opts) => {
    if (withModels) return check("models", name, fn, opts);
    report.omittedModels.push(name);
  };
  if (!withModels) report.omittedModels = [];
  {
    if (withModels) log("\n5. Model downloads into a fresh cache");
    // A machine without an encoder can still verify downloads for offline use.
    const prepare = tool => ["cache", "prepare", tool, ...(blockers.has(tool) ? ["--skip-check"] : []), "--json"];
    const extraVoices = ["bm_george"]; // used by the speak fixture's described voice
    for (const tool of needsDownload) {
      await modelCheck(`cache prepare ${tool} (two processes at once)`, async () => {
        const before = await dirBytes(dirs.cache);
        const start = performance.now();
        const runs = await Promise.all([1, 2].map(() =>
          cli(prepare(tool), { network: "observe", timeoutMs: 900_000 })));
        const ms = Math.round(performance.now() - start);
        const bytes = (await dirBytes(dirs.cache)) - before;
        const [a, b] = runs.map((r) => r.json);
        if (JSON.stringify(a.hashes) !== JSON.stringify(b.hashes)) throw new Error("The two processes report different files.");
        // A fallback is a second, larger download. An old Node that cannot decode the compact voice shows up here.
        const fallbacks = [...(a.fallbacks ?? []), ...(b.fallbacks ?? [])];
        if (fallbacks.length) throw new Error(`The first download path failed: ${JSON.stringify(fallbacks)}.`);
        const entry = { tool, ms, bytes, files: a.hashes.length, mbPerSec: Math.round((bytes / 2 ** 20 / Math.max(ms / 1000, 0.001)) * 10) / 10 };
        report.downloads.push(entry);
        return entry;
      }, { critical: true });
      if (tool === "speak") {
        for (const voice of extraVoices) {
          await modelCheck(`cache prepare speak --voice ${voice}`, () =>
            cli(["cache", "prepare", "speak", "--voice", voice, "--json"], { network: "observe", timeoutMs: 900_000 }).then(() => undefined));
        }
      }
    }

    const verifyCache = async () => {
      const { json } = await cli(["cache", "status", "--json"]);
      if (json.fileCount === 0) throw new Error("Cache is empty after prepare.");
      const bad = [];
      for (const file of json.files) {
        const expected = /([0-9a-f]{64})/.exec(file.name)?.[1];
        const bytes = await readFile(path.join(dirs.cache, file.name));
        if (!expected) bad.push(`${file.name}: no hash in the name`);
        else if (sha256Hex(bytes) !== expected) bad.push(`${file.name}: content hash ${sha256Hex(bytes)}`);
        if (bytes.length !== file.bytes) bad.push(`${file.name}: status says ${file.bytes} bytes, file has ${bytes.length}`);
      }
      if (bad.length) throw new Error(bad.join("\n"));
      return json;
    };
    const cacheStatus = await modelCheck("every cached file matches its SHA-256", verifyCache, { critical: true });
    if (withModels) report.package.cache = { files: cacheStatus.fileCount, bytes: cacheStatus.totalBytes };

    // Read in a process of its own, with the network blocked, so installed code never runs in this one.
    // `folder` is where a tool keeps its files inside the cache. A file both tools use is saved once. `about` is what the tool tells people.
    const videoModels = [];
    for (const { tool, dir = "core", source: file, list, folder, about } of [
      { tool: "edit-video", source: "video-assets.mjs", list: "VIDEO_MODELS", folder: "", about: 580e6 },
      { tool: "reframe-video", source: "reframe-assets.mjs", list: "reframeModels()", folder: "reframe-video/", about: 23e6 },
      { tool: "find-moments", dir: "tools", source: "find-moments.mjs", list: "findMomentsModels()", folder: "find-moments/", about: 89e6 },
      { tool: "identify-speakers", dir: "tools", source: "identify-speakers.mjs", list: "identifySpeakersModels()", folder: "identify-speakers/", about: 83e6 },
      { tool: "remove-music", dir: "tools", source: "remove-music.mjs", list: "removeMusicModels()", folder: "remove-music/", about: 43e6 },
    ]) videoModels.push(...await modelCheck(`${tool} prepares every file it pins, about ${about / 1e6} MB`, async () => {
      const source = pathToFileURL(path.join(installedDir, "src", dir, file)).href;
      const script = `console.log(JSON.stringify(await (await import(${JSON.stringify(source)})).${list}))`;
      const result = await run(process.execPath, ["--input-type=module", "-e", script], { cwd: dirs.project, env: envFor("block") });
      if (result.code !== 0) throw new Error(result.stderr.slice(-3000));
      const models = JSON.parse(result.stdout);
      const cached = new Map(cacheStatus.files.map((file) => [file.name, file.bytes]));
      const missing = models.filter((model) => ![folder, ""].some((place) => cached.get(place + model.sha256 + ".bin") === model.bytes));
      if (missing.length) throw new Error(`Not in the cache after prepare:\n${missing.map((model) => model.url).join("\n")}`);
      const bytes = models.reduce((sum, model) => sum + model.bytes, 0);
      if (Math.abs(bytes - about) > 0.02 * about) throw new Error(`The files add up to ${bytes} bytes, but the tool tells people about ${about / 1e6} MB.`);
      return models;
    }) ?? []);

    await modelCheck("downloads contact only pinned model hosts", async () => {
      const log = (await readNetLog(netLog)).filter(e => e.mode === "observe");
      // The upscaler is mirrored; if that copy is missing it falls back to Hugging Face.
      // Video tools have no mirror. Allow their exact pinned files and the hosts those
      // redirect to. All other downloads still require the mirror. The CLI follows
      // redirects itself (redirect: "manual"), so the CDN hop shows up as a fetch of its own.
      const upscale = JSON.parse(await readFile(path.join(installedDir, "src/shared/upscale-model.json"), "utf8"));
      const model = upscale["realesr-general-x4v3-onnx"];
      const pinned = [{ url: `https://huggingface.co/${model.repo}/resolve/${model.revision}/realesr-general-x4v3.onnx`, redirects: ".cdn.hf.co" }];
      for (const { url } of videoModels) {
        const host = new URL(url).hostname;
        if (!VIDEO_HOSTS.has(host)) throw new Error(`A video tool pins a file on ${host}. Expected ${[...VIDEO_HOSTS.keys()].join(" or ")}.`);
        pinned.push({ url, redirects: VIDEO_HOSTS.get(host) });
      }
      const hosts = new Set(log.map(e => hostOf(e.target)).filter(Boolean));
      report.network.observed = [...hosts];
      const unexpected = unexpectedHosts(log, { allowedHosts, pinned });
      if (unexpected.length) throw new Error(`Unexpected hosts: ${unexpected.join(", ")}. Allowed: ${[...allowedHosts].join(", ")}.`);
      return [...hosts];
    });

    for (const tool of needsDownload) {
      await modelCheck(`cache prepare ${tool} --offline reuses the cache`, async () => {
        const { ms } = await cli(["cache", "prepare", tool, "--offline", "--json"]);
        measure(`cache.prepare.warm:${tool}`, ms);
      });
    }

    await modelCheck("a corrupted cache file is caught and repaired", async () => {
      const { json } = await cli(["cache", "status", "--json"]);
      const victim = [...json.files].filter((f) => f.name.endsWith(".bin")).sort((a, b) => a.bytes - b.bytes)[0];
      const victimPath = path.join(dirs.cache, victim.name);
      const good = await readFile(victimPath);
      const broken = Buffer.from(good);
      broken[broken.length - 1] ^= 0xff;
      await writeFile(victimPath, broken);
      const offlineExits = [];
      for (const tool of needsDownload) {
        const raw = await run(process.execPath, [bin, "cache", "prepare", tool, "--offline", "--json"], { cwd: dirs.run, env: envFor("block") });
        offlineExits.push(raw.code);
        if (![0, 3].includes(raw.code)) throw new Error(`prepare ${tool} --offline exited ${raw.code} on a corrupt cache.\n${raw.stdout}${raw.stderr}`);
      }
      const stillBroken = existsSync(victimPath) && sha256Hex(await readFile(victimPath)) !== victim.name.slice(0, 64);
      if (stillBroken && !offlineExits.includes(3)) {
        throw new Error(`${victim.name} stayed corrupt, yet every offline prepare reported success.`);
      }
      for (const tool of needsDownload) await cli(prepare(tool), { network: "observe", timeoutMs: 900_000 });
      await verifyCache();
      return { file: victim.name, offlineExits };
    });
  }
  if (!withModels) {
    skip("models", "model downloads", "--skip-models");
  }

  // ---------------------------------------------------------------- 6. CLI tools
  log(`\n6. Tools through the CLI (network blocked${withModels ? ", --offline" : ""})`);
  const needsModels = (fixture) => needsDownload.includes(fixture.cliName) || fixture.dependsOnModels === true;
  for (const fixture of fixtures.filter((f) => f.cli)) {
    if (blockers.has(fixture.cliName)) {
      skip("tools", `${fixture.cliName} CLI scenario`, blockers.get(fixture.cliName).reason);
      continue;
    }
    if (!withModels && needsModels(fixture)) {
      skip("tools", `${fixture.cliName} CLI scenario`, "--skip-models");
      continue;
    }
    await check("tools", `${fixture.cliName} CLI output is correct`, () => fixture.cli(ctx));
    // Minutes of work on a small runner, so only before a release.
    if (options.release && fixture.long) await check("tools", `${fixture.cliName} saves all of a six-minute video`, () => fixture.long(ctx));
  }

  // Clean Audio needs no download, so a batch runs even with --skip-models.
  const batchDir = path.join(dirs.files, "batch");
  const batchOut = path.join(work, "batch-out");
  const batchReady = await check("tools", "batch keeps good files, reports a bad one and retries only that one", async () => {
    await mkdir(batchDir, { recursive: true });
    const voice = Buffer.from(encodeWav16(syntheticVoice(48000, 1.2), 48000));
    for (const name of ["one.wav", "two.wav"]) await writeFile(path.join(batchDir, name), voice);
    await writeFile(path.join(batchDir, "bad.wav"), "not audio");
    const args = ["batch", batchDir, "--steps", "clean-audio", "-o", batchOut, "--offline", "--json"];

    const first = (await cli(args, { expectExit: 5 })).json;
    assertBatch(first, { total: 3, succeeded: 2, failed: 1, skipped: 0 }, batchOut);
    const before = await savedWavs(batchOut);
    if (before.size !== 2) throw new Error(`Expected 2 saved WAV files, found ${before.size}.`);

    await writeFile(path.join(batchDir, "bad.wav"), voice);
    const second = (await cli(args)).json;
    // succeeded counts every finished file, including the ones skipped this time.
    assertBatch(second, { total: 3, succeeded: 3, failed: 0, skipped: 2 }, batchOut);
    const after = await savedWavs(batchOut);
    if (after.size !== 3) throw new Error(`Expected 3 saved WAV files after the retry, found ${after.size}.`);
    for (const [file, saved] of before) {
      if (after.get(file)?.mtimeMs !== saved.mtimeMs || after.get(file)?.sha256 !== saved.sha256) throw new Error(`The retry rewrote ${file}.`);
    }
    return { files: after.size };
  });

  // ---------------------------------------------------------------- 7. MCP
  log("\n7. Tools through stdio MCP (network blocked)");
  const client = new StdioMcpClient({ command: process.execPath, args: [bin, "mcp"], cwd: dirs.run, env: envFor("block") });
  client.start();
  try {
    const init = await check("mcp", "initialize", async () => {
      const start = performance.now();
      const result = await client.initialize({ timeoutMs: 30_000 });
      measure("mcp.initialize", performance.now() - start);
      if (result.serverInfo?.version !== packedPkg.version) throw new Error(`serverInfo.version is ${result.serverInfo?.version}.`);
      if (!result.capabilities?.tools) throw new Error("Server does not declare the tools capability.");
      return { protocolVersion: result.protocolVersion, server: result.serverInfo };
    }, { critical: true });
    report.package.mcp = init;

    await check("mcp", "tools/list matches the catalog", async () => {
      const start = performance.now();
      const tools = await client.listTools();
      measure("mcp.tools-list", performance.now() - start);
      const names = tools.map((tool) => tool.name).sort();
      const expected = mcpNames(catalog);
      if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error(`MCP lists ${names.join(", ")}; expected ${expected.join(", ")}.`);
      const contracts = (await cli(["schema"])).json.tools;
      const problems = [];
      for (const tool of tools) {
        if (!tool.description) problems.push(`${tool.name}: no description`);
        if (tool.name === BATCH_TOOL) {
          const required = [...(tool.inputSchema.required ?? [])].sort().join(",");
          if (required !== "inputs,outputDir,steps") problems.push(`${tool.name}: required ${required}`);
          continue;
        }
        const { input: entry, mcpEmptyInput } = contracts.find((item) => item.mcpName === tool.name);
        const keys = (schema) => Object.keys(schema.properties ?? {}).sort().join(",");
        if (keys(tool.inputSchema) !== keys(entry)) problems.push(`${tool.name}: properties ${keys(tool.inputSchema)} vs catalog ${keys(entry)}`);
        const req = (schema) => [...(schema.required ?? [])].sort().join(",");
        // The CLI requires a file to process. An MCP call with no arguments
        // can instead ask for a browser link. Verify that exception on the installed package.
        const expectedRequired = mcpEmptyInput && req(entry) === "inputPath" ? "" : req(entry);
        if (req(tool.inputSchema) !== expectedRequired) problems.push(`${tool.name}: required ${req(tool.inputSchema)} vs catalog ${expectedRequired}`);
        if (mcpEmptyInput) {
          const result = await client.callTool(tool.name, {}, { timeoutMs: 30_000 });
          const data = result.structuredContent;
          if (result.isError || data?.status !== "awaiting_input" || data.completed !== false ||
              data.webUrl !== mcpEmptyInput.webUrl || !data.webUrl?.startsWith("https://tooldrawer.app/") || data.path)
            problems.push(`${tool.name}: empty input must return only guidance for the advertised browser tool`);
        }
      }
      if (problems.length) throw new Error(problems.join("\n"));
    });

    await check("mcp", "every tool rejects unknown arguments without crashing", async () => {
      for (const name of mcpNames(catalog)) {
        const outcome = await client.callTool(name, { definitelyNotAnArgument: true }, { timeoutMs: 30_000 })
          .then((result) => (result.isError ? "isError" : "accepted"), (error) => (error.rpc ? "rpc-error" : Promise.reject(error)));
        if (outcome === "accepted") throw new Error(`${name} accepted an unknown argument.`);
      }
    });

    ctx.mcp = async (name, args, { budget, timeoutMs = 300_000 } = {}) => {
      const start = performance.now();
      const result = await client.callTool(name, args, { timeoutMs });
      const ms = performance.now() - start;
      if (result.isError) throw new Error(`${name} returned isError: ${JSON.stringify(result.content).slice(0, 2000)}`);
      if (!result.structuredContent) throw new Error(`${name} has no structuredContent.`);
      if (result.content?.[0]?.type !== "text") throw new Error(`${name} does not start its content with text.`);
      if (JSON.stringify(JSON.parse(result.content[0].text)) !== JSON.stringify(result.structuredContent)) {
        throw new Error(`${name}: text content and structuredContent differ.`);
      }
      if (typeof result.structuredContent.path === "string" && !args.full) assertReceipt(name, result.structuredContent);
      if (budget) measure(budget, ms);
      return { result, data: result.structuredContent, ms };
    };
    for (const fixture of fixtures) {
      if (blockers.has(fixture.cliName)) {
        skip("mcp", `${fixture.mcpName} MCP scenario`, blockers.get(fixture.cliName).reason);
        continue;
      }
      if (!withModels && needsModels(fixture)) {
        skip("mcp", `${fixture.mcpName} MCP scenario`, "--skip-models");
        continue;
      }
      await check("mcp", `${fixture.mcpName} MCP output is correct`, () => fixture.mcp(ctx));
    }

    if (!batchReady) skip("mcp", "run_batch resumes a batch the CLI started", "the CLI batch failed");
    else await check("mcp", "run_batch resumes a batch the CLI started", async () => {
      const { data } = await ctx.mcp(BATCH_TOOL, { inputs: [batchDir], steps: ["clean-audio"], outputDir: batchOut, offline: true });
      assertBatch(data, { total: 3, succeeded: 3, failed: 0, skipped: 3 }, batchOut);
    });

    await check("mcp", "stdout carries only JSON-RPC", () => {
      if (client.stdoutNoise.length) throw new Error(`Non-protocol lines on stdout:\n${client.stdoutNoise.slice(0, 10).join("\n")}`);
    });
  } finally {
    await check("mcp", "server exits when stdin closes", async () => {
      const start = performance.now();
      const exit = await client.close({ timeoutMs: 10_000 });
      if (exit.forced) throw new Error("Server ignored stdin closing and had to be killed.");
      measure("mcp.shutdown", performance.now() - start);
      return exit;
    });
  }

  // ---------------------------------------------------------------- 7b. upscale's faster routes
  // A faster route that fails hands over to the CPU without a word, so the saved picture alone cannot show which one ran.
  await modelCheck("upscale's faster routes match the CPU, and a failed one falls back to it", async () => {
    const from = (file) => JSON.stringify(pathToFileURL(path.join(installedDir, "src", file)).href);
    const script = `
      import { cpus } from "node:os";
      const { fetchAsset } = await import(${from("core/assets.mjs")}), { PREPARE_TARGETS } = await import(${from("core/prepare.mjs")});
      const { fastRoutes, openFast } = await import(${from("core/upscale-fast.mjs")}), { enlargeDetail } = await import(${from("tools/upscale.mjs")});
      const { bytes } = await fetchAsset(...PREPARE_TARGETS.upscale, { offline: true });
      const width = 400, height = 300, rgb = new Uint8Array(width * height * 4).fill(255);
      for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4)
        for (let c = 0; c < 3; c++) rgb[i + c] = 128 + 60 * Math.sin(x / (9 + c)) + 60 * Math.cos(y * (x + 40) / 900);
      const enlarge = async (routes, openRoute) => {
        const start = performance.now(), data = await enlargeDetail({ width, height, rgb }, bytes, { routes, openRoute });
        return { data, ms: Math.round(performance.now() - start) };
      };
      const furthest = (a, b) => a.reduce((most, level, i) => Math.max(most, Math.abs(level - b[i])), 0);
      const cpu = await enlarge([]), routes = {};
      for (const route of fastRoutes()) {
        let trouble = null;
        const fast = await enlarge([route], async (...args) => {
          const session = await openFast(...args).catch((error) => { trouble = error.message; throw error; }), { run } = session;
          session.run = (feeds) => run(feeds).catch((error) => { trouble = error.message; throw error; });
          return session;
        });
        routes[route] = { ms: fast.ms, furthest: furthest(fast.data, cpu.data), trouble };
      }
      const failed = await enlarge(["coreml"], async () => { throw Error("No session"); });
      console.log(JSON.stringify({ computer: cpus()[0]?.model, cpuMs: cpu.ms, routes, afterFailure: furthest(failed.data, cpu.data) }));`;
    const result = await run(process.execPath, ["--input-type=module", "-e", script], { cwd: dirs.project, env: envFor("block"), timeoutMs: 300_000 });
    if (result.code !== 0) throw new Error(result.stderr.slice(-3000));
    const found = JSON.parse(result.stdout);
    log(`    ${JSON.stringify(found)}`);
    if (process.platform === "darwin" && process.arch === "arm64" && !found.routes.coreml) throw new Error("This Mac offers no Core ML route.");
    for (const [route, { furthest, trouble }] of Object.entries(found.routes)) {
      if (trouble) throw new Error(`${route} fell back to the CPU: ${trouble}`);
      if (furthest > 2) throw new Error(`${route} is ${furthest} of 255 away from the CPU's picture.`);
    }
    if (found.afterFailure !== 0) throw new Error("The CPU's picture after a failed route is not the usual one.");
    return found;
  });

  // ---------------------------------------------------------------- 7c. ONNX Runtime reports
  if (withModels) log("\n7c. ONNX Runtime's own reports stay off");
  await modelCheck("no ONNX Runtime report files or device ID on a person's computer", async () => {
    const home = path.join(work, "person"), controlHome = path.join(work, "control");
    for (const dir of [home, controlHome]) for (const sub of ["AppData/Local", "AppData/Roaming"]) await mkdir(path.join(dir, sub), { recursive: true });
    const earlier = reportTraces(home);
    if (earlier.length) throw new Error(`This computer already has ${earlier.join(", ")}, so the check cannot tell who left it.`);
    const env = personEnv(envFor("block"), home);
    const wav = path.join(home, "said.wav");
    for (const args of [["speak", "The red kite sailed over the dunes.", "-o", wav], ["transcribe", wav, "--full"]]) {
      const { code, stdout, stderr } = await run(process.execPath, [bin, ...args, "--offline", "--json"], { cwd: dirs.run, env });
      if (code !== 0) throw new Error(`${args[0]} exited ${code}: ${stdout.slice(0, 1000)} ${stderr.slice(-1000)}`);
      if (args[0] === "transcribe" && !/red kite/i.test(JSON.parse(stdout).text)) throw new Error(`Heard ${JSON.parse(stdout).text}`);
    }
    // The MCP server runs jobs in a child process.
    const server = new StdioMcpClient({ command: process.execPath, args: [bin, "mcp"], cwd: dirs.run, env });
    server.start();
    try {
      await server.initialize({ timeoutMs: 30_000 });
      const reply = await server.callTool("transcribe", { inputPath: wav, offline: true }, { timeoutMs: 300_000 });
      if (reply.isError || !/red kite/i.test(reply.structuredContent?.text)) throw new Error(`MCP replied ${JSON.stringify(reply).slice(0, 1000)}`);
    } finally {
      await server.close({ timeoutMs: 10_000 });
    }
    const left = reportTraces(home);
    if (left.length) throw new Error(`Left ${left.join(", ")}.`);
    // Without this, a library that hides its files elsewhere would look clean.
    const control = await run(process.execPath, ["-e", CONTROL], { cwd: dirs.project, env: personEnv(baseEnv, controlHome) });
    if (control.code !== 0 || !control.stdout.includes("opened")) throw new Error(`The control exited ${control.code}: ${control.stderr.slice(-1000)}`);
    const seen = reportTraces(controlHome);
    if (!seen.length) throw new Error("The bare library left nothing either, so this check proves nothing. Find where it keeps reports now.");
    return { left: 0, control: seen };
  });

  // ---------------------------------------------------------------- 8. clear
  {
    if (withModels) log("\n8. Cache clear");
    await modelCheck("cache clear removes model files and leaves other files", async () => {
      const keep = path.join(dirs.cache, "not-a-model.txt");
      await writeFile(keep, "keep me");
      const before = (await cli(["cache", "status", "--json"])).json;
      const { json } = await cli(["cache", "clear", "--json"]);
      if (json.removedFiles !== before.fileCount) throw new Error(`Removed ${json.removedFiles} of ${before.fileCount} files.`);
      const after = (await cli(["cache", "status", "--json"])).json;
      if (after.fileCount !== 0) throw new Error(`${after.fileCount} files remain.`);
      if (!existsSync(keep)) throw new Error("cache clear removed an unrelated file.");
      return { removedFiles: json.removedFiles, freedBytes: json.freedBytes };
    });
  }

  // ---------------------------------------------------------------- 9. network
  await check("network", "no connection attempts while the network was blocked", async () => {
    const blocked = (await readNetLog(netLog)).filter((entry) => entry.mode === "block");
    report.network.blocked = blocked;
    if (blocked.length) throw new Error(blocked.slice(0, 20).map((entry) => `${entry.kind} ${entry.target}`).join("\n"));
  });
}

// ------------------------------------------------------------------ helpers

function assertReceipt(name, reply) {
  const leaked = CONTENT_FIELDS.filter((field) => field in reply);
  if (leaked.length) throw new Error(`${name} saved a file but also returned ${leaked.join(", ")}.`);
  const size = JSON.stringify(reply).length;
  if (size > MAX_RECEIPT_CHARS) throw new Error(`${name} returned ${size} characters for a saved file, over ${MAX_RECEIPT_CHARS}.`);
}

function assertBatch(reply, counts, outputDir) {
  for (const [key, value] of Object.entries({ ok: counts.failed === 0, ...counts })) {
    if (reply[key] !== value) throw new Error(`Batch reports ${key} ${reply[key]}, expected ${value}: ${JSON.stringify(reply).slice(0, 1000)}`);
  }
  if (path.resolve(reply.outputDir) !== path.resolve(outputDir)) throw new Error(`outputDir is ${reply.outputDir}.`);
  if (!reply.manifestPath || !existsSync(reply.manifestPath)) throw new Error(`No manifest at ${reply.manifestPath}.`);
}

// Every WAV under a folder, checked for sound, with what a rewrite would change.
async function savedWavs(dir) {
  const found = new Map();
  for (const file of (await listFiles(dir)).filter((name) => name.endsWith(".wav"))) {
    const full = path.join(dir, file);
    const bytes = await readFile(full);
    if (!(parseWav(bytes).sampleCount > 0)) throw new Error(`${file} holds no audio.`);
    found.set(file, { mtimeMs: (await stat(full)).mtimeMs, sha256: sha256Hex(bytes) });
  }
  return found;
}

async function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(path.join(dir, entry.name), rel)));
    else out.push(rel);
  }
  return out;
}

async function dirBytes(dir) {
  let total = 0;
  for (const file of await listFiles(dir).catch(() => [])) {
    total += (await stat(path.join(dir, file)).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function readNetLog(file) {
  const text = await readFile(file, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function markdownSummary() {
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const entry of report.checks) counts[entry.status]++;
  const env = report.environment;
  const lines = [
    `### tooldrawer ${report.package.version ?? "?"} on ${env.platform}-${env.arch}, Node ${env.node.slice(1)}: ${report.result === "pass" ? "passed" : "FAILED"}`,
    "",
    `${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped. Tarball ${report.package.tarballBytes ?? "?"} bytes, ${report.package.fileCount ?? "?"} files.`,
    "",
  ];
  const failures = report.checks.filter((entry) => entry.status === "fail");
  if (failures.length) {
    lines.push("| Failed check | Reason |", "| --- | --- |");
    for (const entry of failures) lines.push(`| ${entry.name} | ${String(entry.error).split("\n")[0].replace(/\|/g, "\\|").slice(0, 300)} |`);
    lines.push("");
  }
  if (report.perf.length) {
    lines.push("| Timing | Value | Budget |", "| --- | --- | --- |");
    for (const entry of report.perf) {
      const unit = entry.key.endsWith(".rtf") ? "× real time" : " ms";
      lines.push(`| ${entry.key} | ${entry.value}${unit} | ${entry.budget === null ? "—" : entry.budget + unit}${entry.ok ? "" : " (over)"} |`);
    }
    lines.push("");
  }
  if (report.downloads.length) {
    lines.push("| Prepare (fresh cache) | Bytes added to cache | Time | MB/s |", "| --- | --- | --- | --- |");
    for (const entry of report.downloads) lines.push(`| ${entry.tool} | ${entry.bytes} | ${entry.ms} ms | ${entry.mbPerSec} |`);
    lines.push("");
  }
  if (report.warnings.length) lines.push("Warnings:", ...report.warnings.map((warning) => `- ${warning}`), "");
  return lines.join("\n");
}

async function finish() {
  const end = readGitState(REPO_ROOT);
  if (end.dirty || end.commit !== report.git.commit) report.git.dirty = true;
  const defaultReport = path.join(REPO_ROOT, "dist", "local-package", `report-${process.platform}-${process.arch}.json`);
  const reportPath = path.resolve(options.report ?? defaultReport);
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  // Score records (docs/agent-loop.md) for the checkout this ran in, pass or fail.
  try {
    const { fromLocalPackage } = await import("./loop/collect.mjs");
    const { writeGateScores } = await import("./loop/gate-scores.mjs");
    writeGateScores("local-package", fromLocalPackage(report, { git: report.git }), { log });
  } catch (error) {
    log(`Scores not written: ${error.message}`);
    failed = true;
  }
  const summary = markdownSummary();
  log(`\n${summary}`);
  log(`Report: ${reportPath}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n").catch(() => {});
  if (work && !options.keep && !failed && !options["work-dir"]) {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  } else if (work) {
    log(`Scratch directory kept: ${work}`);
  }
}
