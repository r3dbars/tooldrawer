import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { identify } from "./compare.mjs";
import { pack } from "./tdk.mjs";
import { split } from "./sweep.mjs";
import { finish, metrics } from "./evaluate.mjs";
import { select } from "./judge.mjs";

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


test("TDK1 crosses block boundaries with sparse and constant tensors", async () => {
  const bytes = Buffer.alloc(140000);
  for (let i = 3; i < 70003; i++) bytes[i] = (i * 4) & 255;
  const packed = await pack(bytes, [[3,70000],[70008,69000]]);
  assert.equal(packed.toString("ascii", 0, 4), "TDK1");
  assert(packed.length < bytes.length);
  await assert.rejects(pack(bytes, [[3,5],[7,4]]));
});

test("same calibration bytes cannot enter the evaluation set", () => {
  assert.throws(() => split({ calibration: [import.meta.filename], fixtures: [import.meta.filename] }), /Repeated/);
});

test("parity and correctness are separate", () => {
  const ref = Buffer.from([255,0,255,0]);
  const same = metrics(ref,ref,2,[[1,0,255]]);
  assert.equal(same.iou,1);
  assert.equal(same.probes[0].pass,false);
  const lost = metrics(ref,Buffer.from([255,0,0,0]),2,[]);
  assert.equal(lost.iou,.5);
  assert.equal(lost.mae,.25);
  assert.equal(lost.lostForegroundPixels,1);
});

test("no shortcut or altered PNG wins the exact shortlist", () => {
  const row = (variant, downloadBytes, sha256) => ({ variant, downloadBytes, outputs: [{ sha256 }] });
  const report = { baseline: row("baseline",80,"a"), deviceGates: {}, limitations: [],
    candidates: [row("lazy",0,"a"),row("distilled",1,"b"),row("mixed",50,"a"),row("tdk",40,"a")] };
  finish(report);
  assert.deepEqual(report.shortlist,["tdk","mixed"]);
  assert.equal(report.status,"review");
});


test("target ranking rejects one boundary regression despite better mean quality", () => {
  const row = (variant, downloadBytes, edgeMae) => ({ variant, downloadBytes,
    pairs: [{ iou: 1, mae: 0, edgeMae, probes: [] }] });
  assert.deepEqual(select([row("baseline",80,.02),row("mixed",50,.01),
    row("gptq",40,.03),row("lazy",0,0)]),["mixed"]);
});

test("target ranking never hides a lost expected detail", () => {
  const pair = pass => ({ iou: .99, mae: .01, edgeMae: .01, probes: [{ pass }] });
  const rows = [
    { variant: "baseline", downloadBytes: 40, pairs: [pair(true),pair(true)] },
    { variant: "mixed", downloadBytes: 30, pairs: [pair(true),pair(false)] },
  ];
  assert.deepEqual(select(rows), []);
});
