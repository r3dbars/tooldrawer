import assert from "node:assert/strict";
import { mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { assertOutputPathAllowed, defaultOutputPath, writeOutputFile } from "../src/core/io.mjs";

test("a dangling destination fails preflight unless explicitly replaced", { skip: process.platform === "win32" && "creating symlinks requires Windows Developer Mode or elevated privileges" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-link-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "out.wav");
  await symlink("absent.wav", target);
  await assert.rejects(assertOutputPathAllowed(target), /already exists/);
  assert.equal(await readlink(target), "absent.wav");
  await writeOutputFile(target, "saved", { overwrite: true });
  assert.equal(await readFile(target, "utf8"), "saved");
  await assert.rejects(readFile(join(dir, "absent.wav")), { code: "ENOENT" });
});

test("generated names respect the portable byte limit even in a missing folder", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-name-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "Café" + "a".repeat(240) + ".wav");
  await writeFile(input, "source");
  const folder = join(dir, "new");
  const longer = join(dir, "旅".repeat(83) + ".wav");
  await writeFile(longer, "source");
  const shortened = defaultOutputPath(longer, "-clean.wav", folder);
  assert.match(basename(shortened), /^旅+-[0-9a-f]{12}-clean\.wav$/);
  assert.ok(Buffer.byteLength(basename(shortened)) <= 255);
  const target = defaultOutputPath(input, "-clean.wav", folder);
  assert.ok(Buffer.byteLength(basename(target)) <= 255);
  await writeOutputFile(target, "result");
  assert.equal(await readFile(target, "utf8"), "result");
  assert.equal(defaultOutputPath(input, "-clean.wav", folder), target);
  const alias = input.normalize("NFD");
  if (await readFile(alias, "utf8").catch(() => null) === "source") {
    assert.equal(defaultOutputPath(alias, "-clean.wav", folder), target);
  }
  await assert.rejects(assertOutputPathAllowed(join(dir, "旅".repeat(86))), /too long/);
});
