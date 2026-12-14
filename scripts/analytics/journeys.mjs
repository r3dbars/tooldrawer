// Aggregate MCP tool-call journeys from exported PostHog event rows.
// Input rows: { uuid, timestamp (ISO), event, distinct_id, properties }.
// Output holds counts and allowlisted tool names only. Row ids, session ids,
// person ids, timestamps and free text never reach the result.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";

const CALL = "$mcp_tool_call";
const live = TOOLS_CATALOG.filter((t) => t.status === "live");
export const TOOL_IDS = new Set(live.map((t) => t.id));
export const METHODS = new Set(["find_tool", "open_tool", ...live.map((t) => t.mcpToolName)]);
// Matches the signed session lifetime, so a longer pause is a new visit.
const GAP_MS = 30 * 60 * 1000;
const MAX_PATH = 4;

const str = (v) => (typeof v === "string" ? v : undefined);
const failed = (outcome) => outcome === "error" || outcome === "exception" || outcome.startsWith("-");
// A validated open_tool call can still name no usable tool.
const unreached = (outcome) => failed(outcome) || outcome === "not_found" || outcome === "soon";
const order = (x = "", y = "") => (x < y ? -1 : x > y ? 1 : 0);

// PostHog stores UTC. Some exports drop the zone, which Date.parse would read as
// local time and shift across a daylight saving change.
function time(value) {
  const s = str(value)?.trim() ?? "";
  return Date.parse(/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(s) ? s.replace(" ", "T") + "Z" : s);
}

function parse(row, tools, methods) {
  if (!row || typeof row !== "object" || row.event !== CALL) return;
  const p = row.properties;
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  const at = time(row.timestamp);
  const session = str(p.$session_id) || str(p.$mcp_session_id);
  if (!Number.isFinite(at) || !session) return;
  const tool = str(p.tool);
  const top = str(p.top_match);
  const method = str(p.$mcp_tool_name);
  const outcome = str(p.outcome) || "unknown";
  return {
    key: str(row.uuid) || [session, at, str(p.call_id) ?? p.call_id, method, outcome].join("|"),
    session,
    at,
    seq: Number.isFinite(p.call_id) ? p.call_id : Number.isFinite(Number(p.call_id)) ? Number(p.call_id) : 0,
    route: str(p.route),
    outcome,
    method: methods.has(method) ? method : "unknown",
    tool: tools.has(tool) ? tool : undefined,
    top: tools.has(top) ? top : undefined,
    batch: p.batch === true,
    continued: p.session_evidence === "continued",
  };
}

// The next call reveals what the agent did with a reply, unless it arrived in
// the same instant or batch (sent before the reply was seen) or after a gap.
// PostHog stamps a row when its delivery arrives, so every call in one
// JSON-RPC batch shares a timestamp and the export orders ties by random UUID.
// Any call in a tie, before or after, is ambiguous whatever the row order.
// With no later call, a reply inside the last GAP_MS of the window may have
// had its follow-up after the export closed, so it stays unresolved.
function next(list, i, end) {
  const a = list[i];
  const b = list[i + 1];
  if (a.tied) return ["ambiguous"];
  if (!b) return [end - a.at < GAP_MS ? "cutoff" : "none"];
  if (b.at - a.at > GAP_MS) return ["gap"];
  if (b.tied || (a.batch && b.batch && b.at - a.at < 1000)) return ["ambiguous"];
  return ["ok", b];
}

const bump = (obj, key, n = 1) => (obj[key] = (obj[key] || 0) + n);

// `end` is the export's exclusive end (ms or ISO). It defaults to the latest
// row timestamp, which never falls after the real end.
export function journeys(events, { tools = TOOL_IDS, methods = METHODS, minCount = 3, end } = {}) {
  const rows = { total: 0, valid: 0, duplicates: 0, skipped: 0 };
  const searches = {
    total: 0,
    no_matches: 0,
    with_suggestion: 0,
    took_top: 0,
    took_other: 0,
    // The agent picked a tool, but that call was rejected or failed.
    took_top_failed: 0,
    took_other_failed: 0,
    searched_again: 0,
    no_follow_up: 0,
    unlinked: 0,
    ambiguous: 0,
    gap: 0,
    cutoff: 0,
  };
  const rejections = {
    total: 0,
    corrected_same_method: 0,
    // Any next call that failed or reached no tool, with either method.
    failed_again: 0,
    switched_method: 0,
    // Same method, valid call, different tool (open_tool names the tool).
    switched_tool: 0,
    no_follow_up: 0,
    unlinked: 0,
    ambiguous: 0,
    gap: 0,
    cutoff: 0,
    corrected_by_method: {},
  };
  const sessions = { total: 0, continued: 0, continued_multi_tool: 0 };
  const pathCounts = {};

  const seen = new Set();
  const bySession = new Map();
  let latest = -Infinity;
  for (const row of Array.isArray(events) ? events : []) {
    rows.total++;
    const t = time(row?.timestamp);
    if (t > latest) latest = t;
    const e = parse(row, tools, methods);
    if (!e) {
      rows.skipped++;
      continue;
    }
    if (seen.has(e.key)) {
      rows.duplicates++;
      continue;
    }
    seen.add(e.key);
    rows.valid++;
    if (!bySession.has(e.session)) bySession.set(e.session, []);
    bySession.get(e.session).push(e);
  }

  const given = typeof end === "number" || end instanceof Date ? Number(end) : time(end);
  const close = Number.isFinite(given) ? given : latest;
  const unresolved = (state) => (state === "none" ? "no_follow_up" : state);

  for (const list of bySession.values()) {
    // Ties sort by tool so a parallel batch always yields the same path label.
    list.sort((a, b) => a.at - b.at || a.seq - b.seq || order(a.tool, b.tool) || order(a.key, b.key));
    list.forEach((e, i) => (e.tied = list[i - 1]?.at === e.at || list[i + 1]?.at === e.at));
    sessions.total++;
    list.forEach((e, i) => {
      if (e.route === "search") {
        searches.total++;
        if (e.outcome === "no_matches") return void searches.no_matches++;
        if (e.outcome !== "matches" || !e.top) return;
        searches.with_suggestion++;
        if (!e.continued) return void searches.unlinked++;
        const [state, n] = next(list, i, close);
        if (state !== "ok") bump(searches, unresolved(state));
        // A rejected find_tool has route "rejected" but is still a new search.
        else if (n.method === "find_tool" || n.route === "search" || n.route === "browse")
          searches.searched_again++;
        else if (!n.tool) searches.ambiguous++;
        else if (unreached(n.outcome)) bump(searches, n.tool === e.top ? "took_top_failed" : "took_other_failed");
        else if (n.tool === e.top) searches.took_top++;
        else searches.took_other++;
      }
      if (e.outcome === "-32602") {
        rejections.total++;
        if (!e.continued) return void rejections.unlinked++;
        const [state, n] = next(list, i, close);
        if (state !== "ok") bump(rejections, unresolved(state));
        else if (unreached(n.outcome)) rejections.failed_again++;
        else if (n.method !== e.method || e.method === "unknown") rejections.switched_method++;
        else if (e.tool && n.tool !== e.tool) rejections.switched_tool++;
        else {
          rejections.corrected_same_method++;
          bump(rejections.corrected_by_method, e.method);
        }
      }
    });

    // Paths need a signed continuation, otherwise each request is its own visit.
    if (!list.some((e) => e.continued)) continue;
    sessions.continued++;
    const path = [];
    for (const e of list)
      if (e.tool && !failed(e.outcome) && path.at(-1) !== e.tool) path.push(e.tool);
    if (new Set(path).size < 2) continue;
    sessions.continued_multi_tool++;
    const shown = path.slice(0, MAX_PATH).join(" > ") + (path.length > MAX_PATH ? " > ..." : "");
    bump(pathCounts, shown);
  }

  // Rare paths could single out a visit, so small cells fold into one bucket.
  const paths = {};
  let suppressed = 0;
  for (const [k, n] of Object.entries(pathCounts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)))
    if (n >= minCount) paths[k] = n;
    else suppressed += n;
  for (const [k, n] of Object.entries(rejections.corrected_by_method))
    if (n < minCount) {
      delete rejections.corrected_by_method[k];
      bump(rejections.corrected_by_method, "other", n);
    }

  return { rows, sessions, searches, rejections, paths: { top: paths, suppressed } };
}
