import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edgeControl, proof } from "../scripts/proof/proofs/live-detection.mjs";

test("a quiet window still exposes a missing edge source or time window", t => {
  const root = mkdtempSync(join(tmpdir(), "edge-control-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts/analytics"), { recursive: true });
  for (const path of ["src", "scripts/loop", "scripts/analytics/findings.mjs"])
    symlinkSync(join(process.cwd(), path), join(root, path));
  const file = "scripts/analytics/edge-findings.mjs";
  const original = readFileSync(file, "utf8");
  const window = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z" };
  writeFileSync(join(root, file), original);
  const row = edgeControl(root, window, 0, 0);
  assert.equal(row.source, "edge");
  assert.deepEqual(row.window, window);
  for (const id of ["finder-drops-window", "finder-drops-source"]) {
    const [patch] = proof.mutations.find(m => m.id === id).patch;
    assert.equal(patch.file, file);
    writeFileSync(join(root, file), original.replace(patch.find, patch.replace));
    assert.equal(edgeControl(root, window, 0, 0), null, id);
  }
});
