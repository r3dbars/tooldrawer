import { TOOL_IDS } from "./journeys.mjs";
import { eventSchema } from "../../src/worker/observability.js";

// Aggregate the MCP hand-off funnel from exported PostHog events:
// panel offered by the server -> host.result in the panel with the same call_id
// -> run_started bound to that call_id -> run_finished -> export or host context.
// A Voice panel that opts in after the result reports no host.result. Its first
// run then arrives with host.linked naming the call and that run; that stands in
// for the result only beside that exact run, never alongside a host.result.
// Output holds counts only. Any join that is ambiguous, out of order or across
// tools is dropped and counted under `dropped`, never guessed.

// The MCP protocol distinguishes individual clients within host families.
const mcpClients = new Set([...eventSchema.options.client, "claude-code", "claude-desktop",
  "chatgpt", "github-copilot", "vscode", "windsurf"]);
export const mcpClient = name => mcpClients.has(name) ? name : "unknown";

export const MAX_EVENTS = 200_000;
const ENDINGS = ["ready", "empty", "cancelled", "failed", "timeout", "blocked", "step_complete"];
const EXPORTS = ["requested", "browser_started", "host_confirmed", "unconfirmed", "declined", "failed", "timeout", "unsupported"];
const CONTEXT = ["context_sent", "context_failed"];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const toolId = /^[a-z0-9_-]{1,64}$/;
const LINK_TOOLS = new Set(["voice"]);
// host.linked is queued with its run_started; a split or retried batch can land apart.
export const LINK_SKEW_MS = 10_000;

const str = (v, re) => (typeof v === "string" && re.test(v) ? v : undefined);

function normalize(e) {
  if (!e || typeof e !== "object" || typeof e.event !== "string") return;
  const p = e.properties && typeof e.properties === "object" ? e.properties : {};
  const t = Date.parse(e.timestamp);
  if (!Number.isFinite(t)) return;
  return {
    event: e.event.replace(/^td_/, ""),
    t,
    visit: str(e.distinct_id ?? p.distinct_id, uuid),
    action: typeof p.action === "string" ? p.action : undefined,
    outcome: typeof p.outcome === "string" ? p.outcome : undefined,
    tool: str(p.tool, toolId),
    client: mcpClient(p.$mcp_client_name),
    call: str(p.call_id, uuid),
    run: str(p.run, uuid),
    workflow: str(p.workflow, uuid),
    uuid: str(e.uuid, uuid),
  };
}

function bump(obj, key, n = 1) {
  if (n) obj[key] = (obj[key] || 0) + n;
}

// Group by key; keys seen more than once are returned in `dupes`.
function unique(list, key) {
  const one = new Map(), dupes = new Set();
  for (const e of list) {
    const k = key(e);
    if (!k) continue;
    if (one.has(k)) dupes.add(k);
    else one.set(k, e);
  }
  for (const k of dupes) one.delete(k);
  return { one, dupes };
}

export function handoffs(events) {
  const out = {
    events: 0,
    skipped: 0,
    truncated: false,
    offered: 0,
    result: 0,
    linked: 0,
    run_started: 0,
    ended: 0,
    endings: Object.fromEntries(ENDINGS.map((k) => [k, 0])),
    exported: 0,
    exports: Object.fromEntries(EXPORTS.map((k) => [k, 0])),
    context: 0,
    contexts: Object.fromEntries(CONTEXT.map((k) => [k, 0])),
    dropped: {},
    by_client_tool: [],
  };
  if (!Array.isArray(events)) return out;
  const list = [];
  const seen = new Set();
  for (const raw of events) {
    if (out.events >= MAX_EVENTS) {
      out.truncated = true;
      return out;
    }
    out.events++;
    const e = normalize(raw);
    if (!e || (e.uuid && seen.has(e.uuid))) {
      out.skipped++;
      continue;
    }
    if (e.uuid) seen.add(e.uuid);
    list.push(e);
  }

  const offers = unique(
    list.filter((e) => e.event === "$mcp_tool_call" && e.outcome === "panel_offered" && e.tool),
    (e) => e.call,
  );
  bump(out.dropped, "offer_duplicate_call", offers.dupes.size);

  const results = unique(
    list.filter((e) => e.event === "host" && e.action === "result" && e.visit && e.tool),
    (e) => e.call,
  );
  bump(out.dropped, "result_duplicate_call", results.dupes.size);

  const links = unique(
    list.filter((e) => e.event === "host" && e.action === "linked" && e.visit && e.tool && e.run),
    (e) => e.call,
  );
  bump(out.dropped, "linked_duplicate_call", links.dupes.size);

  const starts = unique(
    list.filter((e) => e.event === "run_started" && e.visit && e.tool && e.run),
    (e) => e.call,
  );
  bump(out.dropped, "run_duplicate_call", starts.dupes.size);

  const allStarts = unique(list.filter(e => e.event === "run_started" && e.run), e => e.run);
  // The first run of each visit. Two different runs at that instant leave none first.
  const firstRun = new Map();
  for (const s of list)
    if (s.event === "run_started" && s.visit && s.run) {
      const f = firstRun.get(s.visit);
      if (!f || s.t < f.t) firstRun.set(s.visit, { t: s.t, run: s.run });
      else if (s.t === f.t && s.run !== f.run) f.run = undefined;
    }
  // Why a host.linked cannot stand in for this call's host.result, if it cannot.
  function linkProblem(link, offer, call) {
    if (!LINK_TOOLS.has(link.tool) || link.tool !== offer.tool) return "linked_tool_mismatch";
    const start = starts.one.get(call);
    if (starts.dupes.has(call) || !start || start.run !== link.run || start.visit !== link.visit ||
        start.tool !== link.tool) return "linked_unmatched_run";
    if (link.t < offer.t || start.t < offer.t) return "linked_before_offer";
    if (Math.abs(start.t - link.t) > LINK_SKEW_MS) return "linked_apart";
    if (firstRun.get(link.visit)?.run !== link.run) return "linked_not_first_run";
  }
  const repeatedRuns = allStarts.dupes;
  const ends = unique(
    list.filter((e) => e.event === "run_finished" && e.run && ENDINGS.includes(e.action)),
    (e) => e.run,
  );
  // Retries and later steps keep the workflow of the first run, so one workflow
  // can span several calls when a later call binds a retry or step. A run belongs
  // to the latest call-bound start of its workflow at or before it; when the
  // order is unclear it belongs to none.
  const bound = new Map();
  const chain = s => `${s.visit}|${s.tool}|${s.workflow || s.run}`;
  for (const s of list)
    if (s.event === "run_started" && s.call && s.run && s.visit && s.tool) {
      if (!bound.has(chain(s))) bound.set(chain(s), []);
      bound.get(chain(s)).push(s);
    }
  function callOf(s) {
    if (s.call) return s.run;
    let last, tie = false;
    for (const b of bound.get(chain(s)) || []) {
      if (b.t === s.t) return;
      if (b.t > s.t || (last && b.t < last.t)) continue;
      tie = last?.t === b.t;
      last = b;
    }
    return tie ? undefined : last?.run;
  }
  // The call-bound run an event is reported for.
  function ownerOf(e) {
    const start = allStarts.one.get(e.run);
    if (!start || start.tool !== e.tool || start.visit !== e.visit || start.t > e.t) return;
    if (e.workflow && start.workflow !== e.workflow) return;
    return callOf(start);
  }
  const exportsByRun = new Map();
  for (const e of list) {
    if (e.event !== "export" || !EXPORTS.includes(e.action)) continue;
    const owner = ownerOf(e);
    if (!owner) continue;
    if (!exportsByRun.has(owner)) exportsByRun.set(owner, []);
    exportsByRun.get(owner).push(e);
  }
  const contexts = new Map();
  for (const e of list) {
    if (e.event !== "host" || !CONTEXT.includes(e.action) || !e.visit || !e.tool) continue;
    const key = e.visit + "|" + e.tool;
    if (!contexts.has(key)) contexts.set(key, []);
    contexts.get(key).push(e);
  }
  // Older reports omitted run IDs. Only infer those in single-run visits.
  const runsPerVisitTool = new Map();
  for (const e of list)
    if (e.event === "run_started" && e.visit && e.tool) {
      const k = `${e.visit}|${e.tool}`;
      runsPerVisitTool.set(k, (runsPerVisitTool.get(k) || 0) + 1);
    }

  const groups = new Map();
  for (const [call, offer] of offers.one) {
    const tool = TOOL_IDS.has(offer.tool) ? offer.tool : "unknown";
    const group = offer.client + "|" + tool;
    if (!groups.has(group)) groups.set(group, {
      client:offer.client, tool, offered:0, result:0, run_started:0, ended:0,
      ready:0, step_complete:0, host_confirmed:0, context_sent:0,
    });
    const series = groups.get(group);
    series.offered++;
    out.offered++;
    if (results.dupes.has(call) || links.dupes.has(call)) continue;
    const link = links.one.get(call);
    let result = results.one.get(call);
    if (link && result) {
      bump(out.dropped, "linked_with_result");
      continue;
    }
    if (link) {
      const problem = linkProblem(link, offer, call);
      if (problem) {
        bump(out.dropped, problem);
        continue;
      }
      result = link;
    }
    if (!result) continue;
    if (result.tool !== offer.tool) {
      bump(out.dropped, "result_tool_mismatch");
      continue;
    }
    if (result.t < offer.t) {
      bump(out.dropped, "result_before_offer");
      continue;
    }
    out.result++;
    series.result++;
    if (link) out.linked++;
    if (starts.dupes.has(call)) continue;
    const start = starts.one.get(call);
    if (!start) continue;
    if (start.visit !== result.visit || start.tool !== result.tool) {
      bump(out.dropped, "run_visit_or_tool_mismatch");
      continue;
    }
    if (!link && start.t < result.t) {
      bump(out.dropped, "run_before_result");
      continue;
    }
    if (repeatedRuns.has(start.run)) {
      bump(out.dropped, "repeated_run");
      continue;
    }
    const matches = e => e.visit === start.visit && e.tool === start.tool && e.t >= start.t;
    out.run_started++;
    series.run_started++;

    if (ends.dupes.has(start.run)) bump(out.dropped, "run_duplicate_ending");
    else {
      const end = ends.one.get(start.run);
      if (end && !matches(end)) bump(out.dropped, "ending_mismatch");
      if (end && matches(end)) {
        out.ended++;
        series.ended++;
        if (end.action === "ready" || end.action === "step_complete") series[end.action]++;
        out.endings[end.action]++;
      }
    }

    const ex = (exportsByRun.get(start.run) || []).filter(matches);
    if (ex.length) {
      out.exported++;
      if (ex.some(e => e.action === "host_confirmed")) series.host_confirmed++;
      for (const a of new Set(ex.map((e) => e.action))) out.exports[a]++;
    }

    // Prefer acknowledgments that name this run. Attribute unscoped ones only
    // when nothing names it and the visit has no other run of this tool.
    const key = `${start.visit}|${start.tool}`;
    const later = (contexts.get(key) || []).filter(matches);
    let ctx = later.filter(e => e.run && ownerOf(e) === start.run);
    if (!ctx.length && later.some(e => !e.run)) {
      if (runsPerVisitTool.get(key) === 1) ctx = later.filter(e => !e.run);
      else bump(out.dropped, "context_ambiguous_run");
    }
    if (ctx.length) {
      out.context++;
      if (ctx.some(e => e.action === "context_sent")) series.context_sent++;
      for (const a of new Set(ctx.map((e) => e.action))) out.contexts[a]++;
    }
  }
  out.by_client_tool = [...groups.values()].sort((a,b) => b.offered - a.offered || a.client.localeCompare(b.client) || a.tool.localeCompare(b.tool));
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFile } = await import("node:fs/promises");
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node scripts/analytics/handoffs.mjs events.json");
    process.exit(2);
  }
  const data = JSON.parse(await readFile(file, "utf8"));
  console.log(JSON.stringify(handoffs(Array.isArray(data) ? data : data.results), null, 2));
}
