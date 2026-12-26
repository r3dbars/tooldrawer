import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { localSources } from "../scripts/flux-dev.mjs";
import { readJson } from "./helpers.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "flux-source-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const q4 = join(root, "q4"), q8 = join(root, "q8");
  return { compact: true, "q4-package": q4, "q8-package": q8 };
}

test("missing compact sources stop before probing Original unless explicitly allowed", async t => {
  const flags = fixture(t), read = t.mock.fn();
  for (const value of [undefined, false, "false"]) {
    await assert.rejects(localSources({ ...flags, "fallback-original": value }, read),
      /q4 and q8.*--fallback-original.*16 GB/);
  }
  assert.equal(read.mock.callCount(), 0);

  const allowed = { ...flags, "fallback-original": true };
  const result = await localSources(allowed, read);
  assert.equal(result.compact, null);
  assert.equal(result.original, true);
  assert.match(result.missing, /q4 and q8/);
  const { files } = readJson("public/flux/manifest.json");
  assert.deepEqual(read.mock.calls.map(c => c.arguments), Object.values(files).map(pin =>
    [pin, { start: 0, index: 0, size: Math.min(pin.bytes, 4194304) }]));

  const last = Object.values(files).at(-1);
  await assert.rejects(localSources(allowed, pin => {
    if (pin.sha256 === last.sha256) throw Error("Invalid cached model block");
  }), /Original also failed its cache check/);
});

test("a missing first package cannot hide a bad pin in the second or select Original", async t => {
  const flags = fixture(t), read = t.mock.fn();
  mkdirSync(flags["q8-package"]);
  writeFileSync(join(flags["q8-package"], "manifest.json"), "{}");
  await assert.rejects(localSources({ ...flags, "fallback-original": true }, read), /q8 manifest does not match its pin/);
  assert.equal(read.mock.callCount(), 0);
});

test("the private launcher refuses missing sources and incompatible modes before building", t => {
  const flags = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [
    "--permission", "--allow-fs-read=*", "scripts/flux-dev.mjs", ...args,
  ], {
    env: { ...process.env, HF_HUB_CACHE: flags["q4-package"], TOOLDRAWER_FLUX_ENCODER: flags["q8-package"] },
    encoding: "utf8", timeout: 10000,
  });
  const compact = ["--compact", "--q4-package", flags["q4-package"], "--q8-package", flags["q8-package"]];
  const strict = run(...compact);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /Missing local package files.*--fallback-original/);
  assert.ok(!strict.stderr.includes(flags["q4-package"]));
  assert.doesNotMatch(strict.stderr, /ENOENT|ERR_ACCESS_DENIED|hugging-face/);
  const denied = run(...compact, "--fallback-original", "--check-sources");
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /Original also failed/);
  const empty = run("--check-sources");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Original failed its local cache check/);
  assert.equal(run("--fallback-original").status, 2);
  for (const option of ["--beta", "--hugging-face", "--packed"])
    assert.equal(run(...compact, "--fallback-original", option).status, 2);
});
