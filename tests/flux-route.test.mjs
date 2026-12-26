import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";

test("image preview requires the development binding, loopback and local relay", async () => {
  const local = "http://127.0.0.1:60949";
  const route = (origin, flag, viaRelay) => worker.fetch(new Request(origin + "/generate-image?td_probe=audit", {
    headers: { accept: "text/html", ...(viaRelay && { "x-tooldrawer-flux": "local" }) },
  }), { FLUX_DEV: flag }, { waitUntil() {} });
  for (const args of [[local, undefined, true], [local, "1", false], ["https://example.com", "1", true]]) {
    assert.equal((await route(...args)).status, 404);
  }
  const page = await route(local, "1", true);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Image Generator/);
});
