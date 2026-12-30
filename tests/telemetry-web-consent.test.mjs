import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext, runInThisContext } from "node:vm";
import { newQaRun } from "../src/telemetry/qa-run.js";

const key = "td-metrics-v1", off = "td-basic-v1";
const privacy = readFileSync(new URL("../src/worker/pages.js", import.meta.url), "utf8")
  .split('id="usage-state"')[1].split("<script>")[1].split("</script>")[0];
function store() {
  const values = new Map();
  return { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
}

async function page(t, { local = store(), session = store(), choices = false, status = 202, metrics } = {}) {
  const events = [], captured = [], run = newQaRun(), controls = {};
  for (const id of ["basic-choice", "usage-choice", "basic-state", "usage-state"]) controls[id] = new EventTarget();
  const globals = {
    window: new EventTarget(), self: globalThis, innerWidth: 380, navigator: {},
    localStorage: local, sessionStorage: session, location: { search: "?td_probe=audit&td_qa_run=" + run },
    document: choices ? { getElementById: id => controls[id] } : undefined,
    fetch: async (_, init) => {
      const batch = JSON.parse(init.body);
      captured.push(...batch);
      events.push(...batch);
      return new Response(null, { status });
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  if (choices) {
    runInThisContext(privacy);
    for (const el of Object.values(controls)) if (el.onchange) el.addEventListener("change", el.onchange);
  }
  const m = metrics ?? await import("../src/ui/metrics.js?web=" + run);
  m.startMetrics("app");
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  t.after(() => assert.ok(captured.every(e => e.probe === "audit" && e.qa_run === run)));
  return { m, events, flush, controls, session };
}

for (const [choice, mode] of [["basic", "throw"], ["usage", "throw"], ["basic", "ignore"], ["usage", "ignore"]]) {
  test(choice + " opt-out stops this page when writes " + mode, async t => {
    const local = store();
    if (choice === "usage") local.setItem(key, "on");
    const { m, events, flush, controls } = await page(t, { local, choices: true });
    const finish = m.begin("voice", "script");
    assert.ok(events.length);
    events.length = 0;
    m.metric("playback", "started");
    local.setItem = local.removeItem = () => { if (mode === "throw") throw Error("blocked"); };
    const box = controls[choice + "-choice"];
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    window.dispatchEvent(new Event("storage"));
    finish("ready");
    m.begin("voice", "script")("ready");
    flush();
    assert.equal(events.length, 0);
    assert.match(controls["usage-state"].textContent, /this page/i);
  });
}

for (const [failure, method, field, error] of [
  ["writing the off flag is denied", "setItem", off, "SecurityError"],
  ["the store stays full", "setItem", off, "QuotaExceededError"],
  ["the off flag is silently ignored", "setItem", off],
  ["the detailed opt-in survives removal", "removeItem", key],
  ["removing the detailed opt-in throws", "removeItem", key, "SecurityError"],
  ["reading back the off flag throws", "getItem", off, "SecurityError"],
]) {
  test("basic opt-out keeps this page silent when " + failure, async t => {
    const local = store();
    otherTab(local)("usage", true);
    local.setItem("td-debug", "1");
    const { m, events, controls, session, flush } = await page(t, { local, choices: true });
    const finish = m.begin("voice", "script");
    assert.ok(events.some(e => e.event === "run_started" && !e.basic));
    assert.ok(session.getItem(key) && session.getItem("td-run-v1"));
    assert.ok(local.getItem(key + "-epoch") && local.getItem("td-report-day"));
    events.length = 0;
    m.metric("playback", "started");
    assert.equal(m.diagnosticLog().at(-1).sent, true);

    // Block just one operation. All other storage changes should still work.
    const original = local[method];
    let attempts = 0;
    local[method] = (k, v) => {
      if (k !== field) return original(k, v);
      attempts++;
      if (error) throw new DOMException("Blocked", error);
    };
    const basic = controls["basic-choice"];
    basic.checked = false;
    basic.dispatchEvent(new Event("change"));
    local[method] = original;
    assert.ok(attempts > 0);
    if (method === "setItem") {
      assert.equal(attempts, error === "QuotaExceededError" ? 2 : 1);
      assert.equal(local.getItem("td-debug"), "1");
    }
    assert.equal(local.getItem(key), method === "removeItem" ? "on" : null);
    assert.equal(local.getItem(off), method === "setItem" ? null : "off");
    assert.equal(local.getItem(key + "-epoch"), null);
    assert.equal(local.getItem("td-report-day"), null);
    assert.equal(session.getItem(key), null);
    assert.equal(session.getItem("td-run-v1"), null);

    // A later, readable opt-in elsewhere must not undo the warning on this page.
    otherTab(local)("usage", true);
    window.dispatchEvent(new Event("storage"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    for (const box of [basic, controls["usage-choice"]]) {
      assert.equal(box.checked, false);
      assert.equal(box.disabled, true);
    }
    assert.match(controls["usage-state"].textContent, /off on this page.*other tabs and future visits/i);
    finish("ready");
    m.begin("voice", "script")("ready");
    flush();
    assert.equal(m.diagnosticSummary().reporting, "off");
    assert.deepEqual(events, []);
  });
}

for (const blocked of [false, true]) {
  test("basic opt-out retries after freeing space, session cleanup blocked = " + blocked, async t => {
    const local = store();
    otherTab(local)("usage", true);
    local.setItem("td-debug", "1");
    const { controls, session, events, flush } = await page(t, { local, choices: true });
    const { setItem } = local;
    let attempts = 0;
    local.setItem = (k, v) => {
      if (k === off) {
        attempts++;
        if (local.getItem(key)) throw new DOMException("Full", "QuotaExceededError");
      }
      setItem(k, v);
    };
    if (blocked) session.removeItem = () => { throw new DOMException("Blocked", "SecurityError"); };
    const basic = controls["basic-choice"];
    basic.checked = false;
    basic.dispatchEvent(new Event("change"));
    flush();
    assert.equal(attempts, 2);
    assert.equal(local.getItem(key), null);
    assert.equal(local.getItem(off), "off");
    assert.equal(basic.checked, false);
    assert.equal(basic.disabled, blocked);
    if (!blocked) assert.equal(local.getItem("td-debug"), null);
    assert.deepEqual(events, []);

    await t.test("a fresh visit stays silent", async st => {
      const next = await page(st, { local });
      next.m.begin("voice", "script")("ready");
      next.flush();
      assert.equal(next.m.diagnosticSummary().reporting, "off");
      assert.deepEqual(next.events, []);
    });
  });
}

test("visit age is absolute across reloads and timestamps must be integers", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const time of [now - 1000, String(now), now + 1, now - 1800000, now - 0.5]) {
    const session = store(), id = crypto.randomUUID();
    session.setItem(key, JSON.stringify({ time, id, epoch: "basic" }));
    const p = await page(t, { session });
    p.flush();
    const saved = JSON.parse(session.getItem(key));
    if (time === now - 1000) assert.deepEqual(saved, { time, id, epoch: "basic" });
    else assert.notEqual(saved.id, id);
  }
});

for (const cause of ["expiry", "rollback", "restore", "GPC", "DNT"]) test(cause + " invalidates queued and active work", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { m, events, flush, session } = await page(t);
  const finish = m.begin("voice", "script");
  const old = events[0].visit;
  events.length = 0;
  m.metric("playback", "started");
  if (cause === "expiry") now += 1800000;
  if (cause === "rollback") now--;
  if (cause === "GPC") navigator.globalPrivacyControl = true;
  if (cause === "DNT") navigator.doNotTrack = "1";
  if (cause === "restore") {
    session.removeItem(key);
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  }
  finish("ready");
  flush();
  assert.ok(!events.some(e => e.visit === old || e.event === "run_finished"));
  if (["GPC", "DNT"].includes(cause)) {
    assert.equal(session.getItem(key), null);
    navigator.globalPrivacyControl = false;
    navigator.doNotTrack = "0";
    window.dispatchEvent(new Event("focus"));
  }
  m.begin("voice", "script")("ready");
  flush();
  assert.ok(events.some(e => e.event === "run_started" && e.visit !== old));
});

test("a recording kept across opt-out cannot claim a later file's failure or first words", async t => {
  const local = store(), change = otherTab(local);
  change("usage", true);
  const { m, events, flush } = await page(t, { local });
  const id = "transcribe";
  m.inputGiven(id, "mic");
  m.begin(id, "mic")("failed");
  const resume = m.rememberRetry(id);

  change("basic", false);
  change("usage", true);
  m.inputGiven(id, "drop");
  m.begin(id, "file")("failed");
  resume();
  m.inputGiven(id, "mic", { keep: true });
  const finish = m.begin(id, "mic", { retry: true });
  m.firstValue(id, "first_words");
  finish("ready");
  flush();

  const [recording, file, retry] = events.filter(e => e.event === "run_started");
  assert.notEqual(recording.visit, file.visit);
  assert.equal(retry.visit, file.visit);
  assert.equal(retry.retry_of, undefined);
  assert.equal(retry.workflow, retry.run);
  assert.ok(!events.some(e => e.event === "ttfv"));
});

test("a model timer cannot link basic, detailed and re-enabled visits", async t => {
  const { m, events, flush } = await page(t);
  const timer = m.modelTimer("kokoro");
  timer.mark("start");
  flush();
  localStorage.setItem(key, "on");
  window.dispatchEvent(new Event("storage"));
  timer.mark("fetch_start");
  flush();
  localStorage.setItem(off, "off");
  localStorage.removeItem(key);
  window.dispatchEvent(new Event("storage"));
  localStorage.removeItem(off);
  window.dispatchEvent(new Event("storage"));
  timer.mark("fetch_done");
  timer.done();
  flush();
  const ids = events.filter(e => e.event === "model_load").map(e => e.load);
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids[2], ids[3]);
});

test("GPC at retry time cancels a refused batch without a storage event", async t => {
  const later = globalThis.setTimeout;
  let retry;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) =>
    ms === 1500 ? (retry = fn) : later(fn, ms, ...args));
  const { m, events, session } = await page(t, { status: 429 });
  m.begin("voice", "script");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(events.length);
  events.length = 0;
  navigator.globalPrivacyControl = true;
  retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.length, 0);
  assert.equal(session.getItem(key), null);
});

test("a partial basic opt-out overrides an older detailed preference on reload", async t => {
  const local = store();
  local.setItem(key, "on");
  local.setItem(off, "off");
  const { m, events, controls, flush } = await page(t, { local, choices: true });
  m.begin("voice", "script")("ready");
  flush();
  assert.equal(events.length, 0);
  assert.equal(controls["usage-choice"].checked, false);
  controls["basic-choice"].checked = true;
  controls["basic-choice"].dispatchEvent(new Event("change"));
  assert.equal(m.diagnosticSummary().reporting, "basic");
  assert.equal(local.getItem(key), null);
});

test("the privacy switches follow a changing signal and saved preference", async t => {
  const { controls, flush } = await page(t, { choices: true });
  const basic = controls["basic-choice"];
  assert.ok(basic.checked);
  navigator.doNotTrack = "1";
  window.dispatchEvent(new Event("focus"));
  assert.ok(!basic.checked && basic.disabled);
  navigator.doNotTrack = "0";
  window.dispatchEvent(new Event("focus"));
  assert.ok(basic.checked && !basic.disabled);
  localStorage.setItem(off, "off");
  window.dispatchEvent(new Event("storage"));
  assert.equal(basic.checked, false);
  flush();
});

test("a delayed storage event still separates a rapid off/on pair", async t => {
  const { m, events, flush } = await page(t);
  const finish = m.begin("voice", "script");
  const old = events[0].visit;
  events.length = 0;
  window.dispatchEvent(Object.assign(new Event("storage"), { key: off, newValue: "off" }));
  finish("ready");
  m.begin("voice", "script")("ready");
  flush();
  assert.ok(events.length && events.every(e => e.visit !== old));
  assert.equal(events.filter(e => e.event === "run_finished").length, 1);
});

test("the basic switch stops both levels and turning it back on restores basic only", async t => {
  const { m, events, controls, flush } = await page(t, { choices: true });
  function change(name, checked) {
    const el = controls[name + "-choice"];
    el.checked = checked;
    el.dispatchEvent(new Event("change"));
  }
  change("usage", true);
  assert.equal(m.diagnosticSummary().reporting, "detailed");
  change("basic", false);
  assert.equal(m.diagnosticSummary().reporting, "off");
  assert.equal(localStorage.getItem(key), null);
  assert.equal(localStorage.getItem(off), "off");
  change("basic", true);
  m.begin("voice", "script")("ready");
  flush();
  assert.ok(events.length && events.every(e => e.basic));
});

test("a basic visit cannot survive off/on in another tab before storage events arrive", async t => {
  const local = store();
  const { m, events, flush } = await page(t, { local });
  const finish = m.begin("voice", "script");
  const old = events[0].visit;
  events.length = 0;
  m.metric("playback", "started");

  const controls = {};
  runInNewContext(privacy, {
    window: new EventTarget(), navigator: {}, localStorage: local, sessionStorage: store(),
    document: { getElementById: id => controls[id] ??= {} },
  });
  const target = controls["basic-choice"];
  for (const checked of [false, true]) {
    target.checked = checked;
    target.onchange({ target });
  }
  assert.equal(local.getItem(off), null);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  finish("ready");
  flush();
  assert.ok(!events.some(e => e.visit === old || e.event === "playback" || e.event === "run_finished"));
  m.begin("voice", "script")("ready");
  flush();
  assert.ok(events.some(e => e.basic && e.event === "run_started" && e.visit !== old));
  assert.equal(local.getItem(off + "-generation"), "1");
  assert.doesNotMatch(JSON.stringify(events), /generation|"basic-\d/);
});

function otherTab(local) {
  const controls = {};
  runInNewContext(privacy, {
    window: new EventTarget(), navigator: {}, crypto, localStorage: local, sessionStorage: store(),
    document: { getElementById: id => controls[id] ??= {} },
  });
  return (choice, checked) => {
    const target = controls[choice + "-choice"];
    target.checked = checked;
    target.onchange({ target });
    assert.equal(target.checked, checked);
    assert.ok(!target.disabled);
  };
}

// Use the same metrics instance that receives the capability hooks.
async function capabilityPage(t, { status, detailed } = {}) {
  const local = store(), change = otherTab(local);
  if (detailed) change("usage", true);
  const metrics = await import("../src/ui/metrics.js");
  const caps = await import("../src/telemetry/capabilities.js");
  t.after(caps.resetCapabilities);
  return { ...await page(t, { local, metrics, status }), caps, change };
}

function startProbes(caps) {
  const storage = Promise.withResolvers(), gpu = Promise.withResolvers();
  const snapshot = caps.noteCapabilities({ navigator: { storage: { persisted: () => storage.promise } } });
  const adapter = caps.requestAdapterOnce({ requestAdapter: () => gpu.promise }, { tool: "voice", model_id: "kokoro" });
  return async () => {
    storage.resolve(true);
    await snapshot;
    gpu.resolve(null);
    assert.deepEqual(await adapter, { adapter: null, probe: "null" });
  };
}

test("off/on in another tab discards capability reports held after a refusal", async t => {
  const { m, caps, change, events, flush } = await capabilityPage(t, { status: 403 });
  const finish = m.begin("voice", "script");
  const old = events.at(-1).visit;
  await new Promise(resolve => setImmediate(resolve));
  events.length = 0;
  const voice = { tool: "voice", model_id: "kokoro" };
  caps.relayedAdapter({ ...voice, gpu_adapter: false, gpu_probe: "null" });
  caps.noteBackend({ ...voice, backend: "wasm", cpu_reason: "no_adapter" });
  assert.deepEqual(m.diagnosticLog().slice(-2).map(e => [e.action, e.sent]), [["adapter", false], ["backend", false]]);

  // No storage, focus or restore event before the new run.
  change("basic", false);
  change("basic", true);
  m.begin("transcribe", "file")("ready");
  finish("ready");
  flush();
  assert.deepEqual(events.map(e => e.action), ["snapshot", "file", "ready"]);
  assert.ok(events.every(e => e.basic && e.visit !== old && !e.missing_events));
});

test("a new web visit ignores late probes and backend reports made while off", async t => {
  const { m, caps, change, events, flush } = await capabilityPage(t, { detailed: true });
  m.opened("voice", "route");
  const settle = startProbes(caps);
  change("basic", false);
  const backend = { tool: "voice", model_id: "kokoro", backend: "wasm" };
  caps.noteBackend({ ...backend, cpu_reason: "low_ram" });
  change("usage", true);
  window.dispatchEvent(new Event("focus"));
  await settle();
  flush();
  assert.deepEqual(events.map(e => e.action), []);

  caps.noteBackend({ ...backend, cpu_reason: "cpu_only" });
  m.begin("voice", "script")("ready");
  flush();
  assert.deepEqual(events.map(e => e.action), ["backend", "snapshot", "script", "ready"]);
  assert.equal(events[0].cpu_reason, "cpu_only");
  assert.equal(events[1].persisted, undefined);
});

test("a late adapter report can be the first to notice off/on in another tab", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { m, caps, change, events, flush } = await capabilityPage(t, { status: 429 });
  const settle = startProbes(caps);
  const finish = m.begin("voice", "script");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.find(e => e.action === "snapshot").persisted, undefined);
  events.length = 0;
  m.metric("playback", "started");
  change("basic", false);
  change("basic", true);
  await settle();
  t.mock.timers.tick(1500);
  await new Promise(resolve => setImmediate(resolve));
  finish("ready");
  m.begin("transcribe", "file")("ready");
  flush();
  assert.deepEqual(events.map(e => e.action), ["snapshot", "file", "ready"]);
  assert.equal(events[0].persisted, undefined);
});

test("opting out in another tab stops a pending web run before storage delivery", async t => {
  const local = store(), change = otherTab(local);
  change("usage", true);
  const { m, events, session, flush } = await page(t, { local });
  m.inputGiven("voice", "text");
  const finish = m.begin("voice", "script");
  assert.ok(events.some(e => e.event === "run_started"));
  assert.ok(session.getItem("td-run-v1"));
  events.length = 0;
  m.metric("playback", "started");
  change("basic", false);
  m.firstValue("voice", "first_audio");
  finish("ready");
  m.outcome("export", "voice")("browser_started", { format: "audio" });
  flush();
  assert.equal(events.length, 0);
  assert.equal(session.getItem(key), null);
  assert.equal(session.getItem("td-run-v1"), null);
  assert.equal(local.getItem("td-report-day"), null);
});

test("a delayed off event leaves a run started in the new visit intact", async t => {
  const local = store(), change = otherTab(local);
  const { m, events, flush } = await page(t, { local });
  const old = m.begin("voice", "script");
  const prior = events[0].visit;
  events.length = 0;
  change("basic", false);
  change("basic", true);
  const finish = m.begin("voice", "script");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: off, newValue: "off" }));
  window.dispatchEvent(Object.assign(new Event("storage"), { key: off, newValue: null }));
  old("ready");
  finish("ready");
  flush();
  assert.ok(events.every(e => e.visit !== prior));
  const start = events.find(e => e.event === "run_started");
  assert.ok(start);
  assert.equal(events.filter(e => e.event === "run_finished" && e.run === start.run).length, 1);
});

for (const restore of [false, true]) test("web input timing stops at opt-out, restore retry = " + restore, async t => {
  const local = store(), change = otherTab(local);
  const { m, events, flush } = await page(t, { local });
  m.inputGiven("voice", "paste");
  const retry = m.rememberRetry("voice");
  const finish = m.begin("voice", "script");
  events.length = 0;
  change("basic", false);
  change("basic", true);
  window.dispatchEvent(new Event("focus"));
  if (restore) retry();
  m.firstValue("voice", "first_audio");
  finish("ready");
  flush();
  assert.ok(!events.some(e => e.event === "ttfv" || e.event === "run_finished"));
  m.inputGiven("voice", "text");
  m.firstValue("voice", "first_audio");
  flush();
  assert.equal(events.filter(e => e.event === "ttfv").length, 1);
});

test("the web flush timer sees an opt-out before the storage event", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const local = store(), change = otherTab(local);
  change("usage", true);
  const { m, events, session } = await page(t, { local });
  m.begin("voice", "script");
  assert.ok(events.some(e => e.event === "run_started"));
  events.length = 0;
  m.mediaPlayback("voice")("started");
  change("basic", false);
  t.mock.timers.tick(450);
  assert.equal(events.length, 0);
  assert.equal(session.getItem(key), null);
  assert.equal(session.getItem("td-run-v1"), null);
});

for (const revoke of [false, true]) test("split web flush, opt out after first request = " + revoke, async t => {
  const local = store(), change = otherTab(local);
  const { m, events, session, flush } = await page(t, { local });
  m.begin("transcribe", "file");
  m.opened("voice", "switch");
  m.begin("voice", "script");
  events.length = 0;
  // Seven queued milestones plus two run_closed events on pagehide need two requests.
  const load = m.modelTimer("kokoro");
  for (const stage of ["start", "cache_hit", "verify_done", "decode_done", "session_created", "ready", "first_infer"])
    load.mark(stage);
  assert.equal(events.length, 0);
  const sizes = [], post = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    const response = post(url, init);
    sizes.push(JSON.parse(init.body).length);
    if (revoke && sizes.length === 1) change("basic", false);
    return response;
  });
  flush();
  assert.deepEqual(sizes, revoke ? [8] : [8, 1]);
  if (revoke) {
    assert.equal(session.getItem(key), null);
    assert.equal(session.getItem("td-run-v1"), null);
  }
});

for (const field of [key, key + "-epoch", "td-report-day"]) test("ignored removal of " + field, async t => {
  const local = store();
  otherTab(local)("usage", true);
  const { controls, session, m, events, flush } = await page(t, { local, choices: true });
  const target = field === key ? session : local, remove = target.removeItem;
  target.removeItem = k => { if (k !== field) remove(k); };
  const box = controls["basic-choice"];
  box.checked = false;
  box.dispatchEvent(new Event("change"));
  target.removeItem = remove;
  assert.ok(box.disabled);
  otherTab(local)("usage", true);
  assert.equal(local.getItem("td-report-day"), null);
  window.dispatchEvent(new Event("focus"));
  m.reportError("run", new Error());
  flush();
  assert.deepEqual(events, []);
});

for (const mode of ["ignore", "throw"]) test("detailed opt-out survives reload when removals " + mode, async t => {
  const local = store();
  otherTab(local)("usage", true);
  const { controls, flush } = await page(t, { local, choices: true });
  const remove = local.removeItem;
  local.removeItem = k => {
    if (k !== key) return remove(k);
    if (mode === "throw") throw Error("blocked");
  };
  const box = controls["usage-choice"];
  box.checked = false;
  box.dispatchEvent(new Event("change"));
  assert.ok(box.disabled);
  assert.notEqual(local.getItem(key), "on");
  local.removeItem = remove;
  flush();
  const next = await page(t, { local });
  next.m.metric("playback", "started");
  next.flush();
  assert.ok(!next.events.some(e => !e.basic));
});

for (const cause of ["GPC", "DNT", "other tab"]) test(cause + " on cache restore discards a sleeping retry and suspended run", async t => {
  const later = globalThis.setTimeout;
  const retries = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) =>
    ms === 1500 ? (retries.push(fn), fn) : later(fn, ms, ...args));
  const local = store();
  const { m, events, session, flush } = await page(t, { local, status: 429 });
  const finish = m.begin("voice", "script");
  assert.ok(events.some(e => e.event === "run_started"));
  assert.ok(session.getItem("td-run-v1"));
  const transition = type => window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
  // Hide before the refusal settles so the retry is scheduled after the hide flush.
  transition("pagehide");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(retries.length);
  events.length = 0;

  if (cause === "GPC") navigator.globalPrivacyControl = true;
  if (cause === "DNT") navigator.doNotTrack = "1";
  if (cause === "other tab") otherTab(local)("basic", false);
  transition("pageshow");
  assert.equal(session.getItem(key), null);
  assert.equal(session.getItem("td-run-v1"), null);

  // Even a stale timer callback after reporting resumes must leave the old visit behind.
  navigator.globalPrivacyControl = false;
  navigator.doNotTrack = "0";
  if (cause === "other tab") otherTab(local)("basic", true);
  window.dispatchEvent(new Event("focus"));
  assert.equal(m.diagnosticSummary().reporting, "basic");
  for (const retry of retries) retry();
  await new Promise(resolve => setImmediate(resolve));
  finish("ready");
  flush();
  assert.deepEqual(events, []);
});
