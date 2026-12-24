import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareMasks } from "./masks.mjs";

const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");

test("equal IoU can hide new omissions and background leaks", async t => {
  const dir = mkdtempSync(join(tmpdir(), "masks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  async function save(name, values, gray = false, width = 2) {
    const path = join(dir, name + ".png");
    const data = Buffer.from(gray ? values : values.flatMap(a => [0, 0, 0, a]));
    const image = sharp(data, { raw: { width, height: 4 / width, channels: gray ? 1 : 4 } });
    if (gray) image.toColourspace("b-w");
    await image.png().toFile(path);
    return path;
  }
  const truth = await save("truth", [0, 0, 255, 255], true);
  const a = await save("base", [255, 0, 255, 0]);
  const b = await save("trial", [0, 255, 0, 255]);
  const result = await compareMasks(truth, a, b);
  assert.equal(result.baseline.iou, 1 / 3);
  assert.equal(result.baseline.edgeMAE, 127.5);
  assert.deepEqual(result.paired, { newlyMissing: 1, newlyExtra: 1, edgeChange: 0, iouChange: 0 });
  await assert.rejects(compareMasks(a, a, b), /grayscale/);
  await assert.rejects(compareMasks(truth, a, await save("wrong", [0, 0, 255, 255], false, 4)));
  await assert.rejects(compareMasks(await save("empty", [0, 0, 0, 0], true), a, b), /foreground/);
});
