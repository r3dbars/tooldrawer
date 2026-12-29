import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runBatch } from "../src/core/batch.mjs";
import { collect } from "../src/core/diagnostics.mjs";
import { assertOutputPathAllowed } from "../src/core/io.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "validation-stage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "example.wav");
  await writeFile(file, "");
  return { dir, file };
}

test("an existing destination fails at output before inference", async t => {
  const { file } = await fixture(t);
  const { notes } = await collect(() => assertOutputPathAllowed(file));
  assert.equal(notes.row.err_code, "invalid_input");
  assert.equal(notes.stage, "output");
});

test("the batch keeps the empty input's stage after saving its manifest", async t => {
  const { dir, file } = await fixture(t);
  const { result, notes } = await collect(() => runBatch({
    inputs: [file], steps: ["clean-audio"], outputDir: join(dir, "out"), offline: true,
  }));
  assert.equal(result.firstFailure.reason, "empty_input");
  assert.equal(notes.row.err_code, "invalid_input");
  assert.equal(notes.stage, "input_read");
});
