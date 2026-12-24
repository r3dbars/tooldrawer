import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { identify } from "./compare.mjs";

test("HF owner and revision must match the manifest", () => {
  const model = "https://huggingface.co/onnx-community/ormbg-ONNX";
  const { revision, name, asset } = identify({ model });
  assert(asset.gzip > 0);
  assert.equal(identify({ model: model + "/resolve/" + revision + "/" + name }).asset, asset);
  assert.equal(identify({ model: "other/ormbg-ONNX" }).asset, null);
  assert.equal(identify({ model, revision: "a".repeat(40) }).asset, null);
  assert.throws(() => identify({ model: model + "/tree/main", revision }));
  assert.throws(() => identify({ model: "https://example.org/ormbg-ONNX" }));
});

test("standalone screening fails closed and cannot certify a device", t => {
  const dir = mkdtempSync(join(tmpdir(), "shrink-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const local = join(dir, "data");
  const request = join(dir, "request.json");
  const bytes = Buffer.alloc(8192, 17);
  writeFileSync(local, bytes);
  const input = { model: "example/test", file: "data", task: "test", devices: ["iphone"], local };
  function run(code) {
    writeFileSync(request, JSON.stringify(input));
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "compare.mjs"), request], { encoding: "utf8" });
    assert.equal(result.status, code, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.equal(run(1).status, "blocked");
  input.revision = "b".repeat(40);
  input.sha256 = "0".repeat(64);
  assert.equal(run(1).candidates.length, 0);
  input.sha256 = createHash("sha256").update(bytes).digest("hex");
  const report = run(0);
  assert.equal(report.status, "review");
  assert.equal(report.deviceGates.iphone, "pending");
  assert.equal(report.candidates.length, 3);
  assert(report.candidates.every(c => c.exact && c.downloadBytes === null));
});
