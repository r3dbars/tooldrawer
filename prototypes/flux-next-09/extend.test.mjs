import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";

function trial(t) {
  const cwd = mkdtempSync(join(tmpdir(), "extend-image-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (...options) => spawnSync(process.execPath, [
    fileURLToPath(new URL("./extend.mjs", import.meta.url)),
    "--input", "source.png", "--size", "512x512", "--output", "result.png", ...options,
  ], {
    cwd, encoding: "utf8",
    env: { ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomBytes(5).toString("hex") },
  });
  return {
    run,
    save: (name, bytes) => writeFileSync(join(cwd, name), bytes),
    read: () => readFileSync(join(cwd, "result.png")),
  };
}

test("saved PNG preserves transparent RGB, partial alpha and placement, and refuses overwrite", t => {
  const { save, run, read } = trial(t);
  const pixels = new Uint8Array(5 * 4 * 4).fill(255);
  pixels.set([23, 45, 67, 0, 210, 15, 25, 127], 24);
  save("source.png", encodePng(5, 4, pixels));
  const job = run("--x", "3", "--y", "0");
  assert.equal(job.status, 0, job.stderr);
  const { method, original, seams } = JSON.parse(job.stdout);
  assert.equal(method, "edge");
  assert.deepEqual(original, { width: 5, height: 4, x: 3, y: 0 });
  assert.deepEqual(Object.keys(seams), ["left", "right", "bottom"]);
  const saved = read();
  const png = parsePng(saved);
  assert.deepEqual([png.width, png.height, png.colorType], [512, 512, 6]);
  for (let i = 0; i < 4; i++) {
    const offset = 4 * (512 * i + 3);
    assert.deepEqual(png.pixels.slice(offset, offset + 20), pixels.slice(i * 20, i * 20 + 20));
  }
  const again = run();
  assert.equal(again.status, 1);
  assert.match(again.stderr, /new output/);
  assert.deepEqual(read(), saved);
});

test("invalid file, placement and unfinished margin fail before save, then a new candidate works", t => {
  const { save, run, read } = trial(t);
  save("source.png", "invalid");
  assert.match(run().stderr, /PNG/);
  const source = new Uint8Array([15, 20, 10, 0]);
  save("source.png", encodePng(1, 1, source));
  assert.match(run("--x", "512").stderr, /fit/);
  assert.match(run().stderr, /opaque edge/);
  const candidate = new Uint8Array(512 * 512 * 4).fill(255);
  candidate[3] = 254;
  save("other.png", encodePng(512, 512, candidate));
  const invalid = run("--candidate", "other.png");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /unfilled/);
  assert.throws(read, { code: "ENOENT" });
  candidate[3] = 255;
  save("other.png", encodePng(512, 512, candidate));
  const result = run("--candidate", "other.png");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).method, "candidate");
  candidate.set(source, (255 * 512 + 255) * 4);
  assert.deepEqual(parsePng(read()).pixels, candidate);
});
