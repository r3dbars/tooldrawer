import test from "node:test";
import assert from "node:assert/strict";
import { collect } from "../src/worker/observability.js";

// Offline: each case swaps fetch, console and AbortSignal.timeout, then restores them.
const site = "https://tooldrawer.app";
const token = "phc_synthetic_canary_token";
const key = "b".repeat(32);
const env = {
  APP_METRICS: "on",
  RELEASE_SHA: "abc1234",
  EVENT_LIMIT: { limit: async () => ({ success: true }) },
  POSTHOG_PROJECT_TOKEN: token,
  POSTHOG_REGION: "us",
  SENTRY_DSN: `https://${key}@o7.ingest.us.sentry.io/202`,
};
const endpoints = {
  posthog: "https://us.i.posthog.com/batch/",
  sentry: "https://o7.ingest.us.sentry.io/api/202/envelope/",
};
const vendorOf = (url) => Object.keys(endpoints).find((v) => endpoints[v] === url) ?? "other";
const canary = "CANARY_VENDOR_CONTENT";

// AbortSignal.timeout's timer does not hold the event loop open, so keep it alive until abort.
const hang = (signal) =>
  new Promise((_, reject) => {
    const alive = setInterval(() => {}, 1000);
    signal.addEventListener("abort", () => (clearInterval(alive), reject(signal.reason)), { once: true });
  });

const faults = {
  "429": { warns: 429, reply: () => new Response(canary, { status: 429, headers: { "retry-after": "60" } }) },
  "non-ok": { warns: 503, reply: () => new Response(canary, { status: 503 }) },
  redirect: {
    warns: 302,
    reply: () => new Response(canary, { status: 302, headers: { location: "https://elsewhere.example/" + canary } }),
  },
  timeout: { warns: "timeout", reply: (init) => hang(init.signal) },
  unreachable: { warns: "transport", reply: () => Promise.reject(new TypeError("fetch failed " + canary)) },
};

async function run(down, fault) {
  const event = {
    event: "run_finished",
    action: "failed",
    tool: "voice",
    surface: "web",
    edition: "full",
    visit: crypto.randomUUID(),
    id: crypto.randomUUID(),
    run: crypto.randomUUID(),
    ms: 4321,
    stage: "infer",
    problem: "quota",
  };
  const out = { event, calls: [], log: [], warns: [], other: [], timeouts: [], signals: new Set() };
  const saved = {
    fetch: globalThis.fetch,
    timeout: AbortSignal.timeout,
    console: ["warn", "error", "log", "info", "debug"].map((m) => [m, console[m]]),
  };
  globalThis.fetch = async (url, init) => {
    const vendor = vendorOf(String(url));
    out.calls.push({ vendor, init });
    out.log.push(vendor + ":sent");
    if (vendor !== down) {
      out.log.push(vendor + ":delivered");
      return new Response(null, { status: 200 });
    }
    try {
      return await fault.reply(init);
    } finally {
      out.log.push(vendor + ":settled");
    }
  };
  AbortSignal.timeout = (ms) => {
    out.timeouts.push(ms);
    const signal = saved.timeout.call(AbortSignal, 25);
    out.signals.add(signal);
    return signal;
  };
  for (const [m] of saved.console) console[m] = (...args) => (m === "warn" ? out.warns : out.other).push(args);
  try {
    let pending;
    const request = new Request(site + "/api/events", {
      method: "POST",
      headers: { origin: site, "content-type": "application/json" },
      body: JSON.stringify([event]),
    });
    out.response = await collect(request, env, { waitUntil: (p) => (pending = p) });
    out.logAtReply = [...out.log];
    assert.equal(await pending, undefined, "delivery never rejects");
  } finally {
    globalThis.fetch = saved.fetch;
    AbortSignal.timeout = saved.timeout;
    for (const [m, fn] of saved.console) console[m] = fn;
  }
  return out;
}

function assertDelivered(vendor, call, event) {
  assert.equal(call.init.method, "POST");
  if (vendor === "posthog") {
    const { batch } = JSON.parse(call.init.body);
    assert.equal(batch.length, 1);
    assert.equal(batch[0].event, "td_run_finished");
    assert.equal(batch[0].uuid, event.id);
  } else {
    const [header, , item] = call.init.body.split("\n").map((line) => line && JSON.parse(line));
    assert.equal(header.event_id, event.id.replaceAll("-", ""));
    assert.equal(item.tags.tool, "voice");
  }
}

test("both vendors healthy: one request each and no warnings", async () => {
  const out = await run("none");
  assert.equal(out.response.status, 202);
  assert.deepEqual(out.calls.map((c) => c.vendor).sort(), ["posthog", "sentry"]);
  for (const call of out.calls) assertDelivered(call.vendor, call, out.event);
  assert.deepEqual(out.warns, []);
  assert.deepEqual(out.other, []);
});

for (const [name, fault] of Object.entries(faults))
  for (const down of ["posthog", "sentry"]) {
    const up = down === "posthog" ? "sentry" : "posthog";
    test(`${down} ${name}: ${up} still delivers and the warning carries no content`, async () => {
      const out = await run(down, fault);

      // The collector answers the browser on its own, before vendors settle.
      assert.equal(out.response.status, 202);
      assert.equal(out.response.headers.get("X-Accepted-Events"), "1");
      if (name === "timeout") assert.ok(!out.logAtReply.includes(down + ":settled"));

      // One request per vendor, never a followed redirect or a retry.
      assert.deepEqual(out.calls.map((c) => c.vendor).sort(), ["posthog", "sentry"]);
      for (const { init } of out.calls) {
        assert.equal(init.redirect, "manual");
        assert.ok(out.signals.has(init.signal), "each request carries its own timeout signal");
      }
      assert.deepEqual(out.timeouts, [3500, 3500]);

      // Independent delivery: the healthy vendor got its full payload before the faulty one settled.
      assertDelivered(up, out.calls.find((c) => c.vendor === up), out.event);
      const at = (entry) => out.log.indexOf(entry);
      assert.ok(at(up + ":sent") >= 0 && at(down + ":sent") >= 0);
      assert.ok(at(up + ":delivered") < at(down + ":settled"), out.log.join(" "));
      assert.ok(at(up + ":sent") < at(down + ":settled") && at(down + ":sent") < at(down + ":settled"));

      // Exactly one warning, for the faulty vendor, with only a fixed label, vendor and status or kind.
      assert.deepEqual(out.warns, [["Telemetry delivery failed", down, fault.warns]]);
      assert.deepEqual(out.other, []);
      const text = JSON.stringify(out.warns);
      const { id, visit, run: runId } = out.event;
      for (const secret of [token, key, id, id.replaceAll("-", ""), visit, runId, canary, "infer", "quota", "4321", "http", "elsewhere"])
        assert.ok(!text.includes(secret), `warning leaked ${secret}`);
    });
  }
