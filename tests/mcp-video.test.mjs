// What Edit Video adds to the hosted server: its call, the route that serves its
// worker to chat panels, and the check that sends a chat without video codecs to
// the website.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { videoRuntime } from "../src/worker/video-runtime.js";
import { LOCAL_CLI_EXAMPLES } from "../src/connectors.js";
import { canEditVideo } from "../src/tools/edit-video/support.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";

const ORIGIN = "https://tooldrawer.app";
const PYPI = "https://files.pythonhosted.org";
const ctx = { waitUntil() {}, passThroughOnException() {} };
const rpc = async (path, method, params, env = {}) => JSON.parse(await (await worker.fetch(new Request(ORIGIN + path, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
}), env, ctx)).text());
const call = async (name, args, path = "/mcp") => rpc(path, "tools/call", { name, arguments: args });

test("edit_video opens its panel and says nothing has run", async () => {
  for (const [path, webUrl] of [["/mcp", ORIGIN + "/edit-video"]]) {
    const { result } = await call("edit_video", {}, path);
    const { tab, note, ...rest } = result.structuredContent;
    assert.equal(tab, "edit-video");
    assert.equal(rest.webUrl, webUrl);
    assert.match(note, /No file has been processed yet/);
    assert.match(note, /30 minutes/);
    assert.match(note, /580 MB/);
    assert.match(note, /Save video/);
    assert.match(note, /desktop browser/);
    // An agent that follows localCli must know which version can cut chosen words.
    assert.equal(rest.localCli, LOCAL_CLI_EXAMPLES["edit-video"]);
    assert.match(note, /Cutting chosen words by number needs tooldrawer 0\.12\.0 or later\. To pick words on screen, use the panel or the browser\..*run localCli instead\.$/);
    const needs = /command needs tooldrawer 0\.8\.0 or later and Google Chrome/;
    assert.match(note, needs);
    assert.match((await call("find_tool", { query: "remove ums from a video" }, path)).result.structuredContent.readyNow[0].howToOpen, needs);
    assert.ok(result._meta.ui.resourceUri);
    assert.deepEqual((await call("open_tool", { tool_id: "edit-video" }, path)).result.structuredContent, result.structuredContent);
  }
});

test("reframe_video names the version and browser its local command needs, and batch has a version too", async () => {
  for (const path of ["/mcp"]) {
    const { note, localCli } = (await call("reframe_video", {}, path)).result.structuredContent;
    assert.equal(localCli, LOCAL_CLI_EXAMPLES["reframe-video"]);
    assert.match(note, /No file has been processed yet/);
    assert.match(note, /local command needs tooldrawer 0\.9\.0 or later and Google Chrome.*run localCli instead\.$/);
    assert.doesNotMatch(note, /batch --help/);
    const single = (await call("find_tool", { query: "make a wide video vertical" }, path)).result.structuredContent;
    assert.doesNotMatch(single.note, /batch --help/);
    // Local captioning ships in 0.10.0.
    const captions = (await call("add_captions", {}, path)).result.structuredContent;
    assert.equal(captions.localCli, LOCAL_CLI_EXAMPLES["add-captions"]);
    assert.match(captions.note, /run localCli instead/);
    const found = (await call("find_tool", { query: "make a folder of wide videos vertical" }, path)).result.structuredContent;
    assert.equal(found.readyNow[0].id, "reframe-video");
    assert.match(found.readyNow[0].howToOpen, /0\.9\.0 or later/);
    assert.match(found.note, /tooldrawer batch --help \(0\.9\.0 or later\)/);
  }
});

test("edit_video takes no file, path or link, and never repeats one", async () => {
  for (const args of [{ file: "/Users/robin/interview.mp4" }, { url: "https://example.com/interview.mp4" }, { text: "interview" }]) {
    const { error, result } = await call("edit_video", args);
    assert.equal(result, undefined);
    assert.equal(error.code, -32602);
    assert.doesNotMatch(error.message, /interview|robin|example/);
  }
});

test("a mistaken call name gets the hosted call and the local command", async () => {
  const { error } = await call("edit-video", {});
  assert.match(error.message, /the call is edit_video/);
  assert.ok(error.message.endsWith("run " + LOCAL_CLI_EXAMPLES["edit-video"]), error.message);
  assert.doesNotMatch(error.message, /undefined/);
});

test("panels may load the worker and its models, and PyPI only as data", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const { result } = await rpc(path, "resources/list");
    const { connectDomains, resourceDomains } = result.resources[0]._meta.ui.csp;
    for (const domain of [ORIGIN, "https://models.tooldrawer.app", "https://huggingface.co", "https://*.hf.co"]) {
      assert.ok(connectDomains.includes(domain), `${path} connect ${domain}`);
      assert.ok(resourceDomains.includes(domain), `${path} resource ${domain}`);
    }
    for (const { url } of VIDEO_ASSETS) {
      const { origin } = new URL(url);
      assert.ok(connectDomains.includes(origin), `${path} connect ${origin}`);
    }
    assert.ok(connectDomains.includes(PYPI), `${path} connect PyPI`);
    assert.ok(!resourceDomains.includes(PYPI), `${path} must not run code from PyPI`);
  }
  const engine = await worker.fetch(new Request(ORIGIN + "/voice-engine.html"), {}, ctx);
  assert.ok(!engine.headers.get("content-security-policy").includes(PYPI), "the speech frame does not need PyPI");
});

const file = (body, type = "text/plain") => new Response(body, { headers: { "content-type": type, etag: '"abc"', "cache-control": "public, max-age=0" } });
const get = (path, read, init) => videoRuntime(new URL(ORIGIN + path), new Request(ORIGIN + path, init), "build7", "libs3", read);

test("the runtime route serves code that both the website and a panel can start", async () => {
  for (const [name, type] of [["worker.js", "text/javascript; charset=utf-8"], ["ort-wasm-simd-threaded.mjs", "text/javascript; charset=utf-8"], ["ort-wasm-simd-threaded.wasm", "application/wasm"]]) {
    const res = await get("/edit-video-runtime/" + name, async () => file("code"));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), type);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
    assert.equal(res.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal(res.headers.get("cache-control"), "public, no-cache");
    assert.equal(res.headers.get("etag"), '"abc"');
    assert.equal(await res.text(), "code");
  }
});

test("only this build's address is cached for good", async () => {
  const cache = async (query) => (await get("/edit-video-runtime/worker.js" + query, async () => file("x"))).headers.get("cache-control");
  assert.match(await cache("?v=build7"), /immutable/);
  assert.equal(await cache(""), "public, no-cache");
  // A saved library has to open without asking the site, or a second file fails offline.
  for (const name of ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.wasm", "transformers.min.js"]) {
    const library = async query => (await get("/edit-video-runtime/" + name + query, async () => file("x"))).headers.get("cache-control");
    assert.match(await library("?v=libs3"), /immutable/, name);
    assert.equal(await library(""), "public, no-cache", name);
  }
});

test("an open tab without a service worker cannot load another release's video code", async () => {
  for (const path of ["worker.js?v=build6", "worker.js?v=libs3", "moments-worker.js?v=build7&v=build6",
    "ort.wasm.min.mjs?v=libs2", "ort-wasm-simd-threaded.wasm?v=build7", "transformers.min.js?v="]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await get("/edit-video-runtime/" + path, () => file("another build"), { method });
      assert.equal(res.status, 404, path);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.equal(await res.text(), "");
    }
  }
});

test("a revalidation stays a 304 and HEAD sends no body", async () => {
  const res = await get("/edit-video-runtime/worker.js", async () => new Response(null, { status: 304, headers: { etag: '"abc"' } }));
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const head = await get("/edit-video-runtime/worker.js", async () => file("x"), { method: "HEAD" });
  assert.equal(await head.text(), "");
});

test("anything that is not a runtime file is a 404 that no cache keeps", async () => {
  let reads = 0;
  const read = async () => { reads++; return new Response("missing", { status: 404 }); };
  for (const path of ["/edit-video-runtime/", "/edit-video-runtime/a/b.js", "/edit-video-runtime/clip.mp4", "/edit-video-runtime/..%2fsecret.js"]) {
    assert.equal((await get(path, read)).status, 404, path);
  }
  assert.equal(reads, 0, "unknown shapes never reach storage");
  const gone = await get("/edit-video-runtime/gone.js", read);
  assert.equal(gone.status, 404);
  assert.equal(gone.headers.get("cache-control"), "no-store");
});

test("the Worker routes runtime files and refuses uploads to them", async () => {
  const seen = [];
  const env = { ASSETS: { fetch: async (request) => { seen.push(new URL(request.url).pathname); return file("code"); } } };
  const url = ORIGIN + "/edit-video-runtime/worker.js";
  assert.equal((await worker.fetch(new Request(url), env, ctx)).status, 200);
  assert.equal((await worker.fetch(new Request(url, { method: "POST", body: "a video" }), env, ctx)).status, 404);
  assert.deepEqual(seen, ["/edit-video-runtime/worker.js"]);
});

test("editing needs every codec the job uses", () => {
  const all = { VideoDecoder: class {}, VideoEncoder: class {}, AudioDecoder: class {}, AudioEncoder: class {} };
  assert.equal(canEditVideo(all), true);
  for (const name of Object.keys(all)) assert.equal(canEditVideo({ ...all, [name]: undefined }), false, name);
  assert.equal(canEditVideo({}), false);
});
