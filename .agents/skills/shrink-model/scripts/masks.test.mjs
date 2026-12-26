import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { select, judge } from "./judge.mjs";
import { compareMasks, scoreMasks } from "./masks.mjs";

const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");

test("equal IoU can hide new omissions and background leaks", async t => {
  const dir = mkdtempSync(join(tmpdir(), "masks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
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
  assert.equal(result.baseline.edgeMAE, 0.5);
  assert.deepEqual(result.paired, { newlyMissing: 1, newlyExtra: 1, edgeChange: 0, iouChange: 0 });
  const rgba = await save("rgba", [0, 0, 255, 255]);
  assert.deepEqual((await compareMasks(rgba, a, b)).candidate, result.candidate);
  await assert.rejects(compareMasks(truth, a, await save("wrong", [0, 0, 255, 255], false, 4)));
  await assert.rejects(compareMasks(await save("empty", [0, 0, 0, 0], true), a, b), /foreground/);
});


test("removing two specks cannot pay for a missing pixel on a five-pixel strand", () => {
  for (const body of [0, 100]) {
    const image = () => ({ width: 20, height: 20, data: Buffer.alloc(400) });
    const truth = image(), base = image(), trial = image();
    for (const im of [truth,base,trial]) {
      im.data.fill(255, 0, body);
      for (let i = 0; i < 5; i++) im.data[105 + i*20] = 255;
    }
    base.data[106] = base.data[126] = 255;
    trial.data[185] = 0;
    const { baseline, candidate, paired } = scoreMasks(truth,base,trial);
    assert(candidate.iou > baseline.iou && candidate.edgeMAE < baseline.edgeMAE);
    assert.equal(paired.newlyMissing, 1);
    const row = (v, n, p) => ({ variant: v, downloadBytes: n,
      pairs: [{ ...paired, iou: p.iou, mae: p.alphaMAE, edgeMae: p.edgeMAE, probes: [] }] });
    const rows = [row("baseline",100,baseline),row("mixed",75,candidate)];
    if (!body) assert.throws(() => select(rows), /Baseline quality/);
    else {
      assert.deepEqual(select(rows), []);
      rows[0].pairs[0].probes.push({ pass: false });
      assert.throws(() => select(rows), /Baseline quality/);
    }
  }
});

test("saved PNG ranking rejects the thin loss on grayscale and RGBA targets", async t => {
  const dir = mkdtempSync(join(tmpdir(), "judge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { createHash } = await import("node:crypto");
  const { writeFileSync } = await import("node:fs");
  async function save(name, pixels, gray = false) {
    const path = join(dir, name + ".png");
    const image = sharp(Buffer.from(gray ? pixels : pixels.flatMap(a => [0,0,0,a])),
      { raw: { width: 20, height: 20, channels: gray ? 1 : 4 } });
    if (gray) image.toColourspace("b-w");
    const png = await image.png().toBuffer();
    writeFileSync(path, png);
    return { path, sha256: createHash("sha256").update(png).digest("hex") };
  }
  const truth = Array(400).fill(0).fill(255, 0, 100);
  for (let i = 0; i < 5; i++) truth[105+i*20] = 255;
  const base = truth.slice(), trial = truth.slice();
  base[106] = base[126] = 255;
  trial[185] = 0;
  const target = await save("expected", truth);
  const report = { baseline: { variant: "baseline", downloadBytes: 100, outputs: [await save("base",base)],
    quality: { pairs: [{ probes: [] }] } }, candidates: [
      { variant: "mixed", downloadBytes: 50, outputs: [await save("loss",trial)] },
      { variant: "gptq", downloadBytes: 80, outputs: [target] },
    ] };
  const rgba = await judge(report, [target.path]);
  const gray = await judge(report, [(await save("gray",truth,true)).path]);
  assert.deepEqual(rgba.rows, gray.rows);
  assert.deepEqual(gray.researchShortlist, ["gptq"]);
  assert.equal(gray.rows[1].pairs[0].newlyMissing, 1);
  report.baseline.quality.pairs[0].probes.push({ x: 6, y: 5, target: 0 });
  await assert.rejects(judge(report, [target.path]), /Baseline quality/);
});
