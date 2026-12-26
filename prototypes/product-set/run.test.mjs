import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { productSet } from "./run.mjs";
import { seeThrough } from "./see-through.mjs";

const SIDE = 48;
// A solid square with clear space around it. `inside` sets one 12 px patch in the middle.
function subject(color = [200, 40, 30], inside = 255) {
  const data = new Uint8Array(SIDE * SIDE * 4);
  for (let y = 4; y < 44; y++) for (let x = 4; x < 44; x++) {
    const patch = x >= 18 && x < 30 && y >= 18 && y < 30;
    data.set([...color, patch ? inside : 255], (y * SIDE + x) * 4);
  }
  return data;
}

async function setup(t, names) {
  const dir = await mkdtemp(join(tmpdir(), "product-set-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const photos = join(dir, "photos"), backdrop = join(dir, "backdrop.png"), output = join(dir, "results");
  await mkdir(photos);
  await writeFile(backdrop, encodePng(SIDE, SIDE, new Uint8Array(SIDE * SIDE * 4).fill(255)));
  for (const [i, name] of names.entries()) await writeFile(join(photos, name), encodePng(SIDE, SIDE, subject([i, 90, 200])));
  return { photos, backdrop, output };
}

// Stands in for the model. The real one is a separate run in the README.
const copy = calls => async ({ inputPath, outputPath }) => {
  calls.push(inputPath);
  const bytes = await readFile(inputPath);
  parsePng(bytes);
  if (bytes.length < 60) throw Error("Could not decode image");
  await writeFile(outputPath, bytes, { flag: "wx" });
};

test("flag a see-through label, but not a solid subject, soft edge or real gap", () => {
  assert.equal(seeThrough(subject(), SIDE, SIDE).check, false);
  assert.deepEqual(seeThrough(subject(undefined, 120), SIDE, SIDE), { faint: 144, ratio: 0.09, check: true });
  assert.equal(seeThrough(subject(undefined, 0), SIDE, SIDE).check, false, "the hole in a handle");
  const soft = subject();
  for (let i = 4; i < 44; i++) for (const p of [4 * SIDE + i, 43 * SIDE + i, i * SIDE + 4, i * SIDE + 43]) soft[p * 4 + 3] = 100;
  assert.equal(seeThrough(soft, SIDE, SIDE).check, false);
  assert.throws(() => seeThrough(soft, SIDE, SIDE - 1), /RGBA/);
});

test("100 photos: stop, resume, report one bad file and retry only that one", async t => {
  const names = Array.from({ length: 100 }, (_, i) => `item-${String(i).padStart(3, "0")}.png`);
  const job = await setup(t, names);
  await writeFile(join(job.photos, names[63]), "not a photo");
  const calls = [], stop = new AbortController();
  await assert.rejects(productSet({ ...job, signal: stop.signal }, async options => {
    await copy(calls)(options);
    if (calls.length === 41) stop.abort();
  }), { name: "AbortError" });
  const items = async () => JSON.parse(await readFile(join(job.output, "receipt.json"), "utf8")).items;
  assert.equal((await items())[names[40]].status, "started");

  const resumed = [];
  const { receipt, ...counts } = await productSet(job, copy(resumed));
  assert.deepEqual(counts, { photos: 100, ready: 99, check: 0, failed: 1, reused: 40 });
  assert.equal(resumed.length, 60);

  await writeFile(join(job.photos, names[63]), encodePng(SIDE, SIDE, subject([63, 90, 200])));
  const last = [];
  assert.equal((await productSet(job, copy(last))).ready, 100);
  assert.deepEqual(last, [join(job.photos, names[63])]);
  for (const [i, name] of names.entries()) {
    const { pixels } = parsePng(await readFile((await items())[name].picture));
    assert.deepEqual([...pixels.subarray(0, 4)], [255, 255, 255, 255]);
    const middle = (24 * SIDE + 24) * 4;
    assert.deepEqual([...pixels.subarray(middle, middle + 4)], [i, 90, 200, 255], name);
  }
});

test("keep same-named photos apart, redo a new backdrop and leave an edited picture alone", async t => {
  const job = await setup(t, ["mug.png", "mug.PNG.png"]);
  const calls = [];
  assert.equal((await productSet(job, copy(calls))).ready, 2);
  await writeFile(job.backdrop, encodePng(SIDE, SIDE, new Uint8Array(SIDE * SIDE * 4).map((_, i) => i % 4 === 3 ? 255 : 10)));
  const edited = join(job.output, "pictures", "mug.png.png");
  await writeFile(edited, "my own edit");
  const { ready, failed } = await productSet(job, copy(calls));
  assert.deepEqual([ready, failed], [1, 1]);
  assert.equal(await readFile(edited, "utf8"), "my own edit");
  assert.equal(calls.length, 3);
});

test("a damaged receipt or an empty folder stops before any work", async t => {
  const job = await setup(t, ["a.png"]), calls = [];
  await mkdir(job.output);
  await writeFile(join(job.output, "receipt.json"), "{");
  await assert.rejects(productSet(job, copy(calls)), /Choose a new results folder/);
  await rm(join(job.photos, "a.png"));
  await assert.rejects(productSet(job, copy(calls)), /No photos/);
  assert.equal(calls.length, 0);
});
