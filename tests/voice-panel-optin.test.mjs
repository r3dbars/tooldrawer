import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/observability.js";

// Offline ChatGPT panel frame around the real metrics module. No request leaves
// the process: fetch is a recorder and every scenario gets a fresh module.
const ENDPOINT = "https://tooldrawer.app/api/events";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const LINKS = ["run", "workflow", "retry_of"];
const CALL_A = "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e";
const CALL_B = "1a2b3c4d-5e6f-4a7b-9c8d-7e6f5a4b3c2d";
const CALL_C = "2b3c4d5e-6f7a-4b8c-ad9e-0f1a2b3c4d5e";
const CALL_D = "3c4d5e6f-7a8b-4c9d-be0f-1a2b3c4d5e6f";
let instance = 0;

async function chatgptPanel(t) {
  const posts = [];
  const storageKeys = [];
  const feedback = new Set();
  const storage = () => {
    const data = new Map();
    return {
      getItem: k => (storageKeys.push(k), data.get(k) ?? null),
      setItem: (k, v) => (storageKeys.push(k), data.set(k, String(v))),
      removeItem: k => (storageKeys.push(k), data.delete(k)),
    };
  };
  const element = tag => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); } });
  const window = new EventTarget();
  const restore = [];
  for (const [key, value] of Object.entries({
    self: { origin: "https://tooldrawer-app.web-sandbox.oaiusercontent.com", crossOriginIsolated: false },
    window,
    innerWidth: 420,
    localStorage: storage(),
    sessionStorage: storage(),
    navigator: {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
      hardwareConcurrency: 10,
      maxTouchPoints: 0,
    },
    document: {
      createElement: element,
      querySelectorAll: selector => (selector === ".td-feedback" ? [...feedback] : []),
    },
    fetch: (url, init) => {
      posts.push({ url, init, events: JSON.parse(init.body) });
      return Promise.resolve(new Response(null, { status: 202 }));
    },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restore.push(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  // Flush pending timers into the recorder before the real fetch comes back.
  t.after(() => {
    flush();
    for (const undo of restore) undo();
  });

  const m = await import(`../src/ui/metrics.js?panel=${++instance}`);
  m.startMetrics("panel", true);
  const settings = element("details");
  m.offerPanelMetrics(settings);
  const [label] = settings.children;
  const box = label.children.find(node => node.type === "checkbox");
  assert.equal(box.checked, false, "a new ChatGPT panel starts without consent");
  const text = label.children.filter(node => typeof node === "string").join("");
  assert.match(text, /^ Share tool use,/);
  assert.match(text, /for this panel, and link the first run to the current chat request by a random ID\./);
  m.connected("ChatGPT", { downloadFile: {}, updateModelContext: { text: {} } });

  return {
    m,
    posts,
    storageKeys,
    flush,
    events: () => posts.flatMap(post => post.events),
    consent(on) {
      box.checked = on;
      box.onchange();
    },
    // What app.js renders after an opted-in result: a vote tied to that run.
    showFeedback() {
      const el = { remove: () => feedback.delete(el) };
      feedback.add(el);
      return { el, report: m.outcome("feedback", "voice"), shown: () => feedback.has(el) };
    },
  };
}

// Every ID an event carries stays inside the consent period that minted it.
function assertBoundaries({ events, posts, storageKeys }) {
  const all = events();
  assert.ok(all.length, "the scenario reported something");
  for (const e of all) assert.ok(validEvent(e), `collector accepts ${e.event}/${e.action}`);
  for (const post of posts) {
    assert.equal(post.url, ENDPOINT);
    assert.equal(post.init.credentials, "omit");
    assert.equal(post.init.referrerPolicy, "no-referrer");
    assert.equal(post.init.redirect, "error");
    assert.ok(post.events.length <= 8);
  }
  assert.deepEqual(storageKeys, [], "panel consent and visit never touch web storage");
  assert.equal(new Set(all.map(e => e.id)).size, all.length, "event IDs are unique");
  assert.ok(all.every(e => e.surface === "panel" && e.client === "openai" && UUID.test(e.visit)));

  const visits = [...new Set(all.map(e => e.visit))];
  const order = all.map(e => visits.indexOf(e.visit));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "an old visit never reports after a new one starts");

  const started = new Map();
  for (const e of all.filter(e => e.event === "run_started")) {
    assert.ok(!started.has(e.run), "run IDs are not reused");
    started.set(e.run, e);
  }
  const finished = new Set();
  const calls = new Map();
  for (const e of all) {
    for (const link of LINKS) {
      if (e[link] === undefined) continue;
      assert.equal(started.get(e[link])?.visit, e.visit, `${e.event}.${link} names a run started in the same visit`);
    }
    if (e.event === "run_finished") {
      const start = started.get(e.run);
      assert.ok(start && !finished.has(e.run), "each finish pairs with one start");
      finished.add(e.run);
      for (const key of ["workflow", "retry_of", "call_id"]) assert.equal(e[key], start[key], `run_finished keeps ${key}`);
    }
    if (e.call_id !== undefined) {
      assert.ok(["host", "run_started", "run_finished"].includes(e.event));
      assert.equal(calls.get(e.call_id) ?? e.visit, e.visit, "a host call belongs to one visit");
      calls.set(e.call_id, e.visit);
    }
  }
  return visits;
}

test("ChatGPT: a Read Aloud result finished before opt-in stays unattributed after opt-in", async t => {
  const panel = await chatgptPanel(t);
  const { m, consent, flush, events, posts } = panel;
  m.opened("voice", "host");
  m.bindCall("voice", CALL_A);
  const finish = m.begin("voice", "script", { warm: false });
  const take = {};
  m.rememberArtifact(take);
  finish("ready", { audio_s: 4 });
  const heldPlayback = m.outcome("playback", "voice");
  heldPlayback("started", { player: "web_audio" });
  flush();
  assert.equal(m.reporting(), false);
  assert.equal(posts.length, 0, "nothing is sent before opt-in");

  consent(true);
  assert.equal(m.reporting(), true);
  heldPlayback("paused", { player: "web_audio" });
  finish("failed");
  m.restoreArtifact(take);
  m.outcome("playback", "voice")("resumed", { player: "web_audio", rate_pct: 100 });
  m.outcome("export", "voice")("requested");
  flush();

  const early = events();
  assert.deepEqual(early.map(e => `${e.event}/${e.action}`), ["page_viewed/panel", "host/connected", "tool_opened/host", "playback/resumed", "export/requested"]);
  assert.equal(early[2].tool, "voice", "reporting that starts after a tool opened names that tool once");
  assert.equal(early[0].tool, "voice", "the tool opened before consent labels the opt-in");
  assert.deepEqual([early[1].download, early[1].share], [true, true]);
  for (const e of early)
    for (const key of [...LINKS, "call_id"]) assert.equal(e[key], undefined, `${e.event}/${e.action} has no ${key} from before opt-in`);

  const next = m.begin("voice", "script", { warm: true });
  const fresh = {};
  m.rememberArtifact(fresh);
  next("ready", { audio_s: 2 });
  m.restoreArtifact(fresh);
  flush();
  const [run] = events().filter(e => e.event === "run_started");
  assert.equal(run.call_id, undefined, "a call bound before consent never attaches");
  assert.equal(run.workflow, run.run);
  assert.equal(events().find(e => e.event === "artifact").run, run.run);
  assert.equal(assertBoundaries(panel).length, 1);
});

test("ChatGPT: late opt-in during synthesis drops the in-flight run and binds only the next host call", async t => {
  const panel = await chatgptPanel(t);
  const { m, consent, flush, events } = panel;
  m.opened("voice", "host");
  const inFlight = m.begin("voice", "script", { warm: false });
  consent(true);
  m.bindCall("voice", CALL_A);
  const lateTake = {};
  m.rememberArtifact(lateTake);
  inFlight("ready", { audio_s: 3 });
  m.outcome("playback", "voice")("started", { player: "web_audio" });

  const first = m.begin("voice", "script", { warm: true });
  first("failed");
  m.begin("voice", "script", { warm: true, retry: true })("ready", { audio_s: 3 });
  m.restoreArtifact(lateTake);
  m.outcome("playback", "voice")("replayed", { player: "web_audio" });
  flush();

  const all = events();
  assert.equal(all[0].event, "page_viewed");
  const runs = all.filter(e => e.event === "run_started");
  const ends = all.filter(e => e.event === "run_finished");
  assert.equal(runs.length, 2, "the run started before consent is never reported");
  assert.deepEqual(ends.map(e => e.action), ["failed", "ready"]);
  assert.equal(runs[0].call_id, CALL_A);
  assert.equal(runs[1].call_id, undefined, "a host call attributes one run only");
  assert.equal(runs[1].retry_of, runs[0].run);
  assert.equal(runs[1].workflow, runs[0].run);
  const [before, after] = all.filter(e => e.event === "playback");
  assert.equal(before.run, undefined, "playback of the in-flight take has no run");
  assert.equal(all.some(e => e.event === "artifact"), false, "the in-flight take is not restorable as a run");
  assert.equal(after.run, undefined);
  assert.equal(assertBoundaries(panel).length, 1);
});

test("ChatGPT: revoking consent mid-run silences it, and opting in again starts unlinked IDs", async t => {
  const panel = await chatgptPanel(t);
  const { m, consent, flush, events, posts } = panel;
  m.opened("voice", "host");
  consent(true);
  m.bindCall("voice", CALL_A);
  const take = {};
  const ready = m.begin("voice", "script", { warm: false });
  m.rememberArtifact(take);
  ready("ready", { audio_s: 5 });
  const vote = panel.showFeedback();
  m.bindCall("voice", CALL_B);
  const midRun = m.begin("voice", "script", { warm: true });
  m.outcome("playback", "voice")("started", { player: "stream" });
  // The next host result is accepted while this synthesis is still running.
  m.bindCall("voice", CALL_C);
  const sentBefore = posts.length;

  consent(false);
  assert.equal(m.reporting(), false);
  assert.equal(vote.shown(), false, "revoking removes the result vote");
  vote.report("helpful");
  m.begin("voice", "script")("ready");
  flush();
  assert.equal(posts.length, sentBefore, "nothing is sent while consent is off");
  const firstVisit = events();
  assert.equal(firstVisit.some(e => e.event === "playback"), false, "unsent events are dropped on revoke");
  assert.equal(firstVisit.filter(e => e.event === "run_started").length, 2);
  assert.equal(firstVisit.filter(e => e.event === "run_finished").length, 1);

  consent(true);
  m.outcome("playback", "voice")("resumed", { player: "web_audio" });
  midRun("ready", { audio_s: 1 });
  vote.report("unhelpful");
  m.restoreArtifact(take);
  const again = m.begin("voice", "script", { warm: true });
  again("failed");
  m.bindCall("voice", CALL_D);
  m.begin("voice", "script", { warm: true, retry: true })("failed");
  // A quick off and on right after the failure is sent.
  flush();
  consent(false);
  consent(true);
  m.begin("voice", "script", { warm: true, retry: true })("ready", { audio_s: 1 });
  flush();

  const visits = assertBoundaries(panel);
  assert.equal(visits.length, 3);
  const [, second, third] = visits.map(visit => events().filter(e => e.visit === visit));
  assert.deepEqual(second.slice(0, 2).map(e => `${e.event}/${e.action}`), ["page_viewed/panel", "host/connected"]);
  assert.equal(second.some(e => ["feedback", "artifact"].includes(e.event)), false, "first-visit vote and take stay silent");
  const playback = second.find(e => e.event === "playback");
  assert.deepEqual([playback.run, playback.workflow], [undefined, undefined]);
  const [restarted, bound] = second.filter(e => e.event === "run_started");
  assert.equal(restarted.retry_of, undefined);
  assert.equal(restarted.call_id, undefined, "a call bound before revoke is dropped");
  assert.equal(restarted.workflow, restarted.run);
  assert.equal(bound.call_id, CALL_D);
  assert.equal(bound.retry_of, restarted.run, "retries still link within one visit");
  assert.deepEqual(second.filter(e => e.event === "run_finished").map(e => e.run), [restarted.run, bound.run],
    "the run that spanned the revoke never finishes");
  const [last] = third.filter(e => e.event === "run_started");
  assert.equal(last.retry_of, undefined, "a retry never links to a failure from before revoke");
  assert.equal(last.workflow, last.run);
  assert.equal(last.call_id, undefined);
});

// ChatGPT delivers the accepted Read Aloud result first. The person then goes
// home, opts in under Device & privacy, returns to Read Aloud and plays.
async function acceptedBeforeOptIn(t, call = CALL_A) {
  const panel = await chatgptPanel(t);
  panel.m.opened("voice", "host");
  panel.m.bindCall("voice", call, true);
  return panel;
}

function optInFromHome({ m, consent }) {
  m.opened("home", "library");
  consent(true);
  m.opened("voice", "switch");
}

function play({ m, flush, events }, id = "voice") {
  m.begin(id, "script", { warm: false })("ready", { audio_s: 2 });
  flush();
  return events().filter(e => e.event === "run_started").at(-1);
}

const sent = ({ posts }, call) => posts.some(post => JSON.stringify(post.events).includes(call));

test("ChatGPT: a Read Aloud result accepted before opt-in links only the first run after returning from home", async t => {
  const panel = await acceptedBeforeOptIn(t);
  const { m, consent, flush, events, posts } = panel;
  m.opened("home", "library");
  flush();
  assert.equal(posts.length, 0, "nothing is sent before opt-in");
  consent(true);
  m.opened("voice", "switch");
  const finish = m.begin("voice", "script", { warm: false });

  // run_started flushes at once and carries host/linked in the same request.
  const post = posts.at(-1);
  assert.deepEqual(post.events.slice(-2).map(e => `${e.event}/${e.action}`), ["host/linked", "run_started/script"]);
  const [linked, started] = post.events.slice(-2);
  assert.equal(linked.call_id, CALL_A);
  assert.equal(started.call_id, CALL_A);
  assert.equal(started.call_link, "late_detailed", "the start says it was linked late, after opt-in");
  assert.equal(linked.run, started.run);
  assert.equal(linked.tool, "voice");
  const [viewed] = events();
  assert.deepEqual(`${viewed.event}/${viewed.action}`, "page_viewed/panel");
  assert.deepEqual(Object.keys(linked).sort(), [...Object.keys(viewed), "call_id", "run"].sort(),
    "host/linked carries only the run and the random call ID");

  finish("ready", { audio_s: 4 });
  const again = play(panel);
  assert.notEqual(again.run, started.run);
  assert.equal(again.call_id, undefined, "only the first run after returning links");

  const all = events();
  assert.deepEqual(all.filter(e => e.event === "host").map(e => e.action), ["connected", "linked"],
    "the pre-consent host input and result are never replayed");
  assert.deepEqual(all.filter(e => e.call_id === CALL_A).map(e => `${e.event}/${e.run === started.run}`),
    ["host/true", "run_started/true", "run_finished/true"]);
  assert.equal(all.filter(e => JSON.stringify(e).includes(CALL_A)).length, 3);
  assert.equal(assertBoundaries(panel).length, 1);
});

test("ChatGPT: opting in while still on Read Aloud links the first run once", async t => {
  const panel = await acceptedBeforeOptIn(t);
  panel.consent(true);
  assert.equal(play(panel).call_id, CALL_A);
  assert.equal(play(panel).call_id, undefined);
  assert.equal(panel.events().filter(e => e.action === "linked").length, 1);
  assertBoundaries(panel);
});

// Each path ends opted in on Read Aloud, then plays. None may link the held call.
const optInFirst = ({ m, consent }) => (m.opened("home", "library"), consent(true));
for (const [name, path] of [
  ["a Read Aloud run before opt-in", p => (p.m.begin("voice", "script", { warm: false })("ready"), optInFromHome(p))],
  ["opting out and in again before playing", p => (optInFromHome(p), p.consent(false), p.consent(true))],
  ["opting out and in again on home", p => (optInFirst(p), p.consent(false), p.consent(true), p.m.opened("voice", "switch"))],
  ["a result accepted after an earlier opt-out", p => (
    p.consent(true), p.consent(false), p.m.bindCall("voice", CALL_A, true), optInFromHome(p))],
  ["switching to another tool before opt-in", p => (p.m.opened("redact", "switch"), optInFromHome(p))],
  ["switching to another tool after opt-in", p => (optInFirst(p), p.m.opened("redact", "switch"), p.m.opened("voice", "switch"))],
  ["a second trip home before opt-in", p => (p.m.opened("home", "library"), p.m.opened("voice", "switch"), optInFromHome(p))],
  ["a second trip home after opt-in", p => (optInFromHome(p), p.m.opened("home", "library"), p.m.opened("voice", "switch"))],
  ["explicit invalidation before opt-in", p => (p.m.bindCall(), optInFromHome(p))],
  ["explicit invalidation after opt-in", p => (optInFromHome(p), p.m.bindCall())],
  ["a newer call bound without acceptance", p => (p.m.bindCall("voice", CALL_B), optInFromHome(p))],
  ["acceptance that is not exactly true", p => (p.m.bindCall("voice", CALL_A, 1), optInFromHome(p))],
  ["a call ID that is not a random UUID", p => (p.m.bindCall("voice", "chat-request-1", true), optInFromHome(p))],
  ["a result bound while home is showing", p => (
    p.m.opened("home", "library"), p.m.bindCall("voice", CALL_A, true), p.consent(true), p.m.opened("voice", "switch"))],
]) {
  test(`ChatGPT: a held Read Aloud call does not link after ${name}`, async t => {
    const panel = await acceptedBeforeOptIn(t);
    path(panel);
    const run = play(panel);
    assert.ok(run, "a run is reported after opt-in");
    assert.equal(run.call_id, undefined);
    assert.equal(panel.events().some(e => e.action === "linked"), false);
    assert.equal(sent(panel, CALL_A), false, "the held call ID never leaves the panel");
    assertBoundaries(panel);
  });
}

test("ChatGPT: a held call never attaches to another tool's run", async t => {
  const panel = await chatgptPanel(t);
  panel.m.opened("redact", "host");
  panel.m.bindCall("redact", CALL_A, true);
  panel.consent(true);
  assert.equal(play(panel, "redact").call_id, undefined);
  assert.equal(sent(panel, CALL_A), false);
  assertBoundaries(panel);
});

for (const [elapsed, links] of [[1799999, true], [1800000, false], [-1, false]])
  test(`ChatGPT: a held Read Aloud call ${links ? "links" : "does not link"} ${elapsed} ms after it was accepted`, async t => {
    let now = Date.UTC(2026, 11, 14);
    t.mock.method(Date, "now", () => now);
    const panel = await acceptedBeforeOptIn(t);
    optInFromHome(panel);
    now += elapsed;
    assert.equal(play(panel).call_id, links ? CALL_A : undefined);
    assert.equal(sent(panel, CALL_A), links);
    assertBoundaries(panel);
  });

test("ChatGPT: a newer accepted result after opt-in links directly and replaces the held call", async t => {
  const panel = await acceptedBeforeOptIn(t);
  optInFromHome(panel);
  // What host-input does for the next accepted result: invalidate, then bind.
  panel.m.bindCall();
  panel.m.bindCall("voice", CALL_B, true);
  assert.equal(play(panel).call_id, CALL_B);
  assert.equal(panel.events().some(e => e.action === "linked"), false);
  assert.equal(sent(panel, CALL_A), false);
  assertBoundaries(panel);
});

test("ChatGPT: a call accepted after opt-in keeps direct-link semantics", async t => {
  const panel = await chatgptPanel(t);
  const { m, consent } = panel;
  m.opened("voice", "host");
  consent(true);
  m.bindCall("voice", CALL_A, true);
  assert.equal(play(panel).call_id, CALL_A);
  m.bindCall("voice", CALL_B, true);
  m.opened("home", "library");
  m.opened("voice", "switch");
  assert.equal(play(panel).call_id, undefined, "leaving Read Aloud still drops a direct link");
  assert.equal(panel.events().some(e => e.action === "linked"), false, "host/linked marks only held calls");
  assertBoundaries(panel);
});

test("collector accepts host/linked only as sent from a ChatGPT panel", async t => {
  const panel = await acceptedBeforeOptIn(t);
  optInFromHome(panel);
  play(panel);
  const linked = panel.events().find(e => e.action === "linked");
  assert.ok(validEvent(linked));
  for (const change of [{ call_id: undefined }, { run: undefined }, { tool: "redact" }, { surface: "web" }])
    assert.equal(validEvent({ ...linked, ...change }), false, JSON.stringify(change));
});
