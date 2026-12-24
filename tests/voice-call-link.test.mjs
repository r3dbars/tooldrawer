import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { verifyVoice, voiceArgs } from "../scripts/analytics/voice.mjs";

const SHA = "e".repeat(40), FROM = "2026-12-14T23:00:00Z", TO = "2026-12-14T23:10:00Z";
const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const VISIT = uuid("11111111", 1), OTHER_VISIT = uuid("11111111", 2), SERVER = uuid("22222222", 1);
const CALL = uuid("33333333", 1), OTHER_CALL = uuid("33333333", 2);
const RUNS = [uuid("44444444", 1), uuid("44444444", 2)];
const ready = (chunks, reused) => ({chunks, reused, edited: reused > 0, silent: false, audio_s: 6, ms: 400});

// [second, event, action, take, props]. Each recipe's first take starts at second 10.
const STEPS = {
  nova: [[10, "run_started", "script", 0], [11, "run_finished", "ready", 0, ready(2, 0)],
    [12, "playback", "started", 0, {ms: 500, player: "web_audio"}],
    [30, "run_started", "script", 1], [31, "run_finished", "ready", 1, ready(2, 1)],
    [32, "playback", "started", 1, {ms: 300, player: "web_audio"}],
    [40, "export", "requested", 1], [45, "export", "host_confirmed", 1]],
  george: [[10, "run_started", "script", 0], [12, "run_finished", "ready", 0, ready(6, 0)],
    [13, "playback", "started", 0, {ms: 1700, player: "stream"}],
    [20, "export", "requested", 0], [22, "export", "host_confirmed", 0],
    [24, "export", "requested", 0], [26, "export", "declined", 0], [28, "action_taken", "copy_failed", 0],
    [40, "run_started", "script", 1], [41, "run_finished", "ready", 1, ready(6, 5)],
    [42, "playback", "started", 1, {ms: 400, player: "stream"}], [50, "host", "context_sent", 1]],
  // Retry's first take is cancelled before playback. It still carries the link.
  retry: [[10, "run_started", "script", 0], [11, "run_finished", "cancelled", 0, {ms: 1400, reused: 0}],
    [20, "run_started", "script", 1], [22, "playback", "started", 1, {ms: 1900, player: "stream"}],
    [25, "run_finished", "ready", 1, ready(6, 0)]],
};

// One read_aloud offer at second 5, then the recipe in one panel visit. route
// "linked" is a panel that opted in after the offer: host.linked arrives beside
// the linked take's start, with no host.result. route "result" had opted in
// first: host.result arrives at second 8. route null is an export without any
// link. take picks which run carries the call ID. patch(row) overrides fields.
function receipts(recipe, {route = "linked", take = 0, patch = () => ({}), extra = []} = {}) {
  const startAt = STEPS[recipe].find(([, e, , t]) => e === "run_started" && t === take)[0];
  const steps = [[5, "$mcp_tool_call", null, -1], ...STEPS[recipe], ...extra];
  if (route === "linked") steps.push([startAt, "host", "linked", take, {call_id: CALL}]);
  if (route === "result") steps.push([8, "host", "result", null, {call_id: CALL}]);
  const rows = steps.map(([s, event, action, t, props = {}], i) => {
    const base = {uuid: uuid("00000000", i + 1), timestamp: new Date(Date.parse(FROM) + s * 1000).toISOString(),
      release: SHA, tool: "voice"};
    const row = t === -1
      ? {...base, distinct_id: SERVER, event, surface: "mcp", $mcp_client_name: "openai",
        $mcp_tool_name: "read_aloud", outcome: "panel_offered", call_id: CALL}
      : {...base, distinct_id: VISIT, event: "td_" + event, action, surface: "panel", client: "openai",
        run: t === null ? null : RUNS[t], ...(route && t === take && event.startsWith("run_") && {call_id: CALL}),
        ...props};
    return {...row, ...patch(row)};
  });
  return rows.sort((x, y) => x.timestamp.localeCompare(y.timestamp));
}
const verify = (recipe, rows, opts = {link: true}) => verifyVoice(rows, SHA, FROM, TO, recipe, opts);
const is = (event, action) => row => row.event === "td_" + event && row.action === action;
const at = s => new Date(Date.parse(FROM) + s * 1000).toISOString();

// The query projection, in order, for the connector text and HogQL shapes.
const PROJECTION = ["uuid","timestamp","distinct_id","event","release","surface","client","tool","action","run",
  "call_id","outcome","$mcp_client_name","$mcp_tool_name","player","chunks","edited","reused","ms","audio_s",
  "warm","backend","silent","app_build"];
const cell = v => v == null ? "(null)" : typeof v === "boolean" ? (v ? "True" : "False") : String(v);
const connector = rows => ({results: [PROJECTION.join("|"),
  ...rows.map(r => PROJECTION.map(k => cell(r[k])).join("|"))].join("\n") + "\n"});
const hogql = rows => ({columns: PROJECTION, results: rows.map(r => PROJECTION.map(k => r[k] ?? null)),
  hasMore: false, offset: 0});

test("each recipe passes with a late-consent link or an opted-in result, in every export shape", () => {
  for (const recipe of Object.keys(STEPS)) for (const route of ["linked", "result"]) {
    const rows = receipts(recipe, {route});
    for (const input of [rows, connector(rows), hogql(rows)]) {
      const r = verify(recipe, input);
      const label = `${recipe} ${route}`;
      assert.deepEqual(r.failed_checks, [], label);
      assert.equal(r.panel_checks_passed, true, label);
      assert.equal(r.link_required, true, label);
      assert.deepEqual(r.link_rows, {offers: 1, results: +(route === "result"), linked: +(route === "linked"),
        starts: 1, finishes: 1}, label);
      // Counts only: no call, run or visit IDs reach the report.
      assert.doesNotMatch(JSON.stringify(r), /[a-f0-9]{8}-[a-f0-9]{4}-/, label);
    }
  }
});

test("without --require-link, linked and unlinked exports score as before", () => {
  for (const recipe of Object.keys(STEPS)) for (const route of ["linked", "result", null]) {
    const r = verify(recipe, receipts(recipe, {route}), {});
    assert.deepEqual(r.failed_checks, [], `${recipe} ${route}`);
    assert.equal(r.link_required, false);
    assert.equal(r.link_rows, null);
    assert.equal(r.runs.length, 2);
  }
});

test("a link that arrives just before its start stays out of the run", () => {
  // A split batch can stamp host.linked ahead of run_started. It must not
  // become the run's first event, or the run would read as incomplete.
  const rows = receipts("nova", {patch: row => is("host", "linked")(row) ? {timestamp: at(9.98)} : {}});
  for (const opts of [{}, {link: true}]) {
    const r = verify("nova", rows, opts);
    assert.deepEqual(r.failed_checks, [], JSON.stringify(opts));
    assert.equal(r.runs[0].time, at(10));
  }
  // A link alone, for a run that never started, is not a run either.
  const stray = receipts("nova", {extra: [[50, "host", "linked", 1, {run: uuid("44444444", 9), call_id: CALL}]]});
  assert.equal(verify("nova", stray, {}).runs.length, 2);
});

test("an export from before links existed cannot pass with --require-link", () => {
  for (const recipe of Object.keys(STEPS)) {
    const r = verify(recipe, receipts(recipe, {route: null}));
    assert.deepEqual(r.failed_checks, ["initial_link", "linked_first_take"], recipe);
    assert.deepEqual(r.link_rows, {offers: 1, results: 0, linked: 0, starts: 0, finishes: 0}, recipe);
  }
});

test("a missing, doubled, crossed or late hand-off fails the initial link", () => {
  const linked = is("host", "linked"), result = is("host", "result");
  const cases = [
    ["no hand-off at all", {}, rows => rows.filter(r => !linked(r))],
    ["a linked event and a backfilled result", {extra: [[8, "host", "result", null, {call_id: CALL}]]}],
    ["two linked events", {extra: [[10, "host", "linked", 0, {call_id: CALL}]]}],
    ["two results", {route: "result", extra: [[9, "host", "result", null, {call_id: CALL}]]}],
    ["a result for another call besides the link", {extra: [[8, "host", "result", null, {call_id: OTHER_CALL}]]}],
    ["link names the edited take", {patch: r => linked(r) ? {run: RUNS[1]} : {}}],
    ["link names another call", {patch: r => linked(r) ? {call_id: OTHER_CALL} : {}}],
    ["link from another visit", {patch: r => linked(r) ? {distinct_id: OTHER_VISIT} : {}}],
    ["link without a call ID", {patch: r => linked(r) ? {call_id: null} : {}}],
    ["link far from its start", {patch: r => linked(r) ? {timestamp: at(21)} : {}}],
    ["link before the offer", {patch: r => linked(r) ? {timestamp: at(4)} : {}}],
    ["result after the first start", {route: "result", patch: r => result(r) ? {timestamp: at(10.5)} : {}}],
    ["result before the offer", {route: "result", patch: r => result(r) ? {timestamp: at(4)} : {}}],
    ["result in another visit", {route: "result", patch: r => result(r) ? {distinct_id: OTHER_VISIT} : {}}],
    ["result for another call", {route: "result", patch: r => result(r) ? {call_id: OTHER_CALL} : {}}],
    ["first start without the call", {patch: r => is("run_started", "script")(r) && r.run === RUNS[0] ? {call_id: null} : {}}],
    ["edited start also linked", {patch: r => is("run_started", "script")(r) ? {call_id: CALL} : {}}],
    ["edited start carries another call", {patch: r => is("run_started", "script")(r) && r.run === RUNS[1]
      ? {call_id: OTHER_CALL} : {}}],
  ];
  for (const [label, options, edit = rows => rows] of cases) {
    const r = verify("nova", edit(receipts("nova", options)));
    assert.deepEqual(r.failed_checks, ["initial_link"], label);
    assert.equal(r.panel_checks_passed, false, label);
  }
});

test("the linked take needs its own matching finish, and Nova and George need it played", () => {
  const finish = (take, patch) => ({patch: r => r.event === "td_run_finished" && r.run === RUNS[take] ? patch : {}});
  for (const [label, recipe, options] of [
    ["first finish without the call", "nova", finish(0, {call_id: null})],
    ["first finish with another call", "george", finish(0, {call_id: OTHER_CALL})],
    ["edited finish also linked", "nova", finish(1, {call_id: CALL})],
    ["fresh retry finish also linked", "retry", finish(1, {call_id: CALL})],
  ]) assert.deepEqual(verify(recipe, receipts(recipe, options)).failed_checks, ["linked_first_take"], label);
  // A linked first take whose playback was blocked is not a successful initial trial.
  const blocked = verify("nova", receipts("nova", {patch: r => is("playback", "started")(r) && r.run === RUNS[0]
    ? {action: "blocked", ms: null} : {}}));
  assert.deepEqual(blocked.failed_checks, ["first_take", "linked_first_take"]);
});

test("only the first run gets the link, including Retry's cancelled first take", () => {
  for (const recipe of Object.keys(STEPS)) {
    const r = verify(recipe, receipts(recipe, {take: 1}));
    assert.ok(r.failed_checks.includes("initial_link"), recipe);
    assert.ok(r.failed_checks.includes("linked_first_take"), recipe);
  }
});

test("the link must come from the window's single offer, made before the first run", () => {
  const second = [[6, "$mcp_tool_call", null, -1]];
  const twice = verify("nova", receipts("nova", {extra: second}).map((r, i, rows) =>
    r.event === "$mcp_tool_call" && r !== rows.find(x => x.event === "$mcp_tool_call") ? {...r, call_id: OTHER_CALL} : r));
  assert.deepEqual(twice.failed_checks, ["one_offer_before_first_run", "initial_link", "linked_first_take"]);
  assert.equal(twice.link_rows.offers, 2);
  // Retry has no offer check of its own, so the link requirement adds one.
  const none = receipts("retry").filter(r => r.event !== "$mcp_tool_call");
  assert.deepEqual(verify("retry", none, {}).failed_checks, []);
  assert.deepEqual(verify("retry", none).failed_checks, ["initial_link", "linked_first_take"]);
  const late = receipts("retry", {patch: r => r.event === "$mcp_tool_call" ? {timestamp: at(10.5)} : {}});
  assert.deepEqual(verify("retry", late).failed_checks, ["initial_link"]);
});

test("--require-link is a strict, optional flag that the inspect recipe refuses", async () => {
  const window = [SHA, FROM, TO];
  assert.deepEqual(voiceArgs(["george", ...window, "--controls", "--require-link"]),
    {mode: "george", sha: SHA, from: FROM, to: TO, controls: true, build: null, link: true});
  assert.deepEqual(voiceArgs(["--require-link", "--build", "0123456789ab", "retry", ...window]),
    {mode: "retry", sha: SHA, from: FROM, to: TO, controls: false, build: "0123456789ab", link: true});
  for (const argv of [["nova", ...window, "--require-links"], ["nova", ...window, "--require-link=true"],
    ["nova", ...window, "--link"], ["--query", ...window, "--require-link"]])
    assert.throws(() => voiceArgs(argv), /Usage/, argv.join(" "));
  assert.throws(() => verify("inspect", receipts("nova")), /require the nova, george or retry/);
  assert.throws(() => verify("nova", receipts("nova"), {link: "yes"}), /link must be true or false/);

  const { spawnSync } = await import("node:child_process");
  const script = fileURLToPath(new URL("../scripts/analytics/voice.mjs", import.meta.url));
  const cli = (argv, rows) => spawnSync(process.execPath, [script, ...argv], {input: JSON.stringify(rows), encoding: "utf8"});
  const pass = cli(["nova", ...window, "--require-link"], receipts("nova"));
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(JSON.parse(pass.stdout).link_required, true);
  const unlinked = cli(["nova", ...window, "--require-link"], receipts("nova", {route: null}));
  assert.equal(unlinked.status, 1);
  assert.deepEqual(JSON.parse(unlinked.stdout).failed_checks, ["initial_link", "linked_first_take"]);
  const lenient = cli(["nova", ...window], receipts("nova", {route: null}));
  assert.equal(lenient.status, 0, lenient.stderr);
  assert.equal(JSON.parse(lenient.stdout).link_rows, null);
  assert.equal(cli(["inspect", ...window, "--require-link"], receipts("nova")).status, 2);
});
