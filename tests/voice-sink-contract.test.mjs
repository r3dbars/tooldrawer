// Contract for Read Aloud panel reports passing through the real collector to
// PostHog and Sentry. Vendors are in-memory fakes with synthetic credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { collect } from "../src/worker/observability.js";

const site = "https://tooldrawer.app";
const panelOrigin = "https://tooldrawer-app.web-sandbox.oaiusercontent.com";
const release = "0123456789abcdef0123456789abcdef01234567";
const posthogUrl = "https://us.i.posthog.com/batch/";
const sentryUrl = "https://o42.ingest.us.sentry.io/api/101/envelope/";
const limiter = { limit: async () => ({ success: true }) };
const base = {
  APP_METRICS: "on",
  PANEL_ORIGINS: panelOrigin,
  RELEASE_SHA: release,
  EVENT_LIMIT: limiter,
  POSTHOG_PROJECT_TOKEN: "phc_synthetic",
  POSTHOG_REGION: "us",
  SENTRY_DSN: "https://" + "f".repeat(32) + "@o42.ingest.us.sentry.io/101",
};
const modes = {
  production: base,
  audit: { ...base, PROBE: "audit" },
  smoke: { ...base, PROBE: "smoke" },
};

function voiceSession() {
  const visit = randomUUID(), run = randomUUID(), workflow = run, call_id = randomUUID();
  const common = {
    tool: "voice", surface: "panel", edition: "full", client: "openai",
    browser: "chrome", major: 131, platform: "mac", visit,
  };
  const row = (event, action, extra = {}) => ({ ...common, id: randomUUID(), event, action, ...extra });
  // Transport controls only describe playback. None of them is a fault.
  const controls = [
    row("playback", "started", { run, workflow, player: "web_audio", ms: 501 }),
    row("playback", "paused", { run, workflow, rate_pct: 100 }),
    row("playback", "resumed", { run, workflow, player: "web_audio", ms: 9 }),
    row("playback", "seek", { run, workflow, rate_pct: 100 }),
    row("playback", "speed", { run, workflow, rate_pct: 150 }),
    row("playback", "replayed", { run, workflow, player: "web_audio", ms: 12 }),
    row("playback", "ended", { run, workflow, rate_pct: 150 }),
    row("run_finished", "ready", { run, workflow, call_id, ms: 421, chunks: 2, audio_s: 6 }),
  ];
  const faults = [
    row("playback", "blocked", { run, workflow, player: "web_audio" }),
    row("run_finished", "failed", { run, workflow, call_id, stage: "infer", problem: "quota", backend: "webgpu" }),
    row("run_finished", "timeout", { run, workflow, call_id, stage: "load", problem: "timeout" }),
    row("export", "timeout", { run, workflow }),
    row("issue", "decode", { stage: "decode", problem: "encoding" }),
  ];
  // Neighbours of the fault set that must stay out of Sentry.
  const quiet = [
    row("run_started", "script", { run, workflow, call_id }),
    row("run_finished", "cancelled", { run, workflow, call_id }),
    row("export", "declined", { run, workflow }),
  ];
  return { visit, run, call_id, controls, faults, quiet };
}

function fakeVendors(t) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(null, { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

async function post(env, events) {
  const pending = [];
  const response = await collect(
    new Request(site + "/api/events", {
      method: "POST",
      headers: { origin: panelOrigin, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7" },
      body: JSON.stringify(events),
    }),
    env,
    { waitUntil: (p) => pending.push(p) },
  );
  await Promise.all(pending);
  return response;
}

function split(calls) {
  for (const { url, init } of calls) {
    assert.ok([posthogUrl, sentryUrl].includes(url), "unexpected destination " + url);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  }
  const posthog = calls.filter((c) => c.url === posthogUrl).map(({ init }) => {
    assert.equal(init.headers["Content-Type"], "application/json");
    const body = JSON.parse(init.body);
    assert.equal(body.api_key, "phc_synthetic");
    return body.batch;
  });
  const sentry = calls.filter((c) => c.url === sentryUrl).map(({ init }) => {
    assert.equal(init.headers["Content-Type"], "application/x-sentry-envelope");
    assert.ok(init.body.endsWith("\n"));
    const lines = init.body.trimEnd().split("\n");
    assert.equal(lines.length, 3);
    const [header, type, item] = lines.map((l) => JSON.parse(l));
    assert.deepEqual(type, { type: "event" });
    assert.equal(header.event_id, item.event_id);
    return { body: init.body, item };
  });
  return { posthog, sentry };
}

const qualifies = (e) => e.event === "issue" || ["failed", "timeout", "blocked"].includes(e.action);

for (const [mode, env] of Object.entries(modes)) {
  test(`${mode}: voice controls reach PostHog only and qualifying errors share their UUID with Sentry`, async (t) => {
    const calls = fakeVendors(t);
    const s = voiceSession();
    const batches = [s.controls, [...s.faults, ...s.quiet]];
    for (const events of batches) {
      assert.ok(events.length <= 8);
      const r = await post(env, events);
      assert.equal(r.status, 202);
      assert.equal(r.headers.get("x-accepted-events"), String(events.length));
      assert.equal(r.headers.get("access-control-allow-origin"), panelOrigin);
    }
    assert.ok(s.faults.every(qualifies));
    assert.ok(![...s.controls, ...s.quiet].some(qualifies));

    if (mode === "smoke") {
      assert.equal(calls.length, 0, "smoke probes must not reach any vendor");
      return;
    }

    const { posthog, sentry } = split(calls);
    const sent = batches.flat();
    // One PostHog batch per accepted request, every row in order, id carried as uuid.
    assert.equal(posthog.length, batches.length);
    const rows = posthog.flat();
    assert.deepEqual(rows.map((r) => r.uuid), sent.map((e) => e.id));
    for (const [i, r] of rows.entries()) {
      const e = sent[i];
      assert.equal(r.event, "td_" + e.event);
      const p = r.properties;
      assert.equal(p.action, e.action);
      assert.equal(p.tool, "voice");
      assert.equal(p.surface, "panel");
      assert.equal(p.distinct_id, s.visit);
      assert.equal(p.run, e.run);
      assert.equal(p.call_id, e.call_id);
      assert.equal(p.schema, 1);
      assert.equal(p.$process_person_profile, false);
      assert.equal(p.$geoip_disable, true);
      assert.ok(!("id" in p) && !("visit" in p) && !("event" in p));
      if (mode === "audit") {
        assert.equal(p.release, "local");
        assert.equal(p.audit_release, release);
      } else {
        assert.equal(p.release, release);
        assert.ok(!("audit_release" in p));
      }
    }

    // Sentry receives exactly the qualifying faults: no transport control, cancel or decline.
    const faultIds = s.faults.map((e) => e.id.replaceAll("-", ""));
    assert.deepEqual(sentry.map((x) => x.item.event_id).sort(), [...faultIds].sort());
    for (const { body, item } of sentry) {
      assert.match(item.event_id, /^[a-f0-9]{32}$/);
      // UUID parity: the Sentry event is the PostHog row of the same report.
      const twin = rows.find((r) => r.uuid.replaceAll("-", "") === item.event_id);
      assert.ok(twin, "Sentry event without a PostHog twin");
      const e = sent.find((x) => x.id === twin.uuid);
      assert.deepEqual(item.fingerprint, ["panel", "voice", e.event, e.action, e.stage || "none", e.problem || "none"]);
      assert.equal(item.message, item.fingerprint.join(" / "));
      assert.equal(item.level, "error");
      assert.equal(item.release, release);
      assert.equal(item.environment, mode);
      assert.equal(item.tags.tool, "voice");
      assert.equal(item.tags.surface, "panel");
      assert.equal(item.tags.client, "openai");
      // No join keys or the dashed UUID that would link Sentry back to a visit.
      for (const key of [s.visit, s.run, s.call_id, twin.uuid]) assert.ok(!body.includes(key));
      assert.ok(!("user" in item) && !("request" in item) && !("exception" in item) && !("extra" in item));
    }
  });
}

test("free text never reaches PostHog or Sentry in production, audit or smoke", async (t) => {
  const calls = fakeVendors(t);
  const canary = "Synthetic canary from Avery Example avery@example.test";
  const patches = [
    { message: canary },
    { text: canary },
    { script: canary },
    { stack: canary },
    { url: "https://example.test/?q=" + encodeURIComponent(canary) },
    { filename: canary + ".wav" },
    { title: canary },
    { error: canary },
    { reason: canary },
    { detail: { message: canary } },
    { ["__proto__"]: { message: canary } },
    { stage: canary },
    { problem: canary },
    { player: canary },
    { client: canary },
    { browser: canary },
    { model: canary },
    { tool: canary },
    { action: canary },
    { event: canary },
    { visit: canary },
    { run: canary },
    { call_id: canary },
    { id: randomUUID() + " " + canary },
    { ms: canary },
    { rate_pct: canary },
    { gpu: canary },
  ];
  for (const [mode, env] of Object.entries(modes)) {
    for (const patch of patches) {
      const s = voiceSession();
      const tainted = { ...s.faults[1], ...patch };
      const label = mode + " " + JSON.stringify(Object.keys(patch));
      const alone = await post(env, [tainted]);
      assert.equal(alone.status, 400, label);
      const mixed = await post(env, [s.controls[0], tainted]);
      assert.equal(mixed.status, 202, label);
      assert.equal(mixed.headers.get("x-accepted-events"), "1", label);
      for (const r of [alone, mixed]) assert.ok(![...r.headers.values()].some((v) => v.includes("canary")), label);
    }
    const delivered = calls.splice(0);
    if (mode === "smoke") {
      assert.equal(delivered.length, 0);
      continue;
    }
    const { posthog, sentry } = split(delivered);
    // Only the clean control from each mixed batch was forwarded, and it is not a fault.
    assert.equal(posthog.length, patches.length);
    assert.ok(posthog.every((b) => b.length === 1 && b[0].event === "td_playback" && b[0].properties.action === "started"));
    assert.equal(sentry.length, 0);
    const wire = JSON.stringify(delivered.map(({ url, init }) => [url, init.headers, init.body]));
    for (const needle of ["canary", "Avery", "example.test", "avery@"]) assert.ok(!wire.includes(needle), mode + " leaked " + needle);
  }
});
