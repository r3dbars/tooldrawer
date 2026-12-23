// End to end: why a card's run does or does not join the MCP call that opened
// it. Every basic card run_started carries `call_link`, one fixed label. Each
// test below drives one cause through the real Worker (tools/call results with
// their call ID and ticket), the real host bridge (host-input.js), the real
// card client (metrics.js) and the real collector, and checks the label on the
// row PostHog would receive. Nothing leaves the process.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// html.generated.js is a git-ignored UI build. Stub only that module, as in
// telemetry-basic-call-join.test.mjs, so this runs before `npm run build:ui`.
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
const KEY = "6f".repeat(32);
const SCRIPT = "Synthetic script for Jordan Sample at example.test";
const CANARY = /Jordan|Sample|example\.test|Synthetic/;
const env = {
  APP_METRICS: "on", MCP_POSTHOG: "on", MCP_SESSION_KEY: KEY,
  POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic", PANEL_ORIGINS: CARD_ORIGIN,
};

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
  value: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    hardwareConcurrency: 6, deviceMemory: 4, maxTouchPoints: 5, onLine: true },
});

const { default: worker } = await import("../src/worker/index.js");
const { collect } = await import("../src/worker/observability.js");
const metrics = await import("../src/ui/metrics.js");
const { connectHost } = await import("../src/ui/host-input.js");
// The card loads the capability module through its tool engine and boot.js.
await import("../src/telemetry/capabilities.js");
const { toolById } = await import("../src/tools/registry.js");
const { CALL_LINKS } = await import("../src/telemetry/vocab.js");

const tasks = [];
const ctx = { waitUntil: p => tasks.push(p) };
let rpcId = 0;
async function call(name, args = {}) {
  const res = await worker.fetch(new Request(SITE + "/mcp", { method: "POST",
    headers: { "user-agent": "claude-user", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }) }), env, ctx);
  await Promise.all(tasks.splice(0));
  const { result } = await res.json();
  assert.ok(result?._meta?.["tooldrawer/call"], name + " returns a call ID");
  return result;
}

// One card for the whole file, as a chat host shows it. Each test attaches a
// fresh host bridge (a new result in the same card) with its own tool state.
metrics.startMetrics("panel", true);
metrics.opened("voice", "route");
metrics.connected("Claude", {});
let bridge;
function host({ mounted = ["voice", "transcribe", "cutout"] } = {}) {
  bridge?.app.onteardown?.();
  const app = Object.assign(new EventTarget(), { connect: () => new Promise(() => {}), getHostContext: () => ({}) });
  const state = { mountedTools: new Map(), activeTab: "voice", panelRevision: 0 };
  for (const id of mounted) state.mountedTools.set(id, { applyInput() {}, changes: 0 });
  const setActiveTab = id => {
    state.activeTab = id;
    if (!state.mountedTools.has(id)) state.mountedTools.set(id, { applyInput() {}, changes: 0 });
    metrics.opened(id, "host");
  };
  connectHost(app, { state, setActiveTab, hostNotice() {}, stopActiveTool() {} });
  // Every test starts from the voice tab, as the card does.
  if (metrics.diagnosticSummary().reporting === "basic") metrics.opened("voice", "switch");
  bridge = { app, state, setActiveTab };
  return bridge;
}

// Deliver what the card queued to the real collector and return the rows
// PostHog received for card run starts. `all` keeps every forwarded row.
let all = [];
async function deliver() {
  page.dispatchEvent(new Event("pagehide"));
  for (const body of cardPosts.splice(0)) {
    const req = new Request(SITE + "/api/panel-events", { method: "POST",
      headers: { origin: CARD_ORIGIN, "content-type": "text/plain;charset=UTF-8" }, body });
    const res = await collect(req, env, ctx, true);
    assert.equal(res.status, 202);
    assert.equal(Number(res.headers.get("x-accepted-events")), JSON.parse(body).events.length, "every card event accepted");
  }
  await Promise.all(tasks.splice(0));
  all = sink.splice(0);
  return all.filter(e => e.event === "td_run_started");
}
const snapshotLeads = () => {
  const names = all.map(e => e.event + "/" + e.properties.action);
  const snap = names.indexOf("td_capability/snapshot"), start = names.indexOf("td_run_started/script");
  return snap >= 0 && snap < start && all[snap].distinct_id === all[start].distinct_id;
};

// Run a tool once and return the forwarded start row.
async function run(id) {
  metrics.begin(id, "script")("ready");
  const rows = await deliver();
  assert.equal(rows.length, 1, "one run start");
  assert.equal(rows[0].properties.tool, id);
  assert.equal(rows[0].properties.basic, true);
  return rows[0].properties;
}
const tick = () => new Promise(r => setTimeout(r, 0));

test("linked: the first run after an applied result carries the call ID; the next one says consumed", async () => {
  const { app } = host();
  const result = await call("read_aloud", { text: SCRIPT });
  app.ontoolresult(result);
  assert.equal(metrics.diagnosticSummary().reporting, "basic", "the result's ticket started basic diagnostics");
  const first = await run("voice");
  assert.ok(snapshotLeads(), "the card's capability snapshot reached PostHog ahead of its first run start");
  assert.equal(first.call_link, "linked");
  assert.equal(first.call_id, result._meta["tooldrawer/call"]);
  const second = await run("voice");
  assert.equal(second.call_link, "consumed");
  assert.equal(second.call_id, undefined);
});

test("no_result: the person runs after the chat's request arrived but before its result", async () => {
  const { app } = host();
  app.ontoolinput({ arguments: { text: SCRIPT + " again" } });
  const row = await run("voice");
  assert.equal(row.call_link, "no_result");
  assert.equal(row.call_id, undefined);
});

test("no_meta: the host delivered the result without the call ID", async () => {
  const { app } = host();
  const { _meta, ...bare } = await call("read_aloud", { text: SCRIPT + " once more" });
  assert.ok(_meta);
  app.ontoolresult(bare);
  const row = await run("voice");
  assert.equal(row.call_link, "no_meta");
});

test("edited: the person tweaked the script after the result and before Play", async () => {
  const { app } = host();
  app.ontoolresult(await call("read_aloud", { text: SCRIPT + " edited" }));
  // Voice spends the link on any edit, voice change or sample (voice.js `unlink`).
  metrics.unlinkCall("edited");
  const row = await run("voice");
  assert.equal(row.call_link, "edited");
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.match(voice, /const unlink = \(\) => \{ changes\+\+; unlinkCall\("edited"\); \};/);
});

test("edited: a late copy of the result after a local edit stays unlinked", async () => {
  const { app, state } = host();
  const text = SCRIPT + " late copy";
  const result = await call("read_aloud", { text });
  app.ontoolinput({ arguments: { text, voice: "af_heart" } });
  state.mountedTools.get("voice").changes++;
  app.ontoolresult(result);
  const row = await run("voice");
  assert.equal(row.call_link, "edited");
});

test("edited: the panel refused the script to keep what the person typed", async () => {
  const { app, state } = host();
  state.mountedTools.get("voice").applyInput = () => false;
  const text = SCRIPT + " not taken";
  app.ontoolinput({ arguments: { text, voice: "af_heart" } });
  app.ontoolresult(await call("read_aloud", { text }));
  const row = await run("voice");
  assert.equal(row.call_link, "edited");
});

test("other_tool: the call opened one tool and the person ran another", async () => {
  const { app, setActiveTab } = host();
  app.ontoolresult(await call("transcribe_audio"));
  setActiveTab("voice");
  const row = await run("voice");
  assert.equal(row.call_link, "other_tool");
});

test("stale: a newer request superseded the result before it arrived", async () => {
  const { app } = host();
  const older = await call("read_aloud", { text: SCRIPT + " first" });
  app.ontoolinput({ arguments: { text: SCRIPT + " first" } });
  app.ontoolinput({ arguments: { text: SCRIPT + " second" } });
  app.ontoolresult(older);
  const row = await run("voice");
  assert.equal(row.call_link, "stale");
});

test("busy: the result came while the card was recording, so it was not applied", async () => {
  const { app, state, setActiveTab } = host();
  setActiveTab("transcribe");
  state.mountedTools.get("transcribe").isRecording = true;
  app.ontoolresult(await call("read_aloud", { text: SCRIPT + " busy" }));
  state.mountedTools.get("transcribe").isRecording = false;
  const row = await run("transcribe");
  assert.equal(row.call_link, "busy");
});

test("cancelled: the host cancelled the call before the run", async () => {
  const { app } = host();
  app.ontoolresult(await call("read_aloud", { text: SCRIPT + " cancelled" }));
  app.dispatchEvent(new Event("toolcancelled"));
  const row = await run("voice");
  assert.equal(row.call_link, "cancelled");
});

test("other: the host returned an error result, so nothing was applied", async () => {
  const { app } = host();
  const result = await call("read_aloud", { text: SCRIPT + " refused" });
  app.ontoolresult({ ...result, isError: true });
  const row = await run("voice");
  assert.equal(row.call_link, "other");
});

test("reset: diagnostics were turned off and on after the result", async () => {
  const { app } = host();
  app.ontoolresult(await call("read_aloud", { text: SCRIPT + " reset" }));
  const panel = document.body.children.find(n => n.tag === "details");
  const toggle = panel.children.find(n => typeof n?.onclick === "function");
  toggle.onclick();
  assert.equal(metrics.diagnosticSummary().reporting, "off");
  toggle.onclick();
  assert.equal(metrics.diagnosticSummary().reporting, "basic");
  sink.length = 0;
  const row = await run("voice");
  assert.equal(row.call_link, "reset");
  assert.ok(snapshotLeads(), "the restarted card visit sends its own snapshot before its first run");
});

test("a result for a tool whose code is not loaded yet opens it once loaded and links its run", async () => {
  // Split card builds load each tool family on first use (registry-mounts-lazy.js).
  const def = toolById("cutout");
  const mount = def.mount;
  def.mount = null;
  try {
    const { app, state } = host({ mounted: ["voice", "transcribe"] });
    const result = await call("cutout");
    app.ontoolresult(result);
    def.mount = mount;
    await tick();
    assert.equal(state.activeTab, "cutout", "the requested tool opened after it loaded");
    const row = await run("cutout");
    assert.equal(row.call_link, "linked");
    assert.equal(row.call_id, result._meta["tooldrawer/call"]);
  } finally {
    def.mount = mount;
  }
});

test("the same, when the chat's request arrives first and the result lands while the tool loads", async () => {
  const def = toolById("cutout");
  const mount = def.mount;
  def.mount = null;
  try {
    const { app, state } = host({ mounted: ["voice", "transcribe"] });
    const result = await call("cutout");
    app.ontoolinput({ arguments: { tool_id: "cutout" } });
    app.ontoolresult(result);
    def.mount = mount;
    await tick();
    assert.equal(state.activeTab, "cutout");
    const row = await run("cutout");
    assert.equal(row.call_link, "linked");
  } finally {
    def.mount = mount;
  }
});

test("call_link is one fixed label, only on a card's run_started, and never carries content", async () => {
  const { app } = host();
  app.ontoolresult(await call("read_aloud", { text: SCRIPT }));
  metrics.begin("voice", "script", { call_link: "Jordan Sample" })("ready");
  page.dispatchEvent(new Event("pagehide"));
  const events = cardPosts.flatMap(b => JSON.parse(b).events);
  const start = events.find(e => e.event === "run_started"), end = events.find(e => e.event === "run_finished");
  assert.equal(start.call_link, "linked", "a caller's own value never replaces the card's");
  assert.equal("call_link" in end, false, "not on run_finished");
  for (const e of events) if ("call_link" in e) assert.ok(CALL_LINKS.includes(e.call_link));
  await deliver();
  assert.doesNotMatch(JSON.stringify(sink), CANARY);
  assert.deepEqual(stray, []);
});
