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
  const html = await page.text();
  assert.match(html, /Image Generator/);
  assert.match(html, /optional PNG, JPEG or WebP picture to edit/);
  assert.doesNotMatch(html, /generate-image\.(md|webp)/);
  assert.match(html, /name="robots" content="noindex"/);
});

test("the image beta needs both the site build and the exact Worker binding", async () => {
  const { STATIC_ASSETS } = await import("../src/worker/html.generated.js");
  const built = process.env.TOOLDRAWER_FLUX_BETA === "1" && process.env.TOOLDRAWER_FLUX_DEV !== "1";
  const route = (path, flag) => worker.fetch(new Request("https://example.com" + path + "?td_probe=audit"), {
    FLUX_BETA: flag,
    ASSETS: { fetch: request => new Response(new URL(request.url).pathname) },
  }, { waitUntil() {} });
  for (const flag of [undefined, "0", "true", 1]) {
    assert.equal((await route("/generate-image", flag)).status, 404);
  }
  const page = await route("/generate-image", "1");
  assert.equal(page.status, built ? 200 : 404);
  if (built) assert.match(await page.text(), /Image Generator/);
  for (const [path, mime] of [
    ...["engine", "delivery", "device", "edit", "kernels"].map(name => [`/flux/${name}.js`, "text/javascript"]),
    ...["manifest", "shapes"].map(name => [`/flux/${name}.json`, "application/json"]),
    ...["flat", "tools"].map(kind => [`/art/${kind}/generate-image.svg`, "image/svg+xml"]),
  ]) {
    assert.equal(Object.hasOwn(STATIC_ASSETS, path), built, path);
    assert.equal((await route(path, "0")).status, 404);
    const response = await route(path, "1");
    assert.equal(response.status, built ? 200 : 404, path);
    if (built) {
      assert.equal(response.headers.get("content-type").split(";")[0], mime);
      assert.equal(await response.text(), STATIC_ASSETS[path].file);
    }
  }
  assert.equal((await route("/flux/files/weights", "1")).status, 404);
});

test("discovery cannot advertise a generator omitted from the build", async () => {
  const { STATIC_ASSETS } = await import("../src/worker/html.generated.js");
  const request = new Request("https://example.com/mcp?td_probe=audit", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "find_tool", arguments: { query: "image generator" } } }),
  });
  const reply = await worker.fetch(request, { FLUX_BETA: "1" }, { waitUntil() {} });
  const { result } = await reply.json();
  assert.ok(result.structuredContent);
  assert.equal(JSON.stringify(result).includes("/generate-image?td_probe=audit"),
    Object.hasOwn(STATIC_ASSETS, "/flux/delivery.js"));
});
