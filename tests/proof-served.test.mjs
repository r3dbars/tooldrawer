// The production proof compares served bodies byte for byte, except for the build-path chunk id.
import test from "node:test";
import assert from "node:assert/strict";
import { normalize, linkedPaths, fetchable, sha256, chunkPaths } from "../scripts/proof/lib/served.mjs";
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

test("normalize replaces only the build-path entry id and the versions derived from it", () => {
  const a = 'var X;t(import.meta.url,["v4vbyp0s",_c,"bf5kfy7z"]);src="/panel.js?v=13da571b82aa" href="/in-chat/page.js?v=d81ded68556c" href="/tools.css?v=0123456789ab"';
  const c = 'var X;t(import.meta.url,["s2cjyzq9",_c,"bf5kfy7z"]);src="/panel.js?v=f5a4704582a4" href="/in-chat/page.js?v=acd8293fb543" href="/tools.css?v=0123456789ab"';
  const na = normalize(b(a)), nc = normalize(b(c));
  assert.equal(na.changed, true);
  assert.equal(sha256(na.bytes), sha256(nc.bytes));
  assert.match(na.bytes.toString(), /\["<entry>",_c,"bf5kfy7z"\]/);
  assert.match(na.bytes.toString(), /\/tools\.css\?v=0123456789ab/);
  // Any other difference still shows.
  assert.notEqual(sha256(normalize(b(a.replace("bf5kfy7z", "bf5kfy7y"))).bytes), sha256(nc.bytes));
  assert.notEqual(sha256(normalize(b(a.replace("/tools.css?v=0123456789ab", "/tools.css?v=0123456789ac"))).bytes), sha256(nc.bytes));
});

test("normalize leaves binary bodies and untouched text alone", () => {
  const bin = Buffer.from([0xff, 0xfe, 0x00, 0x81]);
  assert.equal(normalize(bin).bytes, bin);
  assert.equal(normalize(b("plain")).changed, false);
});

test("linkedPaths finds same-origin text links, escaped or not, and relative module imports", () => {
  const html = '<script src="/in-chat/page.js?v=1"></script><link href="/home.css"><a href="https://example.com/x.js"></a><img src="/art/a.png"><div data-src="/in-chat/drawer.js?v=2" data-css="/in-chat/drawer.css"></div>';
  assert.deepEqual(linkedPaths(b(html), "/").sort(), ["/home.css", "/in-chat/drawer.css", "/in-chat/drawer.js?v=2", "/in-chat/page.js?v=1"]);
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
