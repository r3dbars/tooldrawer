// Browser QA must use the exact origin pins, even when the upstream hosts are unreachable.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeModels, serveModels, verifiedWeight } from "../scripts/bench/mcp-perf-serve.mjs";
import { FIND_MOMENTS_ASSETS } from "../src/tools/find-moments/assets.js";
import { IDENTIFY_SPEAKERS_ASSETS } from "../src/tools/identify-speakers/assets.js";
import { REMOVE_MUSIC_ASSETS } from "../src/tools/remove-music/assets.js";
import { UPSCALE_MODEL } from "../src/tools/compact-worker.js";

const offline = { QA_MODEL_CACHE: "1", QA_OFFLINE_WEIGHTS: "1" };
const origin = "http://127.0.0.1:1234";
const pins = [...FIND_MOMENTS_ASSETS, ...IDENTIFY_SPEAKERS_ASSETS, ...REMOVE_MUSIC_ASSETS]
  .map(({ url, pin }) => [url, pin.sha256]);
const upscaleSha = Buffer.from(UPSCALE_MODEL.integrity.slice(7), "base64").toString("hex");
pins.push([UPSCALE_MODEL.url, upscaleSha]);
if (UPSCALE_MODEL.backup) pins.push([UPSCALE_MODEL.backup, upscaleSha]);

async function router(env, destination = origin) {
  const routes = [];
  await routeModels({ route(pattern, handle) { routes.unshift({ pattern, handle }); } }, destination, undefined, env);
  return (url, method = "GET") => {
    const hit = routes.find(r => r.pattern.test(url));
    return hit ? hit.handle({
      request: () => ({ url: () => url, method: () => method }),
      fulfill: response => response, abort: () => "blocked", fallback: () => "network",
    }) : "unmatched";
  };
}

test("origin replay needs both flags and an exact loopback destination", async () => {
  for (const env of [{}, { QA_MODEL_CACHE: "1" }, { QA_OFFLINE_WEIGHTS: "1" }, { ...offline, QA_OFFLINE_WEIGHTS: "0" }]) {
    const ask = await router(env);
    for (const [url] of pins) assert.equal(await ask(url), "unmatched");
  }
  for (const host of ["https://example.com", origin + "@example.com", origin + "/other", "http://127.0.0.1.example.com"])
    await assert.rejects(router(offline, host), /loopback/);
});

for (const override of [{ E2E_PROD: "1" }, { QA_DIRECTORY_ORIGIN: "https://example.com" }]) {
  test(`offline weights reject ${Object.keys(override)[0]} before routing or cache checks`, async () => {
    const env = { ...offline, ...override };
    const context = { route() { assert.fail("registered a route"); } };
    await assert.rejects(routeModels(context, origin, undefined, env), /local QA/);
    await assert.rejects(serveModels({ dir: "missing-qa-weights", env }), /local QA/);
  });
}

test("target overrides leave ordinary cache runs alone without the two replay flags", async () => {
  for (const flags of [{}, { QA_MODEL_CACHE: "1" }, { QA_OFFLINE_WEIGHTS: "1" }]) {
    const env = { ...flags, E2E_PROD: "1", QA_DIRECTORY_ORIGIN: "https://example.com" };
    const server = await serveModels({ env });
    try {
      const ask = await router(env, server.origin);
      assert.equal(await ask(UPSCALE_MODEL.url), "unmatched");
    } finally { server.close(); }
  }
});

test("only the exact origin GETs redirect to their own local objects", async () => {
  const ask = await router({ ...offline, E2E_PROD: "", QA_DIRECTORY_ORIGIN: "" });
  assert.equal(new Set(pins.map(([url]) => url)).size, pins.length);
  for (const [url, sha] of pins) {
    assert.deepEqual(await ask(url), { status: 302, headers: {
      "access-control-allow-origin": "*", location: origin + "/" + sha + ".bin",
    } });
    for (const method of ["HEAD", "POST", "PUT"]) assert.equal(await ask(url, method), "blocked");
    const others = [url + "?download=true", url + ".bak"];
    if (url.includes("/resolve/")) others.push(url.replace(/resolve\/[a-f0-9]+/, "resolve/main"));
    for (const other of others) assert.equal(await ask(other), "blocked");
    assert.equal(await ask(url.replace(/https:\/\/[^/]+/, "https://example.com")), "unmatched");
  }
});

test("offline QA checks length and digest before serving bytes or opening a listener", async t => {
  const dir = await mkdtemp(join(tmpdir(), "qa-weights-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(serveModels({ dir, env: offline }), /ENOENT/);
  const sha256 = createHash("sha256").update("good").digest("hex");
  const pin = { bytes: 4, sha256 };
  const path = join(dir, sha256 + ".bin");
  await writeFile(path, "good");
  assert.equal((await verifiedWeight(dir, pin)).toString(), "good");
  for (const bad of ["bad", "bad!!", "evil"]) {
    await writeFile(path, bad);
    await assert.rejects(verifiedWeight(dir, pin), /does not match/);
  }
});
