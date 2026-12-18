import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { captionOrigin } from "../scripts/caption-origin.mjs";
import { youtubeResponse } from "../src/worker/youtube.js";

const token = "a".repeat(64);
const env = { CAPTION_TOKEN: token, CAPTION_ORIGIN: "https://origin.example" };
const id = "abcDE123_-4";
const sample = { language: "en", title: "Test", automatic: false, cues: [{ ms: 1200, text: "Caption." }] };

test("private caption origin authenticates, limits inputs, and merges concurrent requests", async t => {
  let count = 0, grant;
  const server = captionOrigin(token, async key => {
    assert.equal(key, id);
    count++;
    await new Promise(resolve => { grant = resolve; });
    return Response.json(sample);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const prefix = "http://127.0.0.1:" + server.address().port + "/captions/";
  const options = { headers: { authorization: "Bearer " + token } };
  assert.equal((await fetch(prefix + id)).status, 404);
  assert.equal((await fetch(prefix + id + "?si=private", options)).status, 400);
  assert.equal((await fetch(prefix + id, { ...options, method: "POST" })).status, 404);
  assert.equal(count, 0);
  let arrived = 0;
  server.on("request", () => { if (++arrived === 2) setImmediate(() => grant()); });
  const results = await Promise.all([fetch(prefix + id, options), fetch(prefix + id, options)]);
  assert.equal(count, 1);
  for (const r of results) assert.deepEqual(await r.json(), sample);
});

test("Worker sends only the ID, rejects redirects and keeps private origin data out of client responses", async () => {
  const response = await youtubeResponse(id, async (url, options) => {
    assert.equal(url, env.CAPTION_ORIGIN + "/captions/" + id);
    assert.equal(options.redirect, "manual");
    assert.deepEqual(options.headers, { authorization: "Bearer " + token });
    return Response.json({ ...sample, secret: token });
  }, env);
  assert.deepEqual(await response.json(), sample);
  const noNetwork = () => assert.fail("unexpected network");
  for (const bad of ["http://origin.example", "https://user@origin.example", "https://origin.example/path"]) {
    assert.equal((await youtubeResponse(id, noNetwork, { ...env, CAPTION_ORIGIN: bad })).status, 503);
  }
  for (const [result, status] of [[Response.redirect("https://example.com"), 503],
    [Response.json({ ...sample, cues: [{ ms: -1, text: "x" }] }), 503],
    [new Response(token, { status: 404 }), 503],
    [new Response(token, { status: 404, headers: { "x-tooldrawer-caption-error": "no_captions" } }), 404], [new Response(token, { status: 429 }), 503]]) {
    const r = await youtubeResponse(id, async () => result, env);
    assert.equal(r.status, status);
    assert.ok(!(await r.text()).includes(token));
  }
});
