import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { read } from "./helpers.mjs";

// The build swaps app-extras.js for app-extras-lazy.js, so both must offer the
// same functions. Read the export names from source: the eager module pulls in
// the library, which expects a page.
const exportsOf = (src) => [...src.matchAll(/^export (?:async )?function (\w+)/gm)].map(m => m[1]).sort();

test("app-extras.js and app-extras-lazy.js export the same API", () => {
  const eager = exportsOf(read("src/ui/app-extras.js"));
  const lazy = exportsOf(read("src/ui/app-extras-lazy.js"));
  assert.deepEqual(eager, ["getIntentHelpers", "getLibrary", "loadIntentHelpers", "loadLibrary"]);
  assert.deepEqual(lazy, eager);
  // No other export forms that the name scan would miss.
  for (const src of [read("src/ui/app-extras.js"), read("src/ui/app-extras-lazy.js")])
    assert.doesNotMatch(src, /^export (?:const|let|var|default|\{|\*)/m);
});

test("the build swaps the lazy extras in for every shell module that imports them", () => {
  const build = read("scripts/build-html.mjs");
  const swap = build.match(/onResolve\(\{ filter: \/\^\\\.\\\/app-extras\\\.js\$\/ \}[\s\S]*?if \((\/.*?\/)\.test/);
  assert.ok(swap, "app-extras swap not found in build-html.mjs");
  const importers = readdirSync(new URL("../src/ui/", import.meta.url))
    .filter(f => f.endsWith(".js") && /from "\.\/app-extras\.js"/.test(read(`src/ui/${f}`)));
  assert.ok(importers.length);
  const pattern = new RegExp(swap[1].slice(1, -1));
  for (const file of importers) assert.match(`/repo/src/ui/${file}`, pattern, file);
});
