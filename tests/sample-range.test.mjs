import { test } from "node:test";
import assert from "node:assert/strict";
import { sample } from "../src/worker/sample.js";

const url = "https://example.com/examples/clean.mp3";
const media = (etag = '"current"') => new Response("0123456789", {
  headers: { "content-type": "audio/mpeg", "content-length": "10", "access-control-allow-origin": "*", etag },
});
const asset = { ASSETS: { fetch: () => media() } };

for (const [header, expected, body] of [
  ["bytes=2-4", "bytes 2-4/10", "234"],
  ["Bytes=0-1", "bytes 0-1/10", "01"],
  ["bytes=7-", "bytes 7-9/10", "789"],
  ["bytes=-2", "bytes 8-9/10", "89"],
  ["bytes=8-20", "bytes 8-9/10", "89"],
  ["bytes=10-", "bytes */10", ""],
  ["bytes=-0", "bytes */10", ""],
  ["bytes=0-1,4-6", null, "0123456789"],
  ["bytes=5-2", null, "0123456789"],
]) {
  test("demo audio " + header, async () => {
    const res = await sample(new Request(url, { headers: { Range: header } }), asset);
    assert.equal(res.status, !expected ? 200 : body ? 206 : 416);
    assert.equal(res.headers.get("content-range"), expected);
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("content-type"), "audio/mpeg");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("content-length"), body ? String(body.length) : null);
    assert.equal(await res.text(), body);
  });
}

test("homepage clips keep their cache policy and validators on GET, HEAD and seeks", async () => {
  for (const name of ["speech/v1/af_heart-radio", "podcast", "original", "clean"]) {
    const cache = name.startsWith("speech/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=604800, stale-while-revalidate=2592000";
    for (const [method, headers, status] of [
      ["GET", {}, 200],
      ["HEAD", {}, 200],
      ["GET", { range: "bytes=2-4" }, 206],
      ["HEAD", { range: "bytes=2-4" }, 200],
    ]) {
      const request = new Request(`https://example.com/examples/${name}.mp3`, { method, headers });
      const res = await sample(request, asset);
      assert.equal(res.status, status);
      assert.equal(res.headers.get("cache-control"), cache);
      assert.equal(res.headers.get("etag"), '"current"');
      assert.equal(res.headers.get("accept-ranges"), "bytes");
      assert.equal(res.headers.get("content-length"), status === 206 ? "3" : "10");
      assert.equal(res.headers.get("content-range"), status === 206 ? "bytes 2-4/10" : null);
      if (method === "HEAD") assert.equal(res.body, null);
      else assert.equal(await res.text(), status === 206 ? "234" : "0123456789");
    }
  }
});

test("If-Range needs a matching strong tag before resuming a cached clip", async () => {
  for (const [range, validator, etag, status] of [
    ["bytes=7-", '"current"', '"current"', 206],
    ["bytes=7-", '"previous"', '"current"', 200],
    ["bytes=10-", '"previous"', '"current"', 200],
    ["bytes=7-", 'W/"current"', 'W/"current"', 200],
    ["bytes=7-", "Mon, 01 Jan 2024 00:00:00 GMT", '"current"', 200],
  ]) {
    const upstream = media(etag);
    const request = new Request(url, { headers: { range, "if-range": validator } });
    const res = await sample(request, { ASSETS: { fetch: () => upstream } });
    assert.equal(res.status, status);
    assert.equal(res.headers.get("content-range"), status === 206 ? "bytes 7-9/10" : null);
    if (status === 200) assert.equal(upstream.bodyUsed, false);
    assert.equal(await res.text(), status === 206 ? "789" : "0123456789");
  }
});
