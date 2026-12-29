// End-to-end proof of CLI and local stdio MCP batch folder workflows on real
// saved non-speech fixtures (no stubs, no synthesis, no downloads).
// Verifies actual PNG pixel content and SHA-256 hashes on disk across resume,
// unchanged inputs, name collisions, missing outputs, and corruption after success.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import sharp from "sharp";
import { findCachedAsset, PREPARE_TARGETS } from "../src/core/assets.mjs";

// A fresh checkout can run these tests before the package's online model tests.
async function offlineModels(...tools) {
  for (const tool of tools) {
    if (!await findCachedAsset(...PREPARE_TARGETS[tool])) {
      return { skip: `needs cached ${tool} weights; run npm run models -- --cache first` };
    }
  }
  return {};
}

const cliOptions = await offlineModels("upscale");
const mcpOptions = await offlineModels("cutout", "upscale");

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const FIXTURES = Object.freeze({
  butterfly: path.join(REPO_ROOT, "public", "examples", "butterfly.png"), // 240x160 RGBA (opaque)
  daisyCutout: path.join(REPO_ROOT, "public", "examples", "daisy-cutout.webp"), // 340x220 RGBA (transparent corners)
  macaw: path.join(REPO_ROOT, "public", "examples", "macaw.webp"), // 224x224 RGB
  dial: path.join(REPO_ROOT, "public", "examples", "dial.webp"), // 224x224 RGB
  daisy: path.join(REPO_ROOT, "public", "examples", "daisy.png"), // 680x440 RGB
  podcast: path.join(REPO_ROOT, "public", "examples", "podcast.webp"), // 1100x1100 RGB (over upscale limit)
  note: path.join(REPO_ROOT, "public", "licenses", "clarity.txt"), // unsupported for image steps
});

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function childEnv() {
  const env = { ...getDefaultEnvironment(), TOOLDRAWER_DIAGNOSTICS: "0" };
  for (const key of ["TOOLDRAWER_CACHE_DIR", "XDG_CACHE_HOME", "QA_MODEL_DIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function runCliBatch(args, { timeoutMs = 180_000, cwd = REPO_ROOT } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [BIN_PATH, "batch", ...args, "--offline", "--json"],
      {
        cwd,
        env: childEnv(),
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error?.killed) {
          reject(new Error(`CLI batch timed out: ${args.join(" ")}\nstderr:\n${stderr}`));
          return;
        }
        const trimmed = String(stdout ?? "").trim();
        assert.ok(
          trimmed.startsWith("{") && trimmed.endsWith("}"),
          `Expected JSON stdout for CLI batch ${args.join(" ")}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
        );
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, body: JSON.parse(trimmed), stdout: trimmed, stderr: String(stderr ?? "") });
      },
    );
    child.stdin?.end();
  });
}

async function copyFixture(src, dest) {
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(src, dest);
  return dest;
}

async function fileFingerprint(filePath) {
  const [bytes, info] = await Promise.all([readFile(filePath), stat(filePath)]);
  return { sha256: sha256Hex(bytes), size: bytes.length, mtimeMs: info.mtimeMs };
}

async function snapshotFiles(paths) {
  const map = new Map();
  for (const filePath of paths) {
    map.set(filePath, await fileFingerprint(filePath));
  }
  return map;
}

async function assertSnapshotsUnchanged(before, label) {
  for (const [filePath, expected] of before) {
    const actual = await fileFingerprint(filePath);
    assert.deepEqual(actual, expected, `${label}: ${path.basename(filePath)} changed on disk`);
  }
}

async function readManifest(manifestPath) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.kind, "tooldrawer-batch");
  assert.equal(manifest.version, 1);
  return manifest;
}

async function assertNoTempArtifacts(outputDir) {
  const entries = await readdir(outputDir);
  const stray = entries.filter(
    (name) => name === ".tooldrawer-batch.lock" || name.startsWith(".tooldrawer-batch-"),
  );
  assert.deepEqual(stray, [], `Stray batch temp/lock artifacts in ${outputDir}: ${stray.join(", ")}`);
}

// Independently verifies the PNG bytes, SHA-256, dimensions, alpha channel, and
// real non-uniform pixel content on disk against the manifest checkpoint.
async function verifyPngOnDisk(
  outputEntry,
  manifest,
  outputDir,
  { expectedWidth, expectedHeight, expectAlphaSeparation = false, expectTransparentCorners = false },
) {
  const diskBytes = await readFile(outputEntry.path);
  assert.ok(
    diskBytes.subarray(0, 8).equals(PNG_MAGIC),
    `Output is not a valid PNG file: ${outputEntry.path}`,
  );
  assert.equal(diskBytes.length, outputEntry.bytes, `Byte size mismatch for ${outputEntry.path}`);
  const actualHash = sha256Hex(diskBytes);
  assert.equal(actualHash, outputEntry.sha256, `SHA-256 mismatch for ${outputEntry.path}`);

  const key = path.relative(outputDir, outputEntry.path).split(path.sep).join("/");
  const checkpoint = manifest.checkpoints[key];
  assert.ok(checkpoint, `Missing checkpoint ${key} in manifest`);
  assert.equal(checkpoint.output.sha256, actualHash, `Checkpoint SHA-256 mismatch for ${key}`);
  assert.equal(checkpoint.output.bytes, diskBytes.length, `Checkpoint byte count mismatch for ${key}`);

  const { data: rgba, info } = await sharp(diskBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  assert.equal(info.width, expectedWidth, `Width mismatch for ${outputEntry.path}`);
  assert.equal(info.height, expectedHeight, `Height mismatch for ${outputEntry.path}`);
  assert.equal(outputEntry.facts?.width, expectedWidth, `Manifest fact width mismatch for ${key}`);
  assert.equal(outputEntry.facts?.height, expectedHeight, `Manifest fact height mismatch for ${key}`);

  const pixelCount = info.width * info.height;
  let transparentZero = 0;
  let transparentLt128 = 0;
  let solid = 0;
  let faintHaze = 0;
  let sumLuma = 0;
  let sumLumaSq = 0;
  let opaqueCount = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (a === 0) transparentZero += 1;
    else if (a < 5) faintHaze += 1;
    if (a < 128) transparentLt128 += 1;
    if (a === 255) solid += 1;
    if (a >= 128) {
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      sumLuma += luma;
      sumLumaSq += luma * luma;
      opaqueCount += 1;
    }
  }

  assert.ok(opaqueCount > pixelCount * 0.05, `Expected visible foreground pixels in ${outputEntry.path}`);
  const mean = sumLuma / opaqueCount;
  const stdDev = Math.sqrt(Math.max(0, sumLumaSq / opaqueCount - mean * mean));
  assert.ok(
    stdDev > 15,
    `Expected real non-flat image detail (luma stdDev > 15), got ${stdDev.toFixed(2)} for ${outputEntry.path}`,
  );

  if (expectAlphaSeparation) {
    const transparentRatio = transparentLt128 / pixelCount;
    assert.ok(transparentZero > 0, `Expected fully transparent (alpha=0) pixels in ${outputEntry.path}`);
    assert.ok(
      transparentRatio > 0.05 && transparentRatio < 0.95,
      `Expected transparentRatio in (0.05, 0.95), got ${transparentRatio.toFixed(4)} for ${outputEntry.path}`,
    );
    // Cutouts keep a solid core. 4× bicubic on a sparse alpha matte (daisy-cutout)
    // turns some of those 255s into 254, so the upscaled file is allowed a thinner core.
    const minSolid = outputEntry.tool === "cutout" ? 0.05 : 0.03;
    assert.ok(solid > pixelCount * minSolid, `Expected solid subject pixels in ${outputEntry.path}`);
    if (outputEntry.tool === "cutout") {
      assert.equal(faintHaze, 0, `Expected zero faint 1..4 alpha haze in cutout ${outputEntry.path}`);
      assert.ok(
        Math.abs(outputEntry.facts.transparentRatio - transparentRatio) <= 0.0002,
        `Cutout manifest transparentRatio ${outputEntry.facts.transparentRatio} diverged from disk ${transparentRatio.toFixed(4)}`,
      );
    }
  }

  if (expectTransparentCorners) {
    const alphaAt = (x, y) => rgba[(y * info.width + x) * 4 + 3];
    for (const [cx, cy] of [
      [0, 0],
      [info.width - 1, 0],
      [0, info.height - 1],
      [info.width - 1, info.height - 1],
    ]) {
      assert.equal(
        alphaAt(cx, cy),
        0,
        `Expected preserved transparent corner at (${cx},${cy}) in ${outputEntry.path}`,
      );
    }
  }

  return { sha256: actualHash, bytes: diskBytes.length, width: info.width, height: info.height, stdDev };
}

function itemFor(manifest, inputPath) {
  const item = manifest.items.find((entry) => path.resolve(entry.inputPath) === path.resolve(inputPath));
  assert.ok(item, `Manifest missing item for ${inputPath}`);
  return item;
}

describe("CLI batch real non-speech folder workflow", () => {
  it("runs a real folder with eligible & ineligible fixtures, verifies disk PNGs, resumes after fix, and keeps inputs unchanged", cliOptions, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "td-cli-proof-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const inputDir = path.join(root, "photos");
    const outputDir = path.join(root, "out");
    const daisyCutoutPath = await copyFixture(FIXTURES.daisyCutout, path.join(inputDir, "daisy-cutout.webp"));
    const macawPath = await copyFixture(FIXTURES.macaw, path.join(inputDir, "macaw.webp"));
    const oversizedPath = await copyFixture(FIXTURES.podcast, path.join(inputDir, "podcast.webp"));
    const notePath = await copyFixture(FIXTURES.note, path.join(inputDir, "clarity.txt"));
    const nestedPath = await copyFixture(FIXTURES.dial, path.join(inputDir, "nested", "dial.webp"));

    const initialInputs = await snapshotFiles([
      daisyCutoutPath,
      macawPath,
      oversizedPath,
      notePath,
      nestedPath,
    ]);

    // Run 1: 2 eligible fixtures succeed, 1 real oversized fixture fails upscale, 1 txt & 1 folder omitted.
    const first = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(first.code, 5, first.stdout);
    assert.equal(first.body.ok, false);
    assert.deepEqual(
      [first.body.total, first.body.succeeded, first.body.failed, first.body.skipped],
      [3, 2, 1, 0],
    );
    assert.deepEqual(first.body.omitted, { files: 1, folders: 1 });
    assert.equal(first.body.firstFailure.file, "podcast.webp");
    assert.equal(first.body.firstFailure.path, oversizedPath);
    assert.equal(first.body.firstFailure.step, "upscale");
    assert.equal(first.body.firstFailure.code, "invalid_input");
    assert.equal(first.body.firstFailure.reason, "step_failed");
    assert.equal(first.body.error.code, "batch_incomplete");
    await assertNoTempArtifacts(outputDir);
    await assertSnapshotsUnchanged(initialInputs, "after CLI run 1");

    const manifest1 = await readManifest(first.body.manifestPath);
    assert.equal(manifest1.state, "finished");
    const daisyCutoutOut = itemFor(manifest1, daisyCutoutPath).outputs[0];
    const macawOut = itemFor(manifest1, macawPath).outputs[0];
    const oversizedItem = itemFor(manifest1, oversizedPath);
    assert.equal(oversizedItem.status, "failed");
    assert.match(oversizedItem.error.message, /1,024/);
    assert.deepEqual(oversizedItem.outputs, []);

    await verifyPngOnDisk(daisyCutoutOut, manifest1, outputDir, {
      expectedWidth: 1360,
      expectedHeight: 880,
      expectAlphaSeparation: true,
      expectTransparentCorners: true,
    });
    const macawVerified = await verifyPngOnDisk(macawOut, manifest1, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
    });

    // Only the 2 succeeded PNGs + manifest exist on disk.
    const savedPngs1 = (await readdir(outputDir)).filter((name) => name.endsWith(".png")).sort();
    assert.equal(savedPngs1.length, 2);

    const preservedOutputs = await snapshotFiles([daisyCutoutOut.path, macawOut.path]);

    // Run 2: replace the failing oversized file with a real eligible fixture (dial.webp) and resume.
    await copyFixture(FIXTURES.dial, oversizedPath);
    const fixedInputs = await snapshotFiles([daisyCutoutPath, macawPath, oversizedPath, notePath, nestedPath]);

    const second = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(second.code, 0, second.stdout);
    assert.equal(second.body.ok, true);
    assert.deepEqual(
      [second.body.total, second.body.succeeded, second.body.failed, second.body.skipped],
      [3, 3, 0, 2],
    );
    assert.deepEqual(second.body.omitted, { files: 1, folders: 1 });
    await assertNoTempArtifacts(outputDir);
    await assertSnapshotsUnchanged(preservedOutputs, "earlier outputs on CLI resume");
    await assertSnapshotsUnchanged(fixedInputs, "inputs after CLI resume");

    const manifest2 = await readManifest(second.body.manifestPath);
    const dialOut = itemFor(manifest2, oversizedPath).outputs[0];
    const dialVerified = await verifyPngOnDisk(dialOut, manifest2, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
    });
    assert.notEqual(dialVerified.sha256, macawVerified.sha256, "distinct inputs must produce distinct PNGs");

    // Run 3: idempotent resume with unchanged inputs skips all 3 without rewriting any file.
    const allOutputs = await snapshotFiles([daisyCutoutOut.path, macawOut.path, dialOut.path]);
    const third = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(third.code, 0, third.stdout);
    assert.deepEqual(
      [third.body.ok, third.body.total, third.body.succeeded, third.body.failed, third.body.skipped],
      [true, 3, 3, 0, 3],
    );
    await assertSnapshotsUnchanged(allOutputs, "outputs on idempotent CLI resume");
    await assertSnapshotsUnchanged(fixedInputs, "inputs on idempotent CLI resume");
  });

  it("handles missing outputs, output corruption, manifest corruption, and changed inputs after success", cliOptions, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "td-cli-corrupt-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const inputDir = path.join(root, "in");
    const outputDir = path.join(root, "out");
    const butterflyPath = await copyFixture(FIXTURES.butterfly, path.join(inputDir, "butterfly.png"));
    const macawPath = await copyFixture(FIXTURES.macaw, path.join(inputDir, "macaw.webp"));
    const dialPath = await copyFixture(FIXTURES.dial, path.join(inputDir, "dial.webp"));
    const inputSnap = await snapshotFiles([butterflyPath, macawPath, dialPath]);

    const initial = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(initial.code, 0, initial.stdout);
    assert.deepEqual(
      [initial.body.total, initial.body.succeeded, initial.body.failed, initial.body.skipped],
      [3, 3, 0, 0],
    );
    const manifest0 = await readManifest(initial.body.manifestPath);
    const butterflyOut = itemFor(manifest0, butterflyPath).outputs[0];
    const macawOut = itemFor(manifest0, macawPath).outputs[0];
    const dialOut = itemFor(manifest0, dialPath).outputs[0];

    // 1. Missing output after success: deleting macaw's output recreates only macaw on resume.
    const keptTwo = await snapshotFiles([butterflyOut.path, dialOut.path]);
    await rm(macawOut.path);
    const afterMissing = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(afterMissing.code, 0, afterMissing.stdout);
    assert.deepEqual(
      [afterMissing.body.total, afterMissing.body.succeeded, afterMissing.body.failed, afterMissing.body.skipped],
      [3, 3, 0, 2],
    );
    await assertSnapshotsUnchanged(keptTwo, "untouched outputs during missing-output recovery");
    const manifestAfterMissing = await readManifest(afterMissing.body.manifestPath);
    await verifyPngOnDisk(itemFor(manifestAfterMissing, macawPath).outputs[0], manifestAfterMissing, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
    });

    // 2. Output corruption after success: corrupted PNG fails loudly and is never silently overwritten or counted as done.
    const keptBeforeCorrupt = await snapshotFiles([butterflyOut.path, macawOut.path]);
    const corruptPayload = Buffer.from("CORRUPTED-AFTER-SUCCESS-NOT-A-PNG");
    await writeFile(dialOut.path, corruptPayload);
    const afterCorrupt = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(afterCorrupt.code, 5, afterCorrupt.stdout);
    assert.equal(afterCorrupt.body.ok, false);
    assert.deepEqual(
      [afterCorrupt.body.total, afterCorrupt.body.succeeded, afterCorrupt.body.failed, afterCorrupt.body.skipped],
      [3, 2, 1, 2],
    );
    assert.deepEqual(afterCorrupt.body.firstFailure, {
      file: "dial.webp",
      path: dialPath,
      step: "upscale",
      code: "invalid_input",
      reason: "output_conflict",
      message: "A file this batch did not make is in the way.",
    });
    const manifestCorrupt = await readManifest(afterCorrupt.body.manifestPath);
    assert.match(itemFor(manifestCorrupt, dialPath).error.message, /did not make is in the way/);
    assert.ok((await readFile(dialOut.path)).equals(corruptPayload), "corrupted file must not be silently overwritten");
    await assertSnapshotsUnchanged(keptBeforeCorrupt, "healthy outputs during output-corruption check");

    // Removing the corrupted file lets resume regenerate only that output cleanly.
    await rm(dialOut.path);
    const recovered = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(recovered.code, 0, recovered.stdout);
    assert.deepEqual(
      [recovered.body.total, recovered.body.succeeded, recovered.body.failed, recovered.body.skipped],
      [3, 3, 0, 2],
    );
    const manifestRecovered = await readManifest(recovered.body.manifestPath);
    await verifyPngOnDisk(itemFor(manifestRecovered, dialPath).outputs[0], manifestRecovered, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
    });
    await assertSnapshotsUnchanged(keptBeforeCorrupt, "healthy outputs after corruption recovery");

    // 3. Manifest corruption after success: refuses upfront without touching any verified PNG on disk.
    const allHealthy = await snapshotFiles([butterflyOut.path, macawOut.path, dialOut.path]);
    const goodManifestText = await readFile(recovered.body.manifestPath, "utf8");
    await writeFile(recovered.body.manifestPath, goodManifestText.slice(0, Math.floor(goodManifestText.length / 2)));
    const damagedManifestRun = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(damagedManifestRun.code, 2, damagedManifestRun.stdout);
    assert.equal(damagedManifestRun.body.ok, false);
    assert.equal(damagedManifestRun.body.error.code, "invalid_input");
    assert.match(damagedManifestRun.body.error.message, /not a batch record this version can read/);
    await assertSnapshotsUnchanged(allHealthy, "verified PNGs preserved when manifest is corrupted");

    // Restoring manifest restores full idempotent resume.
    await writeFile(recovered.body.manifestPath, goodManifestText);
    const restoredRun = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(restoredRun.code, 0, restoredRun.stdout);
    assert.equal(restoredRun.body.skipped, 3);
    await assertSnapshotsUnchanged(allHealthy, "verified PNGs after manifest restore");
    await assertSnapshotsUnchanged(inputSnap, "all inputs before deliberate input mutation");

    // 4. Changed input after success: never reuses stale output and never overwrites earlier saved PNG.
    await copyFixture(FIXTURES.macaw, dialPath);
    const afterInputChange = await runCliBatch([inputDir, "--steps", "upscale", "-o", outputDir]);
    assert.equal(afterInputChange.code, 5, afterInputChange.stdout);
    assert.deepEqual(
      [afterInputChange.body.ok, afterInputChange.body.total, afterInputChange.body.succeeded, afterInputChange.body.failed, afterInputChange.body.skipped],
      [false, 3, 2, 1, 2],
    );
    assert.equal(afterInputChange.body.firstFailure.reason, "input_changed");
    assert.equal(afterInputChange.body.error.code, "batch_incomplete");
    const manifestChanged = await readManifest(afterInputChange.body.manifestPath);
    assert.match(itemFor(manifestChanged, dialPath).error.message, /input changed after this result was saved/);
    await assertSnapshotsUnchanged(allHealthy, "earlier PNGs preserved when input changed after success");
  });

  it("disambiguates name collisions across folders & extensions and refuses pre-existing output collisions", cliOptions, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "td-cli-collide-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const setA = path.join(root, "set-a");
    const setB = path.join(root, "set-b");
    const outputDir = path.join(root, "out");

    const aPng = await copyFixture(FIXTURES.butterfly, path.join(setA, "item.png"));
    const bPng = await copyFixture(FIXTURES.daisy, path.join(setB, "item.png"));
    const aWebp = await copyFixture(FIXTURES.macaw, path.join(setA, "item.webp"));
    const bWebp = await copyFixture(FIXTURES.podcast, path.join(setB, "item.webp"));
    const inputsBefore = await snapshotFiles([aPng, bPng, aWebp, bWebp]);

    // Same-folder outputDir collision is refused before doing any work.
    const sameDir = await runCliBatch([setA, "--steps", "upscale", "-o", setA]);
    assert.equal(sameDir.code, 2, sameDir.stdout);
    assert.match(sameDir.body.error.message, /output folder is also an input folder/);
    await assertSnapshotsUnchanged(inputsBefore, "inputs after outputDir===inputDir refusal");

    // Colliding filenames across folders and extensions produce distinct verified PNGs,
    // and failing namesake is pinpointed by full path in firstFailure.
    const run = await runCliBatch([setA, setB, "--steps", "upscale", "-o", outputDir]);
    assert.equal(run.code, 5, run.stdout);
    assert.deepEqual(
      [run.body.ok, run.body.total, run.body.succeeded, run.body.failed, run.body.skipped],
      [false, 4, 3, 1, 0],
    );
    assert.equal(run.body.firstFailure.file, "item.webp");
    assert.equal(run.body.firstFailure.path, bWebp);
    assert.equal(run.body.firstFailure.step, "upscale");
    assert.equal(run.body.firstFailure.code, "invalid_input");
    assert.equal(run.body.firstFailure.reason, "step_failed");

    const manifest = await readManifest(run.body.manifestPath);
    const aPngOut = itemFor(manifest, aPng).outputs[0];
    const bPngOut = itemFor(manifest, bPng).outputs[0];
    const aWebpOut = itemFor(manifest, aWebp).outputs[0];
    assert.equal(new Set([aPngOut.path, bPngOut.path, aWebpOut.path]).size, 3, "colliding inputs need distinct output paths");

    const vAPng = await verifyPngOnDisk(aPngOut, manifest, outputDir, {
      expectedWidth: 960,
      expectedHeight: 640,
    });
    const vBPng = await verifyPngOnDisk(bPngOut, manifest, outputDir, {
      expectedWidth: 2720,
      expectedHeight: 1760,
    });
    const vAWebp = await verifyPngOnDisk(aWebpOut, manifest, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
    });
    assert.equal(new Set([vAPng.sha256, vBPng.sha256, vAWebp.sha256]).size, 3);
    await assertSnapshotsUnchanged(inputsBefore, "colliding inputs unchanged");

    // Pre-existing unrelated file at the exact target output path is never overwritten.
    const blockedDir = path.join(root, "blocked");
    const targetName = path.basename(aPngOut.path);
    const sentinelPath = path.join(blockedDir, targetName);
    const sentinel = Buffer.from("KEEP-USER-FILE-INTACT\n");
    await mkdir(blockedDir, { recursive: true });
    await writeFile(sentinelPath, sentinel);

    const blocked = await runCliBatch([aPng, "--steps", "upscale", "-o", blockedDir]);
    assert.equal(blocked.code, 1, blocked.stdout);
    assert.deepEqual(
      [blocked.body.ok, blocked.body.total, blocked.body.succeeded, blocked.body.failed, blocked.body.skipped],
      [false, 1, 0, 1, 0],
    );
    assert.ok((await readFile(sentinelPath)).equals(sentinel), "pre-existing file at output path must be kept");
    const blockedManifest = await readManifest(blocked.body.manifestPath);
    assert.match(itemFor(blockedManifest, aPng).error.message, /did not make is in the way/);
    await assertSnapshotsUnchanged(inputsBefore, "inputs unchanged after pre-existing output collision");
  });
});

describe("Local MCP run_batch real multi-step non-speech folder workflow", mcpOptions, () => {
  let root;
  let client;
  let transport;
  let stderrOutput = "";

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "td-mcp-proof-"));
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN_PATH, "mcp"],
      cwd: REPO_ROOT,
      env: childEnv(),
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk) => {
      stderrOutput += String(chunk);
    });
    client = new Client(
      { name: "tooldrawer-batch-output-proof", version: "1.0.0" },
      { capabilities: {} },
    );
    await client.connect(transport);
  });

  after(async () => {
    await client?.close().catch(() => {});
    await transport?.close().catch(() => {});
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function callBatch(args) {
    return await client.callTool(
      { name: "run_batch", arguments: { ...args, offline: true } },
      undefined,
      { timeout: 180_000 },
    );
  }

  async function readOutputIndex(reply, expectedManifestPath) {
    const link = reply.content.find((part) => part.type === "resource_link");
    assert.ok(link, `MCP run_batch missing resource_link (stderr:\n${stderrOutput})`);
    assert.equal(reply.structuredContent.manifestPath, path.resolve(expectedManifestPath));
    assert.match(link.uri, /^tooldrawer:\/\/batch\/[0-9a-f-]{36}$/);
    assert.equal(link.mimeType, "application/json");
    const resource = await client.readResource({ uri: link.uri });
    assert.equal(resource.contents[0].mimeType, "application/json");
    return JSON.parse(resource.contents[0].text).outputs;
  }

  it("chains cutout -> upscale over colliding folders, verifies disk PNGs & output index, and handles missing & corrupted outputs", async () => {
    const folderA = path.join(root, "mcp-a");
    const folderB = path.join(root, "mcp-b");
    const outputDir = path.join(root, "mcp-out");

    const macawPath = await copyFixture(FIXTURES.macaw, path.join(folderA, "macaw.webp"));
    const butterflyPath = await copyFixture(FIXTURES.butterfly, path.join(folderA, "subject.png"));
    const notePath = await copyFixture(FIXTURES.note, path.join(folderA, "clarity.txt"));
    const nestedPath = await copyFixture(FIXTURES.daisy, path.join(folderA, "nested", "daisy.png"));
    const daisyPath = await copyFixture(FIXTURES.daisy, path.join(folderB, "subject.png")); // same filename as folderA/subject.png

    const inputsSnap = await snapshotFiles([macawPath, butterflyPath, notePath, nestedPath, daisyPath]);
    const args = { inputs: [folderA, folderB], steps: ["cutout", "upscale"], outputDir };

    // Run 1: real two-step ONNX cutout -> upscale across both folders.
    const first = await callBatch(args);
    assert.ok(!first.isError, `MCP run_batch failed: ${JSON.stringify(first.content)}\nstderr:\n${stderrOutput}`);
    const s1 = first.structuredContent;
    assert.equal(s1.tool, "run_batch");
    assert.equal(s1.ok, true);
    assert.deepEqual([s1.total, s1.succeeded, s1.failed, s1.skipped], [3, 3, 0, 0]);
    assert.deepEqual(s1.omitted, { files: 1, folders: 1 });
    assert.deepEqual(JSON.parse(first.content[0].text), s1);
    assert.ok(first.content[0].text.length < 2000, `MCP summary should stay compact, got ${first.content[0].text.length}`);
    await assertNoTempArtifacts(outputDir);
    await assertSnapshotsUnchanged(inputsSnap, "inputs after MCP run 1");

    const manifest1 = await readManifest(s1.manifestPath);
    const index1 = await readOutputIndex(first, s1.manifestPath);
    assert.equal(index1.length, 6, "3 inputs x 2 steps should yield 6 verified outputs");

    const macawItem = itemFor(manifest1, macawPath);
    const butterflyItem = itemFor(manifest1, butterflyPath);
    const daisyItem = itemFor(manifest1, daisyPath);

    const [macawCut, macawUp] = macawItem.outputs;
    const [butterflyCut, butterflyUp] = butterflyItem.outputs;
    const [daisyCut, daisyUp] = daisyItem.outputs;

    // Colliding filenames produced distinct paths for both steps.
    assert.equal(
      new Set([macawCut.path, macawUp.path, butterflyCut.path, butterflyUp.path, daisyCut.path, daisyUp.path]).size,
      6,
    );

    await verifyPngOnDisk(macawCut, manifest1, outputDir, {
      expectedWidth: 224,
      expectedHeight: 224,
      expectAlphaSeparation: true,
    });
    // A translucent bird can pass a foreground/background separation check.
    // Probe the same interior and feather as the mobile saved-PNG proof.
    const alpha = await sharp(macawCut.path).extractChannel("alpha").raw().toBuffer();
    assert.equal(alpha[4 * 224 + 4], 0);
    assert.equal(alpha[112 * 224 + 112], 255);
    assert.equal(alpha[24 * 224 + 200], 255);
    const feather = alpha[65 * 224 + 17];
    assert.ok(feather > 0 && feather < 255);
    assert.ok(alpha.filter(a => a === 255).length > alpha.length * 0.5);
    assert.ok(alpha.filter(a => a === 0).length > alpha.length * 0.1);

    await verifyPngOnDisk(macawUp, manifest1, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
      expectAlphaSeparation: true,
    });
    const vButterflyCut = await verifyPngOnDisk(butterflyCut, manifest1, outputDir, {
      expectedWidth: 240,
      expectedHeight: 160,
      expectAlphaSeparation: true,
    });
    const vButterflyUp = await verifyPngOnDisk(butterflyUp, manifest1, outputDir, {
      expectedWidth: 960,
      expectedHeight: 640,
      expectAlphaSeparation: true,
    });
    const vDaisyCut = await verifyPngOnDisk(daisyCut, manifest1, outputDir, {
      expectedWidth: 680,
      expectedHeight: 440,
      expectAlphaSeparation: true,
    });
    const vDaisyUp = await verifyPngOnDisk(daisyUp, manifest1, outputDir, {
      expectedWidth: 2720,
      expectedHeight: 1760,
      expectAlphaSeparation: true,
    });

    // Colliding subject.png files must have distinct pixels on disk at both stages.
    assert.notEqual(vButterflyCut.sha256, vDaisyCut.sha256);
    assert.notEqual(vButterflyUp.sha256, vDaisyUp.sha256);

    // Every MCP resource outputIndex entry matches the verified manifest outputs exactly.
    assert.deepEqual(
      index1,
      manifest1.items.flatMap((item) =>
        item.outputs.map(({ tool, path: outPath, bytes, sha256 }) => ({ tool, path: outPath, bytes, sha256 })),
      ),
    );

    // Run 2: idempotent resume skips all 3 without rewriting any output file.
    const allSix = await snapshotFiles([
      macawCut.path,
      macawUp.path,
      butterflyCut.path,
      butterflyUp.path,
      daisyCut.path,
      daisyUp.path,
    ]);
    const resumed = await callBatch(args);
    assert.ok(!resumed.isError);
    assert.deepEqual(
      [resumed.structuredContent.ok, resumed.structuredContent.succeeded, resumed.structuredContent.failed, resumed.structuredContent.skipped],
      [true, 3, 0, 3],
    );
    await assertSnapshotsUnchanged(allSix, "outputs on idempotent MCP resume");

    // Run 3: missing intermediate (butterfly cutout) while final upscale is intact stays skipped
    // and removes the deleted intermediate from the reported MCP output index.
    const butterflyFinalSnap = await snapshotFiles([butterflyUp.path]);
    await rm(butterflyCut.path);
    const afterMissingIntermediate = await callBatch(args);
    assert.ok(!afterMissingIntermediate.isError);
    assert.deepEqual(
      [afterMissingIntermediate.structuredContent.ok, afterMissingIntermediate.structuredContent.succeeded, afterMissingIntermediate.structuredContent.failed, afterMissingIntermediate.structuredContent.skipped],
      [true, 3, 0, 3],
    );
    await assertSnapshotsUnchanged(butterflyFinalSnap, "final PNG kept when intermediate deleted");
    const indexMissingInter = await readOutputIndex(afterMissingIntermediate, s1.manifestPath);
    assert.equal(indexMissingInter.length, 5, "deleted intermediate must not be reported as present");
    assert.ok(!indexMissingInter.some((entry) => entry.path === butterflyCut.path));

    // Run 4: missing final output (macaw upscale) while intermediate cutout is intact reuses cutout
    // and recreates only the missing upscale PNG.
    const macawCutSnap = await snapshotFiles([macawCut.path]);
    await rm(macawUp.path);
    const afterMissingFinal = await callBatch(args);
    assert.ok(!afterMissingFinal.isError);
    assert.deepEqual(
      [afterMissingFinal.structuredContent.ok, afterMissingFinal.structuredContent.succeeded, afterMissingFinal.structuredContent.failed, afterMissingFinal.structuredContent.skipped],
      [true, 3, 0, 2],
    );
    await assertSnapshotsUnchanged(macawCutSnap, "intact intermediate reused when final output missing");
    const manifestAfterMissingFinal = await readManifest(s1.manifestPath);
    await verifyPngOnDisk(itemFor(manifestAfterMissingFinal, macawPath).outputs[1], manifestAfterMissingFinal, outputDir, {
      expectedWidth: 896,
      expectedHeight: 896,
      expectAlphaSeparation: true,
    });
    const indexAfterMissingFinal = await readOutputIndex(afterMissingFinal, s1.manifestPath);
    assert.ok(indexAfterMissingFinal.some((entry) => entry.path === macawUp.path));

    // Run 5: corruption after success on colliding folderB/subject.png upscale PNG.
    const healthyOther = await snapshotFiles([macawUp.path, butterflyUp.path]);
    // Preserve length and PNG signature so checking size alone cannot pass.
    const corruptedBytes = await readFile(daisyUp.path);
    corruptedBytes[Math.floor(corruptedBytes.length / 2)] ^= 1;
    await writeFile(daisyUp.path, corruptedBytes);
    const afterCorrupt = await callBatch(args);
    assert.ok(!afterCorrupt.isError, "partial success keeps isError unset while ok is false");
    assert.equal(afterCorrupt.structuredContent.ok, false);
    assert.deepEqual(
      [afterCorrupt.structuredContent.total, afterCorrupt.structuredContent.succeeded, afterCorrupt.structuredContent.failed, afterCorrupt.structuredContent.skipped],
      [3, 2, 1, 2],
    );
    assert.equal(afterCorrupt.structuredContent.firstFailure.file, "subject.png");
    assert.equal(afterCorrupt.structuredContent.firstFailure.path, daisyPath);
    assert.equal(afterCorrupt.structuredContent.firstFailure.step, "upscale");
    assert.equal(afterCorrupt.structuredContent.firstFailure.code, "invalid_input");
    assert.equal(afterCorrupt.structuredContent.firstFailure.reason, "output_conflict");
    assert.equal(afterCorrupt.structuredContent.error.code, "batch_incomplete");
    assert.ok((await readFile(daisyUp.path)).equals(corruptedBytes), "MCP batch must not overwrite corrupted output");
    await assertSnapshotsUnchanged(healthyOther, "healthy outputs preserved during MCP corruption check");
    const indexCorrupt = await readOutputIndex(afterCorrupt, s1.manifestPath);
    assert.ok(
      !indexCorrupt.some((entry) => entry.path === daisyUp.path),
      "corrupted output must not appear in verified MCP output index",
    );

    // Run 6: remove the corrupted output and resume over MCP -> cleanly regenerated & verified.
    await rm(daisyUp.path);
    const afterRecovery = await callBatch(args);
    assert.ok(!afterRecovery.isError);
    assert.deepEqual(
      [afterRecovery.structuredContent.ok, afterRecovery.structuredContent.total, afterRecovery.structuredContent.succeeded, afterRecovery.structuredContent.failed, afterRecovery.structuredContent.skipped],
      [true, 3, 3, 0, 2],
    );
    const manifestRecovered = await readManifest(s1.manifestPath);
    const regeneratedDaisyUp = itemFor(manifestRecovered, daisyPath).outputs[1];
    await verifyPngOnDisk(regeneratedDaisyUp, manifestRecovered, outputDir, {
      expectedWidth: 2720,
      expectedHeight: 1760,
      expectAlphaSeparation: true,
    });
    assert.equal(regeneratedDaisyUp.sha256, vDaisyUp.sha256);
    const indexRecovered = await readOutputIndex(afterRecovery, s1.manifestPath);
    assert.ok(indexRecovered.some((entry) => entry.path === regeneratedDaisyUp.path && entry.sha256 === regeneratedDaisyUp.sha256));
    await assertSnapshotsUnchanged(inputsSnap, "all MCP inputs unchanged end-to-end");

    // Run 7: all-failed MCP batch due to pre-existing colliding file at output path sets isError: true.
    const blockedDir = path.join(root, "mcp-blocked");
    const sentinelPath = path.join(blockedDir, path.basename(butterflyCut.path));
    const sentinel = Buffer.from("EXISTING-MCP-FILE\n");
    await mkdir(blockedDir, { recursive: true });
    await writeFile(sentinelPath, sentinel);

    const blocked = await callBatch({ inputs: [butterflyPath], steps: ["cutout"], outputDir: blockedDir });
    assert.equal(blocked.isError, true, "all-failed MCP batch must set isError: true");
    assert.equal(blocked.structuredContent.ok, false);
    assert.deepEqual(
      [blocked.structuredContent.total, blocked.structuredContent.succeeded, blocked.structuredContent.failed, blocked.structuredContent.skipped],
      [1, 0, 1, 0],
    );
    assert.ok((await readFile(sentinelPath)).equals(sentinel), "MCP batch must preserve pre-existing colliding file");
    await assertSnapshotsUnchanged(inputsSnap, "all MCP inputs unchanged after blocked batch");
  });
});
