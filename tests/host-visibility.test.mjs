import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  DATA, DOC, HOSTS, SURFACES, COLUMNS, STATUSES, SOURCES, CELL_HOST_APPS, HOST_FAMILY, SIM_CLIENTS, cellKey,
  classify, mergeColumn, applyRun, validate, emptyMatrix, render, spliceDoc, summary, runQuery, joinQuery, edgeQuery,
  simulate, packet, parseArgs, withOutcomeReply,
} from "../scripts/host-visibility.mjs";
import { HOST_APPS } from "../src/telemetry/vocab.js";
import { hostApp } from "../src/telemetry/host-app.js";
import { clientFamily } from "../src/worker/observability.js";
import { validQaRun } from "../src/telemetry/qa-run.js";

const matrix = JSON.parse(readFileSync(DATA, "utf8"));

test("the matrix has every cell and column, with statuses and sources from the enums", () => {
  assert.deepEqual(validate(matrix), []);
  assert.equal(Object.keys(matrix.cells).length, 12);
  for (const h of HOSTS) for (const s of SURFACES) {
    const cell = matrix.cells[cellKey(h, s)];
    assert.ok(cell, cellKey(h, s));
    assert.deepEqual(Object.keys(cell.columns).sort(), [...COLUMNS].sort());
    for (const c of COLUMNS) {
      const col = cell.columns[c];
      assert.ok(STATUSES.includes(col.status), `${h}/${s}.${c}`);
      assert.ok(SOURCES.includes(col.source), `${h}/${s}.${c}`);
      if (col.status === "seen" || col.status === "partial") {
        assert.ok(col.evidence.length, `${h}/${s}.${c} has evidence`);
        for (const ev of col.evidence) {
          assert.match(ev.date, /^\d{4}-\d{2}-\d{2}$/);
          assert.ok(validQaRun(ev.qa_run), `${h}/${s}.${c} qa_run`);
        }
      }
    }
  }
});

test("validate catches a missing cell, a bad status and undated evidence", () => {
  const m = structuredClone(matrix);
  delete m.cells["grok/phone"];
  m.cells["claude/web"].columns.panel = { status: "maybe", source: "real", reason: "x", evidence: [] };
  m.cells["codex/web"].columns.client = { status: "seen", source: "real", reason: "x", evidence: [{ qa_run: "Robin Example", source: "real", counts: {} }] };
  m.cells["chatgpt/web"].columns.client = { status: "partial", source: "real", reason: "x", evidence: [] };
  const errors = validate(m).join("\n");
  assert.match(errors, /grok\/phone: missing cell/);
  assert.match(errors, /claude\/web.panel: bad status maybe/);
  assert.match(errors, /codex\/web.client: evidence without a date/);
  assert.match(errors, /codex\/web.client: evidence without a valid qa_run/);
  assert.match(errors, /chatgpt\/web.client: partial without evidence/);
  assert.deepEqual(validate(emptyMatrix()), []);
});

test("host names match the host_app vocabulary and the server's client normalization", () => {
  for (const [key, labels] of Object.entries(CELL_HOST_APPS)) for (const l of labels) assert.ok(HOST_APPS.includes(l), key + " " + l);
  // Every chat host label in the vocabulary belongs to exactly one host's cells.
  for (const l of HOST_APPS.filter(l => /^(claude|chatgpt|grok|codex)/.test(l)))
    assert.ok(Object.values(CELL_HOST_APPS).flat().includes(l), l);
  const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
  const electron = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/1.0 Chrome/130 Electron/33 Safari/537.36";
  const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
  const cases = [
    [{ clientName: "claude", ua: chrome, embedded: true }, "claude/web"],
    [{ clientName: "claude", ua: electron, embedded: true }, "claude/desktop"],
    [{ clientName: "claude", ua: ios, embedded: true }, "claude/phone"],
    [{ origin: "https://x.web-sandbox.oaiusercontent.com", ua: chrome, embedded: true }, "chatgpt/web"],
    [{ clientName: "chatgpt", ua: "Mozilla/5.0 (Macintosh) ChatGPT/1.2025", embedded: true }, "chatgpt/desktop"],
    [{ clientName: "openai", ua: ios, embedded: true }, "chatgpt/phone"],
    [{ protocol: "sand-mcp-app:", embedded: true }, "grok/web"],
    [{ clientName: "codex", embedded: true }, "codex/desktop"],
  ];
  for (const [input, cell] of cases) assert.ok(CELL_HOST_APPS[cell].includes(hostApp(input)), cell);
  // The family each host's MCP client name lands in, through the same function the Worker uses.
  const names = { claude: ["claude-ai", "claude-code", "claude-desktop"], chatgpt: ["openai-mcp", "chatgpt"], grok: ["grok"], codex: ["codex-mcp-client"] };
  for (const h of HOSTS) {
    for (const n of names[h]) assert.equal(clientFamily(n), HOST_FAMILY[h], n);
    assert.equal(clientFamily(SIM_CLIENTS[h].name), HOST_FAMILY[h], "simulated " + h);
  }
});

test("the doc table is generated from the JSON", () => {
  const doc = readFileSync(DOC, "utf8");
  assert.equal(doc, spliceDoc(doc, render(matrix)), "run npm run host:visibility -- --render");
  for (const f of ["docs/telemetry.md", "docs/host-acceptance.md"]) assert.ok(readFileSync(f, "utf8").includes("host-visibility.md"), f + " links the matrix");
  const t = summary(matrix);
  assert.equal(t.real + t.simulated + t.untested, 48);
});

// Synthetic events, keyed like the run query's columns.
const row = (event, n = 1, extra = {}) => ({ event, n, ...extra });
const init = (client, extra = {}) => row("$mcp_initialize", 1, { client, evidence: "reported", client_version: "2.1", http: "claude", ...extra });
const card = (host_app, platform, list) => list.map(([event, action, extra]) => row(event, 1, { host_app, platform, action, ...extra }));

test("a detailed Claude web run fills all four columns as seen", () => {
  const rows = [
    init("claude"),
    row("$mcp_tool_call", 2, { client: "claude", evidence: "reported", http: "claude", outcome: "panel_offered", has_call: true }),
    ...card("claude_web", "mac", [
      ["td_panel", "mount"], ["td_panel", "mode", { mode: "full" }], ["td_panel", "handshake_ok"], ["td_panel", "ticket", { on: "true" }],
      ["td_capability", "snapshot"], ["td_host", "connected", { share: "true" }], ["td_host", "context_sent"],
      ["td_run_started", "sample", { has_call: true }], ["td_run_started", "script", { has_call: true }],
    ]),
  ];
  const join = [{ host_app: "claude_web", platform: "mac", client: "claude", http: "claude", evidence: "reported", client_version: "2.1", with_call: 2, joined: 2 }];
  const r = classify({ rows, join }, { host: "claude", surface: "web" });
  assert.deepEqual(COLUMNS.map(c => r[c].status), ["seen", "seen", "seen", "seen"]);
  assert.equal(r.panel.labels.opaque, "no");
  assert.deepEqual(r.client.labels.version, ["2.1"]);
  // The same run says nothing about another surface.
  const other = classify({ rows, join }, { host: "claude", surface: "phone" });
  assert.equal(other.panel.status, "not_seen");
  assert.equal(other.call_join.status, "partial");
});

test("basic-only, hinted, partial-join and empty runs get the right statuses", () => {
  // ChatGPT phone, basic only: no share flag, no echo of the session, one run without a match.
  const rows = [
    row("$mcp_tool_call", 2, { client: "openai", evidence: "hint", http: "openai", outcome: "panel_offered", has_call: true }),
    ...card("chatgpt_ios", "ios", [["td_panel", "mount"], ["td_panel", "handshake_ok"], ["td_host", "connected"], ["td_run_started", "sample", { has_call: true }]]),
  ];
  const join = [{ host_app: "chatgpt_ios", platform: "ios", client: "openai", evidence: "hint", with_call: 2, joined: 1 }];
  const r = classify({ rows, join }, { host: "chatgpt", surface: "phone" });
  assert.equal(r.client.status, "partial");
  assert.match(r.client.reason, /hinted/);
  assert.equal(r.panel.status, "seen");
  assert.equal(r.outcome.status, "not_seen");
  assert.match(r.outcome.reason, /detailed-only/);
  assert.equal(r.call_join.status, "partial");
  assert.equal(r.call_join.reason, "1 of 2 runs joined");

  // A panel offered but never reported, and a host that refuses model context.
  const silent = classify({ rows: [init("grok", { http: "node" }), row("$mcp_tool_call", 1, { client: "grok", evidence: "reported", outcome: "panel_offered", has_call: true })] },
    { host: "grok", surface: "web" });
  assert.deepEqual(COLUMNS.map(c => silent[c].status), ["partial", "not_seen", "untested", "partial"]);
  const refused = classify({ rows: card("grok", "mac", [["td_panel", "mount"], ["td_panel", "mode", { mode: "restricted" }], ["td_panel", "handshake_timeout"], ["td_host", "connected", { share: "false" }], ["td_run_started", "sample"]]) },
    { host: "grok", surface: "desktop" });
  assert.equal(refused.panel.status, "partial");
  assert.equal(refused.panel.labels.opaque, "yes");
  assert.equal(refused.outcome.status, "not_seen");
  assert.match(refused.outcome.reason, /does not offer/);
  assert.equal(refused.call_join.status, "not_seen");
  // Grok cells split by platform: a desktop card is not phone evidence.
  assert.equal(classify({ rows: card("grok", "mac", [["td_panel", "mount"]]) }, { host: "grok", surface: "phone" }).panel.status, "untested");

  // Nothing at all, and events only from another host.
  assert.deepEqual(COLUMNS.map(c => classify({}, { host: "codex", surface: "web" })[c].status), ["untested", "untested", "untested", "untested"]);
  assert.equal(classify({ rows: [init("claude")] }, { host: "codex", surface: "desktop" }).client.status, "not_seen");
});

test("the owner's next-turn check fills the outcome column only as far as it goes", () => {
  const basic = classify({ rows: card("claude_ios", "ios", [["td_panel", "handshake_ok"], ["td_host", "connected"]]) }, { host: "claude", surface: "phone" });
  assert.equal(basic.outcome.status, "not_seen");
  const yes = withOutcomeReply(basic, "yes").outcome;
  assert.equal(yes.status, "partial");
  assert.equal(yes.labels.model_reply, "yes");
  assert.match(yes.reason, /next turn; basic diagnostics only/);
  assert.equal(withOutcomeReply(basic, "no").outcome.status, "not_seen");
  assert.equal(withOutcomeReply(basic, undefined), basic);
  assert.match(withOutcomeReply(classify({}, { host: "grok", surface: "phone" }), "yes").outcome.reason, /no panel telemetry$/);
  assert.throws(() => withOutcomeReply(basic, "maybe"));
});

test("merging keeps real evidence, ignores untested results and caps history", () => {
  const real = { status: "seen", reason: "r", counts: { a: 1 } };
  const prev = mergeColumn(undefined, real, { source: "real", date: "2026-12-18", qa_run: "a1b2c3d4e5" });
  assert.equal(prev.status, "seen");
  assert.equal(mergeColumn(prev, { status: "partial", reason: "s", counts: {} }, { source: "simulated", date: "2026-12-19", qa_run: "b1b2c3d4e5" }), prev);
  assert.equal(mergeColumn(prev, { status: "untested", reason: "", counts: {} }, { source: "real", date: "2026-12-19", qa_run: "b1b2c3d4e5" }), prev);
  const sim = mergeColumn(undefined, { status: "seen", reason: "x", counts: {} }, { source: "simulated", date: "2026-12-19", qa_run: "b1b2c3d4e5" });
  assert.equal(sim.status, "partial", "simulated never reads as seen");
  assert.match(sim.reason, /^simulated: /);
  let col;
  for (let i = 0; i < 8; i++) col = mergeColumn(col, real, { source: "real", date: "2026-12-18", qa_run: "a1b2c3d4e" + i });
  assert.equal(col.evidence.length, 5);
  assert.equal(col.evidence[0].qa_run, "a1b2c3d4e7");

  // A simulated run touches the client column only; a related client gets its own row.
  const r = classify({ rows: [init("codex", { http: "other" }), row("$mcp_tool_call", 1, { client: "codex", evidence: "reported", outcome: "panel_offered", has_call: true })] },
    { host: "codex", surface: "desktop" });
  const m = applyRun(emptyMatrix(), { host: "codex", surface: "desktop", source: "simulated", date: "2026-12-18", qa_run: "a1b2c3d4e5-simcodex", result: r });
  assert.equal(m.cells["codex/desktop"].columns.client.status, "partial");
  assert.equal(m.cells["codex/desktop"].columns.panel.status, "untested");
  assert.equal(m.cells["codex/desktop"].columns.call_join.status, "untested");
  const rel = applyRun(emptyMatrix(), { host: "codex", related: "codex-cli", note: "codex exec", source: "real", date: "2026-12-18", qa_run: "a1b2c3d4e5", result: r });
  assert.equal(rel.related[0].columns.call_join.status, "partial");
  assert.equal(summary(rel).untested, 48);
  assert.deepEqual(validate(m), []);
  assert.deepEqual(validate(rel), []);
});

test("queries take only a valid run id and return labels and counts", () => {
  for (const q of [runQuery, joinQuery, edgeQuery]) assert.throws(() => q("x' OR 1=1 --"), /Invalid QA run/);
  assert.throws(() => runQuery("a1b2c3d4e5", { since: "yesterday" }), /--since/);
  assert.match(runQuery("a1b2c3d4e5", { since: "2026-12-18T19:36Z" }), /timestamp >= toDateTime\('2026-12-18 19:36:00'\)/);
  assert.match(joinQuery("a1b2c3d4e5", { since: "2026-12-18T19:36Z", until: "2026-12-18T19:50:30Z" }),
    /timestamp >= toDateTime\('2026-12-18 19:36:00'\) AND timestamp < toDateTime\('2026-12-18 19:50:30'\)/);
  assert.throws(() => runQuery("a1b2c3d4e5", { until: "now" }), /--until/);
  const sql = runQuery("a1b2c3d4e5") + joinQuery("a1b2c3d4e5");
  assert.doesNotMatch(sql, /SELECT[^]*\b(uuid|distinct_id|err_msg|\$session_id)\b/, "no ids or messages are selected");
  assert.match(edgeQuery("a1b2c3d4e5"), /blob11 = 'a1b2c3d4e5'/);
  assert.deepEqual(parseArgs(["--qa-run", "a1b2c3d4e5", "--host", "grok", "--surface", "web", "--dry-run"]),
    { run: "a1b2c3d4e5", host: "grok", surface: "web", dry_run: true });
  assert.throws(() => parseArgs(["--bogus"]));
});

test("a simulated session sends the audit marks and the copied client name, nothing else", async () => {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const id = JSON.parse(init.body).id;
    const result = id === 2 ? { tools: [{ name: "open_tool" }] } : id === 3 ? { _meta: { "tooldrawer/call": "00000000-0000-4000-8000-000000000000" } } : {};
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "mcp-session-id": "s1" } });
  };
  const r = await simulate("chatgpt", { base: "https://example.test/mcp", run: "a1b2c3d4e5-simchatgpt", fetch });
  assert.deepEqual(r.steps, [["initialize", 200, true], ["tools/list", 200, 1], ["tools/call", 200, true]]);
  assert.equal(sent.length, 4);
  for (const s of sent) {
    assert.equal(s.headers["X-ToolDrawer-Probe"], "audit");
    assert.equal(s.headers["X-ToolDrawer-QA-Run"], "a1b2c3d4e5-simchatgpt");
    assert.equal(s.headers["User-Agent"], SIM_CLIENTS.chatgpt.ua);
  }
  assert.equal(sent[0].body.params.clientInfo.name, "openai-mcp");
  assert.equal(sent[1].headers["Mcp-Session-Id"], "s1");
  assert.deepEqual(sent[3].body.params, { name: "open_tool", arguments: { tool_id: "voice" } });
});

test("the owner packet gives one audit connector per host and the refresh command per surface", () => {
  let i = 0;
  const text = packet({ run: () => "a1b2c3d4e" + i++, now: new Date("2026-12-18T20:00:00Z") });
  assert.equal((text.match(/td_probe=audit&td_qa_run=a1b2c3d4e\d/g) || []).length, 4);
  for (const h of HOSTS) for (const s of SURFACES)
    assert.match(text, new RegExp(`--host ${h} --surface ${s} --since`), h + " " + s);
  assert.doesNotMatch(text, /@|\.com\/[a-z]+\/[a-z0-9]{20,}/i, "no addresses or account links");
});
