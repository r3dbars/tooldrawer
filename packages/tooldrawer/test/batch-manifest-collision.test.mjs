import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readlink, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { MANIFEST_NAME, runBatch } from "../src/core/batch.mjs";

async function batchFolder(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-paths-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "Café #1.wav"), outputDir = join(dir, "exports");
  await mkdir(outputDir);
  await writeFile(input, "synthetic recording");
  const execute = ({ outputPath }) => writeFile(outputPath, "new", { flag: "wx" });
  return { inputs: [input], outputDir, steps: ["transcribe"], execute };
}

it("does not replace a regular manifest that another writer substituted during a step", async t => {
  const job = await batchFolder(t);
  const file = join(job.outputDir, MANIFEST_NAME);
  const execute = async step => {
    await rename(file, file + ".before");
    await writeFile(file, "keep this record");
    await job.execute(step);
  };
  await assert.rejects(runBatch({ ...job, execute }), { details: { path: file, reason: "output_conflict" } });
  assert.equal(await readFile(file, "utf8"), "keep this record");
  await rename(file + ".before", file);
  assert.equal((await runBatch(job)).succeeded, 1);
});

for (const kind of ["symlink", "unrelated lock", "invalid checkpoints"]) {
  it(`keeps a reserved name that belongs to another file (${kind})`, async t => {
    const job = await batchFolder(t);
    const manifest = kind === "invalid checkpoints";
    const file = join(job.outputDir, manifest ? MANIFEST_NAME : ".tooldrawer-batch.lock");
    const data = manifest ? JSON.stringify({ kind: "tooldrawer-batch", version: 1, checkpoints: [] }) : "keep";
    if (kind === "symlink") await symlink(job.inputs[0], file, "file");
    else await writeFile(file, data);
    await assert.rejects(runBatch(job), {
      code: "invalid_input", details: manifest ? { path: file } : { path: file, reason: "output_conflict" },
    });
    if (kind === "symlink") assert.equal(await readlink(file), job.inputs[0]);
    else assert.equal(await readFile(file, "utf8"), data);
    await rename(file, file + ".kept");
    assert.equal((await runBatch(job)).succeeded, 1);
  });
}

for (const fault of ["unsupported", "occupied", "full"]) {
  it(`reserves the batch destination exclusively when linking fails (${fault})`, async t => {
    const job = await batchFolder(t);
    const { link, open, rename } = fs;
    let target;
    // Introduce a competing writer after the last existence check.
    const arrive = async path => {
      if (fault === "occupied" && path === target) await writeFile(path, "kept", { flag: "wx" });
    };
    fs.link = async (from, to) => {
      if (dirname(to) !== job.outputDir || !to.endsWith(".txt")) return link(from, to);
      target = to;
      throw Object.assign(Error("cannot link"), { code: fault === "full" ? "ENOSPC" : "ENOTSUP" });
    };
    fs.open = async (path, ...args) => { await arrive(path); return open(path, ...args); };
    fs.rename = async (from, to) => { await arrive(to); return rename(from, to); };
    syncBuiltinESMExports();
    let result;
    try {
      result = await runBatch(job);
    } finally {
      Object.assign(fs, { link, open, rename });
      syncBuiltinESMExports();
    }
    assert.ok(target);
    if (fault === "occupied") {
      assert.equal(result.items[0].reason, "output_conflict");
      assert.equal(await readFile(target, "utf8"), "kept");
      await rename(target, target + ".kept");
    } else if (fault === "full") {
      assert.equal(result.failed, 1);
      await assert.rejects(readFile(target), { code: "ENOENT" });
    } else {
      assert.equal(result.succeeded, 1);
      assert.equal(await readFile(target, "utf8"), "new");
    }
    const recovered = await runBatch(job);
    assert.equal(recovered.succeeded, 1);
    assert.equal(recovered.skipped, fault === "unsupported" ? 1 : 0);
  });
}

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
