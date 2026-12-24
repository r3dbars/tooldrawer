// Check deterministic file outputs with an independent expected file.
// node prove-local.mjs id input expected externalDirectory
import { createRequire } from "node:module";
import { fingerprint, imageScore } from "./evidence.mjs";
import { createHash, randomUUID } from "node:crypto";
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
const usage = "node prove-local.mjs id input expected externalDirectory [--option file] (offline, exact file comparison)";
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
const reference = readFileSync(expected);
assert(reference.length);
const sha256 = createHash("sha256").update(reference).digest("hex");
const scorer = process.env.TD_TRIAL_SCORER;

// Bind per-surface checkpoints to the exact inputs, expected output, adapter bytes and commit.
const adapterPath = resolve("packages/tooldrawer/src/tools/" + id + ".mjs");
const adapterSha256 = existsSync(adapterPath) ? createHash("sha256").update(readFileSync(adapterPath)).digest("hex") : null;
const inputFp = fingerprint(resolve(input));
const expectedFp = fingerprint(resolve(expected));
const companionFp = companion ? { option, ...fingerprint(resolve(companion)) } : null;
const modelOffFp = scorer && process.env.TD_TRIAL_MODEL_OFF ? fingerprint(resolve(process.env.TD_TRIAL_MODEL_OFF)) : null;
const requestKey = createHash("sha256").update(JSON.stringify({
  id,
  input: { bytes: inputFp.bytes, sha256: inputFp.sha256 },
  expected: { bytes: expectedFp.bytes, sha256: expectedFp.sha256 },
  companion: companionFp ? { option: companionFp.option, bytes: companionFp.bytes, sha256: companionFp.sha256 } : null,
  scorer: scorer || null,
  modelOff: modelOffFp ? { bytes: modelOffFp.bytes, sha256: modelOffFp.sha256 } : null,
  commit: process.env.TD_TRIAL_COMMIT || null,
  adapterSha256,
})).digest("hex");

const output = join(resolve(dir), "proof-" + requestKey.slice(0, 12));
mkdirSync(output, { recursive: true });
const path = surface => join(output, surface + extname(expected));
const audit = () => ({ ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10) });
const proof = { id, sha256, bytes: reference.length };

const cpPath = join(output, "checkpoint.json");
const existingCp = readJsonSafe(cpPath);
const checkpoint = existingCp?.requestKey === requestKey && existingCp.surfaces && typeof existingCp.surfaces === "object"
  ? existingCp
  : { requestKey, surfaces: {} };

function saveCheckpoint(surface, savedPath, actual) {
  checkpoint.surfaces[surface] = { path: savedPath, bytes: actual.bytes, sha256: actual.sha256 };
  atomicWriteJson(cpPath, checkpoint);
}

function reusableSurface(surface, expectedPath) {
  const saved = checkpoint.surfaces[surface];
  if (!saved || (expectedPath && saved.path !== expectedPath) || !existsSync(saved.path)) return null;
  try {
    const actual = fingerprint(saved.path);
    if (actual.bytes !== saved.bytes || actual.sha256 !== saved.sha256) return null;
    if (!scorer) {
      if (actual.bytes !== reference.length || actual.sha256 !== sha256) return null;
      if (!readFileSync(saved.path).equals(reference)) return null;
    }
    return { path: saved.path, actual };
  } catch {
    return null;
  }
}

function check(surface, receipt) {
  assert.equal(receipt.path, path(surface));
  const actual = fingerprint(receipt.path);
  if (scorer) {
    assert.equal(receipt.bytes, actual.bytes);
    assert.equal(receipt.sha256, actual.sha256);
    if (surface === "cli") Object.assign(proof, { bytes: actual.bytes, sha256: actual.sha256 });
    proof[surface] = receipt.path;
    saveCheckpoint(surface, receipt.path, actual);
    return;
  }
  assert.equal(receipt.bytes, reference.length);
  assert.equal(receipt.sha256, sha256);
  assert(readFileSync(receipt.path).equals(reference), "Saved file differs from expected output");
  proof[surface] = receipt.path;
  saveCheckpoint(surface, receipt.path, actual);
}

function cli(...args) {
  return JSON.parse(execFileSync(process.execPath, [bin, ...args, ...flags, "--offline", "--json"], { env: audit(), encoding: "utf8" }));
}

const cachedCli = reusableSurface("cli", path("cli"));
if (cachedCli) {
  if (scorer) Object.assign(proof, { bytes: cachedCli.actual.bytes, sha256: cachedCli.actual.sha256 });
  proof.cli = cachedCli.path;
} else {
  rmSync(path("cli"), { force: true });
  check("cli", cli(id, resolve(input), "-o", path("cli")));
}

const cachedStdio = reusableSurface("stdio", path("stdio"));
if (cachedStdio) {
  proof.stdio = cachedStdio.path;
} else {
  rmSync(path("stdio"), { force: true });
  const client = new Client({ name: "local-proof", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env: audit() }));
    const name = id.replaceAll("-", "_");
    assert((await client.listTools()).tools.some(t => t.name === name));
    const result = await client.callTool({ name, arguments: {
      ...settings, inputPath: resolve(input), outputPath: path("stdio"), offline: true,
    } }, undefined, { timeout: 300000 });
    assert(!result.isError, "Local MCP failed");
    check("stdio", result.structuredContent);
  } finally { await client.close(); }
}

const cachedBatch = reusableSurface("batch", null);
if (cachedBatch) {
  if (scorer) {
    imageScore({ scorer, input, expected, modelOff: process.env.TD_TRIAL_MODEL_OFF }, proof.cli, proof.stdio, cachedBatch.path);
  }
  proof.batch = cachedBatch.path;
} else {
  const batchOut = join(output, "batch");
  rmSync(batchOut, { recursive: true, force: true });
  const batch = cli("batch", resolve(input), "--steps", id, "-o", batchOut);
  assert.equal(batch.succeeded, 1);
  const saved = JSON.parse(readFileSync(batch.manifestPath, "utf8")).items[0].outputs[0];
  const actual = fingerprint(saved.path);
  if (scorer) {
    assert.equal(saved.sha256, actual.sha256);
    imageScore({ scorer, input, expected, modelOff: process.env.TD_TRIAL_MODEL_OFF }, proof.cli, proof.stdio, saved.path);
  } else {
    assert.equal(saved.sha256, sha256);
    assert(readFileSync(saved.path).equals(reference));
  }
  saveCheckpoint("batch", saved.path, actual);
  proof.batch = saved.path;
}

atomicWriteJson(join(output, "proof.json"), proof);
console.log(output);
