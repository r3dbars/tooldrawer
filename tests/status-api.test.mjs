import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import manifest from "../src/tools/model-files.json" with { type: "json" };
import {
  buildStatus, createMirrorCheck, manifestSha, mirrorKey, mirrorProbePath, modelSummaries, MIRROR_ORIGIN,
} from "../src/worker/status.js";
import { manifestDigest } from "../packages/tooldrawer/src/core/doctor.mjs";

const STATUS_KEYS = ["ok", "release", "app_build", "version", "mcp_editions", "tools", "models", "manifest_sha", "metrics", "checks"];

test("model summaries come from the pinned lock", () => {
  const models = modelSummaries(manifest);
  assert.deepEqual(models.map(m => m.id), Object.keys(manifest));
  for (const m of models) {
    const files = Object.entries(manifest[m.id].files);
    assert.equal(m.files, files.length);
    assert.equal(m.bytes, files.reduce((n, [, f]) => n + f.bytes, 0));
    assert.equal(m.revision_short, manifest[m.id].revision ? manifest[m.id].revision.slice(0, 12) : null);
    assert.match(m.mirror_path, /^\/v1\/[0-9a-f]{64}(\.bin|\/[\w.-]+\.gz)$/);
    assert.deepEqual(Object.keys(m), ["id", "revision_short", "files", "bytes", "mirror_path"]);
  }
  const kokoro = models.find(m => m.id === "Kokoro-82M-v1.0-ONNX");
  assert.equal(kokoro.mirror_path, "/v1/" + manifest["Kokoro-82M-v1.0-ONNX"].files["onnx/model.onnx"].sha256 + ".bin");
  assert.equal(mirrorKey("eng.traineddata.gz", { sha256: "ab" }), "ab/eng.traineddata.gz");
});

test("the mirror probe is the smallest pinned object", () => {
  const sizes = Object.values(manifest).flatMap(m => Object.values(m.files).map(f => f.bytes));
  const path = mirrorProbePath(manifest);
  const smallest = Object.values(manifest).flatMap(m => Object.entries(m.files))
    .find(([, f]) => f.bytes === Math.min(...sizes));
  assert.equal(path, "/v1/" + mirrorKey(...smallest));
  assert.equal(mirrorProbePath({}), null);
});

test("the manifest hash matches the CLI's digest and plain SHA-256 of compact JSON", async () => {
  const sha = await manifestSha(manifest);
  assert.match(sha, /^[0-9a-f]{64}$/);
  assert.equal(sha, createHash("sha256").update(JSON.stringify(manifest)).digest("hex"));
  const cliCopy = JSON.parse(readFileSync(new URL("../packages/tooldrawer/src/shared/model-files.json", import.meta.url)));
  assert.equal(manifestDigest(cliCopy), sha);
});

test("buildStatus has a fixed shape and reports switches by name only", () => {
  const base = {
    release: "abc1234", appBuild: "build1", version: "0.5.2",
    editions: [{ path: "/mcp", tools: 4, extra: "x" }], live: 3, total: 5,
    models: [], manifestSha: "f".repeat(64),
    env: { APP_METRICS: "on", MCP_METRICS: "off", MCP_POSTHOG: "maybe", POSTHOG_PROJECT_TOKEN: "synthetic-secret" },
  };
  const skipped = buildStatus(base);
  assert.deepEqual(Object.keys(skipped), STATUS_KEYS);
  assert.equal(skipped.ok, true);
  assert.deepEqual(skipped.mcp_editions, [{ path: "/mcp", tools: 4 }]);
  assert.deepEqual(skipped.tools, { live: 3, total: 5 });
  assert.deepEqual(skipped.metrics, { app: "on", mcp: "off", posthog: "off" });
  assert.deepEqual(skipped.checks, { mirror: "skipped", ms: null, age_s: null });
  assert.ok(!JSON.stringify(skipped).includes("synthetic-secret"));
  assert.equal(buildStatus({ ...base, release: "" }).release, "local");

  const ok = buildStatus({ ...base, mirror: { status: "ok", ms: 42, age_s: 3 } });
  assert.deepEqual(ok.checks, { mirror: "ok", ms: 42, age_s: 3 });
  const failed = buildStatus({ ...base, mirror: { status: "fail", ms: 2500, age_s: 0 } });
  assert.equal(failed.ok, false);
  assert.equal(failed.checks.mirror, "fail");
  assert.equal(buildStatus({ ...base, mirror: { status: "weird" } }).checks.mirror, "skipped");
});

test("the mirror check sends one HEAD per window and shares it between callers", async () => {
  let clock = 1000;
  const calls = [];
  let reply = () => new Response(null, { status: 200 });
  const check = createMirrorCheck({
    path: "/v1/abc.bin", now: () => clock, ttlMs: 60_000,
    fetch: async (url, init) => { calls.push([url, init.method, init.redirect]); clock += 20; return reply(); },
  });
  const [a, b] = await Promise.all([check(), check()]);
  assert.deepEqual(calls, [[MIRROR_ORIGIN + "/v1/abc.bin", "HEAD", "manual"]]);
  assert.deepEqual(a, { status: "ok", ms: 20, age_s: 0 });
  assert.deepEqual(b, a);
  clock += 30_000;
  assert.deepEqual(await check(), { status: "ok", ms: 20, age_s: 30 });
  assert.equal(calls.length, 1);

  clock += 31_000;
  reply = () => new Response(null, { status: 404 });
  assert.equal((await check()).status, "fail");
  assert.equal(calls.length, 2);

  clock += 61_000;
  reply = () => { throw new TypeError("network down"); };
  assert.equal((await check()).status, "fail");
  assert.equal(calls.length, 3);

  const redirect = createMirrorCheck({ path: "/v1/x.bin", fetch: async () => new Response(null, { status: 302 }) });
  assert.equal((await redirect()).status, "fail");
  const noPath = createMirrorCheck({ path: null, fetch: async () => assert.fail("must not fetch") });
  assert.equal((await noPath()).status, "fail");
});

test("GET /api/status serves no-store JSON without secrets, and rate limits mirror checks", async t => {
  const { default: worker } = await import("../src/worker/index.js");
  const secret = "synthetic-secret-value";
  const env = {
    RELEASE_SHA: "abc1234", APP_METRICS: "on", MCP_METRICS: "on", MCP_POSTHOG: "off",
    MCP_SESSION_KEY: secret, POSTHOG_PROJECT_TOKEN: secret, SENTRY_DSN: "https://" + secret + "@example.com/1",
  };
  const ctx = { waitUntil() {} };
  const get = (path, e = env, method = "GET") =>
    worker.fetch(new Request("https://tooldrawer.app" + path, { method }), e, ctx);

  const res = await get("/api/status");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const text = await res.text();
  assert.ok(!text.includes(secret), "status must not echo secrets");
  assert.ok(!/MCP_USAGE|ASSETS|EVENT_LIMIT|SESSION_KEY|TOKEN/.test(text), "status must not name bindings");
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body), STATUS_KEYS);
  assert.equal(body.release, "abc1234");
  assert.deepEqual(body.metrics, { app: "on", mcp: "on", posthog: "off" });
  assert.deepEqual(body.checks, { mirror: "skipped", ms: null, age_s: null });
  assert.deepEqual(body.mcp_editions.map(e => e.path), ["/mcp", "/mcp/claude"]);
  assert.ok(body.mcp_editions.every(e => Number.isInteger(e.tools) && e.tools > 0));
  assert.ok(body.tools.live > 0 && body.tools.total >= body.tools.live);
  assert.deepEqual(body.models, modelSummaries(manifest));
  assert.equal(body.manifest_sha, await manifestSha(manifest));

  const head = await get("/api/status", env, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const health = await (await get("/health")).json();
  assert.ok(health.routes.includes("/api/status"));

  // Rate limited before any outbound request.
  const fetches = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { fetches.push([String(url), init?.method]); return new Response(null, { status: 200 }); });
  const keys = [];
  const limited = await get("/api/status?check=mirror",
    { ...env, EVENT_IP_LIMIT: { limit: async ({ key }) => (keys.push(key), { success: false }) } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("cache-control"), "no-store");
  assert.equal(limited.headers.get("Retry-After"), "60");
  assert.deepEqual(await limited.json(), { ok: false, error: { code: "rate_limited" } });
  assert.deepEqual(keys, ["status|local"]);
  const spoofed = await worker.fetch(new Request("https://tooldrawer.app/api/status?check=mirror", {
    headers: { "CF-Connecting-IP": "198.51.100.7", "X-Forwarded-For": "203.0.113.9" },
  }), { ...env, EVENT_IP_LIMIT: { limit: async ({ key }) => (keys.push(key), { success: false }) } }, ctx);
  assert.equal(spoofed.status, 429);
  assert.ok(keys.includes("status|198.51.100.7"));
  assert.ok(!keys.includes("status|203.0.113.9"));
  const broken = await get("/api/status?check=mirror", { ...env, EVENT_IP_LIMIT: { limit: async () => { throw new Error("synthetic limiter failure"); } } });
  assert.equal(broken.status, 503);
  assert.equal(broken.headers.get("Retry-After"), null);
  assert.deepEqual(await broken.json(), { ok: false, error: { code: "unavailable" } });
  assert.equal(fetches.length, 0);

  const allowed = { ...env, EVENT_IP_LIMIT: { limit: async () => ({ success: true }) } };
  const checked = await (await get("/api/status?check=mirror", allowed)).json();
  assert.equal(checked.checks.mirror, "ok");
  assert.ok(Number.isFinite(checked.checks.ms));
  await get("/api/status?check=mirror", allowed);
  assert.deepEqual(fetches, [[MIRROR_ORIGIN + mirrorProbePath(manifest), "HEAD"]], "one cached HEAD per isolate window");
});
