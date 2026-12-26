import test from "node:test";
import assert from "node:assert/strict";
import { QA_RUN_RE, newQaRun, validQaRun, withHost, currentQaRun, qaRunHeaders, qaRunUrl, qaRunWhere, qaRunQuery }
  from "../scripts/loop/qa-run.mjs";

test("discovery links keep their audit mark without headers and never report the address", async () => {
  const { default: worker } = await import("../src/worker/index.js");
  const points = [], run = "a1b2c3d4e5";
  const env = { MCP_METRICS: "on", RELEASE_SHA: "abc1234", MCP_USAGE: { writeDataPoint: p => points.push(p) } };
  const site = "https://example.com";
  for (const [path, kind, tool] of [
    ["/llms.txt", "index", "none"], ["/tools.json", "catalog", "none"],
    ["/voice.md", "markdown", "voice"], ["/voice", "markdown", "voice"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const url = qaRunUrl(site + path + "?q=canary-notes.pdf&via=canary", run);
      const headers = { accept: "text/markdown", "user-agent": "Canary Client", referer: site + "/canary" };
      const response = await worker.fetch(new Request(url, { method, headers }), env);
      assert.equal(response.status, 200);
      assert.deepEqual(points.splice(0).map(p => p.blobs), [
        ["discovery", kind, tool, "requested", "other", "unknown", "none", "none", "audit-abc1234", method, run],
      ]);
    }
  }
  for (const [query, headers, expected] of [
    ["?td_probe=audit&td_qa_run=canary.pdf", {}, [["audit-abc1234", "GET"]]],
    ["?td_qa_run=" + run, {}, [["abc1234", "GET"]]],
    ["?td_probe=audit", { "X-ToolDrawer-Probe": "smoke" }, []],
  ]) {
    await worker.fetch(new Request(site + "/robots.txt" + query, { headers }), env);
    assert.deepEqual(points.splice(0).map(p => p.blobs.slice(8)), expected);
  }
});

test("QA run ids are short random labels in one strict format", () => {
  const ids = new Set(Array.from({ length: 500 }, () => newQaRun()));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, /^[a-z0-9]{10}$/);
  // Every character appears: the alphabet is used, not a narrow slice of it.
  assert.equal(new Set([...ids].join("")).size, 36);
  assert.match(newQaRun("M5 Mini.local"), /^[a-z0-9]{10}-m5minilocal$/);
  assert.equal(withHost("a1b2c3d4e5-old", "linux-box"), "a1b2c3d4e5-linuxbox");
  assert.throws(() => withHost("a1b2c3d4e5", "-"));
  assert.throws(() => withHost("short", "host"));
  for (const bad of ["", "A1B2C3D4E5", "a1b2c3d4e", "a1b2c3d4e5f", "a1b2c3d4e5-", "a1b2c3d4e5-x", "a1b2c3d4e5-a-b",
    "a1b2c3d4e5-" + "x".repeat(17), "robin.example", "a1b2c3d4e5 ", "../a1b2c3d4", null, 1234567890])
    assert.equal(validQaRun(bad), false, String(bad));
  assert.ok(QA_RUN_RE.test("a1b2c3d4e5-" + "x".repeat(16)));
});

test("a runner sets the id once and uses it for headers, URLs and HogQL", () => {
  const env = {};
  const run = currentQaRun(env);
  assert.equal(env.QA_RUN, run);
  assert.equal(currentQaRun(env), run);
  assert.throws(() => currentQaRun({ QA_RUN: "Robin Example" }), /Invalid QA run/);
  assert.deepEqual(qaRunHeaders(run), { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run });
  assert.throws(() => qaRunHeaders("x' OR 1=1 --"));
  const url = new URL(qaRunUrl("https://tooldrawer.app/mcp?td_parts=1", run));
  assert.deepEqual([url.searchParams.get("td_probe"), url.searchParams.get("td_qa_run"), url.searchParams.get("td_parts")], ["audit", run, "1"]);
  assert.equal(qaRunWhere(run), "properties.qa_run = '" + run + "' AND properties.release = 'local'");
  const sql = qaRunQuery(run, { days: 3, limit: 50 });
  assert.match(sql, /^SELECT uuid, event, timestamp, .* FROM events WHERE timestamp > now\(\) - INTERVAL 3 DAY AND properties\.qa_run = '[a-z0-9]{10}' AND properties\.release = 'local' ORDER BY timestamp LIMIT 50$/);
  assert.throws(() => qaRunQuery("x' OR 1=1 --"));
  assert.throws(() => qaRunQuery(run, { days: 0 }));
  assert.throws(() => qaRunQuery(run, { limit: 1e6 }));
});

test("Analytics Engine rows and Worker events carry the run only on audit traffic", async t => {
  const { observeDiscovery, observeServerError, auditRun } = await import("../src/worker/observability.js");
  const run = "w2e3r4t5y6";
  const DSN = "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1";
  const points = [], phBodies = [], sentryItems = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).includes("sentry.io")) {
      const [, , item] = init.body.split("\n").filter(Boolean).map(l => JSON.parse(l));
      sentryItems.push(item);
    } else {
      phBodies.push(JSON.parse(init.body));
    }
    return new Response();
  });
  const base = { MCP_METRICS: "on", APP_METRICS: "on", RELEASE_SHA: "abc123", SENTRY_DSN: DSN, POSTHOG_PROJECT_TOKEN: "synthetic",
    POSTHOG_REGION: "us", MCP_USAGE: { writeDataPoint: p => points.push(p) } };
  const jobs = [], ctx = { waitUntil: j => jobs.push(j) };
  assert.equal(auditRun({ ...base, PROBE: "audit", PROBE_RUN: run }), run);
  assert.equal(auditRun({ ...base, PROBE_RUN: run }), undefined);
  assert.equal(auditRun({ ...base, PROBE: "audit", PROBE_RUN: "Robin" }), undefined);
  let pass = 0;
  for (const [env, expected] of [[{ ...base, PROBE: "audit", PROBE_RUN: run }, run], [{ ...base, PROBE_RUN: run }, undefined],
    [{ ...base, PROBE: "audit" }, undefined]]) {
    observeDiscovery(env, "/llms.txt", "GET");
    // A distinct status per pass keeps the per-minute coalescing from folding them.
    observeServerError(env, ctx, "page", new RangeError("synthetic"), 500 + pass++);
    await Promise.all(jobs.splice(0));
    const [discovery, failure] = points.splice(0);
    assert.equal(discovery.blobs[10], expected);
    assert.equal(failure.blobs[10], expected);
    assert.equal(discovery.blobs.length, expected ? 11 : 10);
    const [row] = phBodies.splice(0).flatMap(b => b.batch);
    assert.equal(row.event, "td_server_error");
    assert.equal(row.properties.qa_run, expected);
    const [sentry] = sentryItems.splice(0);
    assert.equal(sentry.tags.qa_run, expected);
    if (expected === undefined) assert.equal("qa_run" in sentry.tags, false);
  }

  // The Worker takes the run from the address too, on any path, but only for a request marked as an audit.
  const { default: worker } = await import("../src/worker/index.js");
  for (const [headers, expected] of [[{ "X-ToolDrawer-Probe": "audit" }, run], [{}, undefined]]) {
    await worker.fetch(new Request("https://tooldrawer.app/llms.txt?td_qa_run=" + run, { headers }), base, ctx);
    assert.deepEqual(points.splice(0).map(p => p.blobs[10]), [expected]);
  }
});
