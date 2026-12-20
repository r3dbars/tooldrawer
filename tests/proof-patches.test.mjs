import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadProofs } from "../scripts/proof/run.mjs";

// Catch stale mutations during npm test, before starting a browser or pulling telemetry.
test("each proof mutation still targets one location in the current code", async () => {
  for (const proof of await loadProofs()) {
    for (const mutation of proof.mutations) {
      const files = new Map();
      for (const { file, find, replace } of mutation.patch ?? []) {
        const text = files.get(file) ?? readFileSync(file, "utf8");
        const at = text.indexOf(find);
        assert.ok(at >= 0 && at === text.lastIndexOf(find), proof.id + "/" + mutation.id + " in " + file);
        files.set(file, text.slice(0, at) + replace + text.slice(at + find.length));
      }
    }
  }
});
