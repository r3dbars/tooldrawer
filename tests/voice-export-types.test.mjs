// Offline check of how connector text from the weekly PostHog export becomes typed properties.
// The connector prints warnings, then a pipe-delimited header, then rows with "(null)" for
// missing values, "True"/"False" for booleans and "421.0" for whole numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { columns, connectorRows, normalizeProperties } from "../scripts/analytics/export.mjs";
import { MAX_EVENTS } from "../scripts/analytics/handoffs.mjs";

const warnings = "<taxonomy_warnings>\nProperty audio_s has mixed types\n</taxonomy_warnings>";
const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333"];
const line = (row, projection = columns) => projection.map(k => row[k] ?? "(null)").join("|");
const exported = (rows, projection = columns) =>
  [warnings, projection.join("|"), ...rows.map(r => line(r, projection))].join("\n") + "\n";

const finished = {uuid:ids[0], timestamp:"2026-12-14 20:00:01.000000+00:00", distinct_id:ids[1],
  event:"td_run_finished", release:"a".repeat(40), surface:"panel", client:"openai", tool:"voice",
  action:"ready", run:ids[2], chunks:"2.0", reused:"0", ms:"421.0", audio_s:"6.00", edited:"False",
  silent:"False", warm:"True", backend:"webgpu"};
const call = {uuid:ids[1], timestamp:"2026-12-14 20:00:00.000000+00:00", distinct_id:ids[2],
  event:"$mcp_tool_call", tool:"voice", $mcp_client_name:"openai", $mcp_tool_name:"read_aloud",
  $mcp_is_error:"FALSE", batch:"true", outcome:"panel_offered"};

test("connector rows keep every cell as text and turn (null) into null", () => {
  const rows = connectorRows(exported([finished, call]));
  assert.equal(rows.length, 2);
  assert.deepEqual(Object.keys(rows[0]), columns);
  assert.equal(rows[0].chunks, "2.0");
  assert.equal(rows[0].edited, "False");
  assert.equal(rows[0].player, null);
  assert.equal(rows[1].ms, null);
});

test("whole numbers ending in .0 become numbers and True/False become booleans", () => {
  const [run, mcp] = connectorRows(exported([finished, call])).map(normalizeProperties);
  assert.deepEqual(run, {release:"a".repeat(40), surface:"panel", client:"openai", tool:"voice",
    action:"ready", run:ids[2], chunks:2, reused:0, ms:421, audio_s:6, edited:false, silent:false,
    warm:true, backend:"webgpu"});
  assert.deepEqual(mcp, {tool:"voice", $mcp_client_name:"openai", $mcp_tool_name:"read_aloud",
    $mcp_is_error:false, batch:true, outcome:"panel_offered"});
});

test("missing values are dropped instead of becoming zero, false or empty", () => {
  const sparse = {uuid:ids[0], timestamp:finished.timestamp, distinct_id:ids[1], event:"td_playback",
    tool:"voice", action:"started"};
  const [row] = connectorRows(exported([sparse]));
  const p = normalizeProperties(row);
  assert.deepEqual(p, {tool:"voice", action:"started"});
  for (const key of ["ms", "chunks", "edited", "silent", "warm", "player", "$mcp_session_id"])
    assert.equal(Object.hasOwn(p, key), false, key);
});

test("only whole numbers and exact booleans in typed columns are converted", () => {
  const odd = {...finished, ms:"421.5", chunks:"-1", reused:"1e3", audio_s:"True", edited:"yes",
    warm:"1", silent:"tRuE", outcome:"True", player:"0.0"};
  const [p] = connectorRows(exported([odd])).map(normalizeProperties);
  assert.equal(p.ms, "421.5");
  assert.equal(p.chunks, "-1");
  assert.equal(p.reused, "1e3");
  assert.equal(p.audio_s, "True");
  assert.equal(p.edited, "yes");
  assert.equal(p.warm, "1");
  assert.equal(p.silent, true);
  assert.equal(p.outcome, "True");
  assert.equal(p.player, "0.0");
});

test("a caller's own projection parses only when the header matches it exactly", () => {
  const voice = ["uuid", "timestamp", "distinct_id", "event", "release", "surface", "client", "tool",
    "action", "run", "call_id", "outcome", "$mcp_client_name", "$mcp_tool_name", "player", "chunks",
    "edited", "reused", "ms", "audio_s", "warm", "backend", "silent"];
  const text = exported([finished], voice);
  assert.deepEqual(normalizeProperties(connectorRows(text, voice)[0]).ms, 421);
  assert.throws(() => connectorRows(text), /Invalid connector export/);
});

test("malformed projections and partial rows are rejected", () => {
  const good = exported([finished]);
  const header = columns.join("|");
  const swapped = [columns[1], columns[0], ...columns.slice(2)].join("|");
  for (const text of [
    line(finished),
    good.replace(header, swapped),
    good.replace(header, header + "|extra"),
    good.replace(header, header.replaceAll("|", " | ")),
    good.replace(header, columns.slice(0, -1).join("|")),
  ]) assert.throws(() => connectorRows(text), /Invalid connector export/);

  for (const text of [
    good.trimEnd().replace(/\|[^|]*$/, ""),
    good.trimEnd() + "|extra",
    good.trimEnd() + "\n\n" + line(call),
    good.trimEnd() + "\n...",
  ]) assert.throws(() => connectorRows(text), /Incomplete connector export/);

  assert.throws(() => connectorRows(header + "\n" + `${line(finished)}\n`.repeat(MAX_EVENTS + 1)),
    /Invalid connector export/);
  assert.equal(connectorRows(good.replaceAll("\n", "\r\n")).length, 1);
});
