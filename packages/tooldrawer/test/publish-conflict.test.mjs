import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { publishNew } from "../src/core/io.mjs";

test("a file made at the moment of saving is kept, and the message names it", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-publish-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tmp = join(dir, "new.tmp"), target = join(dir, "result.png");
  await writeFile(tmp, "ours");
  await writeFile(target, "theirs");
  await assert.rejects(publishNew(tmp, target, undefined, path => Error("in the way: " + path)), { message: "in the way: " + target });
  await assert.rejects(publishNew(tmp, target), /already exists/);
  assert.equal(await readFile(target, "utf8"), "theirs");
});
