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

// Shared internal fast primitives for offline analytics modules.
export const TS_STR = Symbol("td_ts_str");
export const TS_VAL = Symbol("td_ts_val");
export const DEDUPED_UUIDS = Symbol("td_deduped_uuids");
export const UUID_V4_VALID = Symbol("td_uuid_v4_valid");

const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const CUM_DAYS = [0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const ZONELESS_RE = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/;

function d2(s, i) {
  const a = s.charCodeAt(i) - 48;
  const b = s.charCodeAt(i + 1) - 48;
  return (a | b) < 0 || a > 9 || b > 9 ? -1 : a * 10 + b;
}

function d4(s, i) {
  const a = s.charCodeAt(i) - 48;
  const b = s.charCodeAt(i + 1) - 48;
  const c = s.charCodeAt(i + 2) - 48;
  const d = s.charCodeAt(i + 3) - 48;
  return (a | b | c | d) < 0 || a > 9 || b > 9 || c > 9 || d > 9 ? -1 : a * 1000 + b * 100 + c * 10 + d;
}

function utcEpochMs(y, mo, d, h, mi, sec, ms) {
  const leap = (y & 3) === 0 && (y % 100 !== 0 || y % 400 === 0);
  const maxD = mo === 2 && leap ? 29 : MONTH_DAYS[mo];
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > maxD || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) {
    return NaN;
  }
  const leaps = Math.floor((y - 1969) / 4) - Math.floor((y - 1901) / 100) + Math.floor((y - 1601) / 400);
  const days = (y - 1970) * 365 + leaps + CUM_DAYS[mo] + (mo > 2 && leap ? 1 : 0) + (d - 1);
  return days * 86400000 + h * 3600000 + mi * 60000 + sec * 1000 + ms;
}

// Fast exact replacement for Date.parse() on standard ISO-8601 UTC strings.
// Falls back to Date.parse() for unusual or non-UTC formats.
export function parseIsoTimestamp(s) {
  if (typeof s !== "string") return Date.parse(s);
  const len = s.length;
  if (len === 24 && s.charCodeAt(23) === 90 && s.charCodeAt(10) === 84 &&
      s.charCodeAt(4) === 45 && s.charCodeAt(7) === 45 && s.charCodeAt(13) === 58 &&
      s.charCodeAt(16) === 58 && s.charCodeAt(19) === 46) {
    const c0 = s.charCodeAt(20) - 48, c1 = s.charCodeAt(21) - 48, c2 = s.charCodeAt(22) - 48;
    if ((c0 | c1 | c2) >= 0 && c0 <= 9 && c1 <= 9 && c2 <= 9) {
      const t = utcEpochMs(d4(s, 0), d2(s, 5), d2(s, 8), d2(s, 11), d2(s, 14), d2(s, 17), c0 * 100 + c1 * 10 + c2);
      if (t === t) return t;
    }
  } else if (len === 20 && s.charCodeAt(19) === 90 && s.charCodeAt(10) === 84 &&
      s.charCodeAt(4) === 45 && s.charCodeAt(7) === 45 && s.charCodeAt(13) === 58 && s.charCodeAt(16) === 58) {
    const t = utcEpochMs(d4(s, 0), d2(s, 5), d2(s, 8), d2(s, 11), d2(s, 14), d2(s, 17), 0);
    if (t === t) return t;
  } else if (len === 32 && s.charCodeAt(19) === 46 && s.charCodeAt(26) === 43 &&
      s.charCodeAt(27) === 48 && s.charCodeAt(28) === 48 && s.charCodeAt(29) === 58 &&
      s.charCodeAt(30) === 48 && s.charCodeAt(31) === 48 &&
      (s.charCodeAt(10) === 32 || s.charCodeAt(10) === 84) &&
      s.charCodeAt(4) === 45 && s.charCodeAt(7) === 45 && s.charCodeAt(13) === 58 && s.charCodeAt(16) === 58) {
    const c0 = s.charCodeAt(20) - 48, c1 = s.charCodeAt(21) - 48, c2 = s.charCodeAt(22) - 48;
    const c3 = s.charCodeAt(23) - 48, c4 = s.charCodeAt(24) - 48, c5 = s.charCodeAt(25) - 48;
    if ((c0 | c1 | c2 | c3 | c4 | c5) >= 0 && c0 <= 9 && c1 <= 9 && c2 <= 9 && c3 <= 9 && c4 <= 9 && c5 <= 9) {
      const t = utcEpochMs(d4(s, 0), d2(s, 5), d2(s, 8), d2(s, 11), d2(s, 14), d2(s, 17), c0 * 100 + c1 * 10 + c2);
      if (t === t) return t;
    }
  }
  return Date.parse(s);
}

export function eventTime(e) {
  const ts = e.timestamp;
  if (e[TS_STR] === ts) return e[TS_VAL];
  return parseIsoTimestamp(ts);
}

export function hasExplicitUtcZone(s) {
  if (typeof s !== "string") return false;
  const len = s.length;
  return (len > 0 && s.charCodeAt(len - 1) === 90) ||
    (len >= 6 && (s.charCodeAt(len - 6) === 43 || s.charCodeAt(len - 6) === 45) && s.charCodeAt(len - 3) === 58);
}

// In-place Hoare quickselect (median-of-three) for exact k-th smallest number.
export function qselect(arr, k, left = 0, right = arr.length - 1) {
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (arr[mid] < arr[left]) { const t = arr[left]; arr[left] = arr[mid]; arr[mid] = t; }
    if (arr[right] < arr[left]) { const t = arr[left]; arr[left] = arr[right]; arr[right] = t; }
    if (arr[right] < arr[mid]) { const t = arr[mid]; arr[mid] = arr[right]; arr[right] = t; }
    const pivot = arr[mid];
    let i = left, j = right;
    while (i <= j) {
      while (arr[i] < pivot) i++;
      while (arr[j] > pivot) j--;
      if (i <= j) {
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        i++; j--;
      }
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return arr[k];
  }
  return arr[k];
}

const str = (v) => (typeof v === "string" ? v : undefined);
const failed = (outcome) => outcome === "error" || outcome === "exception" || outcome.startsWith("-");
// A validated open_tool call can still name no usable tool.
const unreached = (outcome) => failed(outcome) || outcome === "not_found" || outcome === "soon";
const order = (x = "", y = "") => (x < y ? -1 : x > y ? 1 : 0);

// PostHog stores UTC. Some exports drop the zone, which Date.parse would read as
// local time and shift across a daylight saving change.
function time(value) {
  if (typeof value !== "string") return NaN;
  const len = value.length;
  // Fast path for untrimmed standard ISO UTC timestamps (no leading/trailing whitespace).
  if (len === 24 && value.charCodeAt(23) === 90 && value.charCodeAt(10) === 84) {
    return parseIsoTimestamp(value);
  }
  if (len === 20 && value.charCodeAt(19) === 90 && value.charCodeAt(10) === 84) {
    return parseIsoTimestamp(value);
  }
  const s = value.trim();
  if (s.length === 19 && (s.charCodeAt(10) === 84 || s.charCodeAt(10) === 32) &&
      s.charCodeAt(4) === 45 && s.charCodeAt(7) === 45 && s.charCodeAt(13) === 58 && s.charCodeAt(16) === 58) {
    const t = utcEpochMs(d4(s, 0), d2(s, 5), d2(s, 8), d2(s, 11), d2(s, 14), d2(s, 17), 0);
    if (t === t) return t;
  }
  return Date.parse(ZONELESS_RE.test(s) ? s.replace(" ", "T") + "Z" : s);
}

function parse(row, at, tools, methods) {
  if (!row || typeof row !== "object" || row.event !== CALL) return;
  const p = row.properties;
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  const session = str(p.$session_id) || str(p.$mcp_session_id);
  if (!Number.isFinite(at) || !session) return;
  const tool = str(p.tool);
  const top = str(p.top_match);
  const method = str(p.$mcp_tool_name);
  const outcome = str(p.outcome) || "unknown";
  const callId = p.call_id;
  let seq = 0;
  if (typeof callId === "number") {
    if (Number.isFinite(callId)) seq = callId;
  } else if (callId != null && typeof callId !== "symbol") {
    if (!(typeof callId === "string" && callId.length === 36 && callId.charCodeAt(8) === 45)) {
      const n = Number(callId);
      if (Number.isFinite(n)) seq = n;
    }
  }
  return {
    key: str(row.uuid) || `${session}|${at}|${callId ?? ""}|${method ?? ""}|${outcome}`,
    session,
    at,
    seq,
    route: str(p.route),
    outcome,
    method: methods.has(method) ? method : "unknown",
    tool: tools.has(tool) ? tool : undefined,
    top: tools.has(top) ? top : undefined,
    batch: p.batch === true,
    continued: p.session_evidence === "continued",
    tied: false,
  };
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

  const listIn = Array.isArray(events) ? events : [];
  const deduped = listIn[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const bySession = new Map();
  let latest = -Infinity;
  for (let idx = 0; idx < listIn.length; idx++) {
    const row = listIn[idx];
    rows.total++;
    const t = row && typeof row === "object"
      ? (row[TS_STR] === row.timestamp ? row[TS_VAL] : time(row.timestamp))
      : NaN;
    if (t > latest) latest = t;
    const e = parse(row, t, tools, methods);
    if (!e) {
      rows.skipped++;
      continue;
    }
    if (seen) {
      if (seen.has(e.key)) {
        rows.duplicates++;
        continue;
      }
      seen.add(e.key);
    }
    rows.valid++;
    let sess = bySession.get(e.session);
    if (!sess) bySession.set(e.session, (sess = []));
    sess.push(e);
  }

  const given = typeof end === "number" || end instanceof Date ? Number(end) : time(end);
  const close = Number.isFinite(given) ? given : latest;

  for (const list of bySession.values()) {
    const len = list.length;
    if (len > 1) {
      // Ties sort by tool so a parallel batch always yields the same path label.
      list.sort((a, b) => a.at - b.at || a.seq - b.seq || order(a.tool, b.tool) || order(a.key, b.key));
      for (let i = 0; i < len; i++) {
        const curAt = list[i].at;
        list[i].tied = (i > 0 && list[i - 1].at === curAt) || (i + 1 < len && list[i + 1].at === curAt);
      }
    }
    sessions.total++;
    let hasContinued = false;
    for (let i = 0; i < len; i++) {
      const e = list[i];
      if (e.continued) hasContinued = true;
      if (e.route === "search") {
        searches.total++;
        if (e.outcome === "no_matches") {
          searches.no_matches++;
        } else if (e.outcome === "matches" && e.top) {
          searches.with_suggestion++;
          if (!e.continued) {
            searches.unlinked++;
          } else if (e.tied) {
            searches.ambiguous++;
          } else if (i + 1 >= len) {
            if (close - e.at < GAP_MS) searches.cutoff++;
            else searches.no_follow_up++;
          } else {
            const n = list[i + 1];
            const dt = n.at - e.at;
            if (dt > GAP_MS) searches.gap++;
            else if (n.tied || (e.batch && n.batch && dt < 1000)) searches.ambiguous++;
            // A rejected find_tool has route "rejected" but is still a new search.
            else if (n.method === "find_tool" || n.route === "search" || n.route === "browse")
              searches.searched_again++;
            else if (!n.tool) searches.ambiguous++;
            else if (unreached(n.outcome)) {
              if (n.tool === e.top) searches.took_top_failed++;
              else searches.took_other_failed++;
            } else if (n.tool === e.top) searches.took_top++;
            else searches.took_other++;
          }
        }
      }
      if (e.outcome === "-32602") {
        rejections.total++;
        if (!e.continued) {
          rejections.unlinked++;
        } else if (e.tied) {
          rejections.ambiguous++;
        } else if (i + 1 >= len) {
          if (close - e.at < GAP_MS) rejections.cutoff++;
          else rejections.no_follow_up++;
        } else {
          const n = list[i + 1];
          const dt = n.at - e.at;
          if (dt > GAP_MS) rejections.gap++;
          else if (n.tied || (e.batch && n.batch && dt < 1000)) rejections.ambiguous++;
          else if (unreached(n.outcome)) rejections.failed_again++;
          else if (n.method !== e.method || e.method === "unknown") rejections.switched_method++;
          else if (e.tool && n.tool !== e.tool) rejections.switched_tool++;
          else {
            rejections.corrected_same_method++;
            bump(rejections.corrected_by_method, e.method);
          }
        }
      }
    }

    // Paths need a signed continuation, otherwise each request is its own visit.
    if (!hasContinued) continue;
    sessions.continued++;
    let lastTool;
    let pathLen = 0;
    let p0, p1, p2, p3; // A path shows its first four tools.
    let truncated = false;
    for (let i = 0; i < len; i++) {
      const e = list[i];
      const tool = e.tool;
      if (tool && !failed(e.outcome) && lastTool !== tool) {
        lastTool = tool;
        if (pathLen === 0) p0 = tool;
        else if (pathLen === 1) p1 = tool;
        else if (pathLen === 2) p2 = tool;
        else if (pathLen === 3) p3 = tool;
        else { truncated = true; break; }
        pathLen++;
      }
    }
    if (pathLen < 2) continue;
    sessions.continued_multi_tool++;
    let shown;
    if (pathLen === 2) shown = p0 + " > " + p1;
    else if (pathLen === 3) shown = p0 + " > " + p1 + " > " + p2;
    else shown = truncated ? p0 + " > " + p1 + " > " + p2 + " > " + p3 + " > ..." : p0 + " > " + p1 + " > " + p2 + " > " + p3;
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
