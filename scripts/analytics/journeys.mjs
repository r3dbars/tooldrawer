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

function parse(row, tools, methods) {
  if (!row || typeof row !== "object" || row.event !== CALL) return;
  const p = row.properties;
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  const at = Date.parse(str(row.timestamp) ?? "");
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
function next(list, i) {
  const a = list[i];
  const b = list[i + 1];
  if (!b) return ["none"];
  if (b.at === a.at || (a.batch && b.batch && b.at - a.at < 1000)) return ["ambiguous"];
  if (b.at - a.at > GAP_MS) return ["gap"];
  return ["ok", b];
}

const bump = (obj, key, n = 1) => (obj[key] = (obj[key] || 0) + n);

export function journeys(events, { tools = TOOL_IDS, methods = METHODS, minCount = 3 } = {}) {
  const rows = { total: 0, valid: 0, duplicates: 0, skipped: 0 };
  const searches = {
    total: 0,
    no_matches: 0,
    with_suggestion: 0,
    took_top: 0,
    took_other: 0,
    searched_again: 0,
    no_follow_up: 0,
    unlinked: 0,
    ambiguous: 0,
    gap: 0,
  };
  const rejections = {
    total: 0,
    corrected_same_method: 0,
    failed_again: 0,
    switched_method: 0,
    no_follow_up: 0,
    unlinked: 0,
    ambiguous: 0,
    gap: 0,
    corrected_by_method: {},
  };
  const sessions = { total: 0, continued: 0, continued_multi_tool: 0 };
  const pathCounts = {};

  const seen = new Set();
  const bySession = new Map();
  for (const row of Array.isArray(events) ? events : []) {
    rows.total++;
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

  for (const list of bySession.values()) {
    list.sort((a, b) => a.at - b.at || a.seq - b.seq);
    sessions.total++;
    list.forEach((e, i) => {
      if (e.route === "search") {
        searches.total++;
        if (e.outcome === "no_matches") return void searches.no_matches++;
        if (e.outcome !== "matches" || !e.top) return;
        searches.with_suggestion++;
        if (!e.continued) return void searches.unlinked++;
        const [state, n] = next(list, i);
        if (state === "ambiguous") searches.ambiguous++;
        else if (state === "gap") searches.gap++;
        else if (state === "none") searches.no_follow_up++;
        else if (n.route === "search" || n.route === "browse") searches.searched_again++;
        else if (failed(n.outcome) || !n.tool) searches.ambiguous++;
        else if (n.tool === e.top) searches.took_top++;
        else searches.took_other++;
      }
      if (e.outcome === "-32602") {
        rejections.total++;
        if (!e.continued) return void rejections.unlinked++;
        const [state, n] = next(list, i);
        if (state === "ambiguous") rejections.ambiguous++;
        else if (state === "gap") rejections.gap++;
        else if (state === "none") rejections.no_follow_up++;
        else if (n.method !== e.method || e.method === "unknown") rejections.switched_method++;
        else if (failed(n.outcome)) rejections.failed_again++;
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
