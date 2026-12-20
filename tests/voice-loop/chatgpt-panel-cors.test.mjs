// Read Aloud reports from the ChatGPT panel origin through the real collector.
// The surface must match where the report came from. Vendors are in-memory fakes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { collect } from "../../src/worker/observability.js";

const site = "https://tooldrawer.app";
const chat = "https://tooldrawer-app.web-sandbox.oaiusercontent.com";
const config = await readFile(new URL("../../wrangler.toml", import.meta.url), "utf8");
const PANEL_ORIGINS = config.match(/^PANEL_ORIGINS\s*=\s*"([^"]+)"/m)?.[1];
const posthogUrl = "https://us.i.posthog.com/batch/";
const sentryUrl = "https://o42.ingest.us.sentry.io/api/101/envelope/";

const id = (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const VISIT = id(0xa1), RUN = id(0xb1), CALL = id(0xc1);

function report(n, surface, event, action, extra = {}) {
  return {
    id: id(n), visit: VISIT, tool: "voice", surface, edition: "full",
    client: surface === "panel" ? "openai" : undefined,
    browser: "chrome", major: 131, platform: "mac", event, action, ...extra,
  };
}
// Drop undefined keys so the web reports carry no client field.
const clean = (e) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined));
const panelReady = () => clean(report(1, "panel", "run_finished", "ready", { run: RUN, workflow: RUN, call_id: CALL, ms: 420, chunks: 2, audio_s: 6 }));
const panelBlocked = () => clean(report(2, "panel", "playback", "blocked", { run: RUN, workflow: RUN, player: "web_audio" }));
const webStarted = () => clean(report(3, "web", "playback", "started", { run: RUN, workflow: RUN, player: "web_audio", ms: 500 }));
const webFailed = () => clean(report(4, "web", "run_finished", "failed", { run: RUN, workflow: RUN, stage: "infer", problem: "quota" }));

function harness() {
  const limits = [];
  const sent = [];
  const pending = [];
  const env = {
    APP_METRICS: "on",
    PANEL_ORIGINS,
    RELEASE_SHA: "0123456789abcdef0123456789abcdef01234567",
    EVENT_LIMIT: { limit: async (k) => (limits.push(k), { success: true }) },
    POSTHOG_PROJECT_TOKEN: "phc_synthetic",
    POSTHOG_REGION: "us",
    SENTRY_DSN: "https://" + "f".repeat(32) + "@o42.ingest.us.sentry.io/101",
  };
  const ctx = { waitUntil: (p) => pending.push(p) };
  return { env, ctx, limits, sent, settle: () => Promise.all(pending.splice(0)) };
}

function request(origin, method, body) {
  const headers = { origin };
  if (method === "OPTIONS") {
    headers["access-control-request-method"] = "POST";
    headers["access-control-request-headers"] = "content-type";
  } else headers["content-type"] = "application/json";
  return new Request(site + "/api/events", {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

// Swap global fetch for in-memory vendors for one test.
function fakeVendors(t, sent) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: String(init.body), redirect: init.redirect });
    return new Response(null, { status: 200 });
  };
  t.after(() => { globalThis.fetch = real; });
}

const posthogIds = (sent) =>
  sent.filter((s) => s.url === posthogUrl).flatMap((s) => JSON.parse(s.body).batch.map((b) => b.uuid));
const sentryIds = (sent) =>
  sent.filter((s) => s.url === sentryUrl).map((s) => JSON.parse(s.body.split("\n")[0]).event_id);
const hex = (uuid) => uuid.replaceAll("-", "");

test("deployed allowlist names the ChatGPT panel origin exactly", () => {
  assert.ok(PANEL_ORIGINS, "PANEL_ORIGINS missing from wrangler.toml");
  assert.ok(PANEL_ORIGINS.split(",").includes(chat));
});

test("ChatGPT preflight gets exact CORS grant without spending quota or reaching vendors", async (t) => {
  const h = harness();
  fakeVendors(t, h.sent);
  const r = await collect(request(chat, "OPTIONS"), h.env, h.ctx);
  await h.settle();
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), chat);
  assert.equal(r.headers.get("access-control-allow-methods"), "POST");
  assert.equal(r.headers.get("access-control-allow-headers"), "content-type");
  assert.equal(r.headers.get("access-control-max-age"), "600");
  assert.equal(r.headers.get("vary"), "Origin");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("access-control-allow-credentials"), null);
  assert.equal(await r.text(), "");
  assert.deepEqual(h.limits, []);
  assert.deepEqual(h.sent, []);
});

test("ChatGPT POST forwards panel reports and drops web reports in the same batch", async (t) => {
  const h = harness();
  fakeVendors(t, h.sent);
  const batch = [webStarted(), panelReady(), webFailed(), panelBlocked()];
  const r = await collect(request(chat, "POST", batch), h.env, h.ctx);
  await h.settle();
  assert.equal(r.status, 202);
  assert.equal(r.headers.get("access-control-allow-origin"), chat);
  assert.equal(r.headers.get("access-control-expose-headers"), "X-Accepted-Events");
  assert.equal(r.headers.get("x-accepted-events"), "2");
  assert.equal(h.limits.length, 1);
  assert.deepEqual(posthogIds(h.sent), [id(1), id(2)]);
  const events = JSON.parse(h.sent.find((s) => s.url === posthogUrl).body).batch;
  assert.deepEqual(events.map((e) => [e.event, e.properties.surface, e.properties.client]), [
    ["td_run_finished", "panel", "openai"],
    ["td_playback", "panel", "openai"],
  ]);
  // Only the panel fault reaches Sentry. The web failure must not ride along.
  assert.deepEqual(sentryIds(h.sent), [hex(id(2))]);
  assert.ok(h.sent.every((s) => s.redirect === "manual"));
});

test("ChatGPT POST with only web-surface reports is refused but stays readable cross-origin", async (t) => {
  const h = harness();
  fakeVendors(t, h.sent);
  const r = await collect(request(chat, "POST", [webStarted(), webFailed()]), h.env, h.ctx);
  await h.settle();
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("access-control-allow-origin"), chat);
  assert.equal(r.headers.get("x-accepted-events"), null);
  assert.deepEqual(h.sent, []);
});

test("website origin keeps web reports and drops panel reports claiming ChatGPT", async (t) => {
  const h = harness();
  fakeVendors(t, h.sent);
  const mixed = await collect(request(site, "POST", [panelReady(), webStarted(), panelBlocked(), webFailed()]), h.env, h.ctx);
  await h.settle();
  assert.equal(mixed.status, 202);
  assert.equal(mixed.headers.get("access-control-allow-origin"), site);
  assert.equal(mixed.headers.get("x-accepted-events"), "2");
  assert.deepEqual(posthogIds(h.sent), [id(3), id(4)]);
  assert.deepEqual(sentryIds(h.sent), [hex(id(4))]);

  h.sent.length = 0;
  const panelOnly = await collect(request(site, "POST", [panelReady(), panelBlocked()]), h.env, h.ctx);
  await h.settle();
  assert.equal(panelOnly.status, 400);
  assert.deepEqual(h.sent, []);
});

test("near-miss ChatGPT origins get neither preflight grant nor delivery", async (t) => {
  const h = harness();
  fakeVendors(t, h.sent);
  for (const origin of [
    "http://tooldrawer-app.web-sandbox.oaiusercontent.com",
    "https://other-app.web-sandbox.oaiusercontent.com",
    "https://tooldrawer-app.web-sandbox.oaiusercontent.com:8443",
    "https://tooldrawer-app.web-sandbox.oaiusercontent.com.example",
    "null",
  ]) {
    const pre = await collect(request(origin, "OPTIONS"), h.env, h.ctx);
    assert.equal(pre.status, 403, origin);
    assert.equal(pre.headers.get("access-control-allow-origin"), null, origin);
    const post = await collect(request(origin, "POST", [panelReady()]), h.env, h.ctx);
    assert.equal(post.status, 403, origin);
  }
  await h.settle();
  assert.deepEqual(h.limits, []);
  assert.deepEqual(h.sent, []);
});
