// The build writes chunks and versioned files into public/ so the Worker
// module stays small. Pages that change only with a deploy revalidate by ETag.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GENERATED_CHUNK, writeStaticFiles } from "../scripts/build-html.mjs";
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
      design: { home: "<p>", assets: { "/in-chat/page.js": { version: "bbbbbbbbbbbb", data: "page", type: "js" } } },
      versioned: { "/tools.js": { version: "cccccccccccc", data: "tools", type: "js" } },
    }, dir);
    assert.deepEqual(design, { home: "<p>" });
    assert.deepEqual(staticAssets, {
      "/tools.js": { version: "cccccccccccc", file: "/static/cccccccccccc/tools.js", type: "js" },
      "/in-chat/page.js": { version: "bbbbbbbbbbbb", file: "/static/bbbbbbbbbbbb/in-chat/page.js", type: "js" },
    });
    assert.deepEqual(readdirSync(dir).sort(), ["chunk-new11111.js", "favicon.svg", "kokoro-local-0123456789ab.js", "static"]);
    assert.equal(readFileSync(path.join(dir, "static/bbbbbbbbbbbb/in-chat/page.js"), "utf8"), "page");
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
  for (const prefix of ["chunk", "panel", "voice-engine", "kokoro-local", "moonshine-local", "clean-local"]) {
    assert.ok(GENERATED_CHUNK.test(prefix + "-abc123.js"), prefix);
    assert.ok(ignore.includes(`public/${prefix}-*.js`), `.gitignore ${prefix}`);
    assert.ok(headers.includes(`/${prefix}-*`), `_headers ${prefix}`);
  }
  assert.ok(ignore.includes("public/static/"));
  assert.ok(headers.includes("/static/*"));
  // Tracked files in public/ never look like build output.
  assert.equal(GENERATED_CHUNK.test("favicon.svg") || GENERATED_CHUNK.test("panel.js"), false);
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
