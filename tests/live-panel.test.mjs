import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";

const endpoint = "https://tooldrawer.app/live-api/panel";
const get = (query, init) => worker.fetch(new Request(endpoint + query, init), {});

test("homepage chat uses fixed examples and the local panel without CORS", async () => {
  for (const id of ["voice", "transcribe", "clean-audio", "cutout", "upscale"]) {
    const response = await get("?tool=" + id, { headers: { "sec-fetch-site": "same-origin" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(response.headers.has("access-control-allow-origin"), false);
    const { panelHtml, offer } = await response.json();
    assert.match(panelHtml, /saveData:true/);
    assert.equal(offer.structuredContent.tab, id);
    if (id === "voice") assert.match(offer.structuredContent.text, /^A tiny radio/);
  }
  const head = await get("?tool=voice", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
});

test("homepage chat rejects unlisted tools, user arguments and cross-site calls", async () => {
  for (const query of ["", "?tool=youtube", "?tool=voice&tool=voice", "?tool=voice&text=private", "?file=private"]) {
    const response = await get(query);
    assert.equal(response.status, 400);
    assert.equal(await response.text(), "");
  }
  assert.equal((await get("?tool=voice", { method: "POST", body: "private" })).status, 405);
  for (const headers of [{ origin: "https://example.com" }, { "sec-fetch-site": "cross-site" }]) {
    assert.equal((await get("?tool=voice", { headers })).status, 403);
  }
});
