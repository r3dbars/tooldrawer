import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addCaptions } from "../src/tools/edit-video.mjs";
import { drawCaptions } from "../src/core/caption-render.mjs";

test("touching caption cues switch directly while real gaps still clear the picture", async t => {
  const dir = await mkdtemp(join(tmpdir(), "caption-boundary-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function render(end) {
    const words = [{ text: "Go!", start: 1, end }, { text: "?!", start: 2, end: 2.84 }];
    await drawCaptions(dir, words, { style: "solo", color: "#00ff00" },
      { width: 320, height: 180 }, 3.5, new AbortController().signal, () => {});
    const manifest = await readFile(join(dir, "frames.txt"), "utf8");
    const durations = [...manifest.matchAll(/^duration (.+)$/gm)].map(m => Number(m[1]));
    const images = await Promise.all(durations.map((_, i) => readFile(join(dir, i + ".png"))));
    return { durations, images };
  }
  const exact = await render(1.84);
  assert.deepEqual(exact.durations, [1, 1, 1, 0.5]);
  assert.ok(!exact.images[2].equals(exact.images[0]));
  // 1 + 0.84 + the 160 ms hold ends just shy of 2 in floating point.
  const computed = await render(1 + 0.84);
  assert.deepEqual(computed.durations, exact.durations);
  assert.deepEqual(computed.images, exact.images);
  for (const gap of [0.04, 0.000001]) {
    const separated = await render(1.84 - gap);
    assert.deepEqual(separated.durations, [1, 1 - gap, gap, 1, 0.5]);
    assert.ok(separated.images[2].equals(exact.images[0]));
    assert.ok(separated.images[3].equals(exact.images[2]));
  }
});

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
  await assert.rejects(addCaptions({ ...args, previewStart: 0.1 }), /preview/);
  await assert.rejects(addCaptions({ ...args, previewDuration: 0 }), /preview/);
  await assert.rejects(addCaptions({ ...args, maxWords: 0 }), /maxWords/);
  await assert.rejects(addCaptions({ ...args, font: ";;;" }), /font family/);
  await assert.rejects(addCaptions({ ...args, textColor: "gold" }), /hex color/);
  await assert.rejects(addCaptions({ ...args, position: "left" }), /position/);
  await writeFile(layoutPath, '[{"start":1,"end":0,"layout":"split"}]');
  await assert.rejects(addCaptions(args), { message: /ordered/, hint: /leave the layout file out/ });
  await writeFile(wordsPath, '[{"text":"Morning","start":2,"end":1}]');
  await assert.rejects(addCaptions(args), { message: /timed words/, hint: /text, start and end in seconds/ });
  const subtitles = join(dir, "timing.srt");
  await writeFile(subtitles, "1\nbad time\nMorning");
  await assert.rejects(addCaptions({ ...args, wordsPath: subtitles }), (error) => {
    assert.equal(error.code, "invalid_input");
    assert.match(error.hint, /00:00:01,000 --> 00:00:02,000/);
    assert.doesNotMatch(JSON.stringify(error), /timing\.srt|Morning|bad time/);
    return true;
  });
  await writeFile(wordsPath, "invalid JSON");
  await assert.rejects(addCaptions(args), /readable JSON/);
});

test("a damaged subtitle cannot replace a good export, even with overwrite", async t => {
  const dir = await mkdtemp(join(tmpdir(), "caption-bytes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "clip.mp4"), wordsPath = join(dir, "words.srt"), outputPath = join(dir, "saved.mp4");
  await writeFile(inputPath, "original");
  await writeFile(outputPath, "previous export");
  const cue = "1\n00:00:00,500 --> 00:00:01,500\nCafé";
  for (const bad of [Buffer.from(cue, "latin1"), Buffer.from("\uFEFF" + cue, "utf16le").subarray(0, -1)]) {
    await writeFile(wordsPath, bad);
    await assert.rejects(addCaptions({ inputPath, wordsPath, outputPath, overwrite: true, offline: true }),
      { code: "invalid_input", message: /UTF-8.*UTF-16/ });
    assert.equal(await readFile(inputPath, "utf8"), "original");
    assert.equal(await readFile(outputPath, "utf8"), "previous export");
    assert.deepEqual(await readFile(wordsPath), bad);
  }
});
