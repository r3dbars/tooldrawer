import { test } from "node:test";
import assert from "node:assert/strict";
import { sample } from "../src/worker/sample.js";

const asset = { ASSETS: { fetch: async () => new Response("0123456789", {
  headers: { "content-type": "audio/mpeg", "content-length": "10", "access-control-allow-origin": "*" },
}) } };

for (const [header, expected, body] of [
  ["bytes=2-4", "bytes 2-4/10", "234"],
  ["bytes=7-", "bytes 7-9/10", "789"],
  ["bytes=-2", "bytes 8-9/10", "89"],
  ["bytes=8-20", "bytes 8-9/10", "89"],
  ["bytes=10-", "bytes */10", ""],
  ["bytes=-0", "bytes */10", ""],
  ["bytes=0-1,4-6", null, "0123456789"],
  ["bytes=5-2", null, "0123456789"],
]) {
  test("demo audio " + header, async () => {
    const res = await sample(new Request("https://example.com/", { headers: { Range: header } }), asset);
    assert.equal(res.status, !expected ? 200 : body ? 206 : 416);
    assert.equal(res.headers.get("content-range"), expected);
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("content-type"), "audio/mpeg");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("content-length"), body ? String(body.length) : null);
    assert.equal(await res.text(), body);
  });
}
