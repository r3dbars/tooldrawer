import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Every engine that imports Transformers.js should load the same release, so
// a model behaves the same in each tool and the runtime downloads once.
const FILES = [
  "src/tools/engine-runtime.js",
  "src/tools/inference.js",
  "src/tools/workflow-models.js",
  "scripts/bench/models.mjs",
];
// kokoro-js 1.2.1 bundles Transformers 3.5.1. Its mirror fallback names that
// copy's WASM folder, and nothing else may use it.
const KOKORO = { runtime: "kokoro-js@1.2.1", transformers: "3.5.1" };

test("one Transformers.js release across engines, apart from the bundled Kokoro runtime", () => {
  const versions = new Map();
  for (const file of FILES) {
    const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    for (const [, version] of source.matchAll(/@huggingface\/transformers@(\d+\.\d+\.\d+)/g)) {
      if (version === KOKORO.transformers) {
        assert.ok(source.includes(KOKORO.runtime), `${file} names Transformers ${version} without ${KOKORO.runtime}`);
        assert.match(source, /wasmPaths = fastly \+ "npm\/@huggingface\/transformers@3\.5\.1\/dist\/"/);
        continue;
      }
      versions.set(version, [...(versions.get(version) || []), file]);
    }
  }
  assert.deepEqual([...versions.keys()], ["4.3.2"], JSON.stringify(Object.fromEntries(versions)));
  for (const file of FILES) assert.ok(versions.get("4.3.2").includes(file), file + " should import 4.3.2");
});
