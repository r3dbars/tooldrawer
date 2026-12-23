import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { cutout } from "../src/tools/cutout.mjs";
import { runBatch } from "../src/core/batch.mjs";

test("a pale tile keeps its interior on a matching background, even when resumed", async t => {
  const root = await mkdtemp(join(tmpdir(), "td-tile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputPath = join(root, "tile.png");
  const data = Buffer.alloc(7 * 7 * 3, 255);
  const save = () => sharp(data, { raw: { width: 7, height: 7, channels: 3 } }).png().toFile(inputPath);
  await save();
  await assert.rejects(cutout({ inputPath, solidBackground: true, offline: true }), /outline/);
  for (let y = 1; y <= 5; y++) for (let x = 1; x <= 5; x++) {
    if (x === 1 || x === 5 || y === 1 || y === 5) data.fill(200, (y*7+x)*3, (y*7+x+1)*3);
  }
  await save();
  const args = { inputs: [inputPath], steps: ["cutout"], outputDir: join(root, "out"), solidBackground: true, offline: true };
  const result = await runBatch(args);
  assert.equal(result.succeeded, 1);
  assert.equal((await runBatch(args)).skipped, 1);
  const [output] = JSON.parse(await readFile(result.manifestPath)).items[0].outputs;
  assert.equal(output.facts.width, 7);
  const alpha = await sharp(output.path).extractChannel(3).raw().toBuffer();
  for (const [i, value] of alpha.entries()) {
    const border = i < 7 || i >= 42 || i % 7 === 0 || i % 7 === 6;
    assert.equal(value, border ? 0 : 255);
  }
  data[0] = 0;
  await save();
  await assert.rejects(cutout({ inputPath, solidBackground: true, offline: true }), /corners/);
});
