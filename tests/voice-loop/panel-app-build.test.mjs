import test from "node:test";
import assert from "node:assert/strict";
import { verifyVoice, voiceArgs, voiceQuery } from "../../scripts/analytics/voice.mjs";

const SHA = "d".repeat(40), FROM = "2026-12-14T22:00:00Z", TO = "2026-12-14T22:10:00Z";
const BUILD = "3f9a1c0b7d2e", OTHER = "0c1d2e3f4a5b";
const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const visitor = uuid("11111111", 1), server = uuid("22222222", 1);
const runs = [uuid("44444444", 1), uuid("44444444", 2)];

// The query projection, in order. Exports saved before app_build stop at silent.
const LEGACY = ["uuid","timestamp","distinct_id","event","release","surface","client","tool","action","run",
  "call_id","outcome","$mcp_client_name","$mcp_tool_name","player","chunks","edited","reused","ms","audio_s",
  "warm","backend","silent"];
const CURRENT = [...LEGACY, "app_build"];

// A passing Nova recipe: one offer, then two takes in one visit with a save on the edit.
// build(take, event) gives app_build for a panel row; undefined leaves the key out.
function nova(build = (take, event) => ["td_run_started", "td_run_finished"].includes(event) ? BUILD : undefined) {
  const rows = [];
  const add = (event, props) => rows.push({uuid: uuid("00000000", rows.length + 1),
    timestamp: new Date(Date.parse(FROM) + 1000 * rows.length).toISOString(),
    distinct_id: visitor, event, release: SHA, tool: "voice", ...props});
  add("$mcp_tool_call", {distinct_id: server, surface: "mcp", $mcp_client_name: "openai",
    $mcp_tool_name: "read_aloud", call_id: uuid("33333333", 1), outcome: "panel_offered"});
  runs.forEach((run, take) => {
    const panel = (event, action, extra = {}) => {
      const b = build(take, event);
      add(event, {surface: "panel", client: "openai", run, action, ...extra, ...(b !== undefined && {app_build: b})});
    };
    panel("td_run_started", "script");
    panel("td_run_finished", "ready", {chunks: 2, reused: take, edited: take > 0, silent: false, audio_s: 6, ms: 420});
    panel("td_playback", "started", {ms: 500, player: "web_audio"});
    if (take) for (const action of ["requested", "host_confirmed"]) panel("td_export", action);
  });
  return rows;
}

const cell = v => v == null ? "(null)" : typeof v === "boolean" ? (v ? "True" : "False") : String(v);
const connector = (rows, projection) => ({results: ["<taxonomy_warnings>", "</taxonomy_warnings>",
  projection.join("|"), ...rows.map(r => projection.map(k => cell(r[k])).join("|"))].join("\n") + "\n"});
const hogql = (rows, projection) =>
  ({columns: projection, results: rows.map(r => projection.map(k => r[k] ?? null)), hasMore: false, offset: 0});
const verify = (input, opts) => verifyVoice(input, SHA, FROM, TO, "nova", opts);

test("the query projects app_build without filtering rows on it", () => {
  const query = voiceQuery(SHA, FROM, TO);
  assert.match(query, /properties\.`app_build` AS `app_build`/);
  // Filtering would hide a mixed export instead of failing it.
  assert.doesNotMatch(query, /app_build`? *(=|IN|!=)/);
});

test("a matching build on every start and finish passes in each export shape", () => {
  const rows = nova();
  for (const [label, input] of [["objects", rows], ["connector", connector(rows, CURRENT)],
    ["hogql", hogql(rows, CURRENT)]]) {
    const r = verify(input, {build: BUILD});
    assert.deepEqual(r.failed_checks, [], label);
    assert.equal(r.panel_checks_passed, true, label);
    assert.equal(r.build_required, BUILD, label);
    // Two starts and two finishes. Playback and export rows carry no build here and are not counted.
    assert.deepEqual(r.build_rows, {matched: 4, missing: 0, mismatched: 0}, label);
  }
});

test("without --build, current and older exports score exactly as before", () => {
  const current = nova(), legacy = nova(() => undefined);
  for (const [label, input] of [["current objects", current], ["current connector", connector(current, CURRENT)],
    ["current hogql", hogql(current, CURRENT)], ["legacy objects", legacy],
    ["legacy connector", connector(legacy, LEGACY)], ["legacy hogql", hogql(legacy, LEGACY)],
    ["mixed builds", nova((take, event) => event === "td_run_finished" ? [BUILD, OTHER][take] : undefined)]]) {
    const r = verify(input);
    assert.deepEqual(r.failed_checks, [], label);
    assert.equal(r.panel_checks_passed, true, label);
    assert.equal(r.build_required, null, label);
    assert.equal(r.build_rows, null, label);
  }
});

test("with --build, a missing or mixed app_build on any start or finish fails closed", () => {
  const only = (take0, event0, value) => (take, event) =>
    take === take0 && event === event0 ? value : ["td_run_started", "td_run_finished"].includes(event) ? BUILD : undefined;
  for (const [label, build, counts] of [
    ["one finish without app_build", only(1, "td_run_finished", undefined), [3, 1, 0]],
    ["one start reporting unknown", only(0, "td_run_started", "unknown"), [3, 1, 0]],
    ["one start with an empty build", only(1, "td_run_started", ""), [3, 1, 0]],
    ["a take whose start and finish disagree", only(0, "td_run_finished", OTHER), [3, 0, 1]],
    ["the edited take from another build", (take, event) => event.startsWith("td_run_") ? [BUILD, OTHER][take] : undefined, [2, 0, 2]],
    ["every run on another build", (take, event) => event.startsWith("td_run_") ? OTHER : undefined, [0, 0, 4]],
    ["the build in upper case", (take, event) => event.startsWith("td_run_") ? BUILD.toUpperCase() : undefined, [0, 0, 4]],
    ["no build anywhere", () => undefined, [0, 4, 0]],
  ]) {
    const rows = nova(build);
    for (const input of [rows, hogql(rows, CURRENT), connector(rows, CURRENT)]) {
      const r = verify(input, {build: BUILD});
      assert.equal(r.panel_checks_passed, false, label);
      assert.deepEqual(r.failed_checks, ["app_build"], label);
      const [matched, missing, mismatched] = counts;
      // The connector prints a missing value as (null), which reads the same as an absent key.
      assert.deepEqual(r.build_rows, {matched, missing, mismatched}, label);
    }
  }
});

test("an export whose header predates app_build cannot satisfy --build", () => {
  const legacy = nova(() => undefined);
  for (const input of [connector(legacy, LEGACY), hogql(legacy, LEGACY)])
    assert.throws(() => verify(input, {build: BUILD}), /no app_build column/);
});

test("malformed builds, and builds on the unscored inspect recipe, are refused", () => {
  for (const build of [BUILD.toUpperCase(), BUILD.slice(1), BUILD + "0", SHA, "unknown", "", 0x3f9a1c0b7d2e,
    "3f9a1c0b7d2g", " " + BUILD, [BUILD]])
    assert.throws(() => verify(nova(), {build}), /12 lowercase hex/, String(build));
  assert.throws(() => verifyVoice(nova(), SHA, FROM, TO, "inspect", {build: BUILD}), /require the nova, george or retry/);
  assert.equal(verifyVoice(nova(), SHA, FROM, TO, "inspect").panel_checks_passed, null);
});

test("the command line takes --build once with a value and never with --query", () => {
  const window = [SHA, FROM, TO];
  assert.deepEqual(voiceArgs(["nova", ...window, "--build", BUILD, "--controls"]),
    {mode: "nova", sha: SHA, from: FROM, to: TO, controls: true, build: BUILD, link: false});
  assert.deepEqual(voiceArgs(["--build", BUILD, "retry", ...window]),
    {mode: "retry", sha: SHA, from: FROM, to: TO, controls: false, build: BUILD, link: false});
  assert.deepEqual(voiceArgs(["nova", ...window]),
    {mode: "nova", sha: SHA, from: FROM, to: TO, controls: false, build: null, link: false});
  assert.deepEqual(voiceArgs(["--query", ...window]), {query: window});
  for (const argv of [["nova", ...window, "--build"], ["nova", ...window, "--build", "--controls"],
    ["nova", ...window, "--build", BUILD, "--build", BUILD], ["nova", ...window, "--build=" + BUILD],
    ["nova", ...window, "--build", BUILD.toUpperCase()], ["nova", ...window, "--build", SHA],
    ["--query", ...window, "--build", BUILD], ["nova", ...window, BUILD]])
    assert.throws(() => voiceArgs(argv), /Usage|12 lowercase hex/, argv.join(" "));
});

test("a restore alone is not a third attempt, but a stray playback still fails the recipe", () => {
  const rows = nova();
  const restored = {...rows[1], uuid:uuid("88888888", 1), run:uuid("88888888", 2),
    event:"td_artifact", action:"restored"};
  const r = verify([restored,...rows], {build:BUILD});
  assert.equal(r.standalone_restores, 1);
  assert.equal(r.panel_checks_passed, true);
  assert.equal(verify([{...restored,event:"td_playback",action:"started"},...rows]).panel_checks_passed, false);
});
