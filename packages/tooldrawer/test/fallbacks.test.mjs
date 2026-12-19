// Every download fallback says why, with fixed labels, in --json results and
// on the optional diagnostics row. Failures are injected through a fake fetch.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { fetchAsset, ensureTesseractLangDir } from "../src/core/assets.mjs";
import { measure, noteFailure, trackDelivery, deliveryFields } from "../src/core/diagnostics.mjs";
import { sha256 } from "../src/core/io.mjs";
import { runCli } from "../src/cli.mjs";
import { FALLBACK_REASONS, FALLBACK_SOURCES } from "../src/shared/fallback.js";

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-fallback-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function fixture(t, key, name, body, extra = {}) {
  const entry = { bytes: body.length, sha256: sha256(body), ...extra };
  const previous = manifest[key];
  manifest[key] = { files: { ...previous?.files, [name]: entry } };
  t.after(() => { if (previous) manifest[key] = previous; else delete manifest[key]; });
  return entry;
}

// Route by URL suffix. A handler may return a Response or throw.
function network(t, routes) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(String(url));
    for (const [match, handler] of routes) if (String(url).includes(match)) return handler();
    return new Response("missing", { status: 404 });
  });
  return calls;
}

const refused = code => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket"), { code }) });
const checkLabels = list => {
  for (const f of list) {
    assert.ok(FALLBACK_SOURCES.includes(f.from) && FALLBACK_SOURCES.includes(f.to), JSON.stringify(f));
    assert.ok(FALLBACK_REASONS.includes(f.reason), f.reason);
  }
};

test("a cached file reports its source and no fallbacks", async t => {
  await sandbox(t);
  const body = Buffer.from("cached weights");
  fixture(t, "fixture-cached", "weights", body);
  network(t, [[".bin", () => new Response(body)]]);
  const first = await fetchAsset("fixture-cached", "weights");
  assert.deepEqual([first.source, first.fallbacks], ["network", []]);
  const second = await fetchAsset("fixture-cached", "weights");
  assert.deepEqual([second.source, second.fallbacks], ["cache", []]);
});

for (const [label, fail, reason] of [
  ["HTTP 503", () => new Response("down", { status: 503 }), "mirror_http_5xx"],
  ["HTTP 404", () => new Response("gone", { status: 404 }), "mirror_http_4xx"],
  ["a reset connection", () => { throw refused("ECONNRESET"); }, "mirror_network"],
  ["a DNS failure", () => { throw refused("ENOTFOUND"); }, "mirror_network"],
  ["a connect timeout", () => { throw refused("UND_ERR_CONNECT_TIMEOUT"); }, "mirror_timeout"],
  ["corrupt bytes", () => new Response("not gzip and not the file"), "size_mismatch"],
]) {
  test(`a gzip file that fails with ${label} falls back to the plain file and says ${reason}`, async t => {
    await sandbox(t);
    const body = Buffer.from("plain verified weights");
    fixture(t, "fixture-gz", "weights", body, { gzip: 10 });
    const calls = network(t, [[".bin.gz", fail], [".bin", () => new Response(body)]]);
    const asset = await fetchAsset("fixture-gz", "weights");
    assert.deepEqual(asset.bytes, body);
    assert.equal(calls.length, 2);
    assert.equal(asset.source, "network");
    assert.deepEqual(asset.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason }]);
    checkLabels(asset.fallbacks);
  });
}

test("a gzip file that will not decompress says decompress_failed", async t => {
  await sandbox(t);
  const body = Buffer.from("plain verified weights");
  fixture(t, "fixture-gz-bad", "weights", body, { gzip: 10 });
  const broken = gzipSync(Buffer.from("x")).subarray(0, 12);
  network(t, [[".bin.gz", () => new Response(broken)], [".bin", () => new Response(body)]]);
  const asset = await fetchAsset("fixture-gz-bad", "weights");
  assert.deepEqual(asset.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "decompress_failed" }]);
});

test("a compact file that fails is no longer silent", async t => {
  await sandbox(t);
  const compact = Buffer.from("compact bytes");
  for (const [fail, reason] of [
    [() => new Response("gone", { status: 404 }), "mirror_http_4xx"],
    [() => new Response(Buffer.alloc(compact.length)), "hash_mismatch"],
    [() => new Response(Buffer.from("short")), "size_mismatch"],
    [() => new Response(compact), "decode_failed"],
  ]) {
    const key = "fixture-compact-" + reason;
    const body = Buffer.from("original weights for " + reason);
    fixture(t, key, "weights", body, {
      compact: { sha256: sha256(compact), bytes: compact.length, decoded: sha256(Buffer.from("decoded")) },
    });
    network(t, [[sha256(compact), fail], [".bin", () => new Response(body)]]);
    const asset = await fetchAsset(key, "weights", { preferCompact: true });
    assert.deepEqual(asset.bytes, body);
    assert.equal(asset.source, "network");
    assert.deepEqual(asset.fallbacks, [{ from: "compact", to: "mirror", reason }], reason);
    t.mock.restoreAll();
  }
});

test("when every path fails, the error keeps each earlier reason and its own fixed code", async t => {
  await sandbox(t);
  const body = Buffer.from("never arrives");
  fixture(t, "fixture-down", "weights", body, { gzip: 10 });
  network(t, [[".bin.gz", () => new Response("down", { status: 502 })], [".bin", () => new Response("gone", { status: 404 })]]);
  const error = await fetchAsset("fixture-down", "weights").then(() => assert.fail("should fail"), e => e);
  assert.equal(error.errCode, "http_404");
  assert.deepEqual(error.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "mirror_http_5xx" }]);
  assert.deepEqual(error.details.fallbacks, error.fallbacks);
});

test("a pinned model missing from the mirror downloads its source revision and says why", async t => {
  await sandbox(t);
  const body = Buffer.from("synthetic upscale weights");
  const previous = manifest["fixture-pinned"];
  manifest["fixture-pinned"] = { revision: "0123456789abcdef0123456789abcdef01234567", repo: "example/fixture",
    files: { "onnx/model.onnx": { bytes: body.length, sha256: sha256(body), gzip: 10 } } };
  t.after(() => { if (previous) manifest["fixture-pinned"] = previous; else delete manifest["fixture-pinned"]; });
  const source = "https://huggingface.co/example/fixture/resolve/0123456789abcdef0123456789abcdef01234567/onnx/model.onnx";
  const calls = network(t, [[source, () => new Response(body)]]);
  const asset = await fetchAsset("fixture-pinned", "onnx/model.onnx");
  assert.deepEqual(asset.bytes, body);
  assert.equal(calls.at(-1), source);
  assert.equal(calls.length, 3);
  assert.deepEqual(asset.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "mirror_http_4xx" },
    { from: "mirror", to: "origin", reason: "mirror_http_4xx" }]);
  checkLabels(asset.fallbacks);
  // Altered source bytes never reach the cache.
  manifest["fixture-pinned"].files["onnx/model.onnx"].sha256 = sha256(Buffer.from("other"));
  await assert.rejects(fetchAsset("fixture-pinned", "onnx/model.onnx"), e => e.errCode === "hash_mismatch" || /integrity/.test(e.message));
});

test("OCR's mirror-to-origin fallback says why", async t => {
  await sandbox(t);
  const body = Buffer.from("synthetic language data");
  const previous = manifest.tesseract;
  manifest.tesseract = { base: "https://origin.example.com/lang/", files: { "eng.traineddata.gz": { bytes: body.length, sha256: sha256(body) } } };
  t.after(() => { manifest.tesseract = previous; });
  network(t, [["models.tooldrawer.app", () => new Response("down", { status: 503 })], ["origin.example.com", () => new Response(body)]]);
  const lang = await ensureTesseractLangDir();
  assert.equal(lang.source, "network");
  assert.deepEqual(lang.fallbacks, [{ from: "mirror", to: "origin", reason: "mirror_http_5xx" }]);
  const again = await ensureTesseractLangDir();
  assert.deepEqual([again.source, again.fallbacks], ["cache", []]);
});

function output() {
  let text = "";
  return { stream: { write(s) { text += s; return true; } }, json: () => JSON.parse(text.trim()) };
}

test("--json results name the model's source and each fallback", async t => {
  await sandbox(t);
  const files = manifest["ormbg-ONNX"];
  t.after(() => { manifest["ormbg-ONNX"] = files; });
  const body = Buffer.from("synthetic segmentation weights");
  manifest["ormbg-ONNX"] = { ...files, files: { "onnx/model_quantized.onnx": { bytes: body.length, sha256: sha256(body), gzip: 10 } } };
  network(t, [[".bin.gz", () => new Response("down", { status: 503 })], [".bin", () => new Response(body)]]);
  const out = output();
  assert.equal(await runCli(["cache", "prepare", "cutout", "--json"], { stdout: out.stream, stderr: output().stream }), 0);
  const result = out.json();
  assert.equal(result.ok, true);
  assert.equal(result.source, "network");
  assert.deepEqual(result.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "mirror_http_5xx" }]);

  const warm = output();
  await runCli(["cache", "prepare", "cutout", "--json"], { stdout: warm.stream, stderr: output().stream });
  assert.deepEqual([warm.json().source, warm.json().fallbacks], ["cache", []]);
});

test("a failed --json command keeps its fallbacks next to the error", async t => {
  await sandbox(t);
  const files = manifest["ormbg-ONNX"];
  t.after(() => { manifest["ormbg-ONNX"] = files; });
  const body = Buffer.from("synthetic segmentation weights");
  manifest["ormbg-ONNX"] = { ...files, files: { "onnx/model_quantized.onnx": { bytes: body.length, sha256: sha256(body), gzip: 10 } } };
  network(t, [[".bin.gz", () => { throw refused("ECONNRESET"); }], [".bin", () => new Response("down", { status: 503 })]]);
  const out = output();
  assert.equal(await runCli(["cache", "prepare", "cutout", "--json"], { stdout: out.stream, stderr: output().stream }), 3);
  const result = out.json();
  assert.equal(result.ok, false);
  // The pinned source is the last try; the fake network has no copy either.
  assert.deepEqual(result.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "mirror_network" },
    { from: "mirror", to: "origin", reason: "mirror_http_5xx" }]);
  assert.deepEqual(result.error.details.fallbacks, result.fallbacks);
});

test("commands without models add nothing", async () => {
  assert.deepEqual(await trackDelivery(async () => deliveryFields()), {});
  assert.deepEqual(deliveryFields(), {}, "outside a command there is no record");
});

test("diagnostics rows carry a fixed err_code on failure and the first fallback reason", async t => {
  const dir = await sandbox(t);
  const body = Buffer.from("plain verified weights");
  fixture(t, "fixture-row", "weights", body, { gzip: 10 });
  fixture(t, "fixture-row-down", "weights", Buffer.from("missing"));
  const rows = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).includes("/api/local-events")) {
      rows.push(JSON.parse(options.body));
      return new Response(null, { status: 204 });
    }
    if (String(url).endsWith(".bin.gz")) return new Response("down", { status: 503 });
    if (String(url).endsWith(sha256(body) + ".bin")) return new Response(body);
    return new Response("gone", { status: 404 });
  });
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  delete process.env.DO_NOT_TRACK;
  t.after(() => { delete process.env.TOOLDRAWER_DIAGNOSTICS; });
  // The CLI's shape: a command catches its error, notes it and returns an exit code.
  const command = key => () => trackDelivery(async () => {
    try {
      await fetchAsset(key, "weights");
      return 0;
    } catch (err) {
      noteFailure(err);
      return 3;
    }
  });
  assert.equal(await measure("cutout", "0.6.0", null, false, command("fixture-row")), 0);
  assert.equal(await measure("cutout", "0.6.0", null, false, command("fixture-row-down")), 3);
  await assert.rejects(measure("speak", "0.6.0", "claude-code", false, async () => {
    throw Object.assign(new Error("Bad"), { code: "invalid_input" });
  }));
  assert.equal(rows.length, 3);
  const [fellBack, failed, thrown] = rows;
  assert.equal(fellBack.ok, true);
  assert.equal(fellBack.err_code, undefined);
  assert.equal(fellBack.fallback_reason, "mirror_http_5xx");
  assert.equal(failed.ok, false);
  assert.equal(failed.err_code, "http_404");
  assert.equal(thrown.err_code, "invalid_input");
  for (const row of rows) for (const [k, v] of Object.entries(row))
    if (typeof v === "string") assert.ok(k === "version" ? /^\d+\.\d+\.\d+$/.test(v) : LABEL.test(v), k + "=" + v);
  void dir;
});
