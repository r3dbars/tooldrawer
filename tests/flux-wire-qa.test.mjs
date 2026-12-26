import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkStorage, classify, meter } from "../scripts/flux-wire-qa.mjs";

const origin = "http://127.0.0.1:60948";
const command = fileURLToPath(new URL("../scripts/flux-wire-qa.mjs", import.meta.url));
test("offline by default, including with a base, and refuses unsafe runs before importing Chrome", () => {
  const invoke = (...args) => spawnSync(process.execPath, [command, ...args], { encoding: "utf8" });
  for (const args of [[], ["--base", origin]]) {
    const result = invoke(...args);
    assert.equal(result.status, 0);
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.stage, "plan");
    assert.ok(plan.total > 0 && plan.parts > plan.pause);
  }
  for (const args of [[], ["--base", "https://example.com"], ["--base", origin, "--profile", "/"]])
    assert.equal(invoke("--run", ...args).status, 2);
  assert.match(invoke("--help").stdout, /--run/);
});

test("only local model traffic is measured, no event forwarding or prompt leaks", () => {
  const kind = (path, body, headers = {}, redirect = null) => classify({
    url: () => new URL(path, origin).href, headers: () => headers, postData: () => body,
    method: () => body ? "POST" : "GET", redirectedFrom: () => redirect,
  }, origin);
  assert.equal(kind("/flux/files/tokenizer/tokenizer.json?part=0"), "model");
  assert.equal(kind("/flux/manifest.json"), "site");
  assert.equal(kind("/api/events", "{}"), "event");
  assert.equal(kind("/api/events", "fluxprivate6821"), "block");
  assert.equal(kind("/?q=fluxprivate6821"), "block");
  assert.equal(kind("/", null, { custom: "FLUXPRIVATE6821" }), "block");
  assert.equal(kind("/", null, { range: "bytes=0-1" }), "block");
  assert.equal(kind("/", null, {}, {}), "block");
  assert.equal(kind("https://example.com/model"), "block");
  assert.equal(kind("/upload", "data"), "block");
});

test("encoded body accounting survives resume and rejects duplicate, missing or excessive traffic", () => {
  const wire = meter(2, 800);
  wire.start("a");
  assert.throws(() => wire.snapshot(1));
  assert.throws(() => wire.finish(0));
  wire.finish(300);
  assert.deepEqual(wire.snapshot(1), { parts: 1, encodedBytes: 300 });
  assert.throws(() => wire.start("a"));
  wire.start("b");
  wire.finish(200);
  assert.deepEqual(wire.snapshot(2), { parts: 2, encodedBytes: 500 });
  assert.throws(() => wire.start("c"));
  assert.throws(() => wire.finish(1));
  const excess = meter(1, 10);
  excess.start("a");
  assert.throws(() => excess.finish(1000000));
});

test("independent OPFS check accepts an intact prefix and short tail, rejects altered or truncated bytes", async () => {
  const hash = bytes => createHash("sha256").update(bytes).digest("base64");
  const first = Buffer.alloc(4194304, 19), tail = Buffer.from("end");
  const pin = { bytes: first.length + tail.length, parts: [hash(first), hash(tail)], sha256: "synthetic" };
  const check = (chunks, partial = false) => checkStorage({ revision: "test", files: { model: pin }, partial }, {
    getDirectory: () => ({ getDirectoryHandle(name) {
      assert.equal(name, "klein-test");
      return { getFileHandle(key) {
        assert.equal(key, pin.sha256);
        return { getFile: () => new Blob(chunks) };
      } };
    } }),
  });
  assert.deepEqual(await check([first], true), { verifiedBytes: first.length, parts: 1 });
  assert.deepEqual(await check([first, tail]), { verifiedBytes: pin.bytes, parts: 2 });
  await assert.rejects(check([first]), /size/);
  await assert.rejects(check([first, "bad"]), /block/);
  await assert.rejects(check([first.subarray(1)], true), /block/);
  await assert.rejects(check([first, tail, "x"], true), /size/);
});
