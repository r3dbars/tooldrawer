// Check deterministic file outputs with an independent expected file.
// node prove-local.mjs id input expected externalDirectory
import { createRequire } from "node:module";
import { fingerprint, exportExtension, scoreEvidence } from "./evidence.mjs";
import { batchExport, checkBatchSummary, localRequest, verifyLocal } from "./local-evidence.mjs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import assert from "node:assert/strict";

const insideDir = (a, b) => a === b || a.startsWith(b + sep);
function canonicalPath(p) {
  const tail = [];
  let cur = resolve(p);
  while (!existsSync(cur) && dirname(cur) !== cur) {
    tail.unshift(basename(cur));
    cur = dirname(cur);
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur;
  return tail.length ? join(base, ...tail) : base;
}
function isInsideCheckout(dir) {
  const target = resolve(dir), cwd = resolve(process.cwd());
  if (insideDir(target, cwd)) return true;
  return insideDir(canonicalPath(target), canonicalPath(cwd));
}

function atomicWriteJson(filePath, data) {
  const target = resolve(filePath);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  let renamed = false;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
    renameSync(tmp, target);
    renamed = true;
  } finally {
    if (!renamed) rmSync(tmp, { force: true });
  }
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

const [id, input, expected, dir, option, companion, ...rest] = process.argv.slice(2);
const usage = "node prove-local.mjs id input expected externalDirectory [--option file] (offline, exact by default)";
if (id === "--help") { console.log(usage); process.exit(0); }
if (option && (!/^--[a-z]+(-[a-z]+)*$/.test(option) || !companion)) throw Error(usage);
const flags = option ? [option, resolve(companion)] : [];
const settings = option ? { [option.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) + "Path"]: resolve(companion) } : {};
if (!dir || rest.length || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || !extname(expected)
    || isInsideCheckout(dir) || resolve(input) === resolve(expected)) throw Error(usage);

const sdk = createRequire(resolve("packages/tooldrawer/package.json"));
const { Client } = sdk("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = sdk("@modelcontextprotocol/sdk/client/stdio.js");
const bin = resolve("packages/tooldrawer/bin/tooldrawer.mjs");
const reference = fingerprint(resolve(expected));
const scorer = process.env.TD_TRIAL_SCORER || undefined;
const trial = { input: resolve(input), expected: resolve(expected), option, companion, scorer, modelOff: process.env.TD_TRIAL_MODEL_OFF };
const commit = process.env.TD_TRIAL_COMMIT;
const requestKey = localRequest(id, trial, commit);
const output = join(canonicalPath(dir), "proof-" + requestKey.slice(0, 12));
mkdirSync(output, { recursive: true });
assert.equal(realpathSync(output), output, "Redirected proof directory");
const path = surface => join(output, surface + exportExtension(trial));
const audit = () => ({ ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10) });

const cpPath = join(output, "checkpoint.json");
const existingCp = readJsonSafe(cpPath);
const checkpoint = existingCp?.requestKey === requestKey && existingCp.surfaces && typeof existingCp.surfaces === "object" && !Array.isArray(existingCp.surfaces)
  ? existingCp
  : { requestKey, surfaces: {} };

const proof = { id, requestKey, surfaces: checkpoint.surfaces };
const batchOut = join(output, "batch");

function validate(surface, actual) {
  if (scorer) scoreEvidence(trial, ...new Set([proof.cli, actual.path].filter(Boolean)));
  else assert.equal(actual.sha256, reference.sha256, "Saved file differs from expected output");
  proof[surface] = actual.path;
  if (surface === "cli") Object.assign(proof, { bytes: actual.bytes, sha256: actual.sha256 });
}

function saveCheckpoint(surface, actual) {
  validate(surface, actual);
  checkpoint.surfaces[surface] = actual;
  atomicWriteJson(cpPath, checkpoint);
}

function reusableSurface(surface) {
  const saved = checkpoint.surfaces[surface];
  if (!saved) return false;
  try {
    const actual = surface === "batch" ? batchExport(batchOut, id, input, exportExtension(trial)) : fingerprint(path(surface));
    assert.deepEqual(saved, actual);
    validate(surface, actual);
    return true;
  } catch {
    return false;
  }
}

function check(surface, receipt) {
  assert(receipt.tool === id && receipt.inputPath === resolve(input) && !receipt.error &&
    (receipt.ok === undefined || receipt.ok === true) && (receipt.outputPath === undefined || receipt.outputPath === receipt.path),
    "Wrong local receipt");
  assert.equal(receipt.path, path(surface));
  const actual = fingerprint(receipt.path);
  assert.equal(receipt.bytes, actual.bytes);
  assert.equal(receipt.sha256, actual.sha256);
  saveCheckpoint(surface, actual);
}

function cli(...args) {
  return JSON.parse(execFileSync(process.execPath, [bin, ...args, ...flags, "--offline", "--json"], { env: audit(), encoding: "utf8" }));
}

if (!reusableSurface("cli")) {
  rmSync(path("cli"), { force: true });
  check("cli", cli(id, resolve(input), "-o", path("cli")));
}

if (!reusableSurface("stdio")) {
  rmSync(path("stdio"), { force: true });
  const client = new Client({ name: "local-proof", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env: audit() }));
    const name = id.replaceAll("-", "_");
    // Past MAX_DIRECT_LOCAL_TOOLS the server lists find_tool and run_tool instead of every tool.
    const listed = (await client.listTools()).tools.some(t => t.name === name);
    if (!listed) {
      const found = await client.callTool({ name: "find_tool", arguments: { query: name } });
      assert(found.structuredContent?.matches?.some(t => t.mcpName === name), name + " is neither listed nor found");
    }
    const result = await client.callTool({ name, arguments: {
      ...settings, inputPath: resolve(input), outputPath: path("stdio"), offline: true,
    } }, undefined, { timeout: 300000 });
    assert(!result.isError, "Local MCP failed");
    check("stdio", result.structuredContent);
  } finally { await client.close(); }
}

if (!reusableSurface("batch")) {
  rmSync(batchOut, { recursive: true, force: true });
  const batch = cli("batch", resolve(input), "--steps", id, "-o", batchOut);
  checkBatchSummary(batch);
  assert.equal(batch.outputDir, batchOut);
  assert.equal(batch.manifestPath, join(batchOut, "tooldrawer-batch.json"));
  saveCheckpoint("batch", batchExport(batchOut, id, input, exportExtension(trial)));
}

verifyLocal(output, id, trial, commit, proof);
if (scorer) scoreEvidence(trial, proof.cli, proof.stdio, proof.batch);
atomicWriteJson(join(output, "proof.json"), proof);
console.log(output);
