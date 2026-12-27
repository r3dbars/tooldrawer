// The per-channel report works offline: it reads a saved response, or prints
// the HogQL it would run when no PostHog key is available.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COLUMNS, LABEL, WEBSITE_TOOLS, channelRows, channelsQuery, main, parseArgs, report, summarize, websiteToolRuns,
} from "../scripts/analytics/channels.mjs";
import { ADOPTION_SQL } from "../scripts/posthog-scope.mjs";
import { websiteApps } from "../src/website.js";
import { DATASETS } from "../scripts/telemetry-pull.mjs";

const FIXTURE = new URL("./fixtures/telemetry/channels-response.json", import.meta.url);
const fixture = () => readFileSync(FIXTURE, "utf8");

test("the query reads only fixed-label properties, excludes test traffic and returns only counts", () => {
  const sql = channelsQuery();
  const read = new Set([...sql.matchAll(/properties\.(\$?[a-z_]+)/g)].map(m => m[1]));
  const allowed = new Set(["$mcp_client_name", "$mcp_session_id", "host_app", "agent", "tool", "outcome_category", "action", "ok",
    "surface", "via", "ref_cat", "release", "audit_release", "debug"]);
  for (const p of read) assert.ok(allowed.has(p), "unexpected property " + p);
  assert.doesNotMatch(sql, /err_msg|\$mcp_error_message|arg_|call_id|query|chars|\$ip|\$referrer|\$current_url|\$pathname/);
  // Both the event rows and the entry labels apply the shared test-traffic filter.
  assert.equal(sql.split(ADOPTION_SQL).length - 1, 2);
  // The outer select returns the eight fixed columns; IDs are only counted.
  const outer = sql.slice(0, sql.indexOf("FROM ("));
  assert.match(outer, /count\(DISTINCT ev\.unit\) AS units/);
  assert.doesNotMatch(outer.replace("count(DISTINCT ev.unit)", ""), /\bunit\b|distinct_id|uuid/);
  for (const c of COLUMNS) assert.match(outer, new RegExp(`AS ${c}\\b`), c);
  // Two windows of seven complete days.
  assert.match(sql, /INTERVAL 14 DAY AND timestamp < toStartOfDay\(now\(\)\)/);
  assert.match(sql, /INTERVAL 7 DAY, 'current', 'prior'/);
});

test("the report reads the saved fixture, drops rows with free text and breaks out the eight website tools", () => {
  const { rows, rejected } = channelRows(fixture());
  assert.equal(rejected, 2);
  for (const r of rows) for (const k of ["win", "source", "via", "ref_cat", "client", "tool", "stage"]) assert.match(r[k], LABEL);
  const out = report(rows, { rejected });
  assert.doesNotMatch(out, /example\.test|Avery|Quill/);
  assert.match(out, /Dropped 2 rows/);

  const web = summarize(rows, { source: "web" });
  const glama = web.find(r => r.channel === "via glama");
  assert.deepEqual([glama.current.visit, glama.prior.visit, glama.current.run_finished], [40, 24, 11]);
  assert.equal(glama.finished_pct, 28);
  // A via wins over the referrer; --by ref_cat folds the glama visits into mcp_dir.
  assert.ok(web.some(r => r.channel === "ref search") && !web.some(r => r.channel === "ref mcp_dir"));
  const byRef = summarize(rows, { source: "web", by: "ref_cat" });
  assert.equal(byRef.find(r => r.channel === "ref mcp_dir").current.visit, 40);
  assert.equal(summarize(rows, { source: "web", by: "via" }).find(r => r.channel === "via none").current.visit, 860);

  // Clients for every other source, never added across sources.
  const all = summarize(rows);
  assert.deepEqual(all.filter(r => r.source === "mcp").map(r => r.channel), ["claude-code", "chatgpt"]);
  assert.deepEqual(all.filter(r => r.source === "cli").map(r => r.channel), ["terminal", "codex"]);
  assert.ok(all.some(r => r.source === "card" && r.channel === "claude_web" && r.current.export === 11));

  // Every website tool appears for every website channel, zero when silent.
  assert.deepEqual(WEBSITE_TOOLS, Object.keys(websiteApps));
  assert.ok(WEBSITE_TOOLS.length >= 11);
  const tools = websiteToolRuns(rows);
  for (const channel of web.map(r => r.channel))
    assert.deepEqual(tools.filter(r => r.channel === channel).map(r => r.tool), WEBSITE_TOOLS, channel);
  const voice = tools.find(r => r.channel === "via glama" && r.tool === "voice");
  assert.deepEqual([voice.current.run_started, voice.current.run_finished, voice.current.export], [7, 5, 3]);
  assert.equal(tools.find(r => r.channel === "via glama" && r.tool === "upscale").current.run_started, 0);
  for (const id of WEBSITE_TOOLS) assert.match(out, new RegExp(`\\b${id}\\b`));
});

test("the reader accepts connector text and refuses a paged or cut-off response", () => {
  const text = "note\n" + COLUMNS.join("|") + "\ncurrent|web|hn|social|all|voice|run_finished|4\n";
  assert.deepEqual(channelRows(text).rows,
    [{ win: "current", source: "web", via: "hn", ref_cat: "social", client: "all", tool: "voice", stage: "run_finished", units: 4 }]);
  assert.throws(() => channelRows({ columns: COLUMNS, results: [], hasMore: true }), /another page/);
  assert.throws(() => channelRows("no header"), /header/);
  assert.throws(() => channelRows({ type: "server_error" }), /No rows in this file/);
  // An unknown via or referrer category never becomes a channel.
  for (const bad of [["current", "web", "someone-else", "search", "all", "all", "visit", 1],
    ["current", "web", "none", "www-google-com", "all", "all", "visit", 1], ["later", "web", "none", "search", "all", "all", "visit", 1]])
    assert.equal(channelRows({ columns: COLUMNS, results: [bad] }).rejected, 1, JSON.stringify(bad));
  assert.throws(() => parseArgs(["--by", "host"]));
  assert.throws(() => parseArgs(["--source", "email"]));
});

test("channel reports keep label-shaped content, malformed JSON and file paths out of output", async () => {
  const row = { win: "current", source: "mcp", via: "none", ref_cat: "none", client: "claude-code",
    tool: "voice", stage: "run_started", units: 1 };
  const changes = [
    { client: "canary_notes" }, { tool: "canary_notes" }, { client: ["claude-code"] }, { tool: ["voice"] },
    { source: "cli", client: "canary_notes" }, { source: "card", client: "canary_notes" },
  ];
  const result = channelRows([row, ...changes.map(change => ({ ...row, ...change }))]);
  assert.deepEqual(result, { rows: [row], rejected: changes.length });
  assert.throws(() => channelRows('{"canary_notes":broken}'), err => !err.message.includes("canary"));
  await assert.rejects(main([FIXTURE.pathname + ".canary"]), err =>
    err.message === "Could not read the saved channel report.");
  const sql = channelsQuery();
  for (const prop of ["host_app", "$mcp_client_name", "agent", "tool"])
    assert.ok(sql.includes("toString(properties." + prop + ") IN ("), prop);
});

test("without a PostHog key it prints the HogQL it would run; with a saved file it needs no key", async () => {
  const lines = [];
  const code = await main([], { env: {}, platform: "linux", log: l => lines.push(l),
    fetch: () => { throw new Error("no network in tests"); } });
  assert.equal(code, 0);
  const text = lines.join("\n");
  assert.match(text, /No PostHog key/);
  assert.ok(text.includes(channelsQuery()));

  const out = [];
  assert.equal(await main([FIXTURE.pathname], { env: {}, log: l => out.push(l) }), 0);
  assert.match(out.join("\n"), /via glama/);
  const json = [];
  await main([FIXTURE.pathname, "--json"], { log: l => json.push(l) });
  const parsed = JSON.parse(json.join(""));
  assert.equal(parsed.rejected, 2);
  assert.ok(parsed.website_tools.length >= WEBSITE_TOOLS.length);
});

test("telemetry:pull knows the channels dataset", () => {
  assert.equal(DATASETS.channels.source, "posthog");
  assert.equal(DATASETS.channels.sql(), channelsQuery());
});
