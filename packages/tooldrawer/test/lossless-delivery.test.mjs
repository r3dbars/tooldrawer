// Both CLI/MCP model loaders must enforce the original pin before caching.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { fetchAsset } from "../src/core/assets.mjs";
import { sha256 } from "../src/core/io.mjs";
import { expandOriginModels, fetchOriginModel } from "../src/core/origin-assets.mjs";
import manifest from "../src/shared/model-files.json" with { type: "json" };

const raw = Buffer.alloc(8192, 17);
const gzip = gzipSync(raw);
const corrupt = Buffer.from(raw);
corrupt[raw.length - 1] ^= 1;
const pin = {
  bytes: raw.length, gzip: gzip.length, sha256: sha256(raw),
  parts: [Buffer.from(sha256(raw), "hex").toString("base64")],
};

async function fixture(t, loader, serve, weights = pin) {
  const dir = await mkdtemp(join(tmpdir(), "td-lossless-"));
  for (const key of ["TOOLDRAWER_CACHE_DIR", "QA_MODEL_DIR"]) {
    const previous = process.env[key];
    process.env[key] = dir;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.after(() => rm(dir, { recursive: true, force: true }));
  manifest.losslessFixture = { mirror: true, revision: "1".repeat(40), files: { weights } };
  t.after(() => { delete manifest.losslessFixture; });
  const [model] = expandOriginModels({ losslessFixture: manifest.losslessFixture });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ gzip: url.endsWith(".gz"), range: new Headers(init.headers).get("range") });
    return serve(calls.length);
  });
  const load = (offline = false) => loader === "fetchAsset"
    ? fetchAsset("losslessFixture", "weights", { offline })
    : fetchOriginModel("fixture", "Fixture", model, { offline, waits: [] });
  return { calls, load };
}

for (const oversized of [false, true]) test(`a ${oversized ? "long" : "short"} 200 after ignoring Range keeps verified blocks for the next run`, async t => {
  const head = Buffer.alloc(4 * 1024 * 1024, 31);
  const whole = Buffer.concat([head, raw]);
  const range = `bytes=${head.length}-`;
  // The mirror drops just past one block. The origin ignores Range and returns the wrong length.
  const replay = oversized ? Buffer.concat([whole, Buffer.alloc(1)]) : head.subarray(0, 65536);
  const replies = [whole.subarray(0, head.length + 17), replay, whole];
  const { calls, load } = await fixture(t, "fetchOriginModel", n => new Response(replies[n - 1]), {
    bytes: whole.length, sha256: sha256(whole),
    parts: [Buffer.from(sha256(head), "hex").toString("base64"), ...pin.parts],
  });
  await assert.rejects(load(), { errCode: oversized ? "size_mismatch" : "truncated" });
  await assert.rejects(load(true), { errCode: "offline" });
  const result = await load();
  assert.deepEqual(await readFile(result.path), whole);
  assert.deepEqual((await load(true)).bytes, whole);
  assert.deepEqual(calls.map(c => c.range), [null, range, range]);
});

test("extra trailing bytes only invalidate the last block of a verified stream", async t => {
  const head = Buffer.alloc(4 * 1024 * 1024, 19);
  const whole = Buffer.concat([head, raw]);
  const { calls, load } = await fixture(t, "fetchOriginModel", n => n === 1
    ? new Response(new ReadableStream({
      start(c) { c.enqueue(whole); c.enqueue(new Uint8Array([0])); c.close(); },
    }))
    : new Response(raw, { status: 206, headers: { "content-range": `bytes ${head.length}-${whole.length - 1}/${whole.length}` } }), {
    bytes: whole.length, sha256: sha256(whole),
    parts: [Buffer.from(sha256(head), "hex").toString("base64"), ...pin.parts],
  });
  assert.deepEqual((await load()).bytes, whole);
  assert.deepEqual((await load(true)).bytes, whole);
  assert.deepEqual(calls.map(c => c.range), [null, `bytes=${head.length}-`]);
});

for (const loader of ["fetchAsset", "fetchOriginModel"]) {
  for (const [label, body, reason] of [
    ["accepts exact headerless gzip", gzip, null],
    ["bounds gzip expansion", gzipSync(Buffer.alloc(128 * 1024)), "decompress_failed"],
    ["rejects a changed last byte", gzipSync(corrupt), "hash_mismatch"],
    ["rejects incomplete gzip", gzip.subarray(0, -3), "decompress_failed"],
  ]) {
    test(loader + " " + label + " and caches only the pinned file", async t => {
      const { calls, load } = await fixture(t, loader, n => new Response(n === 1 ? body : raw));
      const result = await load();
      assert.deepEqual(result.fallbacks, reason ? [{ from: "mirror_gzip", to: "mirror", reason }] : []);
      assert.deepEqual(result.bytes, raw);
      assert.deepEqual(await readFile(result.path), raw);
      assert.deepEqual((await load(true)).bytes, raw);
      assert.deepEqual(calls.map(c => c.gzip), reason ? [true, false] : [true]);
    });
  }

  for (const encoded of [false, true]) {
    test(loader + " cancels an oversized " + (encoded ? "auto-decoded" : "headerless") + " stream immediately", async t => {
      let pulls = 0, cancelled = false;
      const { load } = await fixture(t, loader, n => n > 1 ? new Response(raw) : new Response(new ReadableStream({
        pull(controller) {
          if (++pulls === 1) controller.enqueue(raw);
          else if (pulls === 2) controller.enqueue(Uint8Array.of(0));
          else controller.close();
        },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }), { headers: encoded ? { "content-encoding": "gzip" } : {} }));
      const result = await load();
      assert.deepEqual(result.bytes, raw);
      assert.deepEqual(result.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "size_mismatch" }]);
      assert.equal(pulls, 2);
      assert.equal(cancelled, true);
    });
  }

  test(loader + " refuses corrupt gzip and corrupt raw retries without caching", async t => {
    const { load, calls } = await fixture(t, loader, n => new Response(n === 1 ? gzipSync(corrupt) : corrupt));
    await assert.rejects(load(), { errCode: "hash_mismatch" });
    await assert.rejects(load(true), { errCode: "offline" });
    assert.deepEqual(calls.map(c => c.gzip), [true, false, false]);
  });
}

test("a late gzip trailer error never resumes past the last byte", async t => {
  let sent = false;
  const { load, calls } = await fixture(t, "fetchOriginModel", n => n > 1 ? new Response(raw) : new Response(new ReadableStream({
    pull(controller) {
      if (sent) controller.error(Object.assign(new Error("gzip trailer"), { code: "Z_DATA_ERROR" }));
      else controller.enqueue(raw);
      sent = true;
    },
  }, { highWaterMark: 0 }), { headers: { "content-encoding": "gzip" } }));
  const result = await load();
  assert.deepEqual(result.bytes, raw);
  assert.deepEqual(result.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "decompress_failed" }]);
  assert.deepEqual(calls, [{ gzip: true, range: null }, { gzip: false, range: null }]);
});
