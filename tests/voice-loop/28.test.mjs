import test from "node:test";
import assert from "node:assert/strict";
import { collect } from "../../src/worker/observability.js";

// Panel playback metrics streamed without Content-Length must hit the 8 KiB cap exactly.
// Every sink is fake: rate limiter, PostHog and Sentry delivery, and ctx.waitUntil.
const LIMIT = 8192;
const SITE = "https://tooldrawer.test";
const PANEL = "https://panel.example.test";
const DSN = "https://0123456789abcdef0123456789abcdef@o42.ingest.sentry.io/7";
const VISIT = "0b7e5a52-3f1c-4d2a-9e8b-1c2d3e4f5a6b";
const IDS = ["7c9e6679-7425-40de-944b-e07fc1f90ae7", "9f1c2d3e-4b5a-4c6d-8e7f-a0b1c2d3e4f5"];
const encoder = new TextEncoder();

const playback = (action, id) => ({ event: "playback", action, tool: "voice", surface: "panel", edition: "full", visit: VISIT, id, player: "web_audio" });
const EVENTS = [playback("started", IDS[0]), playback("blocked", IDS[1])];

// Exact byte size: JSON array padded with trailing whitespace that JSON.parse ignores.
function body(size) {
  const json = JSON.stringify(EVENTS);
  assert.ok(json.length < size, "events must fit under the padded size");
  const bytes = encoder.encode(json + " ".repeat(size - json.length));
  assert.equal(bytes.length, size);
  return bytes;
}

// A streamed body has no Content-Length. Chunks are uneven so the cap is cumulative.
function streamed(bytes, chunk) {
  const state = { cancelled: false, pulled: 0 };
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      const next = bytes.subarray(offset, Math.min(offset + chunk, bytes.length));
      offset += next.length;
      state.pulled += next.length;
      controller.enqueue(next);
    },
    cancel() {
      state.cancelled = true;
    },
  }, { highWaterMark: 0 }); // pull only when the collector reads, like a socket
  return { stream, state };
}

function sinks() {
  const sent = [], waits = [], limits = [];
  const env = {
    APP_METRICS: "on",
    PANEL_ORIGINS: `https://other.example.test,${PANEL}`,
    RELEASE_SHA: "abc123def456",
    POSTHOG_PROJECT_TOKEN: "phc_synthetic",
    POSTHOG_REGION: "us",
    SENTRY_DSN: DSN,
    EVENT_LIMIT: { limit: async (opts) => (limits.push(opts.key), { success: true }) },
  };
  const ctx = { waitUntil: (p) => waits.push(p) };
  const fetch = async (url, init) => (sent.push({ url: String(url), init }), new Response(null, { status: 200 }));
  return { env, ctx, fetch, sent, waits, limits };
}

async function post(size, chunk) {
  const s = sinks();
  const { stream, state } = streamed(body(size), chunk);
  const request = new Request(SITE + "/collect", {
    method: "POST",
    headers: { origin: PANEL, "content-type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: stream,
    duplex: "half",
  });
  assert.equal(request.headers.get("content-length"), null, "body must be sent without Content-Length");
  const real = globalThis.fetch;
  globalThis.fetch = s.fetch;
  try {
    const response = await collect(request, s.env, s.ctx);
    await Promise.all(s.waits);
    return { response, state, ...s };
  } finally {
    globalThis.fetch = real;
  }
}

for (const chunk of [LIMIT + 1, 1000, 1]) {
  test(`8192-byte panel playback body is accepted and delivered (chunks of ${chunk})`, async () => {
    const r = await post(LIMIT, chunk);
    assert.equal(r.response.status, 202);
    assert.equal(r.response.headers.get("X-Accepted-Events"), "2");
    assert.equal(r.response.headers.get("Access-Control-Allow-Origin"), PANEL);
    assert.equal(r.response.headers.get("Cache-Control"), "no-store");
    assert.equal(r.state.pulled, LIMIT);
    assert.equal(r.state.cancelled, false);
    assert.deepEqual(r.limits, ["203.0.113.9"]);
    assert.equal(r.waits.length, 1);

    const posthog = r.sent.filter((c) => c.url === "https://us.i.posthog.com/batch/");
    const sentry = r.sent.filter((c) => c.url === "https://o42.ingest.sentry.io/api/7/envelope/");
    assert.equal(r.sent.length, 2, "one PostHog batch and one Sentry envelope");
    assert.equal(posthog.length, 1);
    assert.equal(sentry.length, 1);
    const batch = JSON.parse(posthog[0].init.body).batch;
    assert.deepEqual(batch.map((e) => [e.event, e.uuid, e.properties.action, e.properties.surface, e.properties.tool]), [
      ["td_playback", IDS[0], "started", "panel", "voice"],
      ["td_playback", IDS[1], "blocked", "panel", "voice"],
    ]);
    assert.ok(batch.every((e) => e.properties.distinct_id === VISIT && e.properties.release === "abc123def456"));
    assert.match(sentry[0].init.body, /panel \/ voice \/ playback \/ blocked/);
    assert.ok(r.sent.every((c) => c.init.redirect === "manual" && c.init.method === "POST"));
  });

  test(`8193-byte panel playback body is refused before any sink (chunks of ${chunk})`, async () => {
    const r = await post(LIMIT + 1, chunk);
    assert.equal(r.response.status, 413);
    assert.equal(r.response.headers.get("X-Accepted-Events"), null);
    assert.equal(r.response.headers.get("Access-Control-Allow-Origin"), PANEL);
    assert.equal(r.waits.length, 0, "nothing may be queued for delivery");
    assert.equal(r.sent.length, 0, "no PostHog or Sentry call");
    assert.deepEqual(r.limits, ["203.0.113.9"]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(r.state.cancelled, true, "oversized stream must be cancelled");
    assert.ok(r.state.pulled <= LIMIT + chunk, `read stopped near the cap, pulled ${r.state.pulled}`);
  });
}
