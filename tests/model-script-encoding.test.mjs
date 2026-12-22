import test from "node:test";
import assert from "node:assert/strict";
import models from "../src/tools/model-files.json" with { type: "json" };
import upscaler from "../src/tools/upscale-model.json" with { type: "json" };

test("the release check covers the website upscaler, measures the original script without edge compression and keeps gzip encoded", async t => {
  const saved = { ...models };
  t.after(() => { Object.assign(models, saved); process.argv.pop(); });
  for (const key in models) if (key !== "rnnoise") delete models[key];
  const file = models.rnnoise.files["dist/rnnoise.js"];
  const enlarger = upscaler["realesr-general-x4v3-onnx"].files["realesr-general-x4v3.onnx"];
  const seen = new Map(), checked = [];
  t.mock.method(globalThis, "fetch", async (url, { method, headers }) => {
    assert.equal(method, "HEAD");
    const gzip = url.endsWith(".bin.gz");
    const encoding = headers["Accept-Encoding"];
    if (url.includes(enlarger.sha256)) {
      checked.push(url.split("/").at(-1));
      return new Response(null, { headers: {
        "content-type": "application/octet-stream", "content-length": gzip ? enlarger.gzip : enlarger.bytes,
        "cache-control": "immutable, no-transform", "access-control-allow-origin": "*", "content-encoding": gzip ? "gzip" : "",
      } });
    }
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
  assert.deepEqual(checked.sort(), [enlarger.sha256 + ".bin", enlarger.sha256 + ".bin.gz"]);
});
