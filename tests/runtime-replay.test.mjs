import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isOfflineCode } from "../src/tools/offline-code.js";
import { pinnedRuntime, readRuntime, runtimeHandler } from "../scripts/qa/runtime-replay.mjs";
import pins from "../scripts/qa/runtime-pins.json" with { type: "json" };

const sha = value => createHash("sha256").update(value).digest("hex");
const primary = "cdn.jsdelivr.net", backup = "fastly.jsdelivr.net";
const path = pins.find(pin => pin.path.endsWith(".mjs")).path;

test("interruption drains the owned listener even when its parent exits at once", {
  skip: process.platform === "win32" && "requires POSIX process groups",
}, async () => {
  // The grandchild ignores SIGTERM. Bound its lifetime even if cleanup regresses.
  const listener = `
    process.on("SIGTERM", () => {});
    setTimeout(() => process.exit(1), 5000);
    const server = require("node:net").createServer();
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  `;
  const leader = `require("node:child_process").spawn(process.execPath,
    ["-e", ${JSON.stringify(listener)}], { stdio: "inherit" });`;
  const wrapper = `
    import { runCommand } from "./scripts/qa/runtime-replay.mjs";
    process.exitCode = await runCommand([process.execPath, "-e", ${JSON.stringify(leader)}], process.env, 150);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", wrapper],
    { stdio: ["ignore", "pipe", "inherit"], timeout: 7000 });
  const exit = once(child, "exit");
  const ready = once(child.stdout, "data").then(([data]) => Number(data));
  const port = await Promise.race([ready, exit.then(() => null)]);
  assert.ok(port > 0, "listener started");
  const start = performance.now();
  child.kill("SIGTERM");
  assert.deepEqual(await exit, [1, null]);
  assert.ok(performance.now() - start < 4000, "cleanup finished before the listener's safety timeout");
  const probe = createServer();
  try {
    probe.listen(port, "127.0.0.1");
    await once(probe, "listening");
  } finally { probe.close(); }
});

test("each runtime pin names one current code path on both hosts", () => {
  assert.equal(pins.length, 12);
  assert.equal(new Set(pins.map(pin => pin.path)).size, pins.length);
  for (const pin of pins) {
    assert.match(pin.path, /^\/npm\/[\w@./-]+$/);
    assert.doesNotMatch(pin.path, /\.\./);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(pin.bytes) && pin.bytes > 0);
    for (const host of [primary, backup]) assert.ok(isOfflineCode("https://" + host + pin.path, ""));
  }
});

test("a missing, short, or same-size corrupt file cannot enter the snapshot", t => {
  const dir = mkdtempSync(join(tmpdir(), "runtime cache "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, sha("https://" + primary + path));
  const pin = { path, bytes: 4, sha256: sha("good") };
  assert.throws(() => readRuntime(dir, pin), { code: "ENOENT" });
  writeFileSync(file, "bad");
  assert.throws(() => readRuntime(dir, pin), /size/);
  writeFileSync(file, "good");
  const body = readRuntime(dir, pin);
  writeFileSync(file, "evil");
  assert.equal(body.toString(), "good");
  assert.throws(() => readRuntime(dir, pin), /digest/);
  assert.throws(() => readRuntime(dir, { ...pin, path: "/npm/example@1" }), /Stale/);
});

test("a photo test gets the exact version it asks for, or an error that names it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "runtime pins "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = join(dir, "saved"), asked = [];
  const answer = body => async url => { asked.push(url); return new Response(body); };
  const other = path.replace(/@[^/]+\/dist/, "@9.9.9/dist");
  assert.notEqual(other, path);
  await assert.rejects(pinnedRuntime(other, { folder: "", saved, get: answer("x") }), { message: "Unpinned runtime " + other });
  assert.deepEqual(asked, [], "an unknown version is never requested");
  await assert.rejects(pinnedRuntime(path, { folder: "", saved, get: answer("another build") }), { message: "Wrong runtime digest " + path });
  assert.deepEqual(asked, ["https://" + primary + path]);
  assert.equal(existsSync(saved), false, "a wrong file is never kept");
  await assert.rejects(pinnedRuntime(path, { folder: dir, saved, get: answer("x") }), { code: "ENOENT" });
  assert.equal(asked.length, 1, "a set cache folder never downloads");
});

test("only exact GETs serve verified bytes and preflights never count as delivery", () => {
  const files = new Map(pins.map(pin => [pin.path, Buffer.from(pin.path)]));
  const counts = { denied: 0, [primary]: 0, [backup]: 0 };
  const handle = runtimeHandler(files, counts);
  function request(host, url, method = "GET", servername = host) {
    const headers = {};
    const res = {
      headers, setHeader(k, v) { headers[k] = v; },
      writeHead(status, values) { this.status = status; Object.assign(headers, values); return this; },
      end(body) { this.body = body; },
    };
    handle({ headers: { host }, socket: { servername }, url, method }, res);
    return res;
  }
  for (const host of [primary, backup]) {
    for (const [url, body] of files) {
      const preflight = request(host, url, "OPTIONS");
      assert.equal(preflight.status, 204);
      assert.equal(preflight.body, undefined);
      const result = request(host, url);
      assert.equal(result.status, 200);
      assert.equal(result.headers["Access-Control-Allow-Origin"], "*");
      assert.equal(result.headers["Content-Length"], body.length);
      assert.equal(result.headers["Content-Type"], url.endsWith(".wasm") ? "application/wasm" : "application/javascript; charset=utf-8");
      assert.equal(result.body, body);
    }
  }
  const invalid = [
    ["example.com", path], [primary + ":443", path], [backup, path, "GET", primary],
    [primary, path, "POST"], [primary, path, "HEAD"], [primary, path + "?v=1"],
    [primary, path + "/../other.mjs"], [primary, path + ".map", "OPTIONS"],
    [primary, "/npm/onnxruntime-web@1.23.2/dist/other.wasm"], [primary, "/model.bin"],
  ];
  for (const args of invalid) {
    const result = request(...args);
    assert.equal(result.status, 403);
    assert.equal(result.body, undefined);
  }
  assert.deepEqual(counts, { denied: invalid.length, [primary]: pins.length, [backup]: pins.length });
});

test("the CPU retry imports a fresh copy of the same checked library", () => {
  const files = new Map(pins.map(pin => [pin.path, Buffer.from(pin.path)]));
  const counts = { denied: 0, [primary]: 0, [backup]: 0 };
  const handle = runtimeHandler(files, counts);
  function get(url, host = primary) {
    const res = {
      setHeader() {}, writeHead(code) { this.status = code; return this; },
      end(body) { this.body = body; },
    };
    handle({ headers: { host }, socket: { servername: host }, url, method: "GET" }, res);
    return res;
  }
  const voice = "/npm/kokoro-js@1.2.1/dist/kokoro.web.js";
  const speech = "/npm/@huggingface/transformers@4.3.2";
  for (const host of [primary, backup]) {
    for (const library of [voice, speech]) {
      const reply = get(library + "?session=1", host);
      assert.equal(reply.status, 200);
      assert.ok(files.has(library));
      assert.equal(reply.body, files.get(library));
    }
  }
  const blocked = [path + "?session=1", voice + "?session=0", voice + "?session=01",
    voice + "?session=1&more=1", speech + "?session=1&session=2", speech + "?other=1"];
  for (const url of blocked) assert.equal(get(url).status, 403);
  assert.deepEqual(counts, { denied: blocked.length, [primary]: 2, [backup]: 2 });
});

test("bad options, live hosts and missing cache refuse before starting a command", () => {
  const env = { ...process.env, QA_MODEL_CACHE: "1", QA_PORT: "50234", TOOLDRAWER_DIAGNOSTICS: "audit",
    QA_CHROME_PATH: "", QA_DIRECTORY_ORIGIN: "", E2E_PROD: "", QA_RUN: "" };
  const run = (port, overrides = {}) => spawnSync(process.execPath, ["scripts/qa/runtime-replay.mjs",
    "--cache", "test-missing-runtime", "--port", port, "--", process.execPath, "-e", "console.log('ran')"],
  { encoding: "utf8", env: { ...env, ...overrides } });
  for (const result of [run("0"), run("65536"), run("50234"), run("50235", { E2E_PROD: "1" }),
    run("50235", { QA_MODEL_CACHE: "" }), run("50235", { QA_DIRECTORY_ORIGIN: "https://example.com" }),
    run("50235", { TOOLDRAWER_DIAGNOSTICS: "" }), run("50235", { QA_CHROME_PATH: "/other" })]) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
  }
  if (process.platform === "darwin") {
    const missing = run("50235");
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, "");
    assert.match(missing.stderr, /ENOENT/);
  }
});
