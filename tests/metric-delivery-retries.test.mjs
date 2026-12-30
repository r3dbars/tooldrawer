import test from "node:test";
import assert from "node:assert/strict";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { validEvent } from "../src/worker/event-schema.js";

const tick = () => new Promise(resolve => setImmediate(resolve));

function storage() {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
}

function fakeClock(t) {
  let now = 0, nextId = 1;
  const timers = new Map();
  const oldSet = Object.getOwnPropertyDescriptor(globalThis, "setTimeout");
  const oldClear = Object.getOwnPropertyDescriptor(globalThis, "clearTimeout");
  t.mock.method(performance, "now", () => now);
  Object.defineProperty(globalThis, "setTimeout", {
    configurable: true,
    value: (fn, ms = 0, ...args) => {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, Number(ms) || 0), ms: Number(ms) || 0, fn, args });
      return id;
    },
  });
  Object.defineProperty(globalThis, "clearTimeout", {
    configurable: true,
    value: id => { timers.delete(id); },
  });
  t.after(() => {
    timers.clear();
    Object.defineProperty(globalThis, "setTimeout", oldSet);
    Object.defineProperty(globalThis, "clearTimeout", oldClear);
  });
  return {
    pending: () => [...timers.values()],
    async advance(ms) {
      const target = now + ms;
      while (true) {
        let pickId, pick;
        for (const [id, entry] of timers) {
          if (entry.at <= target && (!pick || entry.at < pick.at)) { pickId = id; pick = entry; }
        }
        if (!pick) break;
        timers.delete(pickId);
        now = pick.at;
        pick.fn(...pick.args);
        await tick();
      }
      now = target;
      await tick();
    },
  };
}

function page(t, { search = "", reply = () => new Response(null, { status: 202 }) } = {}) {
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
  return requests;
}

function panelPage(t, { reply = () => new Response(null, { status: 202 }), origin = "https://tooldrawer-app.web-sandbox.oaiusercontent.com" } = {}) {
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
  return { calls, doc };
}

const makeTicket = (ts = Date.now(), id = "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", fill = "A") =>
  `${ts}.${id}.${fill.repeat(43)}=`;

test("routine events preserve 450 ms batching, cap at 8 per POST, and keep immediate flush on run_started and urgent export", async t => {
  const clock = fakeClock(t);
  const requests = page(t);
  const { startMetrics, opened, mediaPlayback, begin, outcome } = await import("../src/ui/metrics.js?batch-timing");
  startMetrics("home");
  await clock.advance(200);
  opened("voice", "route");
  const play = mediaPlayback("voice");
  play("started");
  assert.equal(requests.length, 0, "routine events coalesce within the 450 ms window");
  await clock.advance(249);
  assert.equal(requests.length, 0);
  await clock.advance(1);
  assert.equal(requests.length, 1, "flushes promptly at 450 ms");
  assert.deepEqual(requests[0].map(e => `${e.event}:${e.action}`), ["page_viewed:home", "tool_opened:route", "playback:started"]);
  assert.ok(requests[0].every(e => validEvent(e)));

  // Filling to 8 events flushes immediately and never exceeds the collector's 8-event cap.
  for (let i = 0; i < 8; i++) play(i % 2 ? "paused" : "started");
  await tick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].length, 8);

  // run_started flushes queued events immediately without waiting 450 ms.
  play("started");
  const finish = begin("voice", "script");
  await tick();
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].map(e => `${e.event}:${e.action}`), ["playback:started", "run_started:script"]);

  // Urgent export actions (failed, timeout, unsupported, host_requested) flush immediately without waiting 450 ms.
  const exp = outcome("export", "voice");
  for (const action of ["failed", "timeout", "unsupported", "host_requested"]) {
    const before = requests.length;
    exp(action);
    await tick();
    assert.equal(requests.length, before + 1, `export:${action} flushes immediately`);
    assert.equal(requests.at(-1).at(-1).action, action);
  }

  // run_finished leaves on the 450 ms timer (matching Playwright QA 700 ms waits).
  const beforeEnd = requests.length;
  finish("ready");
  await clock.advance(449);
  assert.equal(requests.length, beforeEnd);
  await clock.advance(1);
  assert.equal(requests.length, beforeEnd + 1);
  assert.deepEqual(requests.at(-1).map(e => `${e.event}:${e.action}`), ["run_finished:ready"]);
  assert.equal(clock.pending().length, 0);
});

test("visibilitychange coalesces run_hidden and lifecycle:hidden into one keepalive POST and preserves keepalive past 8 queued events", async t => {
  const clock = fakeClock(t);
  const { calls, doc } = panelPage(t);
  doc.visibilityState = "visible";
  const { startMetrics, connected, acceptPanelTicket, begin, mediaPlayback, hostClosing } = await import("../src/ui/metrics.js?hide-coalesce");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(makeTicket());
  const finish = begin("voice", "script");
  await tick();
  const before = calls.length;

  // Hide immediately (even before async interaction.js finishes loading): single keepalive POST with both events.
  const play = mediaPlayback("voice");
  play("started");
  doc.visibilityState = "hidden";
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(calls.length, before + 1, "one keepalive POST, no double-flush");
  assert.equal(calls.at(-1).init.keepalive, true);
  assert.deepEqual(calls.at(-1).body.events.map(e => `${e.event}:${e.action}`), ["playback:started", "run_hidden:work", "lifecycle:hidden"]);
  assert.ok(calls.at(-1).body.events.every(e => validEvent(e)));

  // Transitioning visibilityState back to visible works even if a mock leaves doc.hidden true.
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  await clock.advance(450);
  assert.equal(calls.at(-1).body.events.at(-1).action, "visible");

  // With 7 queued events, hostClosing adding run_closed (event #8) must still flush with keepalive: true.
  for (let i = 0; i < 7; i++) play(i % 2 ? "paused" : "started");
  const beforeClose = calls.length;
  hostClosing();
  await tick();
  assert.equal(calls.length, beforeClose + 1);
  assert.equal(calls.at(-1).body.events.length, 8);
  assert.equal(calls.at(-1).init.keepalive, true, "keepalive preserved when lifecycle pushes queue to 8");
  assert.equal(calls.at(-1).body.events.at(-1).event, "run_closed");
  assert.equal(clock.pending().length, 0);
  finish("cancelled");
  await clock.advance(450);
  assert.equal(clock.pending().length, 0);
});

test("pagehide, hostClosing and visibilitychange(hidden) recover sleeping 429/503 retries with keepalive, zero duplicates and zero unhandled rejections", async t => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  await t.test("web pagehide recovers a sleeping 429 retry once with keepalive", async st => {
    const clock = fakeClock(st);
    const sent = [];
    const replies = [429, 202];
    panelPage(st, {
      reply: (_, entry) => {
        sent.push(entry);
        return new Response(null, { status: replies[sent.length - 1] ?? 202 });
      },
    });
    const { startMetrics, begin } = await import("../src/ui/metrics.js?shutdown-retry-web");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(sent.length, 1);
    assert.equal(clock.pending().length, 1, "batch is sleeping on 1500 ms retry timer");

    window.dispatchEvent(new Event("pagehide"));
    await tick();
    assert.equal(clock.pending().length, 0, "no dangling retry timer after pagehide");
    const retried = sent.filter(s => s.body.some(e => e.event === "run_started"));
    assert.equal(retried.length, 2, "original + single keepalive recovery retry");
    assert.equal(retried[1].init.keepalive, true);
    assert.deepEqual(retried[1].body, retried[0].body);

    window.dispatchEvent(new Event("pagehide"));
    await tick();
    assert.equal(sent.filter(s => s.body.some(e => e.event === "run_started")).length, 2);
  });

  await t.test("panel hostClosing recovers a sleeping 503 retry without unhandledRejection when shutdown fetch rejects", async st => {
    const clock = fakeClock(st);
    let attempts = 0;
    const { calls } = panelPage(st, {
      reply: (_, entry) => {
        attempts++;
        if (attempts === 1) return new Response(null, { status: 503 });
        if (attempts === 2 && entry.init.keepalive) return Promise.reject(new TypeError("closed"));
        return new Response(null, { status: 202 });
      },
    });
    const { startMetrics, connected, acceptPanelTicket, begin, hostClosing } = await import("../src/ui/metrics.js?shutdown-retry-panel");
    startMetrics("panel", true);
    connected("Claude", {});
    acceptPanelTicket(makeTicket());
    begin("voice", "script");
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(clock.pending().length, 1);

    hostClosing();
    await tick();
    await tick();
    assert.equal(clock.pending().length, 0);
    assert.equal(calls[1].init.keepalive, true);
    assert.deepEqual(calls[1].body, calls[0].body);
    assert.deepEqual(unhandled, [], "shutdown rejection never causes unhandledRejection");

    begin("voice", "script");
    await tick();
    assert.equal(calls.at(-1).body.events[0].missing_events, calls[0].body.events.length);
  });

  await t.test("mobile visibilitychange(hidden) recovers sleeping 429 retry without duplicating on subsequent pagehide", async st => {
    const clock = fakeClock(st);
    const sent = [];
    const statuses = [429, 202];
    const { doc } = panelPage(st, {
      reply: (_, entry) => {
        sent.push(entry);
        return new Response(null, { status: statuses[sent.length - 1] ?? 202 });
      },
    });
    doc.visibilityState = "visible";
    const { startMetrics, begin } = await import("../src/ui/metrics.js?hide-retry-recover");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(sent.length, 1);
    assert.equal(clock.pending().length, 1);

    doc.visibilityState = "hidden";
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await tick();
    const recovered = sent.filter(s => s.body.some(e => e.event === "run_started"));
    assert.equal(recovered.length, 2, "visibilitychange(hidden) recovers sleeping 429 retry immediately");
    assert.equal(recovered[1].init.keepalive, true);
    assert.deepEqual(recovered[1].body, recovered[0].body);

    window.dispatchEvent(new Event("pagehide"));
    await tick();
    assert.equal(sent.filter(s => s.body.some(e => e.event === "run_started")).length, 2, "no duplicate on pagehide");
    assert.equal(clock.pending().length, 0);
  });

  await t.test("hide-triggered keepalive 429 still runs second 15-20s backoff while tab remains open", async st => {
    const clock = fakeClock(st);
    const sent = [];
    const statuses = [429, 429, 202];
    const { doc } = panelPage(st, {
      reply: (_, entry) => {
        sent.push(entry);
        const idx = sent.filter(s => s.body.some(e => e.event === "run_started")).length;
        return new Response(null, { status: entry.body.some(e => e.event === "run_started") ? (statuses[idx - 1] ?? 202) : 202 });
      },
    });
    doc.visibilityState = "visible";
    const { startMetrics, begin } = await import("../src/ui/metrics.js?hide-retry-second");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(clock.pending().length, 1);

    doc.visibilityState = "hidden";
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await tick();
    await tick();
    assert.equal(sent.filter(s => s.body.some(e => e.event === "run_started")).length, 2);
    assert.equal(clock.pending().length, 1, "scheduled second 15-20s backoff after 429 on hide");
    await clock.advance(20_001);
    assert.equal(sent.filter(s => s.body.some(e => e.event === "run_started")).length, 3, "second backoff succeeded");
    assert.equal(clock.pending().length, 0);
  });

  await t.test("a page restored from the back-forward cache can finish a refused keepalive retry", async st => {
    const clock = fakeClock(st);
    const attempts = [];
    panelPage(st, {
      reply: (_, entry) => {
        if (!entry.body.some(e => e.event === "run_started")) return new Response(null, { status: 202 });
        attempts.push(entry);
        return new Response(null, { status: attempts.length < 3 ? 429 : 202 });
      },
    });
    const { startMetrics, begin } = await import("../src/ui/metrics.js?persisted-retry");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    await tick();
    assert.equal(attempts[1].init.keepalive, true);
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await clock.advance(20_001);
    assert.equal(attempts.length, 3);
    assert.deepEqual(attempts[2].body, attempts[0].body);
    assert.equal(clock.pending().length, 0);
  });

  await t.test("pagehide right after visibilitychange(hidden) prevents scheduling a dangling 15-20s backoff timer", async st => {
    const clock = fakeClock(st);
    let resolveHideRetry;
    let callNum = 0;
    const { doc } = panelPage(st, {
      reply: (_, entry) => {
        callNum++;
        if (callNum === 1) return new Response(null, { status: 429 });
        if (callNum === 2 && entry.body.some(e => e.event === "run_started")) {
          return new Promise(r => { resolveHideRetry = r; });
        }
        return new Response(null, { status: 202 });
      },
    });
    doc.visibilityState = "visible";
    const { startMetrics, begin } = await import("../src/ui/metrics.js?hide-then-pagehide-429");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(clock.pending().length, 1);

    doc.visibilityState = "hidden";
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    resolveHideRetry(new Response(null, { status: 429 }));
    await tick();
    await tick();
    assert.equal(clock.pending().length, 0, "no dangling backoff timer scheduled after pagehide");
  });

  await t.test("throwing localStorage during detailed-mode pagehide fails closed cleanly without aborting flush", async st => {
    const clock = fakeClock(st);
    const requests = page(st, { reply: () => new Response(null, { status: 429 }) });
    localStorage.setItem("td-metrics-v1", "on");
    localStorage.setItem("td-metrics-v1-epoch", "e1");
    const { startMetrics, begin } = await import("../src/ui/metrics.js?detailed-storage-throw");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(requests.length, 1);
    assert.equal(clock.pending().length, 1);

    // Simulate restricted/throwing storage at pagehide: must fail closed (no retry send) and never throw.
    localStorage.getItem = () => { throw new DOMException("blocked", "SecurityError"); };
    assert.doesNotThrow(() => window.dispatchEvent(new Event("pagehide")));
    await tick();
    assert.equal(clock.pending().length, 0);
    assert.equal(requests.length, 1, "fail-closed when detailed consent cannot be verified");
  });
});

test("pending retries cancel cleanly on consent revocation, 403, TTL expiry, and late unsigned 403 never clobbers a signed ticket", async t => {
  await t.test("consent revocation via storage event cancels pending 429 retries with zero sends", async st => {
    const clock = fakeClock(st);
    const requests = page(st, { reply: () => new Response(null, { status: 429 }) });
    const { startMetrics, begin } = await import("../src/ui/metrics.js?retry-consent-off");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(requests.length, 1);
    assert.equal(clock.pending().length, 1);

    localStorage.setItem("td-basic-v1", "off");
    const ev = new Event("storage");
    ev.key = "td-basic-v1";
    window.dispatchEvent(ev);
    assert.equal(clock.pending().length, 0, "retry timer cleared immediately on opt-out");
    await clock.advance(30_000);
    window.dispatchEvent(new Event("pagehide"));
    await tick();
    assert.equal(requests.length, 1, "zero retries sent after consent revocation");
  });

  await t.test("ticket 403 on a second batch cancels sleeping 429 retries for that same ticket", async st => {
    const clock = fakeClock(st);
    const statuses = [429, 403];
    const { calls } = panelPage(st, { reply: n => new Response(null, { status: statuses[n - 1] ?? 202 }) });
    const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?retry-ticket-403");
    startMetrics("panel", true);
    connected("ChatGPT", {});
    acceptPanelTicket(makeTicket());
    begin("voice", "script");
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(clock.pending().length, 1);

    begin("voice", "script");
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(clock.pending().length, 0, "403 cancels sleeping retries for rejected ticket");
    await clock.advance(30_000);
    assert.equal(calls.length, 2, "no doomed retry POST after 403");
  });

  await t.test("unsigned collector 403 cancels sleeping unsigned retries and blocks further sends", async st => {
    const clock = fakeClock(st);
    const statuses = [429, 403];
    const requests = page(st, { reply: n => new Response(null, { status: statuses[n - 1] ?? 202 }) });
    const { startMetrics, begin } = await import("../src/ui/metrics.js?retry-unsigned-403");
    startMetrics("app");
    begin("voice", "script");
    await tick();
    assert.equal(clock.pending().length, 1);
    begin("voice", "script");
    await tick();
    assert.equal(clock.pending().length, 0);
    await clock.advance(30_000);
    assert.equal(requests.length, 2);
  });

  await t.test("ticket expiring past 30m during retry backoff stops without sending", async st => {
    const clock = fakeClock(st);
    let wall = 1_766_000_000_000;
    st.mock.method(Date, "now", () => wall);
    const { calls } = panelPage(st, { reply: () => new Response(null, { status: 429 }) });
    const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?retry-ticket-ttl");
    startMetrics("panel", true);
    connected("ChatGPT", {});
    acceptPanelTicket(makeTicket(wall));
    begin("voice", "script");
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(clock.pending().length, 1);

    wall += 30 * 60 * 1000;
    await clock.advance(2000);
    assert.equal(calls.length, 1, "expired ticket never retries");
    assert.equal(clock.pending().length, 0);
  });

  await t.test("late unsigned /api/events 403 does not clobber a newly accepted signed panel ticket", async st => {
    fakeClock(st);
    let resolveUnsigned403;
    const { calls } = panelPage(st, {
      reply: (_, entry) => {
        if (entry.url.endsWith("/api/events")) {
          return new Promise(r => { resolveUnsigned403 = r; });
        }
        return new Response("{}", { status: 202 });
      },
    });
    const settings = { append(el) {
      if (el.children[0]?.type === "checkbox") this.box = el.children[0];
    } };
    const { startMetrics, offerPanelMetrics, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?late-unsigned-403");
    const origCreate = document.createElement;
    document.createElement = tag => {
      const el = origCreate(tag);
      el.append = (...nodes) => { el.children.push(...nodes); };
      return el;
    };
    startMetrics("panel", true);
    offerPanelMetrics(settings);
    // Opt into detailed reporting before any ticket arrives -> posts to unsigned /api/events.
    settings.box.checked = true;
    settings.box.onchange();
    begin("voice", "script");
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://tooldrawer.app/api/events");

    // Signed ticket arrives before the unsigned /api/events 403 settles.
    const TICKET_A = makeTicket();
    acceptPanelTicket(TICKET_A);
    resolveUnsigned403(new Response(null, { status: 403 }));
    await tick();
    await tick();

    // Signed panel delivery must remain active and unaffected.
    begin("voice", "script");
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, "https://tooldrawer.app/api/panel-events");
    assert.equal(calls[1].body.ticket, TICKET_A);
  });
});

test("ticket rotation preserves an in-flight 429 retry under its original valid ticket with audit/storage isolation", async t => {
  const clock = fakeClock(t);
  let wall = 1_766_000_000_000;
  t.mock.method(Date, "now", () => wall);
  const TICKET_A = `${wall}.0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e.openai.audit.${"A".repeat(43)}=`;
  const TICKET_B = `${wall + 10}.1f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e.openai.${"B".repeat(43)}=`;
  let first = true;
  const { calls } = panelPage(t, {
    reply: (_, entry) => {
      if (first && entry.body.ticket === TICKET_A) { first = false; return new Response(null, { status: 429 }); }
      if (entry.body.ticket === TICKET_A) {
        return new Response("{}", {
          status: 202,
          headers: { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": "a1b2c3d4e5" },
        });
      }
      return new Response("{}", { status: 202 });
    },
  });
  const writes = [];
  for (const store of [localStorage, sessionStorage]) {
    const origSet = store.setItem;
    store.setItem = (k, v) => { writes.push(k); return origSet(k, v); };
  }
  const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?retry-ticket-rotate");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  acceptPanelTicket(TICKET_A);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.ticket, TICKET_A);

  acceptPanelTicket(TICKET_B);
  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.ticket, TICKET_B);

  // At 1500 ms, TICKET_A's batch retries with TICKET_A; audit probe headers on that .audit. ticket
  // must never leak probe/qa_run onto subsequent normal TICKET_B reports or write web storage.
  await clock.advance(1500);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].body.ticket, TICKET_A);
  assert.deepEqual(calls[2].body.events, calls[0].body.events);

  begin("voice", "script");
  await tick();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].body.ticket, TICKET_B);
  assert.ok(calls[3].body.events.every(e => e.probe === undefined && e.qa_run === undefined), "no audit probe bleed onto TICKET_B");
  assert.deepEqual(writes, [], "cards never write to web storage");
});

test("X-Accepted-Events parsing handles malformed/boundary values and sync fetch throws carry lost counts accurately", async t => {
  fakeClock(t);
  const headersByCall = [
    { "X-Accepted-Events": "   " },
    { "X-Accepted-Events": "" },
    { "X-Accepted-Events": "not-a-number" },
    { "X-Accepted-Events": "-1" },
    { "X-Accepted-Events": "1.5" },
    { "X-Accepted-Events": "99" },
    { "X-Accepted-Events": "1" }, // batch of 2 -> 1 lost
    { "X-Accepted-Events": "0" }, // batch of 1 -> 1 lost
    {},
  ];
  let idx = 0;
  let syncThrow = false;
  const sent = [];
  const globals = {
    self: globalThis, window: new EventTarget(), innerWidth: 380, location: { search: "" },
    sessionStorage: storage(), localStorage: storage(),
    fetch: (url, init) => {
      if (syncThrow) throw new TypeError("blocked synchronously");
      const batch = JSON.parse(init.body);
      sent.push(batch);
      const headers = headersByCall[idx++] ?? {};
      return Promise.resolve(new Response("{}", { status: 202, headers }));
    },
  };
  for (const [k, v] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, value: v });
    t.after(() => old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]);
  }
  const { startMetrics, begin, mediaPlayback } = await import("../src/ui/metrics.js?accepted-and-throw");
  startMetrics("app");
  const play = mediaPlayback("voice");

  for (let i = 0; i < 6; i++) {
    begin("voice", "script");
    await tick();
    assert.equal(sent.at(-1)[0].missing_events, undefined, `ignored header #${i + 1}`);
  }

  // Batch of 2 with X-Accepted-Events: 1 -> next batch reports missing_events: 1.
  play("started");
  begin("voice", "script");
  await tick();
  assert.equal(sent.at(-1).length, 2);
  // Batch of 1 with X-Accepted-Events: 0 -> carries prior 1 and loses this 1 -> next reports missing_events: 2.
  begin("voice", "script");
  await tick();
  assert.equal(sent.at(-1)[0].missing_events, 1);
  begin("voice", "script");
  await tick();
  assert.equal(sent.at(-1)[0].missing_events, 2, "explicit X-Accepted-Events: 0 marks full batch lost");

  // Synchronous fetch throw counts exact lost events without aborting subsequent sends.
  syncThrow = true;
  play("paused");
  begin("voice", "script");
  await tick();
  syncThrow = false;
  begin("voice", "script");
  await tick();
  assert.equal(sent.at(-1)[0].missing_events, 2, "sync fetch throw tracked exact 2 lost events");
});

test("missing_events caps each event at 10000 and carries the remainder to the next event without loss", async t => {
  fakeClock(t);
  let failSend = true;
  const sent = [];
  const globals = {
    self: globalThis, window: new EventTarget(), innerWidth: 380, location: { search: "" },
    sessionStorage: storage(), localStorage: storage(),
    fetch: (url, init) => {
      if (failSend) throw new TypeError("offline");
      sent.push(JSON.parse(init.body));
      return Promise.resolve(new Response("{}", { status: 202 }));
    },
  };
  for (const [k, v] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, value: v });
    t.after(() => old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]);
  }
  const { startMetrics, begin } = await import("../src/ui/metrics.js?missing-overflow");
  startMetrics("app");
  // page_viewed + 10004 begin() calls fail synchronously -> 10005 lost events total.
  for (let i = 0; i < 10004; i++) begin("voice", "script");
  failSend = false;
  begin("voice", "script");
  await tick();
  begin("voice", "script");
  await tick();
  begin("voice", "script");
  await tick();
  assert.equal(sent[0][0].missing_events, 10000, "first recovery event carries cap of 10000");
  assert.equal(sent[1][0].missing_events, 5, "second recovery event carries exact 5 remainder");
  assert.equal(sent[2][0].missing_events, undefined, "third event reports no further loss");
  assert.ok(validEvent(sent[0][0]) && validEvent(sent[1][0]));
});

for (const status of [403, 202]) {
  test("audit ticket loss stays out of ordinary reports after a " + status + " reply", async t => {
    fakeClock(t);
    const run = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
    const now = Date.now();
    const audit = `${now}.${crypto.randomUUID()}.openai.audit.qa-${run}.${"A".repeat(43)}=`;
    const normal = `${now + 1}.${crypto.randomUUID()}.openai.${"B".repeat(43)}=`;
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const { calls } = panelPage(t, { reply: n => n === 1 ? pending : new Response("{}", { status: 202 }) });
    const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?audit-loss-" + status);
    startMetrics("panel", true);
    connected("ChatGPT", {});
    acceptPanelTicket(audit);
    begin("voice", "script");
    acceptPanelTicket(normal);
    finish(new Response("{}", { status, headers: { "X-Accepted-Events": "0" } }));
    await tick();
    begin("voice", "script");
    await tick();
    assert.equal(calls[0].body.ticket, audit);
    assert.equal(calls[1].body.ticket, normal);
    assert.equal(calls[1].body.events[0].missing_events, undefined);
  });
}

test("ordinary losses survive a temporary audit ticket without appearing on it", async t => {
  fakeClock(t);
  const run = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const now = Date.now();
  const ticket = (offset, mark = "") => `${now + offset}.${crypto.randomUUID()}.openai.${mark}${"A".repeat(43)}=`;
  const { calls } = panelPage(t, { reply: n => new Response("{}", { status: n === 1 ? 400 : 202 }) });
  const { startMetrics, connected, acceptPanelTicket, begin } = await import("../src/ui/metrics.js?ordinary-loss");
  startMetrics("panel", true);
  connected("ChatGPT", {});
  for (const value of [ticket(0), ticket(1, `audit.qa-${run}.`), ticket(2)]) {
    acceptPanelTicket(value);
    begin("voice", "script");
    await tick();
  }
  assert.equal(calls[1].body.events[0].missing_events, undefined);
  assert.equal(calls[2].body.events[0].missing_events, calls[0].body.events.length);
});

const auditTicket = (run = newQaRun()) => `${Date.now()}.${crypto.randomUUID()}.openai.audit.qa-${run}.${"A".repeat(43)}=`;
const eventsOf = calls => calls.flatMap(c => c.body.events);

for (const [signal, value] of [["globalPrivacyControl", true], ["doNotTrack", "1"]]) {
  test(`late ${signal} stops queued card diagnostics, retries and new runs`, async t => {
    const clock = fakeClock(t);
    const { calls } = panelPage(t, { reply: () => new Response(null, { status: 429 }) });
    const m = await import("../src/ui/metrics.js?late-" + signal);
    m.startMetrics("panel", true);
    m.acceptPanelTicket(auditTicket());
    const finish = m.begin("voice", "script");
    await tick();
    assert.ok(clock.pending().some(timer => timer.ms === 1500));
    if (signal === "globalPrivacyControl") finish("ready");
    navigator[signal] = value;
    if (signal === "doNotTrack") {
      await clock.advance(1500);
      assert.equal(calls.length, 1, "retry alone rechecks DNT");
      finish("ready");
    }
    window.dispatchEvent(new Event("pagehide"));
    m.begin("voice", "script")("ready");
    await clock.advance(30000);
    assert.equal(calls.length, 1);
    assert.equal(m.diagnosticSummary().reporting, "off");
  });
}

test("a late audit response marks both queued events and the original refused batch on retry", async t => {
  const clock = fakeClock(t);
  const run = newQaRun();
  const headers = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run };
  const { calls } = panelPage(t, { reply: n => new Response(null, { status: n === 1 ? 429 : 202, headers }) });
  const m = await import("../src/ui/metrics.js?audit-pending");
  m.startMetrics("panel", true);
  m.acceptPanelTicket(makeTicket());
  m.begin("voice", "script")("ready");
  await tick();
  await clock.advance(1500);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].body.events.map(e => e.id), calls[0].body.events.map(e => e.id));
  assert.ok(eventsOf(calls.slice(1)).every(e => e.probe === "audit" && e.qa_run === run));
});

test("a cached card resumes without an exit or a second close", async t => {
  fakeClock(t);
  const { calls } = panelPage(t);
  const m = await import("../src/ui/metrics.js?cached-card");
  m.startMetrics("panel", true);
  m.acceptPanelTicket(auditTicket());
  m.begin("voice", "script");
  for (const type of ["pagehide", "pageshow"])
    window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
  assert.equal(eventsOf(calls).filter(e => e.event === "run_closed" || e.action === "exit").length, 0);
  m.hostClosing();
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(eventsOf(calls).filter(e => e.event === "run_closed").length, 1);
});

test("a run without a ticket consumes its call before diagnostics start", async t => {
  fakeClock(t);
  const { calls } = panelPage(t);
  const m = await import("../src/ui/metrics.js?no-ticket-run");
  m.startMetrics("panel", true);
  m.opened("voice", "host");
  m.bindCall("voice", crypto.randomUUID(), true);
  m.begin("voice", "script")("ready");
  m.acceptPanelTicket(auditTicket());
  m.begin("voice", "script")("ready");
  m.hostClosing();
  const events = eventsOf(calls);
  assert.equal(events.find(e => e.event === "run_started").call_link, "consumed");
  assert.ok(events.every(e => !e.call_id));
});

test("renewal reports dropped queued events once and never finishes a run begun in the ticket gap", async t => {
  const run = newQaRun(); // The server renews a card within its own QA run.
  const clock = fakeClock(t);
  let wall = Date.now();
  t.mock.method(Date, "now", () => wall);
  const { calls } = panelPage(t);
  const m = await import("../src/ui/metrics.js?renew-gap");
  m.startMetrics("panel", true);
  m.acceptPanelTicket(auditTicket(run));
  m.begin("voice", "script")("ready");
  wall += 1800000;
  await clock.advance(450);
  const unseen = m.begin("voice", "script");
  m.acceptPanelTicket(auditTicket(run));
  unseen("ready");
  unseen("failed");
  const finish = m.begin("voice", "script");
  finish("ready");
  finish("failed");
  m.hostClosing();
  const events = eventsOf(calls);
  const starts = events.filter(e => e.event === "run_started");
  assert.equal(starts.length, 2);
  assert.deepEqual(events.filter(e => e.event === "run_finished").map(e => e.run), [starts[1].run]);
  assert.equal(events.reduce((sum, e) => sum + (e.missing_events || 0), 0), 1);
});

test("a rejected ticket counts the refused batch and queued finish once on renewal", async t => {
  const run = newQaRun(); // The server renews a card within its own QA run.
  fakeClock(t);
  const { calls } = panelPage(t, { reply: n => new Response(null, { status: n === 1 ? 403 : 202 }) });
  const m = await import("../src/ui/metrics.js?reject-queued");
  m.startMetrics("panel", true);
  m.acceptPanelTicket(auditTicket(run));
  m.begin("voice", "script")("ready");
  await tick();
  m.acceptPanelTicket(auditTicket(run));
  m.begin("voice", "script")("ready");
  m.hostClosing();
  const sent = eventsOf(calls.slice(1));
  assert.equal(sent.reduce((sum, e) => sum + (e.missing_events || 0), 0), calls[0].body.events.length + 1);
  assert.equal(sent.filter(e => e.event === "run_finished").length, 1);
});

test("website pagehide applies a late audit mark to a sleeping retry and a queued finish", async t => {
  fakeClock(t);
  const run = newQaRun();
  const headers = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run };
  const batches = page(t, { reply: n => n === 1 ? new Response(null, { status: 429 }) : new Response(null, { status: 202, headers }) });
  const m = await import("../src/ui/metrics.js?late-web-probe");
  m.startMetrics("app");
  m.begin("voice", "script");
  await tick();
  m.begin("voice", "script")("ready");
  await tick();
  window.dispatchEvent(new Event("pagehide"));
  const closing = batches.slice(2).flat();
  assert.ok(closing.some(e => e.event === "run_finished"));
  assert.ok(closing.some(e => e.id === batches[0][0].id));
  assert.ok(closing.every(e => e.probe === "audit" && e.qa_run === run));
});

test("a run started with a valid ticket finishes once after renewal with its original call", async t => {
  fakeClock(t);
  let wall = Date.now();
  t.mock.method(Date, "now", () => wall);
  const { calls } = panelPage(t);
  const m = await import("../src/ui/metrics.js?renew-live");
  m.startMetrics("panel", true);
  const run = newQaRun();
  m.acceptPanelTicket(auditTicket(run));
  const call = crypto.randomUUID();
  m.bindCall("voice", call);
  const finish = m.begin("voice", "script");
  wall += 1800000;
  m.acceptPanelTicket(auditTicket(run));
  finish("ready");
  finish("failed");
  m.hostClosing();
  const events = eventsOf(calls);
  const start = events.find(e => e.event === "run_started");
  assert.deepEqual(events.filter(e => e.event === "run_finished").map(e => [e.run, e.call_id, e.action]),
    [[start.run, call, "ready"]]);
  assert.notEqual(calls[0].body.ticket, calls.at(-1).body.ticket);
});

test("losses continue on a renewed ticket of the same QA run and never on another run's", async t => {
  fakeClock(t);
  const { calls } = panelPage(t, { reply: n => new Response(null, { status: n < 3 ? 400 : 202 }) });
  const m = await import("../src/ui/metrics.js?audit-run-loss");
  m.startMetrics("panel", true);
  const run = newQaRun();
  for (const value of [run, run, newQaRun()]) {
    m.acceptPanelTicket(auditTicket(value));
    m.begin("voice", "script");
    await tick();
  }
  const [first, renewed, other] = calls.map(c => c.body.events);
  assert.equal(renewed[0].missing_events, first.length);
  assert.ok(other.every(e => e.missing_events === undefined));
});
