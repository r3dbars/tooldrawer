// Worker isolate caching for /install and small static assets, plus ETag/304
// validation on /health and static HTML pages, across deployment/mock isolation,
// encodings, HEAD requests, security headers, and fault handling.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { etagMatches } from "../src/worker/etag.js";
import { SITE_HTML_SECURITY_HEADERS } from "../src/worker/security-headers.js";
import { flushPipelineCounts, flushUpstreamTiming, forward, noteUpstream, pipelineCountsPending, upstreamWaitsPending } from "../src/worker/observability.js";

const workerDir = new URL("../src/worker/", import.meta.url);
const generatedUrl = new URL("html.generated.js", workerDir);
let hasGenerated = existsSync(generatedUrl);
if (!hasGenerated) {
  try {
    await import("../src/worker/html.generated.js");
    hasGenerated = true;
  } catch {
    const exported = new Set();
    for (const file of readdirSync(workerDir).filter((f) => f.endsWith(".js"))) {
      const source = readFileSync(new URL(file, workerDir), "utf8");
      for (const [, list] of source.matchAll(/import\s*{([^}]*)}\s*from\s*"\.\/html\.generated\.js"/g)) {
        for (const name of list.split(",").map((n) => n.trim()).filter(Boolean)) exported.add(name);
      }
    }
    const stubs = {
      APP_BUILD: JSON.stringify("0123456789ab"),
      ENGINE_PATH: JSON.stringify("/voice-engine-aabbccddeeff.js"),
      DIRECTORY_HASH: JSON.stringify("dir12345"),
      DIRECTORY_HTML_JSON: JSON.stringify(JSON.stringify("<!doctype html><script>/*dir*/</script>")),
      GUIDE_VERSION: JSON.stringify("guide1234567"),
      JS_VERSION: JSON.stringify("jsversion123"),
      CSS_VERSION: JSON.stringify("cssversion12"),
      SITE_TOOL_CHUNKS: JSON.stringify({ shared: ["/chunk-shared1.js"] }),
      DESIGN: JSON.stringify({
        home: { styles: "", header: "<header></header>", opening: "<p>Home</p>", footer: "<footer></footer>", gate: "" },
        directory: "",
        pages: "",
        startVersion: "startver1234",
        tourVersion: "tourver12345",
        pagesJsVersion: "pagesver1234",
        pagesClient: "",
      }),
      STATIC_ASSETS: JSON.stringify({
        "/tools.js": { version: "jsversion123", file: "/static/jsversion123/tools.js", type: "js" },
        "/tools.css": { version: "cssversion12", file: "/static/cssversion12/tools.css", type: "css" },
        "/tour.js": { version: "tourver12345", file: "/static/tourver12345/tour.js", type: "js" },
      }),
      UI_HASH: JSON.stringify("ui123456"),
      UI_HTML_JSON: JSON.stringify(JSON.stringify("<!doctype html><html><body><script>/*ui*/</script></body></html>")),
      STANDALONE_HTML: JSON.stringify(
        '<!doctype html><html><head><title>ToolDrawer</title><meta name="description" content="desc"></head><body><div id="tool-panels"></div><!--TOOL_GUIDE--></body></html>'
      ),
    };
    for (const key of Object.keys(stubs)) exported.add(key);
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === "./html.generated.js" && context.parentURL?.startsWith(workerDir.href)) {
          return { url: generatedUrl.href, shortCircuit: true };
        }
        if (specifier === "../src/worker/html.generated.js" && context.parentURL === import.meta.url) {
          return { url: generatedUrl.href, shortCircuit: true };
        }
        return next(specifier, context);
      },
      load(url, context, next) {
        if (url !== generatedUrl.href) return next(url, context);
        const source = [...exported]
          .map((n) => `export const ${n} = ${stubs[n] ?? JSON.stringify("stub")};`)
          .join("\n");
        return { format: "module", source, shortCircuit: true };
      },
    });
  }
}

const { default: worker } = await import("../src/worker/index.js");
const { STATIC_ASSETS } = await import("../src/worker/html.generated.js");

const ORIGIN = "https://tooldrawer.app";
const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });

function assertSecurityHeaders(res, label) {
  for (const [k, v] of Object.entries(SITE_HTML_SECURITY_HEADERS)) {
    assert.equal(res.headers.get(k), v, `${label}: ${k}`);
  }
}

function withWorkersRuntime(t, userAgent = "Cloudflare-Workers") {
  const proto = Object.getPrototypeOf(globalThis.navigator);
  const origDesc = Object.getOwnPropertyDescriptor(proto, "userAgent");
  Object.defineProperty(proto, "userAgent", {
    configurable: true,
    enumerable: true,
    get: () => userAgent,
  });
  t.after(() => {
    if (origDesc) Object.defineProperty(proto, "userAgent", origDesc);
    else delete proto.userAgent;
  });
}

class NativeStyleFetcher {
  #handler;
  constructor(handler) {
    this.#handler = handler;
  }
  fetch(req) {
    return this.#handler(req);
  }
}

function makeResponseWithCancelTracker(bodyText, status = 200) {
  let cancelled = false;
  const bytes = new TextEncoder().encode(bodyText);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(stream, { status }),
    get cancelled() {
      return cancelled;
    },
  };
}

test("/install caches HTML per origin, honors ETag/304, Markdown negotiation, security headers, and strips request data", async () => {
  const seen = [];
  const sampleHtml = '<!doctype html><html><head><link rel="canonical" href="https://tooldrawer.app/install"></head><body>Install</body></html>';
  const points = [];
  const assets = {
    async fetch(req) {
      seen.push({ url: req.url, method: req.method, cookie: req.headers.get("cookie"), auth: req.headers.get("authorization") });
      return new Response(sampleHtml, { status: 200 });
    },
  };
  const env = { ASSETS: assets, MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };

  // Cold miss + 5 warm GETs (with varying query strings and sensitive headers) + HEAD + 304 -> only 1 ASSETS.fetch.
  const first = await worker.fetch(
    new Request(ORIGIN + "/install?source=secret", { headers: { cookie: "sid=1", authorization: "Bearer token" } }),
    env,
    ctx()
  );
  assert.equal(first.status, 200);
  assertSecurityHeaders(first, "/install 200");
  assert.equal(first.headers.get("vary"), "Accept");
  assert.equal(first.headers.get("cache-control"), "public, max-age=300");
  assert.equal(first.headers.get("link"), '</install.md>; rel="alternate"; type="text/markdown"');
  const tag = first.headers.get("etag");
  assert.match(tag, /^W\/"[0-9a-f]{16}"$/);
  const body = await first.text();
  assert.equal(body, sampleHtml);

  for (let i = 0; i < 5; i++) {
    const res = await worker.fetch(new Request(`${ORIGIN}/install?q=${i}`), env, ctx());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("etag"), tag);
    assert.equal(await res.text(), sampleHtml);
  }
  const head = await worker.fetch(new Request(ORIGIN + "/install", { method: "HEAD" }), env, ctx());
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("etag"), tag);
  assert.equal(await head.text(), "");

  for (const inm of [tag, tag.slice(2), `"other", ${tag}`, "*"]) {
    const cond = await worker.fetch(new Request(ORIGIN + "/install", { headers: { "if-none-match": inm } }), env, ctx());
    assert.equal(cond.status, 304, inm);
    assert.equal(await cond.text(), "");
    assert.equal(cond.headers.get("etag"), tag);
    assert.equal(cond.headers.get("vary"), "Accept");
    assert.equal(cond.headers.get("cache-control"), "public, max-age=300");
    assertSecurityHeaders(cond, `/install 304 ${inm}`);
  }
  const head304 = await worker.fetch(new Request(ORIGIN + "/install", { method: "HEAD", headers: { "if-none-match": tag } }), env, ctx());
  assert.equal(head304.status, 304);
  assert.equal(await head304.text(), "");

  const mismatch = await worker.fetch(new Request(ORIGIN + "/install", { headers: { "if-none-match": '"different"' } }), env, ctx());
  assert.equal(mismatch.status, 200);
  assert.equal(await mismatch.text(), sampleHtml);

  assert.equal(seen.length, 1, "warm hits, HEAD, and 304 never re-fetch /install.html");
  assert.equal(seen[0].url, ORIGIN + "/install.html");
  assert.equal(seen[0].cookie, null);
  assert.equal(seen[0].auth, null);
  assert.equal(points.filter((p) => p.blobs[0] === "upstream" && p.blobs[1] === "page").length, 1, "upstream timing recorded only on cold fetch");

  // Accept: text/markdown still negotiates Markdown even when HTML cache is warm and HTML ETag is sent.
  const md = await worker.fetch(
    new Request(ORIGIN + "/install", { headers: { accept: "text/markdown", "if-none-match": tag } }),
    env,
    ctx()
  );
  assert.equal(md.status, 200);
  assert.match(md.headers.get("content-type"), /^text\/markdown/);
  assert.equal(md.headers.get("cache-control"), "no-store");
  assert.equal(md.headers.get("vary"), "Accept");

  // Missing ASSETS must still return 503 even after cache is warm.
  const noAssets = await worker.fetch(new Request(ORIGIN + "/install"), {}, ctx());
  assert.equal(noAssets.status, 503);
  assert.equal(noAssets.headers.get("cache-control"), "no-store");
  const badAssets = await worker.fetch(new Request(ORIGIN + "/install"), { ASSETS: {} }, ctx());
  assert.equal(badAssets.status, 503);

  // Multi-origin isolation across > MAX_ORIGINS (16) and workers.dev canonicalization.
  for (let i = 0; i < 20; i++) {
    const o = `https://install-${i}.example`;
    const r = await worker.fetch(new Request(o + "/install"), { ASSETS: assets }, ctx());
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes(`href="${o}/install"`), o);
  }
  const workersDev = await worker.fetch(new Request("https://preview.workers.dev/install"), { ASSETS: assets }, ctx());
  assert.ok((await workersDev.text()).includes('href="https://tooldrawer.app/install"'));

  // Cold HEAD /install fetches once, returns empty body with ETag, and warms the cache for subsequent GET.
  let coldHeadCalls = 0;
  const coldHeadAssets = {
    async fetch() {
      coldHeadCalls++;
      return new Response(sampleHtml, { status: 200 });
    },
  };
  const coldInstallHead = await worker.fetch(new Request(ORIGIN + "/install", { method: "HEAD" }), { ASSETS: coldHeadAssets }, ctx());
  assert.equal(coldInstallHead.status, 200);
  assert.equal(coldInstallHead.headers.get("etag"), tag);
  assert.equal(await coldInstallHead.text(), "");
  const warmAfterHead = await worker.fetch(new Request(ORIGIN + "/install"), { ASSETS: coldHeadAssets }, ctx());
  assert.equal(warmAfterHead.status, 200);
  assert.equal(await warmAfterHead.text(), sampleHtml);
  assert.equal(coldHeadCalls, 1, "cold HEAD warms /install cache");
});

test("/install failures, non-200 replies, and stream errors never poison cache and cancel unread bodies", async () => {
  let mode = "500";
  let tracked;
  const assets = {
    async fetch() {
      if (mode === "500") {
        tracked = makeResponseWithCancelTracker("upstream down", 500);
        return tracked.response;
      }
      if (mode === "throw") throw new Error("synthetic asset error");
      if (mode === "stream_err") {
        return new Response(new ReadableStream({
          start(controller) {
            controller.error(new Error("truncated stream"));
          },
        }), { status: 200 });
      }
      if (mode === "206") {
        tracked = makeResponseWithCancelTracker("partial", 206);
        return tracked.response;
      }
      if (mode === "204") return new Response(null, { status: 204 });
      return new Response('<link rel="canonical" href="https://tooldrawer.app/install">ok', { status: 200 });
    },
  };
  const points = [];
  const env = { ASSETS: assets, MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) } };

  const r500 = await worker.fetch(new Request(ORIGIN + "/install"), env, ctx());
  assert.equal(r500.status, 503);
  assert.equal(r500.headers.get("cache-control"), "no-store");
  assert.equal(tracked.cancelled, true, "500 body stream is cancelled");

  const r500Head = await worker.fetch(new Request(ORIGIN + "/install", { method: "HEAD" }), env, ctx());
  assert.equal(r500Head.status, 503);
  assert.equal(r500Head.headers.get("cache-control"), "no-store");
  assert.equal(await r500Head.text(), "");

  mode = "throw";
  const rThrow = await worker.fetch(new Request(ORIGIN + "/install"), env, ctx());
  assert.equal(rThrow.status, 503);

  mode = "stream_err";
  const rStream = await worker.fetch(new Request(ORIGIN + "/install"), env, ctx());
  assert.equal(rStream.status, 503);

  // Non-200 2xx replies (206 partial / 204 empty) must NOT be returned as cacheable 200 HTML.
  mode = "206";
  const r206 = await worker.fetch(new Request(ORIGIN + "/install"), env, ctx());
  assert.equal(r206.status, 503);
  assert.equal(r206.headers.get("cache-control"), "no-store");
  assert.equal(tracked.cancelled, true, "206 body stream is cancelled");

  mode = "204";
  const r204 = await worker.fetch(new Request(ORIGIN + "/install"), env, ctx());
  assert.equal(r204.status, 503);
  assert.equal(r204.headers.get("cache-control"), "no-store");

  // Once healthy 200 returns, it succeeds and caches.
  mode = "200";
  const rOk = await worker.fetch(new Request(ORIGIN + "/install"), env, ctx());
  assert.equal(rOk.status, 200);
  assert.match(await rOk.text(), /ok$/);
  assert.equal(points.filter((p) => p.blobs[0] === "server_error").length, 6);
});

test("If-None-Match treats a wildcard inside an opaque tag as data", async () => {
  const get = value => worker.fetch(new Request(ORIGIN + "/docs", { headers: { "if-none-match": value } }), {}, ctx());
  const fresh = await get('"prefix,*,suffix"');
  assert.equal(fresh.status, 200);
  assert.ok((await fresh.text()).length);
  assert.ok(etagMatches('"other", W/"a,*,b"', '"a,*,b"'));
  assert.ok(etagMatches('"a,b", "other"', 'W/"a,b"'));
  const tag = fresh.headers.get("etag");
  for (const value of ['W/"a,*,b", "other"', '"other", *', '"*"']) {
    assert.equal((await get(value)).status, 200, value);
  }
  for (const value of ["*", `"a,*,b", ${tag.slice(2)}`, `${tag}, "a,b"`]) {
    const hit = await get(value);
    assert.equal(hit.status, 304, value);
    assert.equal(hit.body, null);
  }
});

test("static 304 keeps the negotiated cache policy without reading assets", async () => {
  const { version } = STATIC_ASSETS["/tools.js"];
  let reads = 0;
  const env = { ASSETS: { async fetch() { reads++; return new Response("unexpected"); } } };
  for (const [query, policy] of [["", "public, max-age=300"], ["?v=" + version, "public, max-age=31536000, immutable"]]) {
    for (const method of ["GET", "HEAD"]) {
      for (const [encoding, client, br] of [["gzip, br", null, true], ["br;q=0", null, false], ["br", "gzip", false], ["gzip", "br", true]]) {
        const req = new Request(ORIGIN + "/tools.js" + query, {
          method, headers: { "accept-encoding": encoding, "if-none-match": `W/"${version}"` },
        });
        if (client) Object.defineProperty(req, "cf", { value: { clientAcceptEncoding: client } });
        const hit = await worker.fetch(req, env, ctx());
        assert.equal(hit.status, 304);
        assert.equal(hit.body, null);
        assert.equal(hit.headers.get("cache-control"), br ? policy + ", no-transform" : policy);
        assert.equal(hit.headers.get("vary"), "Accept-Encoding");
        assert.equal(hit.headers.get("etag"), `"${version}"`);
        assert.equal(hit.headers.get("content-encoding"), null);
      }
    }
  }
  assert.equal(reads, 0);
});

test("static asset cache respects encodings, cf.clientAcceptEncoding, HEAD, large streaming, query variants, and errors", async () => {
  const jsRoute = "/tools.js";
  const jsAsset = STATIC_ASSETS[jsRoute];
  const cssRoute = "/tools.css";
  const cssAsset = STATIC_ASSETS[cssRoute];

  const plainJs = "console.log('tools-plain');";
  const brJs = brotliCompressSync(Buffer.from(plainJs));
  const plainCss = "body{color:black}";
  const brCss = brotliCompressSync(Buffer.from(plainCss));
  const largePlain = "x".repeat(80_000);
  assert.ok(largePlain.length > 65536);

  const calls = [];
  let brAvailable = true;
  let cancelledCount = 0;

  const assets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      calls.push({ method: req.method, pathname: p });
      if (p === jsAsset.file + ".br") {
        if (!brAvailable) {
          const t = makeResponseWithCancelTracker("no br", 404);
          const origCancel = t.response.body.cancel.bind(t.response.body);
          t.response.body.cancel = () => { cancelledCount++; return origCancel(); };
          return t.response;
        }
        return new Response(brJs, { status: 200, headers: { "content-length": String(brJs.byteLength) } });
      }
      if (p === jsAsset.file) {
        return new Response(plainJs, { status: 200, headers: { "content-length": String(plainJs.length) } });
      }
      if (p === cssAsset.file + ".br") {
        return new Response(brCss, { status: 200, headers: { "content-length": String(brCss.byteLength) } });
      }
      if (p === cssAsset.file) {
        return new Response(req.method === "HEAD" ? null : largePlain, {
          status: 200,
          headers: { "content-length": String(largePlain.length) },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  };
  const env = { ASSETS: assets };

  // 1. Cold HEAD sends HEAD (not GET) and does NOT cache empty bytes.
  const coldHead = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { method: "HEAD", headers: { "accept-encoding": "br" } }), env, ctx());
  assert.equal(coldHead.status, 200);
  assert.equal(coldHead.headers.get("content-encoding"), "br");
  assert.equal(await coldHead.text(), "");
  assert.deepEqual(calls.at(-1), { method: "HEAD", pathname: jsAsset.file + ".br" });

  // 2. Warm Brotli and plain bytes cache independently (1 GET each across 10 reqs).
  calls.length = 0;
  for (let i = 0; i < 10; i++) {
    const rBr = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: { "accept-encoding": "gzip, br" } }), env, ctx());
    assert.equal(rBr.status, 200);
    assert.equal(rBr.headers.get("content-encoding"), "br");
    assert.equal(rBr.headers.get("vary"), "Accept-Encoding");
    assert.equal(rBr.headers.get("cache-control"), "public, max-age=31536000, immutable, no-transform");
    assert.equal(brotliDecompressSync(await rBr.arrayBuffer()).toString(), plainJs);
  }
  assert.equal(calls.length, 1, "small .br cached after 1 GET");

  // Warm HEAD hits cache with 0 ASSETS.fetch calls.
  const warmHead = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { method: "HEAD", headers: { "accept-encoding": "br" } }), env, ctx());
  assert.equal(warmHead.status, 200);
  assert.equal(warmHead.headers.get("content-encoding"), "br");
  assert.equal(await warmHead.text(), "");
  assert.equal(calls.length, 1, "warm HEAD reuses cached asset without ASSETS.fetch");

  // Non-br clients (including cf.clientAcceptEncoding override and br;q=0) get plain bytes, cached separately.
  for (const [ae, cf] of [["", null], ["gzip", null], ["gzip, br;q=0", null], ["brx", null], ["gzip, br", { clientAcceptEncoding: "gzip" }]]) {
    const req = new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: ae ? { "accept-encoding": ae } : {} });
    if (cf) Object.defineProperty(req, "cf", { value: cf });
    const rPlain = await worker.fetch(req, env, ctx());
    assert.equal(rPlain.status, 200);
    assert.equal(rPlain.headers.get("content-encoding"), null, `plain for ${ae}`);
    assert.equal(rPlain.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(await rPlain.text(), plainJs);
  }
  assert.equal(calls.length, 2, "only 1 additional GET for plain copy");

  // 3. Query variants share raw bytes while keeping exact Cache-Control, ETag, and 304 rules.
  const bare = await worker.fetch(new Request(`${ORIGIN}${jsRoute}`, { headers: { "accept-encoding": "br" } }), env, ctx());
  assert.equal(bare.headers.get("cache-control"), "public, max-age=300, no-transform");
  assert.equal(bare.headers.get("etag"), `"${jsAsset.version}"`);
  assert.equal(brotliDecompressSync(await bare.arrayBuffer()).toString(), plainJs);

  for (const staleQuery of [`${ORIGIN}${jsRoute}?v=old`, `${ORIGIN}${jsRoute}?v=`]) {
    const stale = await worker.fetch(
      new Request(staleQuery, { headers: { "accept-encoding": "br", "if-none-match": `"${jsAsset.version}"` } }),
      env,
      ctx()
    );
    assert.equal(stale.status, 200, `stale query never returns 304: ${staleQuery}`);
    assert.equal(stale.headers.get("cache-control"), "no-store, no-transform");
    assert.equal(stale.headers.get("etag"), null);
    assert.equal(brotliDecompressSync(await stale.arrayBuffer()).toString(), plainJs);
  }

  for (const method of ["GET", "HEAD"]) {
    const cond304 = await worker.fetch(
      new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, {
        method,
        headers: { "accept-encoding": "br", "if-none-match": `W/"${jsAsset.version}"` },
      }),
      env,
      ctx()
    );
    assert.equal(cond304.status, 304, `${method} 304`);
    assert.equal(cond304.headers.get("vary"), "Accept-Encoding");
    assert.equal(cond304.headers.get("etag"), `"${jsAsset.version}"`);
    assert.equal(await cond304.text(), "");
  }
  assert.equal(calls.length, 2, "query variants and 304 needed zero extra fetches");

  // 4. Large assets (> 64 KB) stay uncached both with and without Content-Length, HEAD uses HEAD
  //    (both cold and already marked TOO_LARGE) and cancels any stray body stream, and subsequent
  //    requests without Content-Length stream without pre-buffering.
  calls.length = 0;
  for (let i = 0; i < 3; i++) {
    const big = await worker.fetch(new Request(`${ORIGIN}${cssRoute}?v=${cssAsset.version}`), env, ctx());
    assert.equal(big.status, 200);
    assert.equal((await big.text()).length, largePlain.length);
  }
  assert.equal(calls.length, 3, "large plain asset with Content-Length is never cached");
  const markedTooLargeHead = await worker.fetch(new Request(`${ORIGIN}${cssRoute}?v=${cssAsset.version}`, { method: "HEAD" }), env, ctx());
  assert.equal(markedTooLargeHead.status, 200);
  assert.equal(await markedTooLargeHead.text(), "");
  assert.equal(calls.at(-1).method, "HEAD", "HEAD on asset marked TOO_LARGE sends HEAD");
  let headStrayCancelled = false;
  const headBigEnv = {
    ASSETS: {
      async fetch(req) {
        calls.push({ method: req.method, pathname: new URL(req.url).pathname });
        const tracked = makeResponseWithCancelTracker("stray-head-body", 200);
        const origCancel = tracked.response.body.cancel.bind(tracked.response.body);
        tracked.response.body.cancel = () => { headStrayCancelled = true; return origCancel(); };
        return tracked.response;
      },
    },
  };
  const bigHead = await worker.fetch(new Request(`${ORIGIN}${cssRoute}?v=${cssAsset.version}`, { method: "HEAD" }), headBigEnv, ctx());
  assert.equal(bigHead.status, 200);
  assert.equal(await bigHead.text(), "");
  assert.equal(calls.at(-1).method, "HEAD", "HEAD on cold large asset sends HEAD");
  assert.equal(headStrayCancelled, true, "stray body on HEAD response is cancelled");

  // Exact STATIC_BYTE_CACHE_MAX boundary: 65536 bytes caches; 65537 bytes stays uncached.
  const exact64k = "a".repeat(65536);
  const over64k = "b".repeat(65537);
  let boundaryCalls = 0;
  const boundaryAssets = {
    async fetch(req) {
      boundaryCalls++;
      const p = new URL(req.url).pathname;
      const body = p === jsAsset.file ? exact64k : over64k;
      return new Response(body, { status: 200 });
    },
  };
  assert.equal((await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: boundaryAssets }, ctx())).text()).length, 65536);
  assert.equal((await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: boundaryAssets }, ctx())).text()).length, 65536);
  assert.equal(boundaryCalls, 1, "65536 bytes is cached");
  assert.equal((await (await worker.fetch(new Request(`${ORIGIN}${cssRoute}?v=${cssAsset.version}`), { ASSETS: boundaryAssets }, ctx())).text()).length, 65537);
  assert.equal((await (await worker.fetch(new Request(`${ORIGIN}${cssRoute}?v=${cssAsset.version}`), { ASSETS: boundaryAssets }, ctx())).text()).length, 65537);
  assert.equal(boundaryCalls, 3, "65537 bytes is not cached");

  // Large asset WITHOUT Content-Length on a fresh ASSETS mock: request 1 marks TOO_LARGE,
  // and requests 2+ stream directly without buffering the body before worker.fetch resolves.
  const noLenCalls = [];
  const noLenPulledBeforeReturn = [];
  const noLenEnv = {
    ASSETS: {
      async fetch(req) {
        noLenCalls.push(req.method);
        let pulled = false;
        const stream = new ReadableStream({
          pull(controller) {
            pulled = true;
            controller.enqueue(new TextEncoder().encode(largePlain));
            controller.close();
          },
        }, { highWaterMark: 0 });
        const res = new Response(stream, { status: 200 });
        noLenPulledBeforeReturn.push(() => pulled);
        return res;
      },
    },
  };
  for (let i = 0; i < 3; i++) {
    const big = await worker.fetch(new Request(`${ORIGIN}${cssRoute}?v=${cssAsset.version}`), noLenEnv, ctx());
    const pulledAtResolve = noLenPulledBeforeReturn[i]();
    if (i >= 1) assert.equal(pulledAtResolve, false, `request ${i + 1} streams without pre-buffering`);
    assert.equal(big.status, 200);
    assert.equal((await big.text()).length, largePlain.length);
  }
  assert.equal(noLenCalls.length, 3, "large asset without Content-Length is never cached");

  // Missing static asset on HEAD (both absent ASSETS and upstream 404) returns 404 with empty body.
  const missingHead = await worker.fetch(new Request(`${ORIGIN}${jsRoute}`, { method: "HEAD" }), {}, ctx());
  assert.equal(missingHead.status, 404);
  assert.equal(await missingHead.text(), "");
  let head404Cancelled = false;
  const head404Env = {
    ASSETS: {
      async fetch() {
        const tracked = makeResponseWithCancelTracker("missing", 404);
        const origCancel = tracked.response.body.cancel.bind(tracked.response.body);
        tracked.response.body.cancel = () => { head404Cancelled = true; return origCancel(); };
        return tracked.response;
      },
    },
  };
  const upstream404Head = await worker.fetch(new Request(`${ORIGIN}${jsRoute}`, { method: "HEAD" }), head404Env, ctx());
  assert.equal(upstream404Head.status, 404);
  assert.equal(await upstream404Head.text(), "");
  assert.equal(head404Cancelled, true, "upstream 404 body on HEAD is cancelled");

  // Non-200 2xx replies (206 partial / 204 empty) must NOT be served as 200 immutable/public:
  // on .br they fall back to plain; on plain they return 404 and never poison cache.
  let partialStep = 0;
  let partialCancelled = false;
  const partialAssets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p.endsWith(".br")) {
        const tracked = makeResponseWithCancelTracker("part-br", 206);
        const origCancel = tracked.response.body.cancel.bind(tracked.response.body);
        tracked.response.body.cancel = () => { partialCancelled = true; return origCancel(); };
        return tracked.response;
      }
      partialStep++;
      if (partialStep === 1) return new Response("part", { status: 206 });
      if (partialStep === 2) return new Response(null, { status: 204 });
      return new Response("full", { status: 200 });
    },
  };
  assert.equal((await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: { "accept-encoding": "br" } }), { ASSETS: partialAssets }, ctx())).status, 404);
  assert.equal(partialCancelled, true, "206 .br body stream is cancelled");
  assert.equal((await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: partialAssets }, ctx())).status, 404);
  const afterPartial = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: { "accept-encoding": "br" } }), { ASSETS: partialAssets }, ctx());
  assert.equal(afterPartial.status, 200);
  assert.equal(afterPartial.headers.get("content-encoding"), null, "206 .br falls back to plain 200");
  assert.equal(await afterPartial.text(), "full");
  assert.equal(await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: partialAssets }, ctx())).text(), "full");
  assert.equal(partialStep, 3, "206 and 204 are refused and uncached; subsequent 200 caches");

  // Broken .br stream and thrown .br fetch both degrade cleanly to plain without 500;
  // broken plain stream / thrown plain fetch still reject and never poison cache.
  for (const brFailure of ["stream_err", "throw"]) {
    const brErrAssets = {
      async fetch(req) {
        if (new URL(req.url).pathname.endsWith(".br")) {
          if (brFailure === "throw") throw new Error("br fetch failed");
          return new Response(new ReadableStream({ start(c) { c.error(new Error("br stream broken")); } }), { status: 200 });
        }
        return new Response(plainJs, { status: 200 });
      },
    };
    const degraded = await worker.fetch(
      new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: { "accept-encoding": "br" } }),
      { ASSETS: brErrAssets },
      ctx()
    );
    assert.equal(degraded.status, 200, `br ${brFailure} falls back to plain`);
    assert.equal(degraded.headers.get("content-encoding"), null);
    assert.equal(await degraded.text(), plainJs);
  }
  let plainFail = true;
  const plainErrAssets = {
    async fetch() {
      if (plainFail) {
        return new Response(new ReadableStream({ start(c) { c.error(new Error("plain stream broken")); } }), { status: 200 });
      }
      return new Response(plainJs, { status: 200 });
    },
  };
  await assert.rejects(worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: plainErrAssets }, ctx()), /plain stream broken/);
  plainFail = false;
  assert.equal(await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: plainErrAssets }, ctx())).text(), plainJs);

  // 32-entry cap and concurrent cold-miss overwrite at capacity never evict unrelated live entries.
  const capFetches = [];
  const capAssets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      capFetches.push(p);
      return new Response(`body-${capFetches.length}`, { status: 200 });
    },
  };
  // Fill 32 distinct release keys in the same ASSETS WeakMap bucket.
  for (let i = 0; i < 32; i++) {
    await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: capAssets, RELEASE_SHA: `cap-${i}` }, ctx())).text();
  }
  assert.equal(capFetches.length, 32);
  // Concurrent cold misses for key 31 already present shouldn't evict key 0:
  // re-reading cap-0 stays cached (0 new fetches); adding cap-32 evicts cap-0 (1 new fetch for cap-32, then 1 for cap-0).
  await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: capAssets, RELEASE_SHA: "cap-0" }, ctx())).text();
  assert.equal(capFetches.length, 32, "cap-0 stays cached at full 32-entry capacity");
  // Trigger concurrent cold misses at capacity using a fresh 32nd key that resolves twice.
  let releaseBarrier;
  const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
  let slowCount = 0;
  const raceAssets = {
    async fetch() {
      slowCount++;
      if (slowCount >= 32) await barrier;
      return new Response("ok", { status: 200 });
    },
  };
  for (let i = 0; i < 31; i++) {
    await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: raceAssets, RELEASE_SHA: `r-${i}` }, ctx())).text();
  }
  const p1 = worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: raceAssets, RELEASE_SHA: "r-31" }, ctx());
  const p2 = worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: raceAssets, RELEASE_SHA: "r-31" }, ctx());
  releaseBarrier();
  await Promise.all([p1.then((r) => r.text()), p2.then((r) => r.text())]);
  const beforeCheck = slowCount;
  // r-0 must still be cached despite two concurrent writes to r-31 filling slot 32.
  await (await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`), { ASSETS: raceAssets, RELEASE_SHA: "r-0" }, ctx())).text();
  assert.equal(slowCount, beforeCheck, "concurrent overwrite of r-31 at capacity must not evict r-0");

  // 5. Missing .br falls back to plain, cancels 404 body, and does NOT negative-cache .br 404.
  brAvailable = false;
  const fallbackAssets = { fetch: (req) => assets.fetch(req) };
  const fb1 = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: { "accept-encoding": "br" } }), { ASSETS: fallbackAssets }, ctx());
  assert.equal(fb1.status, 200);
  assert.equal(fb1.headers.get("content-encoding"), null);
  assert.equal(await fb1.text(), plainJs);
  assert.ok(cancelledCount >= 1, "404 .br body stream was cancelled");
  // When .br recovers, next request gets Brotli cleanly.
  brAvailable = true;
  const fb2 = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=${jsAsset.version}`, { headers: { "accept-encoding": "br" } }), { ASSETS: fallbackAssets }, ctx());
  assert.equal(fb2.status, 200);
  assert.equal(fb2.headers.get("content-encoding"), "br");
  assert.equal(brotliDecompressSync(await fb2.arrayBuffer()).toString(), plainJs);
});

test("deployment isolation and mock isolation hold across Node tests, Cloudflare Workers prod, and local wrangler dev", async (t) => {
  const jsRoute = "/tools.js";
  const jsAsset = STATIC_ASSETS[jsRoute];
  const urlJs = `${ORIGIN}${jsRoute}?v=${jsAsset.version}`;

  // A. In Node: two different mock ASSETS with the SAME RELEASE_SHA never share cached bytes.
  const sharedSha = "abc1234";
  const mockA = { fetch: async (req) => new Response(new URL(req.url).pathname === "/install.html" ? "install-A" : "js-A") };
  const mockB = { fetch: async (req) => new Response(new URL(req.url).pathname === "/install.html" ? "install-B" : "js-B") };
  const mockFail = { fetch: async () => new Response("boom", { status: 500 }) };

  assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: sharedSha, ASSETS: mockA }, ctx())).text(), "install-A");
  assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: sharedSha, ASSETS: mockB }, ctx())).text(), "install-B");
  assert.equal((await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: sharedSha, ASSETS: mockFail }, ctx())).status, 503);

  assert.equal(await (await worker.fetch(new Request(urlJs), { RELEASE_SHA: sharedSha, ASSETS: mockA }, ctx())).text(), "js-A");
  assert.equal(await (await worker.fetch(new Request(urlJs), { RELEASE_SHA: sharedSha, ASSETS: mockB }, ctx())).text(), "js-B");
  assert.equal((await worker.fetch(new Request(urlJs), { RELEASE_SHA: sharedSha, ASSETS: mockFail }, ctx())).status, 404);

  // B. Same ASSETS object with different RELEASE_SHA values is isolated per release.
  let revBody = "rev-1";
  const revAssets = { fetch: async () => new Response(revBody) };
  assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: "1".repeat(40), ASSETS: revAssets }, ctx())).text(), "rev-1");
  assert.equal(await (await worker.fetch(new Request(urlJs), { RELEASE_SHA: "1".repeat(40), ASSETS: revAssets }, ctx())).text(), "rev-1");
  revBody = "rev-2";
  assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: "2".repeat(40), ASSETS: revAssets }, ctx())).text(), "rev-2");
  assert.equal(await (await worker.fetch(new Request(urlJs), { RELEASE_SHA: "2".repeat(40), ASSETS: revAssets }, ctx())).text(), "rev-2");

  // C. Cloudflare Workers runtime simulation: fresh native Fetcher proxy per request hits prod cache,
  //    isolates across RELEASE_SHA changes, respects missing ASSETS, and keeps plain mocks isolated.
  withWorkersRuntime(t, "Cloudflare-Workers");

  const rel1 = "a".repeat(40);
  const rel2 = "b".repeat(40);
  let prodInstallFetches = 0;
  let prodJsFetches = 0;
  for (let i = 0; i < 5; i++) {
    const freshFetcher = new NativeStyleFetcher(async (req) => {
      const p = new URL(req.url).pathname;
      if (p === "/install.html") { prodInstallFetches++; return new Response("prod-rel1-install"); }
      prodJsFetches++;
      return new Response("prod-rel1-js");
    });
    assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: rel1, ASSETS: freshFetcher }, ctx())).text(), "prod-rel1-install");
    assert.equal(await (await worker.fetch(new Request(urlJs), { RELEASE_SHA: rel1, ASSETS: freshFetcher }, ctx())).text(), "prod-rel1-js");
  }
  assert.equal(prodInstallFetches, 1, "Workers prod caches /install across fresh Fetcher proxies");
  assert.equal(prodJsFetches, 1, "Workers prod caches small static asset across fresh Fetcher proxies");

  // Different RELEASE_SHA in Workers runtime gets its own deployment bucket.
  const rel2Fetcher = new NativeStyleFetcher(async (req) =>
    new Response(new URL(req.url).pathname === "/install.html" ? "prod-rel2-install" : "prod-rel2-js")
  );
  assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: rel2, ASSETS: rel2Fetcher }, ctx())).text(), "prod-rel2-install");
  assert.equal(await (await worker.fetch(new Request(urlJs), { RELEASE_SHA: rel2, ASSETS: rel2Fetcher }, ctx())).text(), "prod-rel2-js");

  // Missing ASSETS in Workers prod still returns 503/404 even when prod cache is warm for rel1.
  assert.equal((await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: rel1 }, ctx())).status, 503);
  assert.equal((await worker.fetch(new Request(urlJs), { RELEASE_SHA: rel1 }, ctx())).status, 404);

  // Plain JS mock inside Workers runtime still stays isolated from prod cache.
  const plainMock = { fetch: async () => new Response("plain-mock-install") };
  assert.equal(await (await worker.fetch(new Request(ORIGIN + "/install"), { RELEASE_SHA: rel1, ASSETS: plainMock }, ctx())).text(), "plain-mock-install");

  // D. Local `wrangler dev` (Cloudflare-Workers without RELEASE_SHA or RELEASE_SHA="local"):
  //    unhashed /install.html is NOT cached so disk edits show up immediately.
  let diskVersion = 1;
  const devFetcher = new NativeStyleFetcher(async () => new Response(`dev-install-v${diskVersion}`));
  for (const devEnv of [{ ASSETS: devFetcher }, { RELEASE_SHA: "local", ASSETS: devFetcher }]) {
    diskVersion++;
    const r = await worker.fetch(new Request(ORIGIN + "/install"), devEnv, ctx());
    assert.equal(await r.text(), `dev-install-v${diskVersion}`);
  }
});

test("/health and static HTML pages emit weak ETags, return 304 cleanly, preserve security headers, and isolate deployments/origins", async (t) => {
  // 1. /health: ETag + Cache-Control: no-cache + nosniff + CORS + release/origin isolation.
  const h1 = await worker.fetch(new Request(ORIGIN + "/health"), { RELEASE_SHA: "rel-alpha" }, ctx());
  assert.equal(h1.status, 200);
  assert.equal(h1.headers.get("content-type"), "application/json");
  assert.equal(h1.headers.get("cache-control"), "no-cache");
  assert.equal(h1.headers.get("x-content-type-options"), "nosniff");
  assert.equal(h1.headers.get("access-control-allow-origin"), "*");
  const hTag1 = h1.headers.get("etag");
  assert.match(hTag1, /^W\/"[0-9a-f]{16}"$/);
  const hBody1 = await h1.json();
  assert.equal(hBody1.release, "rel-alpha");

  for (const inm of [hTag1, hTag1.slice(2), `"other", ${hTag1}`, "*"]) {
    const r304 = await worker.fetch(new Request(ORIGIN + "/health", { headers: { "if-none-match": inm } }), { RELEASE_SHA: "rel-alpha" }, ctx());
    assert.equal(r304.status, 304, `/health 304 ${inm}`);
    assert.equal(await r304.text(), "");
    assert.equal(r304.headers.get("etag"), hTag1);
    assert.equal(r304.headers.get("cache-control"), "no-cache");
    assert.equal(r304.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r304.headers.get("access-control-allow-origin"), "*");
  }
  const hHead = await worker.fetch(new Request(ORIGIN + "/health", { method: "HEAD" }), { RELEASE_SHA: "rel-alpha" }, ctx());
  assert.equal(hHead.status, 200);
  assert.equal(hHead.headers.get("etag"), hTag1);
  assert.equal(await hHead.text(), "");

  // Release change invalidates ETag so stale If-None-Match receives fresh 200.
  const h2 = await worker.fetch(
    new Request(ORIGIN + "/health", { headers: { "if-none-match": hTag1 } }),
    { RELEASE_SHA: "rel-beta" },
    ctx()
  );
  assert.equal(h2.status, 200);
  assert.notEqual(h2.headers.get("etag"), hTag1);
  assert.equal((await h2.json()).release, "rel-beta");

  // Origin change invalidates ETag.
  const hOtherOrigin = await worker.fetch(
    new Request("https://staging.example/health", { headers: { "if-none-match": hTag1 } }),
    { RELEASE_SHA: "rel-alpha" },
    ctx()
  );
  assert.equal(hOtherOrigin.status, 200);
  assert.notEqual(hOtherOrigin.headers.get("etag"), hTag1);
  assert.equal((await hOtherOrigin.json()).mcpUrl, "https://staging.example/mcp");

  // Even a 304 /health request still flushes pending upstream timing AND pipeline delivery counts
  // on ordinary requests (not smoke).
  let now = 9_000_000_000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "warn", () => {});
  now += 60_000;
  flushUpstreamTiming({ MCP_METRICS: "off" });
  flushPipelineCounts({}, null);
  noteUpstream("background", "posthog", "2xx", 42);
  await forward(
    { POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us", RELEASE_SHA: "rel-alpha" },
    [{ event: "error", action: "model_fetch", tool: "voice", surface: "web", edition: "full",
      visit: "11111111-1111-4111-8111-111111111111", id: "22222222-2222-4222-8222-222222222222", err_code: "http_503" }],
    async () => new Response("", { status: 503 })
  );
  assert.equal(upstreamWaitsPending(), true);
  assert.equal(pipelineCountsPending(), true);
  now += 60_000;
  const aePoints = [];
  const phSent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    phSent.push({ url: String(url), body: init.body });
    return new Response("{}");
  });
  const pendingJobs = [];
  const trackCtx = { waitUntil: (p) => pendingJobs.push(p), passThroughOnException() {} };
  const flushEnv = {
    RELEASE_SHA: "rel-alpha",
    APP_METRICS: "on",
    MCP_METRICS: "on",
    POSTHOG_PROJECT_TOKEN: "synthetic",
    POSTHOG_REGION: "us",
    MCP_USAGE: { writeDataPoint: (p) => aePoints.push(p) },
  };
  const smoke304 = await worker.fetch(
    new Request(ORIGIN + "/health", { headers: { "if-none-match": hTag1, "X-ToolDrawer-Probe": "smoke" } }),
    flushEnv,
    trackCtx
  );
  await Promise.all(pendingJobs.splice(0));
  assert.equal(smoke304.status, 304);
  assert.equal(aePoints.length, 0, "smoke 304 does not flush upstream timing");
  assert.equal(phSent.length, 0, "smoke 304 does not flush pipeline counts");
  const real304 = await worker.fetch(
    new Request(ORIGIN + "/health", { headers: { "if-none-match": hTag1 } }),
    flushEnv,
    trackCtx
  );
  await Promise.all(pendingJobs.splice(0));
  assert.equal(real304.status, 304);
  assert.deepEqual(
    aePoints.map((p) => p.blobs.slice(1, 4).join("|")).sort(),
    ["background|posthog|2xx", "background|posthog|5xx"],
    "ordinary 304 still flushes pending upstream waits"
  );
  assert.equal(phSent.length, 1, "ordinary 304 still flushes pending pipeline counts");
  assert.ok(phSent[0].body.includes("td_delivery_failures"));

  // 2. /tools, /docs, /pro, /privacy, /terms: ETag, 304, HEAD, noindex, security headers, origin isolation.
  for (const p of ["/tools", "/docs", "/pro", "/privacy", "/terms"]) {
    const r = await worker.fetch(new Request(ORIGIN + p), {}, ctx());
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("content-type"), "text/html; charset=utf-8", p);
    assert.equal(r.headers.get("cache-control"), "public, max-age=300", p);
    assert.equal(r.headers.get("x-robots-tag"), "noindex", p);
    assertSecurityHeaders(r, p);
    const tag = r.headers.get("etag");
    assert.match(tag, /^W\/"[0-9a-f]{16}"$/, p);
    const html = await r.text();
    assert.ok(html.length > 0, p);

    // Mutating returned headers must never mutate shared init headers.
    r.headers.set("x-custom-mutated", "yes");

    for (const inm of [tag, tag.slice(2), `"x", ${tag}`, "*"]) {
      const c = await worker.fetch(new Request(ORIGIN + p, { headers: { "if-none-match": inm } }), {}, ctx());
      assert.equal(c.status, 304, `${p} ${inm}`);
      assert.equal(await c.text(), "", p);
      assert.equal(c.headers.get("etag"), tag, p);
      assert.equal(c.headers.get("cache-control"), "public, max-age=300", p);
      assert.equal(c.headers.get("x-robots-tag"), "noindex", p);
      assert.equal(c.headers.get("x-custom-mutated"), null, p);
      assertSecurityHeaders(c, `${p} 304`);
    }

    const head = await worker.fetch(new Request(ORIGIN + p, { method: "HEAD" }), {}, ctx());
    assert.equal(head.status, 200, `HEAD ${p}`);
    assert.equal(head.headers.get("etag"), tag, `HEAD ${p}`);
    assert.equal(await head.text(), "", `HEAD ${p}`);

    const miss = await worker.fetch(new Request(ORIGIN + p, { headers: { "if-none-match": '"mismatch"' } }), {}, ctx());
    assert.equal(miss.status, 200, `${p} mismatch`);
    assert.equal(await miss.text(), html, `${p} mismatch body`);

    // Origin isolation: another origin gets a different canonical URL and different ETag.
    const other = await worker.fetch(new Request("https://other.example" + p, { headers: { "if-none-match": tag } }), {}, ctx());
    assert.equal(other.status, 200, `${p} other origin`);
    assert.notEqual(other.headers.get("etag"), tag, `${p} other origin tag`);
    assert.ok((await other.text()).includes("https://other.example"), `${p} other origin html`);
  }
});
