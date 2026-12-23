// Which files the production proof asks the live site for.
import test from "node:test";
import assert from "node:assert/strict";
import { linkedPaths, fetchable, chunkPaths } from "../scripts/proof/lib/served.mjs";
import { loadProofs } from "../scripts/proof/run.mjs";

const b = s => Buffer.from(s);

test("production proof requests all static chunks and still understands inline builds", () => {
  const paths = Object.freeze(["/panel-2.js", "/chunk-1.js"]);
  const expected = ["/chunk-1.js", "/panel-2.js"];
  assert.deepEqual(chunkPaths({ CHUNK_PATHS: paths }), expected);
  assert.deepEqual(chunkPaths({ CHUNKS: { "/panel-2.js": "panel", "/chunk-1.js": "code" }}), expected);
  for (const bad of [{}, { CHUNK_PATHS: [] }, { CHUNKS: {} }, { CHUNK_PATHS: ["bad"] }]) {
    assert.throws(() => chunkPaths(bad), /chunk paths/i);
  }
});

test("linkedPaths finds same-origin text links, escaped or not, and relative module imports", () => {
  const html = '<script src="/panel.js?v=1"></script><link href="/home.css"><a href="https://example.com/x.js"></a><img src="/art/a.png"><div data-src="/viewer.js?v=2" data-css="/viewer.css"></div>';
  assert.deepEqual(linkedPaths(b(html), "/").sort(), ["/home.css", "/panel.js?v=1", "/viewer.css", "/viewer.js?v=2"]);
  const js = 'import{a}from"./panel-w3mg01k4.js";x=`<script type="module" src=\\"/panel.js?v=abc\\"><\\/script>`;y=`/${t}`';
  assert.deepEqual(linkedPaths(b(js), "/panel.js?v=abc").sort(), ["/panel-w3mg01k4.js", "/panel.js?v=abc"]);
  assert.equal(fetchable("/api/status"), false);
  assert.equal(fetchable("/mcp"), false);
  assert.equal(fetchable("//cdn.example.com/x.js"), false);
  assert.equal(fetchable("/voice"), true);
});

test("the production and panel-outcome proofs load with mutations", async () => {
  const ids = Object.fromEntries((await loadProofs()).map(p => [p.id, p]));
  assert.deepEqual(ids.production.needs, ["production", "network"]);
  assert.ok(ids.production.mutations.length >= 4 && ids.production.mutations.every(m => m.env?.PROOF_SITE === "local" && m.serve));
  assert.deepEqual(ids["panel-outcome"].needs, ["slot"]);
  assert.ok(ids["panel-outcome"].mutations.every(m => m.patch?.length));
});

test("relative imports in stored bundles resolve from the URL the browser loads", () => {
  const script = b('import { x } from "./chunk-abcdefgh.js"');
  const storage = "/static/deadbeef1234/tools.js";
  const assets = { "/tools.js": { file: storage } };
  assert.deepEqual(linkedPaths(script, storage, assets), ["/chunk-abcdefgh.js"]);
  assert.deepEqual(linkedPaths(script, "/other/entry.js", assets), ["/other/chunk-abcdefgh.js"]);
});
