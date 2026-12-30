import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { syncSharedFiles } from "../scripts/sync-cli-shared.mjs";

test("shared mirror rejects matching symlinks and linked parents", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "cli-shared-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = path.join(root, "LICENSE");
  const dir = path.join(root, "packages/tooldrawer");
  const dst = path.join(dir, "LICENSE");
  const check = () => syncSharedFiles({ root, check: true, only: ["LICENSE"] });
  await mkdir(dir, { recursive: true });
  await writeFile(src, "fixture");
  await writeFile(dst, "fixture");
  assert.equal((await check()).inSync, 1);
  await rm(dst);
  await symlink(src, dst, "file");
  await assert.rejects(check, /Symlink in shared file path/);
  await rm(dst);
  await writeFile(dst, "fixture");
  await rename(dir, `${dir}-real`);
  await symlink(`${dir}-real`, dir, "dir");
  await assert.rejects(check, /Symlink in shared file path/);
});
