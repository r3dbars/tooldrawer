import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readlink, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { MANIFEST_NAME, runBatch } from "../src/core/batch.mjs";

for (const scenario of ["dangling", "linked record", "swapped during a step"]) {
  it(`preserves the manifest symlink (${scenario})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "td-manifest-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const input = join(root, "clip.wav"), outputDir = join(root, "results");
    const manifest = join(outputDir, MANIFEST_NAME), target = join(root, "other.json");
    await mkdir(outputDir);
    await writeFile(input, "synthetic clip");
    const record = JSON.stringify({ kind: "tooldrawer-batch", version: 1, checkpoints: {} });
    if (scenario === "linked record") await writeFile(target, record);
    const swap = scenario === "swapped during a step";
    if (!swap) await symlink(target, manifest, "file");

    let calls = 0, original = record;
    const execute = async ({ outputPath }) => {
      calls++;
      if (swap) {
        await rename(manifest, target);
        original = await readFile(target, "utf8");
        await symlink(target, manifest, "file");
      }
      await writeFile(outputPath, "synthetic transcript", { flag: "wx" });
    };
    await assert.rejects(runBatch({ inputs: [input], steps: ["transcribe"], outputDir, execute }),
      { details: { path: manifest, reason: "output_conflict" } });
    assert.equal(calls, swap ? 1 : 0);
    assert.deepEqual(await readdir(outputDir), [MANIFEST_NAME]);
    assert.equal(await readlink(manifest), target);
    if (scenario === "dangling") await assert.rejects(readFile(target), { code: "ENOENT" });
    else assert.equal(await readFile(target, "utf8"), original);
  });
}
