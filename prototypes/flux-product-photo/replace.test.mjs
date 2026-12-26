import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { cutout } from "../../packages/tooldrawer/src/tools/cutout.mjs";
import { fixture, encode } from "./demo.mjs";
import { replaceBackground } from "./replace.mjs";

const sharp = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url))("sharp");

async function paths(t) {
  const dir = await mkdtemp(join(tmpdir(), "replace-photo-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { cutout: join(dir, "subject.png"), background: join(dir, "scene.png"), output: join(dir, "result.png") };
}

async function save(path, image) {
  await writeFile(path, new Uint8Array(await encode(image).arrayBuffer()));
}

test("reopen the CLI export and check every label, background and edge pixel", async t => {
  const files = await paths(t);
  const { photo, subject, scene } = fixture();
  await save(files.cutout, subject);
  await save(files.background, scene);
  const run = () => execFileSync(process.execPath, ["replace.mjs", files.cutout, files.background, files.output], {
    cwd: new URL(".", import.meta.url), encoding: "utf8", stdio: "pipe",
  });
  const receipt = JSON.parse(run());
  assert.equal(receipt.path, files.output);
  assert.equal(receipt.backgroundFitted, false);
  assert.equal(receipt.upscaleEligible, true);
  const png = await readFile(files.output);
  assert.equal(receipt.bytes, png.length);
  assert.equal(receipt.sha256, createHash("sha256").update(png).digest("hex"));
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [512, 512, 4]);
  let opaque = 0, clear = 0, blended = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = subject.data[i + 3] / 255;
    if (alpha === 1) opaque++;
    else if (alpha === 0) clear++;
    else blended++;
    assert.equal(data[i + 3], 255);
    for (let j = i; j < i + 3; j++) {
      const expected = alpha === 1 ? photo.data[j] :
        Math.round(scene.data[j] + alpha * (subject.data[j] - scene.data[j]));
      assert.equal(data[j], expected);
    }
  }
  assert.ok(opaque && clear && blended);
  assert.deepEqual([receipt.opaque, receipt.clear, receipt.blended], [opaque, clear, blended]);
  assert.throws(run, /already exists/);
  assert.deepEqual(await readFile(files.output), png);
});

test("local cutout keeps the original canvas and enclosed white label while only the scene crops", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected network"));
  const files = await paths(t);
  const inputPath = files.cutout + ".source.png";
  const width = 7, height = 5;
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++)
    if (x !== 2 || y !== 2) data.set([200, 20, 50, 255], (y * width + x) * 4);
  await save(inputPath, { width, height, data });
  const subject = await cutout({ inputPath, outputPath: files.cutout, solidBackground: true, offline: true });
  const stripes = Buffer.alloc(11 * height * 4, 255);
  for (let i = 0; i < 11 * height; i++) stripes[i * 4] = 10 * (i % 11);
  await save(files.background, { width: 11, height, data: stripes });
  const receipt = await replaceBackground({ ...files, cutout: subject.path });
  assert.equal(receipt.backgroundFitted, true);
  assert.deepEqual([receipt.width, receipt.height, receipt.opaque], [7, 5, 9]);
  const pixels = await sharp(receipt.path).raw().toBuffer();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = 4 * (y * width + x);
    const inside = x >= 1 && x <= 3 && y >= 1 && y <= 3;
    const expected = inside ? data.subarray(i, i + 4) : Buffer.from([10 * (x + 2), 255, 255, 255]);
    assert.deepEqual(pixels.subarray(i, i + 4), expected);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("a small JPEG fills the canvas while every partial alpha level blends", async t => {
  const files = await paths(t);
  const data = Buffer.alloc(256 * 4);
  for (let a = 0; a < 256; a++) data.set([17, 142, 250, a], a * 4);
  await save(files.cutout, { width: 16, height: 16, data });
  files.background = join(dirname(files.background), "scene.jpg");
  await sharp({ create: { width: 3, height: 2, channels: 3, background: "#393939" } })
    .jpeg().toFile(files.background);
  const receipt = await replaceBackground(files);
  assert.equal(receipt.blended, 254);
  const pixels = await sharp(receipt.path).raw().toBuffer();
  for (let a = 0; a < 256; a++) {
    const rgb = [17, 142, 250].map(c => 57 + Math.round((c - 57) * a / 255));
    assert.deepEqual([...pixels.subarray(a * 4, a * 4 + 4)], [...rgb, 255]);
  }
});

test("reject missing masks, invisible subjects, translucent scenes and unsafe saves without publishing", async t => {
  const files = await paths(t);
  const write = (path, ...alphas) => save(path, {
    width: alphas.length, height: 1, data: Buffer.from(alphas.flatMap(a => [1, 2, 3, a])),
  });
  await write(files.background, 255, 255);
  await sharp({ create: { width: 2, height: 1, channels: 3, background: "white" } })
    .png().toFile(files.cutout);
  await assert.rejects(replaceBackground(files), /transparency/);
  for (const a of [0, 128, 255]) {
    await write(files.cutout, a, a);
    await assert.rejects(replaceBackground(files), /cutout/);
  }
  await write(files.cutout, 0, 255);
  await write(files.background, ...new Array(8193).fill(255));
  await assert.rejects(replaceBackground(files), /8192/);
  for (const scene of [[0, 255], [254, 255, 255, 255]]) {
    await write(files.background, ...scene);
    await assert.rejects(replaceBackground(files), /opaque/);
  }
  await writeFile(files.background, "invalid");
  await assert.rejects(replaceBackground(files), /unsupported|corrupt/i);
  await write(files.background, 255, 255);
  await assert.rejects(replaceBackground({ ...files, signal: AbortSignal.abort() }), { name: "AbortError" });
  for (const output of [files.cutout, files.background])
    await assert.rejects(replaceBackground({ ...files, output }), /input file/);
  await assert.rejects(replaceBackground({ ...files, output: files.output + ".jpg" }), /PNG/);
  assert.deepEqual((await readdir(dirname(files.output))).sort(), ["scene.png", "subject.png"]);
});
