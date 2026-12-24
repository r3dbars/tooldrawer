// Check deterministic file outputs with an independent expected file.
// node prove-local.mjs id input expected externalDirectory
import { createRequire } from "node:module";
import { fingerprint, imageScore } from "./evidence.mjs";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const [id, input, expected, dir, option, companion, ...rest] = process.argv.slice(2);
const usage = "node prove-local.mjs id input expected externalDirectory [--option file] (offline, exact file comparison)";
if (id === "--help") { console.log(usage); process.exit(0); }
if (option && (!/^--[a-z]+(-[a-z]+)*$/.test(option) || !companion)) throw Error(usage);
const flags = option ? [option, resolve(companion)] : [];
const settings = option ? { [option.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) + "Path"]: resolve(companion) } : {};
if (!dir || rest.length || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || !extname(expected)
    || resolve(dir).startsWith(process.cwd()) || resolve(input) === resolve(expected)) throw Error(usage);
const sdk = createRequire(resolve("packages/tooldrawer/package.json"));
const { Client } = sdk("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = sdk("@modelcontextprotocol/sdk/client/stdio.js");
const bin = resolve("packages/tooldrawer/bin/tooldrawer.mjs");
const reference = readFileSync(expected);
assert(reference.length);
const sha256 = createHash("sha256").update(reference).digest("hex");
const output = mkdtempSync(join(resolve(dir), "proof-"));
const path = surface => join(output, surface + extname(expected));
const audit = () => ({ ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10) });
const proof = { id, sha256, bytes: reference.length };
const scorer = process.env.TD_TRIAL_SCORER;
function check(surface, receipt) {
  assert.equal(receipt.path, path(surface));
  if (scorer) {
    const actual = fingerprint(receipt.path);
    assert.equal(receipt.bytes, actual.bytes);
    assert.equal(receipt.sha256, actual.sha256);
    if (surface === "cli") Object.assign(proof, { bytes: actual.bytes, sha256: actual.sha256 });
    proof[surface] = receipt.path;
    return;
  }
  assert.equal(receipt.bytes, reference.length);
  assert.equal(receipt.sha256, sha256);
  assert(readFileSync(receipt.path).equals(reference), "Saved file differs from expected output");
  proof[surface] = receipt.path;
}
function cli(...args) {
  return JSON.parse(execFileSync(process.execPath, [bin, ...args, ...flags, "--offline", "--json"], { env: audit(), encoding: "utf8" }));
}
check("cli", cli(id, resolve(input), "-o", path("cli")));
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
const batch = cli("batch", resolve(input), "--steps", id, "-o", join(output, "batch"));
assert.equal(batch.succeeded, 1);
const saved = JSON.parse(readFileSync(batch.manifestPath, "utf8")).items[0].outputs[0];
if (scorer) {
  assert.equal(saved.sha256, fingerprint(saved.path).sha256);
  imageScore({ scorer, input, expected, modelOff: process.env.TD_TRIAL_MODEL_OFF }, proof.cli, proof.stdio, saved.path);
} else {
  assert.equal(saved.sha256, sha256);
  assert(readFileSync(saved.path).equals(reference));
}
proof.batch = saved.path;
writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
console.log(output);
