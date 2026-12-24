// The build writes chunks and versioned files into public/ so the Worker
// module stays small. Pages that change only with a deploy revalidate by ETag.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { GENERATED_CHUNK, writeStaticFiles } from "../scripts/build-html.mjs";
import { changedSinceBuild, publicAssets } from "./build-output.mjs";
import { uiSources } from "../scripts/ui-sources.mjs";
import { bytesEtag, cachedPage, etagMatches } from "../src/worker/etag.js";

test("writeStaticFiles replaces the previous build's files and keeps everything else", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "td-static-"));
  try {
    writeFileSync(path.join(dir, "chunk-old00000.js"), "old");
    writeFileSync(path.join(dir, "favicon.svg"), "<svg/>");
    mkdirSync(path.join(dir, "static/aaaaaaaaaaaa"), { recursive: true });
    writeFileSync(path.join(dir, "static/aaaaaaaaaaaa/tools.js"), "old");
    const { design, staticAssets } = writeStaticFiles({
      chunks: { "/chunk-new11111.js": "export const a=1;", "/kokoro-local-0123456789ab.js": "k" },
      design: { home: "<p>", assets: { "/pages.js": { version: "bbbbbbbbbbbb", data: "page", type: "js" } } },
      versioned: { "/tools.js": { version: "cccccccccccc", data: "tools", type: "js" } },
    }, dir);
    assert.deepEqual(design, { home: "<p>" });
    assert.deepEqual(staticAssets, {
      "/tools.js": { version: "cccccccccccc", file: "/static/cccccccccccc/tools.js", type: "js" },
      "/pages.js": { version: "bbbbbbbbbbbb", file: "/static/bbbbbbbbbbbb/pages.js", type: "js" },
    });
    assert.deepEqual(readdirSync(dir).sort(), ["chunk-new11111.js", "favicon.svg", "kokoro-local-0123456789ab.js", "static"]);
    assert.equal(readFileSync(path.join(dir, "static/bbbbbbbbbbbb/pages.js"), "utf8"), "page");
    assert.equal(brotliDecompressSync(readFileSync(path.join(dir, "static/bbbbbbbbbbbb/pages.js.br"))).toString(), "page");
    assert.equal(existsSync(path.join(dir, "static/aaaaaaaaaaaa")), false);
    assert.throws(() => writeStaticFiles({ chunks: { "/../escape.js": "x" }, design: {}, versioned: {} }, dir), /Unexpected chunk/);
    assert.throws(() => writeStaticFiles({ chunks: {}, design: {}, versioned: { "/tools.js": { version: "../x", data: "", type: "js" } } }, dir), /Unexpected version/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("generated chunk names are the ones .gitignore and _headers cover", () => {
  const root = new URL("../", import.meta.url);
  const ignore = readFileSync(new URL(".gitignore", root), "utf8").split("\n");
  const headers = readFileSync(new URL("public/_headers", root), "utf8").split("\n");
  for (const prefix of ["chunk", "panel", "voice-engine", "kokoro-local", "moonshine-local", "clean-local", "edit-video-local", "media-tools-local", "tool-local"]) {
    assert.ok(GENERATED_CHUNK.test(prefix + "-abc123.js"), prefix);
    assert.ok(ignore.includes(`public/${prefix}-*.js`), `.gitignore ${prefix}`);
    assert.ok(headers.includes(`/${prefix}-*`), `_headers ${prefix}`);
  }
  assert.ok(ignore.includes("public/static/"));
  assert.ok(headers.includes("/static/*"));
  // Tracked files in public/ never look like build output.
  assert.equal(GENERATED_CHUNK.test("favicon.svg") || GENERATED_CHUNK.test("panel.js"), false);
});

test("app_build covers every module that a page or chat card loads", () => {
  const inputs = uiSources(fileURLToPath(new URL("../", import.meta.url)));
  const missing = new Set();
  for (const file of inputs.filter(name => /^src\/.*\.js$/.test(name)))
    for (const [, spec] of readFileSync(new URL("../" + file, import.meta.url), "utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"'?]+\.js)["']/g)) {
      const used = path.posix.join(path.posix.dirname(file), spec);
      if (!inputs.includes(used)) missing.add(used);
    }
  assert.deepEqual([...missing].sort(), [], "Add these to uiSources in scripts/ui-sources.mjs.");
});

test("scripts and styles go out as built Brotli to browsers that take it", { skip: !existsSync(new URL("../src/worker/html.generated.js", import.meta.url)) && "run npm run build:ui first" }, async () => {
  const { default: worker } = await import("../src/worker/index.js");
  const { STATIC_ASSETS } = await import("../src/worker/html.generated.js");
  const get = (url, headers, { cf, env = { ASSETS: publicAssets }, method } = {}) => {
    const request = new Request("https://tooldrawer.app" + url, { headers, method });
    if (cf) Object.defineProperty(request, "cf", { value: cf });
    return worker.fetch(request, env, { waitUntil() {} });
  };
  for (const [route, { version, file }] of Object.entries(STATIC_ASSETS)) {
    const url = `${route}?v=${version}`, source = await (await publicAssets.fetch(new Request("https://tooldrawer.app" + file))).text();
    const packed = await get(url, { "accept-encoding": "gzip, deflate, br, zstd" });
    assert.equal(packed.headers.get("content-encoding"), "br", route);
    assert.equal(packed.headers.get("vary"), "Accept-Encoding");
    assert.equal(packed.headers.get("cache-control"), "public, max-age=31536000, immutable, no-transform");
    assert.equal(brotliDecompressSync(await packed.arrayBuffer()).toString(), source, route);
    for (const accept of ["", "gzip", "gzip, br;q=0", "brx"]) {
      const plain = await get(url, { "accept-encoding": accept });
      assert.equal(plain.headers.get("content-encoding"), null, accept);
      assert.equal(plain.headers.get("vary"), "Accept-Encoding");
      assert.equal(await plain.text(), source);
    }
  }
  const url = "/tools.css?v=" + STATIC_ASSETS["/tools.css"].version;
  // Cloudflare rewrites the header, so the browser's own value wins.
  assert.equal((await get(url, { "accept-encoding": "gzip, br" }, { cf: { clientAcceptEncoding: "gzip" } })).headers.get("content-encoding"), null);
  const head = await get(url, { "accept-encoding": "br" }, { method: "HEAD" });
  assert.deepEqual([head.status, head.headers.get("content-encoding"), await head.text()], [200, "br", ""]);
  // Without the packed copy the plain file still arrives.
  const bare = { ASSETS: { fetch: request => new URL(request.url).pathname.endsWith(".br") ? new Response(null, { status: 404 }) : publicAssets.fetch(request) } };
  const fallback = await get(url, { "accept-encoding": "br" }, { env: bare });
  assert.deepEqual([fallback.status, fallback.headers.get("content-encoding")], [200, null]);
});

const current = existsSync(new URL("../src/worker/html.generated.js", import.meta.url)) && !changedSinceBuild();
test("a build is old when a source changed, not when its files only have a new time", { skip: !current && "run npm run build:ui first" }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "td-static-"));
  try {
    for (const name of ["src", "scripts", "package-lock.json"]) cpSync(new URL("../" + name, import.meta.url), path.join(dir, name), { recursive: true });
    const source = path.join(dir, "src/ui/app.js"), later = new Date(Date.now() + 10_000);
    utimesSync(source, later, later);
    assert.equal(changedSinceBuild(dir), null, "nothing changed");
    appendFileSync(source, "// new\n");
    utimesSync(source, later, later);
    assert.equal(changedSinceBuild(dir), "src/ui/app.js");
    rmSync(path.join(dir, "scripts/compact-chat.mjs"));
    assert.equal(changedSinceBuild(dir), "src/ui/app.js", "a file that is gone is no error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ETag helpers answer conditional requests", async () => {
  for (const header of ['"abc"', 'W/"abc"', '"x", "abc"', "*"]) assert.ok(etagMatches(header, '"abc"'), header);
  for (const header of [null, "", '"abcd"', "abc"]) assert.equal(etagMatches(header, '"abc"'), false, String(header));

  const bytes = new TextEncoder().encode("<!doctype html><p>One</p>");
  const tag = await bytesEtag(bytes);
  assert.match(tag, /^W\/"[0-9a-f]{16}"$/);
  assert.equal(await bytesEtag(bytes), tag);
  assert.notEqual(await bytesEtag(new TextEncoder().encode("<!doctype html><p>Two</p>")), tag);

  const init = { status: 200, headers: new Headers({ "content-type": "text/html", "cache-control": "public, max-age=60" }) };
  const fresh = cachedPage(new Request("https://example.com/a"), false, bytes, tag, init);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.get("etag"), tag);
  assert.equal(await fresh.text(), "<!doctype html><p>One</p>");
  assert.equal(init.headers.get("etag"), null, "the shared init stays untouched");
  const same = cachedPage(new Request("https://example.com/a", { headers: { "if-none-match": tag } }), false, bytes, tag, init);
  assert.equal(same.status, 304);
  assert.equal(same.headers.get("cache-control"), "public, max-age=60");
  assert.equal(await same.text(), "");
});
