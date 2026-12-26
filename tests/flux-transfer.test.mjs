import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advance, verify } from "../scripts/qa/flux-transfer.mjs";

const digest = (bytes, format = "hex") => createHash("sha256").update(bytes).digest(format);
const data = Buffer.from("tiny synthetic payload");
const pin = { bytes: data.length, sha256: digest(data), parts: [digest(data, "base64")] };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "flux-transfer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "receipt.json");
  const manifest = { revision: "a".repeat(40), files: { "test/a.json": { ...pin }, "test/b.json": { ...pin } } };
  const stop = new AbortController();
  const waits = [];
  const run = (network, limit = 2) => verify(manifest, {
    path, network, limit, signal: stop.signal, sleep: async ms => waits.push(ms),
  });
  return { dir, path, manifest, run, stop, waits };
}
function response(body = data, status = 206, extra = {}) {
  return new Response(body, { status, headers: {
    "access-control-allow-origin": "*", "access-control-expose-headers": "ETag, Content-Range",
    "content-range": "bytes 0-" + (data.length - 1) + "/" + data.length, ...extra,
  } });
}

test("aligned checkpoints and SHA padding agree with Node across boundaries", () => {
  const initial = "6a09e667bb67ae853c6ef372a54ff53a510e527f9b05688c1f83d9ab5be0cd19";
  const bytes = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
  for (const size of [128, 129, 183, 184, 191, 192, 193, 511, 512]) {
    const state = advance(advance(initial, bytes.subarray(0, 64)), bytes.subarray(64, 128));
    assert.equal(advance(state, bytes.subarray(128, size), size), digest(bytes.subarray(0, size)));
  }
});

test("bounded run resumes, checks redirects and retains only the receipt", async t => {
  const { run, path, dir, manifest } = fixture(t);
  const calls = [];
  function network(url, init) {
    calls.push([url.href, init.headers.Origin, init.headers.Range, init.credentials, init.redirect]);
    return url.hostname === "huggingface.co" ? response(null, 302, { location: "https://cdn.hf.co/file?secret" }) : response();
  }
  assert.equal((await run(network, 1)).status, "paused");
  const result = await run(network);
  assert.equal(result.status, "verified");
  assert.equal(result.verifiedBytes, 2 * data.length);
  assert.equal((await run(network)).attempts, 2);
  const base = "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/" + manifest.revision + "/";
  const options = ["bytes=0-" + (data.length - 1), "omit", "manual"];
  assert.deepEqual(calls, Object.keys(manifest.files).flatMap(name => [
    [base + name, "http://127.0.0.1:60948", ...options], ["https://cdn.hf.co/file?secret", "null", ...options],
  ]));
  assert.deepEqual(readdirSync(dir), ["receipt.json"]);
  assert.doesNotMatch(readFileSync(path, "utf8"), /secret|synthetic|https:/);
  manifest.revision = "b".repeat(40);
  await assert.rejects(run(network), /receipt/);
  writeFileSync(path, "{}");
  await assert.rejects(run(network), /receipt/);
  assert.equal(calls.length, 4);
});

test("abort and rate limits leave the unverified range pending", async t => {
  const { run, stop } = fixture(t);
  const paused = await run(() => { stop.abort(); throw Error("private"); });
  assert.equal(paused.reason, "interrupted");
  assert.equal(paused.verifiedBytes, 0);
  const other = fixture(t);
  let count = 0;
  const slow = () => { count++; return response(null, 429, { "retry-after": "900" }); };
  assert.equal((await other.run(slow)).reason, "retry-after");
  assert.equal((await other.run(slow)).reason, "retry-after");
  assert.equal(count, 1);
});

test("retry transient failures only, stopping at three attempts", async t => {
  const { run, waits } = fixture(t);
  const replies = [response(null, 503), response(data.subarray(1)), response()];
  assert.equal((await run(() => replies.shift(), 1)).verifiedBytes, data.length);
  assert.ok(waits[1] > 4000 && waits[2] > 9000);
  const failed = await run(() => response(Buffer.alloc(data.length)));
  assert.equal(failed.reason, "block-hash");
  assert.equal(failed.attempts, 6);
  assert.equal(failed.verifiedBytes, data.length);
});

test("fail closed on ignored ranges, CORS, size, redirects and whole-file mismatch", async t => {
  for (const [reply, reason] of [
    [response(data, 200), "range"], [response(data, 206, { "content-range": "wrong" }), "range"],
    [response(data, 206, { "content-length": "999" }), "range"],
    [response(data, 206, { "access-control-allow-origin": "null" }), "cors"],
    [response(data, 206, { "access-control-expose-headers": "etag" }), "cors-range"],
    [response(Buffer.alloc(data.length + 1)), "oversize"],
    [response(null, 302, { location: "https://example.com" }), "redirect"],
    [response(), "file-hash"],
  ]) {
    const { run, manifest } = fixture(t);
    if (reason === "file-hash") manifest.files["test/a.json"].sha256 = "0".repeat(64);
    const failed = await run(() => reply);
    assert.equal(failed.reason, reason);
    assert.equal(failed.attempts, 1);
    assert.equal(failed.verifiedBytes, 0);
  }
});
