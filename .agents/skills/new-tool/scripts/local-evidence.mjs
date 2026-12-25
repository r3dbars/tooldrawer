// The runner, resume and read-only review use the same request and file checks.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { contentKey, exportExtension, fingerprint } from "./evidence.mjs";

const read = path => JSON.parse(readFileSync(path, "utf8"));

export function localRequest(id, c, commit) {
  const request = {
    id, commit: commit || null, scorer: c.scorer || null,
    input: fingerprint(resolve(c.input)), expected: fingerprint(resolve(c.expected)),
    companion: c.companion ? { option: c.option, ...fingerprint(resolve(c.companion)) } : null,
    modelOff: c.scorer ? fingerprint(resolve(c.modelOff)) : null,
    adapter: fingerprint(resolve("packages/tooldrawer/src/tools/" + id + ".mjs")).sha256,
  };
  if (!c.scorer) {
    const result = contentKey(request.expected);
    assert.notEqual(result, contentKey(request.input), "Pass-through input");
    if (request.companion) assert.notEqual(result, contentKey(request.companion), "Copied companion");
  }
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

export function checkBatchSummary(summary) {
  const { ok, total, succeeded, failed, skipped, omitted, error } = summary;
  assert(ok === true && total === 1 && succeeded === 1 && failed === 0 && skipped === 0 && !omitted && !error,
    "Require one fresh, successful batch result");
}

export function batchExport(dir, id, input, extension) {
  const manifest = read(join(dir, "tooldrawer-batch.json"));
  assert(manifest.kind === "tooldrawer-batch" && manifest.state === "finished", "Incomplete batch");
  checkBatchSummary(manifest.summary);
  assert.deepEqual(manifest.steps, [id], "Wrong batch step");
  assert.equal(manifest.items.length, 1);
  const [item] = manifest.items;
  assert(item.status === "succeeded" && item.skipped === false && item.inputPath === resolve(input), "Wrong batch input or status");
  assert.equal(item.outputs.length, 1);
  const [saved] = item.outputs;
  const name = basename(saved.path);
  assert(saved.tool === id && saved.path === join(dir, name), "Wrong batch tool or path");
  if (extension !== undefined) assert.equal(extname(name), extension, "Wrong batch export extension");
  const file = fingerprint(saved.path);
  assert.equal(file.path, saved.path, "Redirected batch output");
  assert(saved.sha256 === file.sha256 && saved.bytes === file.bytes, "Batch export changed");
  const record = manifest.checkpoints[name];
  assert(record?.tool === id && record.itemDone === true, "Incomplete batch checkpoint");
  const source = fingerprint(resolve(input));
  assert.deepEqual(record.input, { path: resolve(input), bytes: source.bytes, sha256: source.sha256 }, "Stale batch input");
  assert.deepEqual(record.output, { bytes: file.bytes, sha256: file.sha256 }, "Stale batch output");
  return file;
}

export function verifyLocal(dir, id, c, commit, proof) {
  const requestKey = localRequest(id, c, commit);
  assert.equal(basename(dir), "proof-" + requestKey.slice(0, 12), "Wrong proof directory");
  assert(proof.id === id && proof.requestKey === requestKey, "Stale local proof");
  const checkpoint = read(join(dir, "checkpoint.json"));
  assert.equal(checkpoint.requestKey, requestKey, "Stale checkpoint");
  const files = ["cli", "stdio", "batch"].map(surface => {
    const path = join(dir, surface + exportExtension(c));
    const actual = surface === "batch" ? batchExport(join(dir, "batch"), id, c.input, exportExtension(c)) : fingerprint(path);
    if (surface !== "batch") assert.equal(actual.path, path, "Redirected local export");
    assert.equal(proof[surface], actual.path, "Redirected local proof");
    assert.deepEqual(checkpoint.surfaces[surface], actual, "Stale surface checkpoint");
    assert.deepEqual(proof.surfaces[surface], actual, "Stale local export");
    return actual;
  });
  assert(proof.bytes === files[0].bytes && proof.sha256 === files[0].sha256, "Wrong CLI receipt");
  const keys = [...files, fingerprint(resolve(c.input)), fingerprint(resolve(c.expected))].map(f => f.key);
  assert.equal(new Set(keys).size, keys.length, "Reused local evidence");
}
