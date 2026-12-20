import test from "node:test";
import assert from "node:assert/strict";
import models from "../src/tools/model-files.json" with { type: "json" };

test("the original script is measured without edge compression and gzip keeps its encoding", async t => {
  const saved = { ...models };
  t.after(() => { Object.assign(models, saved); process.argv.pop(); });
  for (const key in models) if (key !== "rnnoise") delete models[key];
  const file = models.rnnoise.files["dist/rnnoise.js"];
  const seen = new Map();
  t.mock.method(globalThis, "fetch", async (url, { method, headers }) => {
    assert.equal(method, "HEAD");
    const gzip = url.endsWith(".bin.gz");
    const encoding = headers["Accept-Encoding"];
    seen.set(gzip, encoding);
    return new Response(null, { headers: {
      "content-type": "text/javascript",
      "content-length": gzip || encoding !== "identity" ? file.gzip : file.bytes,
      "cache-control": "immutable, no-transform",
      "access-control-allow-origin": "*",
      "content-encoding": encoding,
    } });
  });
  process.argv.push("--verify");
  await import("../scripts/models.mjs");
  assert.deepEqual(seen, new Map([[true, "gzip"], [false, "identity"]]));
});
