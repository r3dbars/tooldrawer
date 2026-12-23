import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/observability.js";

// metrics.js sends a batch 450 ms after its first event. Drop what a finished
// test left waiting, or it can land in the next test's page.
const later = globalThis.setTimeout, waiting = new Set();
globalThis.setTimeout = (...args) => {
  const id = later(...args);
  waiting.add(id);
  return id;
};
const dropTimers = () => {
  for (const id of waiting) clearTimeout(id);
  waiting.clear();
};

// A website page in Node: storage, location and a collector reply we choose.
function page(t, { search = "", reply = () => new Response(null, { status: 202 }) } = {}) {
  const storage = () => {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
  };
  const requests = [];
  const globals = {
    self: globalThis, window: new EventTarget(), innerWidth: 380, location: { search },
    sessionStorage: storage(), localStorage: storage(),
    fetch: async (_, init) => { requests.push(JSON.parse(init.body)); return reply(requests.length); },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  t.after(dropTimers);
  return requests;
}
const tick = () => new Promise(resolve => setImmediate(resolve));
// The collector removes the mark before it validates, so compare without it.
const stripped = e => { const { probe, ...rest } = e; return rest; };

test("?td_probe=audit marks every report from this tab, including the one sent on close", async t => {
  const requests = page(t, { search: "?td_probe=audit" });
  const { startMetrics, begin } = await import("../src/ui/metrics.js?probe-url");
  startMetrics("app");
  const finish = begin("voice", "script");
  await tick();
  // The ending waits in the queue until the page closes.
  finish("ready");
  const before = requests.length;
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(requests.length, before + 1);
  assert.ok(requests.at(-1).some(e => e.event === "run_finished"));
  const events = requests.flat();
  for (const e of events) assert.equal(e.probe, "audit", e.event);
  assert.ok(events.every(e => validEvent(stripped(e))));
  assert.equal(sessionStorage.getItem("td-probe"), "audit");
});

test("a probe request's reply marks the reports the page sends later, such as on close", async t => {
  // Only the first request carried the probe header, so only its reply says so.
  const requests = page(t, {
    reply: n => new Response(null, { status: 202, headers: n === 1 ? { "X-ToolDrawer-Probe": "audit" } : {} }),
  });
  const { startMetrics, begin } = await import("../src/ui/metrics.js?probe-echo");
  startMetrics("app");
  const finish = begin("voice", "script");
  await tick();
  assert.ok(requests[0].every(e => e.probe === undefined));
  finish("ready");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  const closing = requests.slice(1).flat();
  assert.ok(closing.some(e => e.event === "run_finished"));
  for (const e of closing) assert.equal(e.probe, "audit", e.event);
});

test("ordinary pages never send the mark and ?td_probe=0 clears it", async t => {
  const requests = page(t, { search: "?td_probe=0" });
  sessionStorage.setItem("td-probe", "audit");
  const { startMetrics, begin } = await import("../src/ui/metrics.js?probe-off");
  startMetrics("app");
  begin("voice", "script")("ready");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.ok(requests.flat().length >= 2);
  assert.ok(requests.flat().every(e => !("probe" in e) || e.probe === undefined));
  assert.equal(sessionStorage.getItem("td-probe"), null);
});

test("?td_qa_run= with an audit probe puts that run on every report; it never rides without the probe", async t => {
  const run = "r4t5y6u7i8";
  const requests = page(t, { search: "?td_probe=audit&td_qa_run=" + run });
  const { startMetrics, begin } = await import("../src/ui/metrics.js?qa-run-url");
  startMetrics("app");
  begin("voice", "script")("ready");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  const events = requests.flat();
  assert.ok(events.length >= 2);
  for (const e of events) assert.deepEqual([e.probe, e.qa_run], ["audit", run], e.event);
  assert.ok(events.every(e => { const { qa_run, ...rest } = e; return validEvent(stripped(rest)); }));
  assert.equal(sessionStorage.getItem("td-qa-run"), run);
});

test("a malformed or unprobed QA run is ignored, and ?td_probe=0 clears the run too", async t => {
  for (const [search, key] of [["?td_qa_run=r4t5y6u7i8", "qa-run-bare"], ["?td_probe=audit&td_qa_run=Robin%20Example", "qa-run-bad"]]) {
    const requests = page(t, { search });
    const { startMetrics, begin } = await import("../src/ui/metrics.js?" + key);
    startMetrics("app");
    begin("voice", "script")("ready");
    window.dispatchEvent(new Event("pagehide"));
    await tick();
    assert.ok(requests.flat().every(e => e.qa_run === undefined), search);
    assert.equal(sessionStorage.getItem("td-qa-run"), null, search);
  }
  page(t, { search: "?td_probe=0" });
  sessionStorage.setItem("td-probe", "audit");
  sessionStorage.setItem("td-qa-run", "r4t5y6u7i8");
  const { startMetrics } = await import("../src/ui/metrics.js?qa-run-off");
  startMetrics("app");
  assert.equal(sessionStorage.getItem("td-qa-run"), null);
});

test("a probe reply that names its run marks later reports with that run", async t => {
  const run = "o1p2a3s4d5-m5";
  const requests = page(t, {
    reply: n => new Response(null, { status: 202, headers: n === 1 ? { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run } : {} }),
  });
  const { startMetrics, begin } = await import("../src/ui/metrics.js?qa-run-echo");
  startMetrics("app");
  const finish = begin("voice", "script");
  await tick();
  assert.ok(requests[0].every(e => e.qa_run === undefined));
  finish("ready");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  const closing = requests.slice(1).flat();
  assert.ok(closing.length);
  for (const e of closing) assert.deepEqual([e.probe, e.qa_run], ["audit", run], e.event);
});

test("a busy collector gets a second, later retry before a batch counts as lost", async t => {
  const statuses = [429, 429, 202];
  const requests = page(t, { reply: n => new Response(null, { status: statuses[n - 1] ?? 202 }) });
  const waits = [];
  const delay = globalThis.setTimeout;
  const old = Object.getOwnPropertyDescriptor(globalThis, "setTimeout");
  Object.defineProperty(globalThis, "setTimeout", { configurable: true,
    value: (fn, ms, ...args) => ms >= 1500 ? (waits.push(ms), delay(fn, 0, ...args)) : delay(fn, ms, ...args) });
  t.after(() => Object.defineProperty(globalThis, "setTimeout", old));
  const { startMetrics, begin } = await import("../src/ui/metrics.js?busy");
  startMetrics("app");
  begin("voice", "script");
  for (let i = 0; i < 10 && requests.length < 3; i++) await new Promise(resolve => delay(resolve, 5));
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2], requests[0]);
  assert.equal(waits[0], 1500);
  assert.ok(waits[1] >= 15000 && waits[1] <= 20000, String(waits[1]));
  // Nothing was lost, so the next report does not claim missing events.
  begin("voice", "script");
  await new Promise(resolve => delay(resolve, 5));
  assert.equal(requests.at(-1)[0].missing_events, undefined);
});

// Helper for embedded panel tests with full fetch request metadata and controllable Date.now.
function panelPage(t, { reply = () => new Response(null, { status: 202 }), origin = "https://tooldrawer-app.web-sandbox.oaiusercontent.com" } = {}) {
  const storage = () => {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
  };
  const calls = [];
  const el = () => ({ style: {}, children: [], append() {}, prepend() {}, before() {}, setAttribute() {}, addEventListener() {} });
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    body: el(),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: el,
  });
  const globals = {
    self: globalThis,
    window: new EventTarget(),
    document: doc,
    innerWidth: 390,
    location: { search: "", origin, protocol: new URL(origin).protocol },
    navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36", maxTouchPoints: 0, onLine: true },
    sessionStorage: storage(),
    localStorage: storage(),
    fetch: async (url, init) => {
      const entry = { url: String(url), init, body: JSON.parse(init.body) };
      calls.push(entry);
      return reply(calls.length, entry);
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  t.after(dropTimers);
  return { calls, doc };
}

const makeTicket = (ts = Date.now(), id = "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", fill = "A") =>
  `${ts}.${id}.${fill.repeat(43)}=`;

test("routine panel batches send once without keepalive; pagehide and hidden visibilitychange use keepalive", async t => {
  const { calls, doc } = panelPage(t);
  const TICKET_A = makeTicket();
  const { startMetrics, connected, acceptPanelTicket, begin, metric } = await import("../src/ui/metrics.js?keepalive-split");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(TICKET_A);
  // Trigger a routine immediate flush via run_started.
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 1, "exactly one POST for the batch, no duplicate");
  assert.equal(calls[0].url, "https://tooldrawer.app/api/panel-events");
  assert.equal(calls[0].init.keepalive, undefined, "routine flush omits keepalive");

  // Wait for interaction.js listener installation, then hide the document.
  await new Promise(resolve => setTimeout(resolve, 20));
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.keepalive, true, "hidden visibilitychange uses keepalive");

  // pagehide also uses keepalive.
  metric("playback", "paused");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].init.keepalive, true, "pagehide uses keepalive");
});

test("a card stops cleanly after a 403 ticket rejection, ignores replays of that ticket, and resumes on a fresh ticket", async t => {
  const now = Date.now();
  const TICKET_A = makeTicket(now, "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "A");
  const TICKET_B = makeTicket(now + 1, "1f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "B");
  const { calls } = panelPage(t, {
    reply: (_, entry) => new Response(null, { status: entry.body.ticket === TICKET_A ? 403 : 202 }),
  });
  const { startMetrics, connected, acceptPanelTicket, begin, metric } = await import("../src/ui/metrics.js?ticket-403");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(TICKET_A);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://tooldrawer.app/api/panel-events");

  // Subsequent events and a replay of the same rejected ticket send nothing (no 403 spam, no /api/events fallback).
  acceptPanelTicket(TICKET_A);
  begin("voice", "script");
  metric("playback", "started");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(calls.length, 1, "stopped sending after 403 rejection");

  // A fresh ticket from a new tool call resumes reporting cleanly.
  acceptPanelTicket(TICKET_B);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://tooldrawer.app/api/panel-events");
  assert.equal(calls[1].body.ticket, TICKET_B);
});

test("an open card stops sending once its ticket reaches the 30-minute lifetime without hitting the collector", async t => {
  let now = 1_766_000_000_000;
  t.mock.method(Date, "now", () => now);
  const TICKET_A = makeTicket(now, "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "A");
  const { calls } = panelPage(t);
  const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?ticket-ttl");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(TICKET_A);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 1);

  // Replaying the same ticket at 20 minutes must not extend its local lifetime.
  now += 20 * 60 * 1000;
  acceptPanelTicket(TICKET_A);
  // At 30 minutes total elapsed, the card stops sending without making a doomed POST.
  now += 10 * 60 * 1000;
  begin("voice", "script");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(calls.length, 1, "no doomed POST after 30m local expiry");

  // A genuinely new ticket resumes reporting.
  const TICKET_B = makeTicket(now, "1f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "B");
  acceptPanelTicket(TICKET_B);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.ticket, TICKET_B);
});

test("expired cached tickets are rejected locally, aged tickets keep their true TTL, and newer tickets never downgrade", async t => {
  let now = 1_766_000_000_000;
  t.mock.method(Date, "now", () => now);
  const expired = makeTicket(now - 35 * 60 * 1000, "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "E");
  const aged = makeTicket(now - 20 * 60 * 1000, "1f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "G");
  const newer = makeTicket(now - 5 * 60 * 1000, "2f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "N");
  const { calls, doc } = panelPage(t);
  // Even a cached <meta name="td-panel-ticket"> that is already >30m old must be ignored.
  doc.querySelector = sel => sel === 'meta[name="td-panel-ticket"]' ? { content: expired } : null;
  const { startMetrics, connected, acceptPanelTicket, begin, metric } = await import("../src/ui/metrics.js?ticket-local-ttl");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(expired);
  begin("voice", "script");
  metric("playback", "started");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(calls.length, 0, "expired cached ticket never posts to /api/panel-events");

  // Accepting a newer ticket, then seeing an older non-expired ticket must not downgrade.
  acceptPanelTicket(newer);
  acceptPanelTicket(aged);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.ticket, newer, "did not downgrade newer ticket to older ticket");

  // `newer` was issued at now - 5m, so it expires after 25m more (not 30m more).
  now += 25 * 60 * 1000;
  begin("voice", "script");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(calls.length, 1, "aged ticket expired at issued + 30m");
});

test("end-to-end collector integration: an expired ticket sends nothing, and a rotated-key ticket causes at most one 403", async t => {
  const { issueTicket } = await import("../src/worker/panel-ticket.js");
  const { collect } = await import("../src/worker/observability.js");
  const oldKey = "11".repeat(32);
  const key = "ab".repeat(32);
  let now = 1_766_000_000_000;
  t.mock.method(Date, "now", () => now);
  // Ticket issued 35 minutes earlier (e.g. cached card HTML): rejected locally, 0 collector hits.
  const expiredTicket = await issueTicket(key, now - 35 * 60 * 1000, "openai");
  // Ticket within TTL but signed with a rotated key: causes at most one 403 before stopping.
  const rotatedTicket = await issueTicket(oldKey, now - 5 * 60 * 1000, "openai");
  const freshTicket = await issueTicket(key, now, "openai");
  const origin = "https://mcp-endpoint-3da28b88c7427c8a7884cee6973cfb50.web-sandbox.oaiusercontent.com";
  const env = { APP_METRICS: "on", PROBE: "smoke", MCP_SESSION_KEY: key };
  const statuses = [];
  const inflight = [];
  const settle = async () => { await Promise.all(inflight.splice(0)); await tick(); };
  const { calls } = panelPage(t, {
    origin,
    reply: (_, entry) => {
      const req = new Request(entry.url, {
        method: "POST",
        headers: { origin, "content-type": entry.init.headers["Content-Type"] },
        body: entry.init.body,
      });
      const p = collect(req, env, { waitUntil() {} }, entry.url.endsWith("/api/panel-events"))
        .then(res => { statuses.push(res.status); return res; });
      inflight.push(p);
      return p;
    },
  });
  const { startMetrics, connected, acceptPanelTicket, begin, metric } = await import("../src/ui/metrics.js?e2e-stale");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(expiredTicket);
  begin("voice", "script");
  await settle();
  assert.deepEqual(statuses, [], "expired cached ticket never hits the collector");
  assert.equal(calls.length, 0);

  acceptPanelTicket(rotatedTicket);
  begin("voice", "script");
  await settle();
  // Further events must not spam the collector with more 403s.
  begin("voice", "script");
  metric("playback", "started");
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  assert.deepEqual(statuses, [403]);
  assert.equal(calls.length, 1);

  // Fresh ticket succeeds with 202.
  acceptPanelTicket(freshTicket);
  begin("voice", "script");
  await settle();
  assert.deepEqual(statuses, [403, 202]);
});

test("collector 202 carries a minimal JSON body and metrics.js drains every reply to EOF without calling body.cancel()", async t => {
  const { issueTicket } = await import("../src/worker/panel-ticket.js");
  const { collect } = await import("../src/worker/observability.js");
  const key = "cd".repeat(32);
  const ticket = await issueTicket(key, Date.now(), "openai");
  const origin = "https://mcp-endpoint-3da28b88c7427c8a7884cee6973cfb50.web-sandbox.oaiusercontent.com";
  const env = { APP_METRICS: "on", PROBE: "smoke", MCP_SESSION_KEY: key };

  // Verify the Worker contract directly: 202 + non-empty JSON body + no-store + X-Accepted-Events.
  const directReq = new Request("https://tooldrawer.app/api/panel-events", {
    method: "POST",
    headers: { origin, "content-type": "text/plain" },
    body: JSON.stringify({
      ticket,
      events: [{
        tool: "voice", client: "openai", basic: true, elapsed_ms: 10,
        view_id: crypto.randomUUID(), seq: 1, id: crypto.randomUUID(),
        visit: crypto.randomUUID(), event: "page_viewed", action: "panel",
        surface: "panel", edition: "full",
      }],
    }),
  });
  const directRes = await collect(directReq, env, { waitUntil() {} }, true);
  assert.equal(directRes.status, 202);
  assert.equal(directRes.headers.get("content-type"), "application/json");
  assert.equal(directRes.headers.get("cache-control"), "no-store");
  assert.equal(directRes.headers.get("x-accepted-events"), "1");
  assert.equal(await directRes.text(), "{}");

  // Verify metrics.js drains 202, 429 retry, and 403 replies via arrayBuffer() (never body.cancel()),
  // and does not count an accepted 202 as lost if draining rejects mid-unload.
  const replies = [];
  let cancelCalls = 0;
  const statuses = [202, 202, 403];
  const { calls } = panelPage(t, {
    origin,
    reply: n => {
      const status = statuses[n - 1] ?? 202;
      const res = new Response("{}", {
        status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Accepted-Events": "1" },
      });
      const origCancel = res.body?.cancel?.bind(res.body);
      if (res.body && origCancel) {
        res.body.cancel = (...args) => { cancelCalls++; return origCancel(...args); };
      }
      if (n === 2) {
        // Simulate unload abort during body drain after 202 was already accepted.
        res.arrayBuffer = () => Promise.reject(new DOMException("aborted", "AbortError"));
      }
      replies.push(res);
      return res;
    },
  });
  const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?drain-eof");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(ticket);
  begin("voice", "script");
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].bodyUsed, true, "202 response body drained to EOF");
  assert.equal(cancelCalls, 0, "never calls response.body.cancel()");

  // Second batch: drain rejects after 202; next batch must NOT report missing_events.
  begin("voice", "script");
  await new Promise(resolve => setTimeout(resolve, 10));
  begin("voice", "script");
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls.length, 3);
  assert.equal(calls[2].body.events[0].missing_events, undefined, "drain error after 202 does not count events as lost");
  assert.equal(replies[2].bodyUsed, true, "403 response body drained to EOF");
  assert.equal(cancelCalls, 0, "never calls response.body.cancel() on error responses");
});

test("a host closing a card marks its active run closed and sends it at once, without web storage", async t => {
  const { calls } = panelPage(t);
  const writes = [];
  for (const store of [globalThis.sessionStorage, globalThis.localStorage]) {
    const set = store.setItem;
    store.setItem = (k, v) => { writes.push(k); set(k, v); };
  }
  const { startMetrics, connected, acceptPanelTicket, begin, hostClosing } = await import("../src/ui/metrics.js?host-closing");
  startMetrics("panel", true);
  connected("Claude", {});
  acceptPanelTicket(makeTicket());
  begin("voice", "script");
  await tick();
  const before = calls.length;
  // The host says the card is closing; it may remove the frame without pagehide.
  hostClosing();
  await tick();
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).init.keepalive, true);
  const closed = calls.at(-1).body.events.find(e => e.event === "run_closed");
  assert.ok(closed, "run_closed sent");
  assert.equal(closed.action, "work");
  assert.equal(closed.hidden, false);
  assert.ok(validEvent(closed));
  assert.deepEqual(writes, [], "cards write nothing to web storage");
  // Once per run: a later pagehide does not send it again.
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.ok(!calls.slice(before + 1).some(c => c.body.events.some(e => e.event === "run_closed")));
});
