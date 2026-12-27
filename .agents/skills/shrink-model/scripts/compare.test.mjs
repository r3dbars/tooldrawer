import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { identify } from "./compare.mjs";
import { pack } from "./tdk.mjs";
import { split, lockSelection } from "./sweep.mjs";
import { finish, metrics } from "./evaluate.mjs";
import { select } from "./judge.mjs";

const CLEANUP = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

function pythonEnv(baseEnv = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && key.toUpperCase() !== "PYTHONDONTWRITEBYTECODE") env[key] = value;
  }
  env.PYTHONDONTWRITEBYTECODE = "1";
  return env;
}

function findPython3() {
  const candidates = process.platform === "win32"
    ? [["py", ["-3"]], ["python", []], ["python3", []]]
    : [["python3", []], ["python", []]];
  const env = pythonEnv();
  for (const [cmd, prefix] of candidates) {
    const probe = spawnSync(cmd, [...prefix, "-B", "-c", "import sys; print(sys.version_info[0])"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
      windowsHide: true,
      env,
    });
    if (!probe.error && probe.signal === null && probe.status === 0 && (probe.stdout ?? "").trim() === "3") {
      return { cmd, prefix };
    }
  }
  return null;
}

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
  t.after(() => rmSync(dir, CLEANUP));
  const local = join(dir, "data");
  const request = join(dir, "request.json");
  const bytes = Buffer.alloc(8192, 17);
  writeFileSync(local, bytes);
  const input = { model: "example/test", file: "data", task: "test", devices: ["iphone"], local };
  function run(code) {
    writeFileSync(request, JSON.stringify(input));
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "compare.mjs"), request], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      windowsHide: true,
    });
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

test("rejects reencoded confirmation overlap", async t => {
  const { createRequire } = await import("node:module");
  const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
  const dir = mkdtempSync(join(tmpdir(), "split-"));
  t.after(() => rmSync(dir, CLEANUP));
  const files = ["red", "blue", "red"].map((_, i) => join(dir, i + ".png"));
  for (const [i,path] of files.entries()) {
    await sharp({ create: { width: 20, height: 20, channels: 3, background: i === 1 ? "blue" : "red" } })
      .png({ compressionLevel: i }).toFile(path);
  }
  await assert.rejects(split({ calibration: [files[0]], fixtures: [files[1]], confirmation: [files[2]] }), /Repeated pixels/);
});

test("sweep and direct builder require separate permission", async () => {
  const { sweep } = await import("./sweep.mjs");
  await assert.rejects(sweep({ sweep: true }), /opt-in/);
  const py = findPython3();
  assert.ok(py, "Python 3 interpreter is required to verify build.py opt-in guard");
  const result = spawnSync(py.cmd, [...py.prefix, "-B", join(import.meta.dirname, "build.py")], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
    windowsHide: true,
    env: pythonEnv(),
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null, "build.py exited via signal");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr ?? "", /opt-in/);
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

test("100-byte baseline retains 65-byte Brotli ahead of altered 80-byte GPTQ with matching PNG", () => {
  const outputs = [{ sha256: "same" }];
  const br = { variant: "br6", kind: "transport", downloadBytes: 65, decodedSha256: "original" };
  const changed = { variant: "gptq", downloadBytes: 80, sha256: "changed", outputs };
  const report = { baseline: { downloadBytes: 100, sha256: "original", outputs },
    deviceGates: {}, limitations: [], candidates: [br, changed] };
  finish(report);
  assert.deepEqual(report.shortlist, ["br6"]);
  assert.equal(changed.exactOutput, true);
  assert.equal(changed.status, "review");
  br.decodedSha256 = "wrong";
  assert.throws(() => finish(report), /pin mismatch/);
});

test("target ranking rejects one boundary regression despite better mean quality", () => {
  const row = (variant, downloadBytes, edgeMae) => ({ variant, downloadBytes,
    pairs: [{ newlyMissing: 0, newlyExtra: 0, iou: 1, mae: 0, edgeMae, probes: [] }] });
  assert.deepEqual(select([row("baseline",80,.02),row("mixed",50,.01),
    row("gptq",40,.03),row("lazy",0,0)]),["mixed"]);
});

test("target ranking never hides a lost expected detail", () => {
  const pair = pass => ({ newlyMissing: 0, newlyExtra: 0, iou: .99, mae: .01, edgeMae: .01, probes: [{ pass }] });
  const rows = [
    { variant: "baseline", downloadBytes: 40, pairs: [pair(true),pair(true)] },
    { variant: "mixed", downloadBytes: 30, pairs: [pair(true),pair(false)] },
  ];
  assert.deepEqual(select(rows), []);
});

test("confirmation cannot switch to the runner-up after selection", t => {
  const dir = mkdtempSync(join(tmpdir(), "locked-"));
  t.after(() => rmSync(dir, CLEANUP));
  const researchShortlist = ["gptq", "mixed"];
  const candidates = researchShortlist.map(variant => ({ variant, outputs: [{}], sha256: "model", packedSha256: "transfer" }));
  const report = { candidates, groundTruth: { researchShortlist } };
  assert.equal(lockSelection(report, dir).variant, "gptq");
  researchShortlist.reverse();
  assert.throws(() => lockSelection(report, dir), { code: "EEXIST" });
});
