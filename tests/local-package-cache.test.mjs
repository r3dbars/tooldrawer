// Exercise scratch setup only. A missing tarball stops verification before npm or model downloads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const verifier = fileURLToPath(new URL("../scripts/verify-local-package.mjs", import.meta.url));

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "td-verifier-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, "work");
  const run = () => spawnSync(process.execPath, [verifier, "--work-dir", work, "--tarball", join(root, "missing.tgz"),
    "--report", join(root, "report.json")], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: "", TOOLDRAWER_SCORES_DIR: join(root, "scores"), TOOLDRAWER_LOOP_HOME: root },
  });
  return { root, work, run };
}

for (const linked of ["work", "cache"]) test(`package verifier refuses a linked ${linked} directory before setup`, async t => {
  const { root, work, run } = await scratch(t);
  const target = join(root, "dist", "qa-models");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "sentinel"), "keep");
  if (linked === "cache") await mkdir(work);
  const link = linked === "work" ? work : join(work, "cache");
  await symlink(target, link, "junction");
  const result = run();
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Choose a new --work-dir/);
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.deepEqual(await readdir(target), ["sentinel"]);
  assert.equal(await readFile(join(target, "sentinel"), "utf8"), "keep");
  if (linked === "cache") assert.deepEqual(await readdir(work), ["cache"]);
});

test("package verifier creates its own cache and refuses to reuse it", async t => {
  const { work, run } = await scratch(t);
  const first = run();
  assert.equal(first.status, 1, first.stderr);
  assert.match(first.stderr, /copy the given tarball failed/);
  assert.ok((await lstat(join(work, "cache"))).isDirectory());
  const again = run();
  assert.equal(again.status, 2, again.stderr);
});
