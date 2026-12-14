import test from "node:test";
import assert from "node:assert/strict";
import { sendProbe } from "../../scripts/voice-probe.mjs";

const release = "a1".repeat(20);
const other = "b2".repeat(20);

// Mocked transport: records every call and answers per path. No real network.
function transport({ health, collect }) {
  const calls = [];
  const send = async (url, opts) => {
    calls.push({ path: new URL(url).pathname, opts });
    assert.equal(opts.redirect, "error");
    assert.ok(opts.signal instanceof AbortSignal);
    assert.equal(opts.signal.aborted, false);
    return new URL(url).pathname === "/health" ? health() : collect(JSON.parse(opts.body));
  };
  return { send, calls, paths: () => calls.map((c) => c.path) };
}

const healthy = () => Response.json({ release });
const accepted = (count) => (events) =>
  new Response(null, { status: 202, headers: { "X-Accepted-Events": String(count ?? events.length) } });
const timeout = () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };

test("control: matching release and full acceptance returns a six-ID manifest", async () => {
  const t = transport({ health: healthy, collect: accepted() });
  const m = await sendProbe(release, t.send);
  assert.equal(m.release, release);
  assert.equal(m.ids.length, 6);
  assert.deepEqual(t.paths(), ["/health", "/api/events"]);
  assert.equal(t.calls[1].opts.credentials, "omit");
  assert.deepEqual(JSON.parse(t.calls[1].opts.body).map((e) => e.id), m.ids);
});

test("health timeout rejects without posting or retrying", async () => {
  const t = transport({ health: timeout, collect: accepted() });
  await assert.rejects(sendProbe(release, t.send), { name: "TimeoutError" });
  assert.deepEqual(t.paths(), ["/health"]);
});

test("collector timeout rejects once and returns no manifest", async () => {
  const t = transport({ health: healthy, collect: timeout });
  await assert.rejects(sendProbe(release, t.send), { name: "TimeoutError" });
  assert.deepEqual(t.paths(), ["/health", "/api/events"]);
});

test("partial or missing accepted count is incomplete acceptance", async () => {
  for (const header of ["5", "0", "7", "06", "6.0", ""]) {
    const t = transport({ health: healthy, collect: accepted(header) });
    await assert.rejects(sendProbe(release, t.send), /Incomplete collector acceptance/, `header ${JSON.stringify(header)}`);
    assert.deepEqual(t.paths(), ["/health", "/api/events"]);
  }
  const bare = transport({ health: healthy, collect: () => new Response(null, { status: 202 }) });
  await assert.rejects(sendProbe(release, bare.send), /Incomplete collector acceptance/);
});

test("redirects are refused at health and at the collector", async () => {
  // fetch with redirect:"error" throws a TypeError on any redirect.
  const redirectError = () => { throw new TypeError("fetch failed: unexpected redirect"); };
  let t = transport({ health: redirectError, collect: accepted() });
  await assert.rejects(sendProbe(release, t.send), TypeError);
  assert.deepEqual(t.paths(), ["/health"]);

  t = transport({ health: healthy, collect: redirectError });
  await assert.rejects(sendProbe(release, t.send), TypeError);
  assert.deepEqual(t.paths(), ["/health", "/api/events"]);

  // A transport that surfaces the 3xx itself must still fail closed.
  const to = (status) => () => new Response(JSON.stringify({ release }), { status, headers: { Location: "https://example.test/" } });
  for (const status of [301, 302, 307, 308]) {
    t = transport({ health: to(status), collect: accepted() });
    await assert.rejects(sendProbe(release, t.send), /Live release mismatch/, `health ${status}`);
    assert.deepEqual(t.paths(), ["/health"]);

    t = transport({ health: healthy, collect: () => new Response(null, { status, headers: { Location: "https://example.test/", "X-Accepted-Events": "6" } }) });
    await assert.rejects(sendProbe(release, t.send), /Incomplete collector acceptance/, `collector ${status}`);
  }
});

test("429 fails closed at health and at the collector without retry", async () => {
  const limited = (headers = {}) => () =>
    new Response(JSON.stringify({ release }), { status: 429, headers: { "Retry-After": "1", ...headers } });
  let t = transport({ health: limited(), collect: accepted() });
  await assert.rejects(sendProbe(release, t.send), /Live release mismatch/);
  assert.deepEqual(t.paths(), ["/health"]);

  t = transport({ health: healthy, collect: limited({ "X-Accepted-Events": "6" }) });
  await assert.rejects(sendProbe(release, t.send), /Incomplete collector acceptance/);
  assert.deepEqual(t.paths(), ["/health", "/api/events"]);
});

test("wrong live release never posts", async () => {
  for (const body of [{ release: other }, { release: release.toUpperCase() }, { release: release.slice(0, 7) }, {}, { release: null }]) {
    const t = transport({ health: () => Response.json(body), collect: accepted() });
    await assert.rejects(sendProbe(release, t.send), /Live release mismatch/, JSON.stringify(body));
    assert.deepEqual(t.paths(), ["/health"]);
  }
});

test("malformed requested release makes no request", async () => {
  for (const bad of [undefined, "", "local", release.slice(0, 39), release + "0", release.toUpperCase(), "g".repeat(40)]) {
    const t = transport({ health: healthy, collect: accepted() });
    await assert.rejects(sendProbe(bad, t.send), /Invalid probe manifest/, String(bad));
    assert.equal(t.calls.length, 0);
  }
});
