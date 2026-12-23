import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addCaptions } from "../src/tools/edit-video.mjs";

test("caption errors preserve the video and all supplied review files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "caption-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "clip.mp4"), wordsPath = join(dir, "words.json"), layoutPath = join(dir, "layout.json");
  const words = JSON.stringify([{ text: "Morning", start: 0, end: 1 }]);
  const layout = JSON.stringify([{ start: 0, end: 2, layout: "split" }]);
  await writeFile(inputPath, "original");
  await writeFile(wordsPath, words);
  await writeFile(layoutPath, layout);
  const args = { inputPath, wordsPath, layoutPath, offline: true };
  for (const outputPath of [inputPath, wordsPath, layoutPath]) {
    await assert.rejects(addCaptions({ ...args, outputPath, overwrite: true }), { code: "invalid_input" });
  }
  assert.equal(await readFile(inputPath, "utf8"), "original");
  assert.equal(await readFile(wordsPath, "utf8"), words);
  assert.equal(await readFile(layoutPath, "utf8"), layout);
  await assert.rejects(addCaptions({ ...args, style: "unknown" }), /style/);
  await assert.rejects(addCaptions({ ...args, color: "unknown" }), /color/);
  await writeFile(layoutPath, '[{"start":1,"end":0,"layout":"split"}]');
  await assert.rejects(addCaptions(args), /ordered/);
  await writeFile(wordsPath, "invalid JSON");
  await assert.rejects(addCaptions(args), /readable JSON/);
});
