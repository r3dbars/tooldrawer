import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installDelivery } from "../src/tools/delivery.js";

const url = "https://huggingface.co/onnx-community/test/resolve/main/weights";
function fixture(rate, pieces, fetch, size = pieces.join("").length) {
  const parts = pieces.map(data => createHash("sha256").update(data).digest("base64"));
  const scope = {
    navigator: { connection: { downlink: rate } }, location: { origin: "https://tooldrawer.app" },
    fetch: (path, options) => {
      const index = parts.findIndex(hash => path.endsWith(Buffer.from(hash, "base64").toString("hex") + ".bin"));
      if (index >= 0) assert.equal(options.integrity, "sha256-" + parts[index]);
      return fetch(index, path, options);
    },
  };
  installDelivery({ test: { revision: "pinned", files: { weights: { parts, bytes: size } } } }, scope);
  return scope;
}

for (const rate of [1, 10]) {
  test("download is ordered and complete at " + rate + " Mbps", async () => {
    const parts = ["a", "bc", "def", "gh", "i"];
    const seen = [];
    const scope = fixture(rate, parts, async i => {
      seen.push(i);
      if (i === 0) await new Promise(resolve => setTimeout(resolve, 5));
      return new Response(parts[i]);
    });
    const res = await scope.fetch(url);
    assert.equal(res.headers.get("content-length"), "9");
    assert.equal(await res.text(), parts.join(""));
    assert.deepEqual(seen, [0,1,2,3,4]);
  });
}

test("probe and warm-up never download model bytes", async () => {
  const scope = fixture(10, ["a", "bc"], () => assert.fail("unexpected network request"));
  const response = await scope.fetch(url, { headers: { Range: "bytes=0-0" } });
  assert.equal(response.headers.get("content-length"), "3");
  scope.onlyCachedModels = true;
  await assert.rejects(scope.fetch(url), /uncached/);
});

test("retry a single failed piece and reject a truncated response", async () => {
  let count = 0;
  const scope = fixture(10, ["a", "b"], async (i, path, options) => {
    if (i === 1 && !count++) return new Response(null, { status: 503 });
    if (i === 1) assert.equal(options.cache, "reload");
    return new Response(i ? "b" : "a");
  });
  assert.equal(await (await scope.fetch(url)).text(), "ab");
  assert.equal(count, 2);
  const short = fixture(1, ["a", "b"], async () => new Response("a"), 3);
  await assert.rejects((await short.fetch(url)).text(), /Incomplete/);
});

test("a bad origin voice pack cannot poison the cache", async () => {
  const scope = fixture(10, ["voice"], async (i, path) => {
    if (i >= 0) return new Response(null, { status: 404 });
    assert.match(path, /resolve\/pinned\//);
    return new Response("error");
  });
  await assert.rejects(scope.fetch(url), /Corrupt/);
});
