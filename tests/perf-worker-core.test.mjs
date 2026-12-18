import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { prefersMarkdown } from "../src/worker/accept.js";
import { parseCaptions, youtubeResponse } from "../src/worker/youtube.js";
import { agentIndex, fullReference, toolMarkdown, agentLinks } from "../src/worker/discovery.js";
import { serverCard, aiCatalog, serverCardJson, aiCatalogJson } from "../src/worker/server-card.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

// Work both before and after `npm run build:ui` by stubbing html.generated.js only if absent.
const workerDir = new URL("../src/worker/", import.meta.url);
const generatedUrl = new URL("html.generated.js", workerDir);
if (!existsSync(generatedUrl)) {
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
    DIRECTORY_HTML: JSON.stringify("<!doctype html><script>/*dir*/</script>"),
    CHUNKS: JSON.stringify({
      "/voice-engine-aabbccddeeff.js": "export const engine = 'ok';",
      "/kokoro-local-112233445566.js": "export const kokoro = 'ok';",
      "/chunk-abcdef12.js": "export const chunk = 'ok';",
    }),
    GUIDE_JS: JSON.stringify("export const guide = 1;"),
    GUIDE_VERSION: JSON.stringify("guide1234567"),
    STORY_HTML: JSON.stringify("<section>story</section>"),
    HOME_CSS: JSON.stringify("body{margin:0}"),
    HOME_VERSION: JSON.stringify("home12345678"),
    CLIENT_JS: JSON.stringify("console.log('home');"),
    TOOLS_JS: JSON.stringify("console.log('tools');"),
    JS_VERSION: JSON.stringify("jsversion123"),
    TOOLS_CSS: JSON.stringify(".studio{display:block}"),
    CSS_VERSION: JSON.stringify("cssversion12"),
    UI_HASH: JSON.stringify("ui123456"),
    UI_HTML: JSON.stringify("<!doctype html><html><body><script>/*ui*/</script></body></html>"),
    STANDALONE_HTML: JSON.stringify(
      '<!doctype html><html><head><title>ToolDrawer</title><meta name="description" content="desc"><link rel="icon" href="/favicon.png"></head><body><header id="topbar" aria-label="ToolDrawer" hidden></header><div class="intro" id="intro" hidden><h1></h1><p></p></div><!--TOOL_GUIDE--></body></html>'
    ),
  };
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

const { default: worker } = await import("../src/worker/index.js");
const generatedMod = await import("../src/worker/html.generated.js");

// Reference implementations for mathematical equivalence testing
function refPrefersMarkdown(accept) {
  if (!accept) return false;
  const weights = new Map();
  for (const range of accept.toLowerCase().split(",")) {
    const [type, ...params] = range.split(";").map((part) => part.trim());
    const weight = params.find((param) => /^q\s*=/.test(param));
    const value = weight ? weight.split("=")[1].trim() : "1";
    const q = /^(?:0|0?\.\d{1,3}|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    weights.set(type, Math.max(weights.get(type) ?? 0, q));
  }
  const html = weights.get("text/html") ?? weights.get("text/*") ?? weights.get("*/*") ?? 0;
  return (weights.get("text/markdown") ?? 0) > html;
}

function refParseCaptions(data) {
  const cues = [];
  let length = 0;
  for (const event of data.events || []) {
    const ms = event.tStartMs;
    if (!Number.isSafeInteger(ms) || ms < 0 || !Array.isArray(event.segs)) continue;
    const text = event.segs
      .map((s) => (typeof s.utf8 === "string" ? s.utf8 : ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    length += text.length;
    if (length > 500000 || cues.length >= 15000) throw Error("Too large");
    cues.push({ ms, text });
  }
  return cues;
}

test("prefersMarkdown matches reference across browser, mixed-case, Unicode, control-char and duplicate headers", () => {
  const cases = [
    null,
    undefined,
    "",
    "text/html",
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "text/markdown",
    "TEXT/MARKDOWN",
    "  text/markdown  ",
    "\u00a0text/markdown\u00a0",
    "\x00text/markdown",
    "text/markdown\x00",
    "text/markdownx",
    "text/html;q=0.3, TEXT/Markdown; charset=utf-8; Q = .8",
    "text/html;q=0.3, text/markdown; \u00a0q\u00a0=\u00a00.8",
    "text/markdown;q=0.5=extra, text/html;q=0.4",
    "text/markdown;q=0.5, text/html;q=0.5",
    "text/markdown;q=0.501, text/html;q=0.5",
    "text/markdown;q=0.5000, text/html;q=0",
    "text/markdown;q=1.000, text/html;q=0.999",
    "text/markdown;q=1.0000, text/html;q=0",
    "text/markdown;q=0, text/html;q=0, */*",
    "text/html;q=0, text/*;q=0.9, text/markdown;q=0.1",
    "*/*;q=0.8, text/*;q=0.2, text/markdown;q=0.5",
    "text/markdown;q=0.2, text/markdown;q=0.9, text/html;q=0.5",
    "text/markdown;q=0.9, text/markdown;q=0.2, text/html;q=0.5",
    "application/json;q=1, text/markdown;q=0.1",
    "text/plain;k=1, text/html;q=0.8",
    "application/vnd.custom+k, */*;q=0.8",
  ];
  for (const header of cases) {
    assert.equal(prefersMarkdown(header), refPrefersMarkdown(header), `header: ${JSON.stringify(header)}`);
  }
});

test("parseCaptions matches reference across ASCII, multi-whitespace, Unicode, control chars, and iterables", () => {
  const sampleEvents = [
    { tStartMs: 0, segs: [{ utf8: "Hello world." }] },
    { tStartMs: 100, segs: [{ utf8: "\n" }] },
    { tStartMs: 200, segs: [{ utf8: "   " }] },
    { tStartMs: 300, segs: [{ utf8: " Leading" }, { utf8: "  and\t\r\ntrailing " }] },
    { tStartMs: 400, segs: [{ utf8: "a \nb" }] },
    { tStartMs: 500, segs: [{ utf8: "a " }] },
    { tStartMs: 600, segs: [{ utf8: " " }] },
    { tStartMs: 700, segs: [{ utf8: "a\u00a0\u00a0b\u3000c\ufeff" }] },
    { tStartMs: 800, segs: [{ utf8: "  a  \u00a0 b " }] },
    { tStartMs: 900, segs: [{ utf8: "café — naïve 界" }] },
    { tStartMs: 1000, segs: [{ utf8: "\x01ctrl\x07  keep\x1f" }] },
    { tStartMs: 1100, segs: [{ utf8: 123 }, { utf8: null }, { utf8: "ok" }] },
    { tStartMs: 1200, segs: [] },
    { tStartMs: -1, segs: [{ utf8: "skip" }] },
    { tStartMs: 1.5, segs: [{ utf8: "skip" }] },
    { tStartMs: 1300, segs: null },
  ];
  assert.deepEqual(parseCaptions({ events: sampleEvents }), refParseCaptions({ events: sampleEvents }));
  // Non-Array iterable events
  assert.deepEqual(
    parseCaptions({ events: new Set(sampleEvents) }),
    refParseCaptions({ events: new Set(sampleEvents) })
  );
  assert.deepEqual(parseCaptions({}), []);
  // Limit enforcement: >15000 cues
  const tooMany = Array.from({ length: 15001 }, (_, i) => ({ tStartMs: i, segs: [{ utf8: "x" }] }));
  assert.throws(() => parseCaptions({ events: tooMany }), /Too large/);
});

test("youtubeResponse extracts INNERTUBE_API_KEY after decoys in large HTML and returns fresh responses", async () => {
  const id = "abcDE123_-4";
  const decoyPage =
    "<!-- " +
    '"INNERTUBE_API_KEY" no colon here ' +
    "x".repeat(120000) +
    ' {"INNERTUBE_API_KEY":   "realKey_123"} -->';
  let step = 0;
  const fakeFetch = async () => {
    step++;
    if (step === 1) return new Response(decoyPage);
    if (step === 2) {
      return Response.json({
        playabilityStatus: { status: "OK" },
        videoDetails: { videoId: id, title: "Large Page Test" },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [
              { languageCode: "es", kind: "asr", baseUrl: `https://www.youtube.com/api/timedtext?v=${id}` },
              { languageCode: "en-US", baseUrl: `https://www.youtube.com/api/timedtext?v=${id}` },
            ],
          },
        },
      });
    }
    return Response.json({
      events: [{ tStartMs: 500, segs: [{ utf8: "Works  great\nnow" }] }],
    });
  };
  const res = await youtubeResponse(id, fakeFetch);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await res.json(), {
    title: "Large Page Test",
    language: "en-US",
    automatic: false,
    cues: [{ ms: 500, text: "Works great now" }],
  });

  // Invalid ID returns fresh independent 400 responses on repeated calls
  const b1 = await youtubeResponse("bad", () => assert.fail("unexpected fetch"));
  const b2 = await youtubeResponse("bad", () => assert.fail("unexpected fetch"));
  assert.equal(b1.status, 400);
  assert.equal(b2.status, 400);
  assert.deepEqual(await b1.json(), { error: "invalid" });
  assert.deepEqual(await b2.json(), { error: "invalid" });
});

test("server-card and discovery exports preserve exact payloads and bounded origin caching", async () => {
  assert.equal(serverCardJson, JSON.stringify(serverCard));
  assert.equal(aiCatalogJson, JSON.stringify(aiCatalog));
  assert.ok(agentLinks("/").includes('</llms.txt>; rel="alternate"; type="text/plain"'));
  assert.ok(agentLinks("/voice").includes('</voice.md>; rel="alternate"; type="text/markdown"'));
  assert.ok(agentLinks("/custom").includes('</custom.md>; rel="alternate"; type="text/markdown"'));

  const voiceTool = TOOLS_CATALOG.find((t) => t.id === "voice");
  // Hit >20 distinct origins to exercise bounded cache eviction without leaking origins
  for (let i = 0; i < 22; i++) {
    const origin = `https://origin-${i}.example`;
    assert.ok(agentIndex(origin).includes(`(${origin}/voice.md)`));
    assert.ok(!agentIndex(origin).includes(`origin-${i - 1}.example`));
    assert.ok(fullReference(origin).includes(`(${origin}/tools.json)`));
    assert.ok(toolMarkdown(voiceTool, origin).includes(`[Open Text to Speech](${origin}/voice)`));
  }
});

test("Worker hot routes return fresh readable responses with exact headers, redirects, HEAD, and ETag 304", async () => {
  const origin = "https://tooldrawer.app";
  const chunkPath = Object.keys(generatedMod.CHUNKS).find(
    (p) => p !== generatedMod.ENGINE_PATH && !p.startsWith("/kokoro-local-")
  );
  const paths = [
    ["/health", 200, "application/json"],
    [`/tools.js?v=${generatedMod.JS_VERSION}`, 200, "text/javascript; charset=utf-8"],
    ["/tools.js?v=stale", 200, "text/javascript; charset=utf-8"],
    [`/tools.js?extra=1&v=${generatedMod.JS_VERSION}`, 200, "text/javascript; charset=utf-8"],
    [`/tools.css?v=${generatedMod.CSS_VERSION}`, 200, "text/css; charset=utf-8"],
    [generatedMod.ENGINE_PATH, 200, "text/javascript; charset=utf-8"],
    ...(chunkPath ? [[chunkPath, 200, "text/javascript; charset=utf-8"]] : []),
    ["/voice-engine.html", 200, "text/html; charset=utf-8"],
    ["/", 200, "text/html; charset=utf-8"],
    ["/voice", 200, "text/html; charset=utf-8"],
    ["/voice.md", 200, "text/markdown; charset=utf-8"],
    ["/tools.json", 200, "application/json; charset=utf-8"],
    ["/llms.txt", 200, "text/plain; charset=utf-8"],
    ["/llms-full.txt", 200, "text/plain; charset=utf-8"],
    ["/robots.txt", 200, "text/plain; charset=utf-8"],
    ["/sitemap.xml", 200, "application/xml; charset=utf-8"],
    ["/.well-known/ai-catalog.json", 200, "application/ai-catalog+json"],
    ["/mcp/server-card", 200, "application/mcp-server-card+json"],
    ["/docs", 200, "text/html; charset=utf-8"],
    ["/pro", 200, "text/html; charset=utf-8"],
    ["/support", 200, "text/html; charset=utf-8"],
    ["/privacy", 200, "text/html; charset=utf-8"],
    ["/terms", 200, "text/html; charset=utf-8"],
    ["/claude/home", 200, "text/html; charset=utf-8"],
  ];

  for (const [path, status, ct] of paths) {
    const r1 = await worker.fetch(new Request(origin + path), {});
    const r2 = await worker.fetch(new Request(origin + path), {});
    const head = await worker.fetch(new Request(origin + path, { method: "HEAD" }), {});
    assert.equal(r1.status, status, path);
    assert.equal(r2.status, status, path);
    assert.equal(head.status, status, `HEAD ${path}`);
    assert.equal(r1.headers.get("content-type"), ct, path);
    const t1 = await r1.text();
    const t2 = await r2.text();
    assert.ok(t1.length > 0, `${path} non-empty`);
    assert.equal(t1, t2, `${path} deterministic fresh bodies`);
    assert.equal(await head.text(), "", `HEAD ${path} empty body`);
  }

  // Immutable vs no-store cache headers for versioned static assets
  const curJs = await worker.fetch(new Request(`${origin}/tools.js?v=${generatedMod.JS_VERSION}`), {});
  assert.equal(curJs.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const curJsMulti = await worker.fetch(new Request(`${origin}/tools.js?foo=1&v=${generatedMod.JS_VERSION}`), {});
  assert.equal(curJsMulti.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const staleJs = await worker.fetch(new Request(`${origin}/tools.js?v=stale`), {});
  assert.equal(staleJs.headers.get("cache-control"), "no-store");
  const engineChunk = await worker.fetch(new Request(origin + generatedMod.ENGINE_PATH), {});
  assert.equal(engineChunk.headers.get("access-control-allow-origin"), "*");

  // Redirects: www -> apex, trailing slash -> canonical
  const www = await worker.fetch(new Request("https://www.tooldrawer.app/voice?a=1"), {});
  assert.equal(www.status, 308);
  assert.equal(www.headers.get("location"), "https://tooldrawer.app/voice?a=1");
  const slash = await worker.fetch(new Request("https://tooldrawer.app/voice/"), {});
  assert.equal(slash.status, 308);
  assert.equal(slash.headers.get("location"), "https://tooldrawer.app/voice");

  // workers.dev canonicalizes site to https://tooldrawer.app
  const devRobots = await (await worker.fetch(new Request("https://preview.workers.dev/robots.txt"), {})).text();
  assert.ok(devRobots.includes("Sitemap: https://tooldrawer.app/sitemap.xml"));

  // Server card ETag variants (exact, weak, multi-tag, wildcard, mismatch)
  const cardRes = await worker.fetch(new Request(origin + "/mcp/server-card"), {});
  const etag = cardRes.headers.get("etag");
  assert.ok(etag && etag.startsWith('"') && etag.endsWith('"'));
  for (const inm of [etag, `W/${etag}`, `"other", W/${etag}`, "*"]) {
    const r = await worker.fetch(new Request(origin + "/mcp/server-card", { headers: { "if-none-match": inm } }), {});
    assert.equal(r.status, 304, `If-None-Match: ${inm}`);
    assert.equal(await r.text(), "");
  }
  const miss = await worker.fetch(
    new Request(origin + "/mcp/server-card", { headers: { "if-none-match": '"mismatch"' } }),
    {}
  );
  assert.equal(miss.status, 200);
  assert.equal(await miss.text(), serverCardJson);
});

test("multi-origin cache isolation across >16 origins for HTML, discovery, health, and MCP", async () => {
  for (let i = 0; i < 20; i++) {
    const o = `https://iso-${i}.example`;
    const home = await (await worker.fetch(new Request(o + "/"), {})).text();
    assert.ok(home.includes(`href="${o}/"`), `landing canonical for ${o}`);
    const health = await (await worker.fetch(new Request(o + "/health"), { RELEASE_SHA: `sha-${i}` })).json();
    assert.equal(health.mcpUrl, o + "/mcp");
    assert.equal(health.release, `sha-${i}`);
    const toolsJson = await (await worker.fetch(new Request(o + "/tools.json"), {})).json();
    assert.equal(toolsJson.docs, o + "/docs");
    const voicePage = await (await worker.fetch(new Request(o + "/voice"), {})).text();
    assert.ok(voicePage.includes(`href="${o}/voice"`), `tool page canonical for ${o}`);
  }
});

test("MCP JSON-RPC pre-serialized paths preserve headers, non-ASCII ids, callId injection, and batching", async () => {
  const origin = "https://tooldrawer.app";
  const post = (body, headers = {}, env = {}, ctx, path = "/mcp") =>
    worker.fetch(
      new Request(origin + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      env,
      ctx
    );

  // Non-ASCII string id works across pre-encoded tail responses
  const initRes = await post({ jsonrpc: "2.0", id: "req-界-1", method: "initialize", params: { protocolVersion: "2025-11-25" } });
  assert.equal(initRes.status, 200);
  const initBody = await initRes.json();
  assert.equal(initBody.id, "req-界-1");
  assert.equal(initBody.result.protocolVersion, "2025-11-25");

  // Mutating Mcp-Session-Id on one initialize response never poisons cached Headers
  initRes.headers.set("Mcp-Session-Id", "mutated-session");
  const initRes2 = await post({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} });
  assert.equal(initRes2.headers.get("mcp-session-id"), null);

  // Cached default launches inject tooldrawer/call ONLY when mcpAnalytics is active, never leaking into cache
  const tasks = [];
  const ctx = { waitUntil: (p) => tasks.push(p) };
  const origFetch = globalThis.fetch;
  const analyticsEnv = {
    MCP_POSTHOG: "on",
    MCP_SESSION_KEY: "cd".repeat(32),
    POSTHOG_REGION: "us",
    POSTHOG_PROJECT_TOKEN: "synthetic",
  };
  try {
    globalThis.fetch = async () => new Response("{}");
    const callCutout = { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "cutout", arguments: {} } };
    const noAnalytics1 = await (await post(callCutout)).json();
    assert.equal(noAnalytics1.result._meta["tooldrawer/call"], undefined);

    const withAnalytics = await (await post(callCutout, {}, analyticsEnv, ctx)).json();
    assert.ok(typeof withAnalytics.result._meta["tooldrawer/call"] === "string");
    await Promise.all(tasks.splice(0));

    const noAnalytics2 = await (await post(callCutout)).json();
    assert.equal(noAnalytics2.result._meta["tooldrawer/call"], undefined);
    assert.deepEqual(noAnalytics2.result, noAnalytics1.result);
  } finally {
    globalThis.fetch = origFetch;
  }

  // resources/read works for canonical URI and legacy fallback URI
  const listClaude = await (
    await post({ jsonrpc: "2.0", id: 20, method: "resources/list", params: {} }, { "user-agent": "Claude-User/1.0" })
  ).json();
  const uri = listClaude.result.resources[0].uri;
  const read1 = await (
    await post({ jsonrpc: "2.0", id: 21, method: "resources/read", params: { uri } }, { "user-agent": "Claude-User/1.0" })
  ).json();
  const readLegacy = await (
    await post(
      { jsonrpc: "2.0", id: 22, method: "resources/read", params: { uri: "ui://pocketgpu/app.html" } },
      { "user-agent": "Claude-User/1.0" }
    )
  ).json();
  assert.equal(read1.result.contents[0].text, generatedMod.UI_HTML);
  assert.equal(readLegacy.result.contents[0].text, generatedMod.UI_HTML);
  assert.equal(readLegacy.result.contents[0].uri, "ui://pocketgpu/app.html");
  assert.deepEqual(read1.result.contents[0]._meta, listClaude.result.resources[0]._meta);

  // Redact whitespace-only vs non-empty text
  const redactWs = await (
    await post({ jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "redact", arguments: { text: "   " } } })
  ).json();
  assert.equal(redactWs.result.structuredContent.text, "   ");
  assert.ok(!redactWs.result.structuredContent.note.includes("paste the text again"));
  const redactReal = await (
    await post({ jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "redact", arguments: { text: "secret" } } })
  ).json();
  assert.equal(redactReal.result.structuredContent.text, "secret");
  assert.ok(redactReal.result.structuredContent.note.includes("paste the text again"));

  // Batch with notification (202), cached tools/list, cached cutout, and error
  const batchRes = await post([
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: "b1", method: "tools/list" },
    { jsonrpc: "2.0", id: "b2", method: "tools/call", params: { name: "cutout", arguments: {} } },
    { jsonrpc: "2.0", id: "b3", method: "unknown/method" },
  ]);
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.length, 3);
  assert.equal(batchJson[0].id, "b1");
  assert.ok(Array.isArray(batchJson[0].result.tools));
  assert.equal(batchJson[1].id, "b2");
  assert.equal(batchJson[1].result.structuredContent.tab, "cutout");
  assert.equal(batchJson[2].id, "b3");
  assert.equal(batchJson[2].error.code, -32601);

  // Empty batch is an Invalid Request (JSON-RPC 2.0 section 6)
  const emptyBatch = await (await post([])).json();
  assert.deepEqual(emptyBatch, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
});

test("a warm landing page shows the new year after New Year's Eve", async () => {
  const realNow = Date.now;
  const year = async () => {
    const res = await worker.fetch(new Request("https://year.example/"), {});
    return /© (\d{4}) ToolDrawer/.exec(await res.text())?.[1];
  };
  try {
    Date.now = () => Date.UTC(2026, 11, 31, 23, 59);
    assert.equal(await year(), "2026");
    assert.equal(await year(), "2026");
    Date.now = () => Date.UTC(2027, 0, 1, 0, 1);
    assert.equal(await year(), "2027");
  } finally {
    Date.now = realNow;
  }
});

test("Kokoro patch serves exactly one layer of Brotli and no request credentials", async () => {
  const url = "https://tooldrawer.app/voice/32c7d09e86ad.bin";
  const bytes = readFileSync(new URL("../public/voice/32c7d09e86ad.br", import.meta.url));
  const env = { ASSETS: { async fetch(req) {
    assert.equal(req.url, url.replace(".bin", ".br"));
    assert.equal(req.headers.has("cookie"), false);
    return new Response(req.method === "HEAD" ? null : bytes);
  } } };
  for (const method of ["GET", "HEAD"]) {
    const response = await worker.fetch(new Request(url, { method, headers: { cookie:"synthetic" } }), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-encoding"), "br");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === "HEAD" ? Buffer.alloc(0) : bytes);
  }
  assert.equal((await worker.fetch(new Request(url), {})).status, 404);
});

test("install page uses a canonical local URL and never forwards request data to the asset", async () => {
  const origin = "https://preview.example.org";
  const env = { ASSETS: { async fetch(req) {
    assert.equal(req.url, origin + "/install.html");
    assert.equal(req.headers.has("cookie"), false);
    return new Response('<link rel="canonical" href="https://tooldrawer.app/install">');
  } } };
  for (const method of ["GET", "HEAD"]) {
    const res = await worker.fetch(new Request(origin + "/install?source=test", {
      method, headers: {cookie:"example=1"}
    }), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^text\/html/);
    assert.equal(await res.text(), method === "HEAD" ? "" : '<link rel="canonical" href="' + origin + '/install">');
  }
});

test("site HTML sets security headers and only voice-engine stays framable by hosts", async () => {
  const origin = "https://tooldrawer.app";
  const env = { ASSETS: { fetch: async () => new Response("<html></html>", { status: 200 }) } };
  const sitePages = ["/", "/voice", "/tools", "/docs", "/pro", "/support", "/privacy", "/terms", "/install", "/claude/home"];
  for (const path of sitePages) {
    for (const method of ["GET", "HEAD"]) {
      const res = await worker.fetch(new Request(origin + path, { method }), env);
      assert.equal(res.status, 200, `${method} ${path}`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin", path);
      assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains", path);
      assert.equal(res.headers.get("content-security-policy"), "frame-ancestors 'self'; object-src 'none'; base-uri 'self'", path);
    }
  }
  const compare = await worker.fetch(new Request(origin + "/compare-apps", { method: "HEAD" }), env);
  assert.match(compare.headers.get("content-security-policy"), /frame-ancestors 'self'/);
  // Tool pages keep cross-origin isolation for the in-browser models.
  const tool = await worker.fetch(new Request(origin + "/voice"), env);
  assert.equal(tool.headers.get("cross-origin-embedder-policy"), "require-corp");
  // ChatGPT frames the voice engine from its sandbox origin: no frame-ancestors there.
  const engine = await worker.fetch(new Request(origin + "/voice-engine.html"), env);
  const engineCsp = engine.headers.get("content-security-policy");
  assert.doesNotMatch(engineCsp, /frame-ancestors/);
  assert.match(engineCsp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.equal(engine.headers.get("referrer-policy"), "no-referrer");
  assert.equal(engine.headers.get("x-content-type-options"), "nosniff");
  // Markdown for agents is not a page and keeps its own headers.
  const md = await worker.fetch(new Request(origin + "/", { headers: { accept: "text/markdown" } }), env);
  assert.equal(md.headers.get("content-security-policy"), null);
});
