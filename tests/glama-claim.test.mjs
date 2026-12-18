import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";

const get = (env, init) => worker.fetch(new Request("https://tooldrawer.app/.well-known/glama.json", init), env);
const claim = '{"$schema":"https://glama.ai/mcp/schemas/connector.json","claim":"example-token"}';

test("Glama claim file is absent until the claim JSON is configured", async () => {
  for (const env of [{}, { GLAMA_CONNECTOR_CLAIM: "  " }, { GLAMA_CONNECTOR_CLAIM: "not json" }, { GLAMA_CONNECTOR_CLAIM: "[1]" }]) {
    const res = await get(env);
    assert.equal(res.status, 404);
  }
});

test("Glama claim file serves the configured JSON unchanged", async () => {
  const res = await get({ GLAMA_CONNECTOR_CLAIM: `\n${claim}\n` });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/json/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), JSON.parse(claim));
  const head = await get({ GLAMA_CONNECTOR_CLAIM: claim }, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});
