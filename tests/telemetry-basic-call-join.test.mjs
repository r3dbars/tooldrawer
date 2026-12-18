// End to end: a server tools/call, the chat card it opens and the collector.
// Basic card diagnostics (on by default) must carry the Worker's random call ID
// on the card's run, so $mcp_tool_call.call_id joins to td_run_started and
// td_run_finished with no opt-in. Nothing leaves the process: every fetch is
// answered here. The Worker, host-input.js, metrics.js and the collector are
// the real modules.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// html.generated.js is a git-ignored UI build. Stub only that module, as in
// voice-mcp-path.test.mjs, so this runs before `npm run build:ui`.
const workerDir = new URL("../src/worker/", import.meta.url);
const generated = new URL("html.generated.js", workerDir).href;
const exported = new Set();
for (const file of readdirSync(workerDir).filter(f => f.endsWith(".js"))) {
  const source = readFileSync(new URL(file, workerDir), "utf8");
  for (const [, list] of source.matchAll(/import\s*{([^}]*)}\s*from\s*"\.\/html\.generated\.js"/g))
    for (const name of list.split(",").map(n => n.trim()).filter(Boolean)) exported.add(name);
}
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./html.generated.js" && context.parentURL?.startsWith(workerDir.href))
      return { url: generated, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== generated) return next(url, context);
    const source = [...exported].map(n => `export const ${n} = ${n === "CHUNKS" ? "{}" : '"stub"'};`).join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});

const SITE = "https://tooldrawer.app";
const CARD_ORIGIN = "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com";
const KEY = "5e".repeat(32);
const SCRIPT = "Synthetic script for Riley Example at example.test";
const CANARY = /Riley|Example|example\.test|Synthetic/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const env = {
  APP_METRICS: "on", MCP_POSTHOG: "on", MCP_SESSION_KEY: KEY,
  POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic", PANEL_ORIGINS: CARD_ORIGIN,
};

// One fetch for the whole process: PostHog batches land in `sink`, card
// reports in `cardPosts`. Anything else fails the test.
const sink = [], cardPosts = [], stray = [];
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url === "https://us.i.posthog.com/batch/") {
    sink.push(...JSON.parse(init.body).batch);
    return new Response(null, { status: 200 });
  }
  if (url === SITE + "/api/panel-events") {
    cardPosts.push(init.body);
    return new Response(null, { status: 202 });
  }
  stray.push(url);
  throw Error("offline test");
};

// A chat card page with no privacy signal. The card never touches storage.
const element = tag => ({
  tag, children: [], style: {}, append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
  addEventListener() {}, setAttribute() {}, before() {},
});
const page = new EventTarget();
Object.assign(globalThis, {
  self: { crossOriginIsolated: true, Worker() {} },
  window: page,
  innerWidth: 390,
  location: { search: "", origin: CARD_ORIGIN, protocol: "https:" },
  document: {
    createElement: element, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    body: element("body"),
  },
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
    hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, onLine: true },
});

const { default: worker } = await import("../src/worker/index.js");
const { collect } = await import("../src/worker/observability.js");
const metrics = await import("../src/ui/metrics.js");
const { connectHost } = await import("../src/ui/host-input.js");

const tasks = [];
const ctx = { waitUntil: p => tasks.push(p) };
async function rpc(message, session) {
  const headers = { "user-agent": "claude-user", "content-type": "application/json" };
  if (session) headers["mcp-session-id"] = session;
  const res = await worker.fetch(new Request(SITE + "/mcp", { method: "POST", headers, body: JSON.stringify(message) }), env, ctx);
  await Promise.all(tasks.splice(0));
  return res;
}

// The card as a chat host shows it: the panel boots on its default tab, the
// tool result opens the requested tool through host-input.js, and the
// result's signed ticket starts basic diagnostics.
function openCard() {
  const app = Object.assign(new EventTarget(), { connect: () => new Promise(() => {}), getHostContext: () => ({}) });
  const state = { mountedTools: new Map(), activeTab: "voice" };
  for (const id of ["voice", "transcribe"]) state.mountedTools.set(id, { applyInput() {} });
  metrics.startMetrics("panel", true);
  metrics.opened("voice", "route");
  metrics.connected("Claude", {});
  connectHost(app, {
    state,
    setActiveTab: id => { state.activeTab = id; metrics.opened(id, "host"); },
    hostNotice() {},
    stopActiveTool() {},
  });
  return app;
}

// Send what the card queued to the real collector, as /api/panel-events.
async function deliver() {
  page.dispatchEvent(new Event("pagehide"));
  const bodies = cardPosts.splice(0);
  const sent = bodies.flatMap(b => JSON.parse(b).events);
  for (const body of bodies) {
    const req = new Request(SITE + "/api/panel-events", { method: "POST",
      headers: { origin: CARD_ORIGIN, "content-type": "text/plain;charset=UTF-8" }, body });
    const res = await collect(req, env, ctx, true);
    assert.equal(res.status, 202);
    assert.equal(Number(res.headers.get("x-accepted-events")), JSON.parse(body).events.length, "every card event accepted");
  }
  await Promise.all(tasks.splice(0));
  return sent;
}

test("a basic card's run joins its $mcp_tool_call by the server's random call ID", async () => {
  const init = await rpc({ jsonrpc: "2.0", id: 0, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1.0.0" } } });
  const session = init.headers.get("mcp-session-id");
  await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
  const reply = await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "read_aloud", arguments: { text: SCRIPT } } }, session)).json();
  const call = reply.result._meta["tooldrawer/call"];
  assert.match(call, uuid, "the Worker minted a random UUID");
  assert.ok(reply.result._meta["tooldrawer/report"], "and a reporting ticket");
  const offer = sink.find(e => e.event === "$mcp_tool_call");
  assert.equal(offer.properties.call_id, call, "$mcp_tool_call records the same ID");

  const app = openCard();
  app.ontoolresult(reply.result);
  assert.equal(metrics.diagnosticSummary().reporting, "basic", "the ticket started basic diagnostics");
  metrics.begin("voice", "script")("ready", { stage: "work" });
  // A second run in the same card was not opened by that call.
  metrics.begin("voice", "script")("ready");
  const sent = await deliver();

  // What the card sent: basic events only, the call ID on the first run's start and finish.
  assert.ok(sent.length && sent.every(e => e.basic === true && e.surface === "panel"));
  const starts = sent.filter(e => e.event === "run_started"), ends = sent.filter(e => e.event === "run_finished");
  assert.equal(starts.length, 2);
  assert.equal(starts[0].call_id, call);
  assert.equal(ends.find(e => e.run === starts[0].run)?.call_id, call);
  assert.equal(starts[1].call_id, undefined);
  assert.equal(ends.find(e => e.run === starts[1].run)?.call_id, undefined);
  assert.deepEqual(sent.filter(e => e.call_id).map(e => e.event).sort(), ["run_finished", "run_started"],
    "no other event carries it");

  // What PostHog received: the join holds on the forwarded rows.
  const rows = sink.filter(e => e.event.startsWith("td_"));
  const started = rows.filter(e => e.event === "td_run_started" && e.properties.call_id === offer.properties.call_id);
  assert.equal(started.length, 1);
  assert.equal(started[0].properties.basic, true);
  assert.equal(started[0].properties.tool, "voice");
  assert.equal(started[0].properties.mcp_family, "claude");
  const finished = rows.filter(e => e.event === "td_run_finished" && e.properties.run === started[0].properties.run);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].properties.call_id, call);
  assert.equal(rows.filter(e => e.properties.call_id).length, 2);
  assert.doesNotMatch(JSON.stringify(rows), CANARY, "the script never reaches analytics");
  assert.deepEqual(stray, []);
});

test("a later call in the same basic card links its own run, for a different tool", async () => {
  const reply = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "transcribe_audio", arguments: {} } })).json();
  const call = reply.result._meta["tooldrawer/call"];
  assert.match(call, uuid);
  const offer = sink.findLast(e => e.event === "$mcp_tool_call");
  assert.equal(offer.properties.call_id, call);
  // The card from the previous test is still open: deliver the new result to it.
  const app = openCardAgain();
  app.ontoolresult(reply.result);
  metrics.begin("transcribe", "file")("ready");
  const sent = await deliver();
  const start = sent.find(e => e.event === "run_started");
  assert.equal(start.tool, "transcribe");
  assert.equal(start.call_id, call);
  assert.ok(sink.some(e => e.event === "td_run_started" && e.properties.call_id === call && e.properties.basic === true));
});

// Reuse the open card's metrics state; only reattach a host bridge.
function openCardAgain() {
  const app = Object.assign(new EventTarget(), { connect: () => new Promise(() => {}), getHostContext: () => ({}) });
  const state = { mountedTools: new Map(), activeTab: "voice" };
  for (const id of ["voice", "transcribe"]) state.mountedTools.set(id, { applyInput() {} });
  connectHost(app, {
    state,
    setActiveTab: id => { state.activeTab = id; metrics.opened(id, "host"); },
    hostNotice() {},
    stopActiveTool() {},
  });
  return app;
}
