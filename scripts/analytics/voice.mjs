// Release checks read only the events needed to verify a signed-in ChatGPT run.
import { connectorRows, normalizeProperties } from "./export.mjs";
import { handoffs, LINK_SKEW_MS } from "./handoffs.mjs";
import { eventTime } from "./journeys.mjs";
import { isDiagnostic } from "./diagnostic-events.mjs";
import { validQaRun } from "../loop/qa-run.mjs";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

// Exports saved before app_build joined the projection still parse. Only --build needs it.
const legacyColumns = ["uuid","timestamp","distinct_id","event","release","surface","client","tool","action",
  "run","call_id","outcome","$mcp_client_name","$mcp_tool_name","player","chunks","edited","reused",
  "ms","audio_s","warm","backend","silent"];
const columns = [...legacyColumns,"app_build"];
const panelEvents = ["td_host","td_run_started","td_run_finished","td_playback","td_export","td_action_taken",
  "td_feedback","td_artifact","td_issue"];
const mcpClients = ["openai","chatgpt"];
const controlActions = ["paused","resumed","replayed","seek","speed","ended"];
const controlActionSet = new Set(controlActions);
const outcomeSet = new Set(["ready","failed","timeout","blocked","empty","cancelled"]);
const unboundEvents = new Set(["td_run_started","td_run_finished","td_playback","td_export"]);
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isId = v => typeof v === "string" && v.length === 36 && id.test(v);
const limit = 500;
const buildPattern = /^[0-9a-f]{12}$/;
// Per-run evidence for the link check. Kept off the run, so never reported.
const runEvidence = new WeakMap();

function checkBuild(build) {
  if (build != null && !(typeof build === "string" && buildPattern.test(build)))
    throw Error("--build needs the 12 lowercase hex characters of the panel's app_build");
  return build ?? null;
}

// Accept only real calendar instants with an explicit zone. Date.parse reads a
// zone-less time in the local zone and rolls 30 February into March.
const instant = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(Z|([+-])(\d\d):?(\d\d))$/;
function parseInstant(text) {
  const m = typeof text === "string" ? instant.exec(text) : null;
  if (!m) return NaN;
  const [y,mo,d,h,mi,s] = m.slice(1,7).map(Number), ms = Number((m[7] ?? "0").padEnd(3,"0").slice(0,3));
  const t = Date.UTC(y,mo-1,d,h,mi,s,ms), back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo-1 || back.getUTCDate() !== d ||
      h > 23 || mi > 59 || s > 59 || m[10] > 23 || m[11] > 59) return NaN;
  return m[8] === "Z" ? t : t - (m[9] === "-" ? -1 : 1) * (m[10]*60 + Number(m[11])) * 60000;
}

function windowFor(sha, from, to) {
  const times = [from,to].map(s => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) ? parseInstant(s)/1000 : NaN);
  const duration = times[1] - times[0];
  if (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha) || !(duration > 0 && duration <= 3600))
    throw Error("Expected a full release SHA and up to one hour UTC");
  return times;
}

// qaRun reads one marked test run instead. Its rows say release 'local' and name the release under
// test in audit_release, so the export shows that one as release and is scored like any other.
export function voiceQuery(sha, from, to, qaRun = null) {
  const [lo,hi] = windowFor(sha,from,to);
  if (qaRun !== null && !validQaRun(qaRun)) throw Error("Invalid QA run id");
  return [
    "SELECT uuid, timestamp, distinct_id, event,",
    columns.slice(4).map(k => "properties.`"+(qaRun && k === "release" ? "audit_release" : k)+"` AS `"+k+"`").join(", "),
    "FROM events WHERE "+(qaRun
      ? "properties.release = 'local' AND properties.audit_release = '"+sha+"' AND properties.qa_run = '"+qaRun+"'"
      : "properties.release = '"+sha+"' AND properties.audit_release IS NULL"),
    "AND toUnixTimestamp(timestamp) >= "+lo+" AND toUnixTimestamp(timestamp) < "+hi,
    "AND properties.tool = 'voice' AND (",
    "(event = '$mcp_tool_call' AND properties.$mcp_client_name IN ("+mcpClients.map(c => "'"+c+"'").join(",")+
      ") AND properties.$mcp_tool_name = 'read_aloud')",
    "OR (properties.surface = 'panel' AND properties.client = 'openai' AND event IN",
    "("+panelEvents.map(e => "'"+e+"'").join(",")+")))",
    "ORDER BY timestamp, uuid LIMIT "+(limit+1)
  ].join("\n");
}

// Accept the connector's pipe-delimited text, a HogQL response with exactly this
// projection or the older one without app_build, or a flat array of projected
// objects. Paged, partial or reshaped exports are refused rather than scored.
// legacy is true only when the export's own header shows it predates app_build.
function exportRows(input) {
  let rows = input, names, projection = columns;
  const same = (a,b) => Array.isArray(a) && a.length === b.length && a.every((n,i) => n === b[i]);
  if (!Array.isArray(input)) {
    if (!input || typeof input !== "object") throw Error("Expected a PostHog export");
    if (input.hasMore || input.next || input.error || Number(input.offset ?? 0) !== 0)
      throw Error("Incomplete export: it is paged, offset or reports an error");
    if (typeof input.results === "string") {
      if (!input.results.split(/\r?\n/).includes(columns.join("|"))) projection = legacyColumns;
      rows = connectorRows(input.results, projection);
    } else {
      ({results:rows, columns:names} = input);
      if (names !== undefined) {
        if (same(names,legacyColumns)) projection = legacyColumns;
        else if (!same(names,columns)) throw Error("Export columns do not match the voice query");
      }
    }
  }
  if (!Array.isArray(rows)) throw Error("Expected export results");
  if (rows.length > limit) throw Error("Incomplete export: more than "+limit+" rows. Narrow the window");
  return {legacy:projection === legacyColumns, rows:rows.map(row => {
    if (Array.isArray(row) && names && row.length === projection.length)
      return Object.fromEntries(projection.map((k,i) => [k,row[i]]));
    if (row && typeof row === "object" && !Array.isArray(row)) return row;
    throw Error("Malformed export row");
  })};
}

function groupRuns(events) {
  const groupsById = new Map();
  const groupList = [];
  const validVisits = new Set();
  let unbound = 0;
  for (let idx = 0; idx < events.length; idx++) {
    const row = events[idx];
    const p = row.properties;
    if (p.tool !== "voice" || p.surface !== "panel" || p.client !== "openai" || isDiagnostic(row.event)) continue;
    const event = row.event;
    // A post-consent link names its run but is evidence about the call, not a
    // step of the run. It can arrive just before the start it accompanies.
    if (event === "td_host" && p.action === "linked") continue;
    const distinct_id = row.distinct_id;
    let visitOk = validVisits.has(distinct_id);
    if (!visitOk && isId(distinct_id)) {
      validVisits.add(distinct_id);
      visitOk = true;
    }
    const runId = p.run;
    const rel = p.release;
    let grp = visitOk ? groupsById.get(runId) : undefined;
    if (!visitOk || (!grp && !isId(runId))) {
      if (unboundEvents.has(event)) unbound++;
      continue;
    }
    if (!grp) {
      grp = { release: rel, visit: distinct_id, items: [], next: null };
      groupsById.set(runId, grp);
      groupList.push(grp);
    } else {
      let cur = grp;
      while (cur.release !== rel || cur.visit !== distinct_id) {
        if (!cur.next) {
          cur.next = { release: rel, visit: distinct_id, items: [], next: null };
          groupList.push(cur.next);
          cur = cur.next;
          break;
        }
        cur = cur.next;
      }
      grp = cur;
    }
    grp.items.push({ event, distinct_id, time: eventTime(row), p });
  }

  const runs = [];
  let standaloneRestores = 0;
  for (let gIdx = 0; gIdx < groupList.length; gIdx++) {
    const group = groupList[gIdx].items;
    const gLen = group.length;
    // A previously generated take can be restored inside this window. Keep
    // the receipt visible without inventing a new generation attempt.
    let allRestored = true;
    for (let i = 0; i < gLen; i++) {
      const r = group[i];
      if (r.event !== "td_artifact" || r.p.action !== "restored") { allRestored = false; break; }
    }
    if (allRestored) {
      standaloneRestores++;
      continue;
    }
    if (gLen > 1) {
      let sorted = true;
      for (let i = 1; i < gLen; i++) {
        if (group[i - 1].time > group[i].time) { sorted = false; break; }
      }
      if (!sorted) group.sort((a, b) => a.time - b.time);
    }

    let startCount = 0, start0 = null;
    let endCount = 0, end0 = null;
    let playCount = 0, firstPlayTime = Infinity, lastPlayTime = -Infinity;
    let timedCount = 0, timed0 = null;
    let blockCount = 0, lastBlockTime = -Infinity;
    let requested = 0, confirmed = 0, declined = 0, otherExports = 0;
    let copyFailed = 0, contextSent = 0, contextFailed = 0;
    let exportsList = null;
    let hasControl = false;

    for (let i = 0; i < gLen; i++) {
      const r = group[i];
      const ev = r.event;
      const rp = r.p;
      const act = rp.action;
      if (ev === "td_run_started") {
        if (!start0) start0 = r;
        startCount++;
      } else if (ev === "td_run_finished") {
        if (!end0) end0 = r;
        endCount++;
      } else if (ev === "td_playback") {
        if (act === "started") {
          playCount++;
          if (r.time < firstPlayTime) firstPlayTime = r.time;
          if (r.time > lastPlayTime) lastPlayTime = r.time;
          if (Number.isInteger(rp.ms) && rp.ms >= 0) {
            if (!timed0) timed0 = rp;
            timedCount++;
          }
        } else if (act === "blocked") {
          blockCount++;
          if (r.time > lastBlockTime) lastBlockTime = r.time;
        } else if (controlActionSet.has(act)) {
          hasControl = true;
        }
      } else if (ev === "td_export") {
        if (!exportsList) exportsList = [];
        exportsList.push(r);
        if (act === "requested") requested++;
        else if (act === "host_confirmed") confirmed++;
        else if (act === "declined") declined++;
        else otherExports++;
      } else if (ev === "td_action_taken") {
        if (act === "copy_failed") copyFailed++;
      } else if (ev === "td_host") {
        if (act === "context_sent") contextSent++;
        else if (act === "context_failed") contextFailed++;
      }
    }

    const valid = startCount === 1 && endCount === 1 && group[0].time >= start0.time;
    const ep = end0 ? end0.p : {};
    const ready = valid && ep.action === "ready";
    const outcome = valid && outcomeSet.has(ep.action) ? ep.action : "incomplete";

    let exportsPaired = true;
    if (exportsList) {
      const totalExp = exportsList.length;
      const resolvedCount = totalExp - requested;
      if (totalExp !== 2 * resolvedCount) {
        exportsPaired = false;
      } else {
        // The panel holds one save dialog at a time: each request resolves once and
        // never before it was made. PostHog stamps arrival, so ties are allowed.
        let reqSoFar = 0;
        let q = 0;
        let resIdx = 0;
        for (let i = 0; i < totalExp; i++) {
          const r = exportsList[i];
          if (r.p.action === "requested") continue;
          while (q < totalExp && exportsList[q].time <= r.time) {
            if (exportsList[q].p.action === "requested") reqSoFar++;
            q++;
          }
          if (reqSoFar <= resIdx) {
            exportsPaired = false;
            break;
          }
          resIdx++;
        }
      }
    }

    const controls = {};
    let earlyControls = 0;
    if (hasControl) {
      for (let i = 0; i < gLen; i++) {
        const r = group[i];
        if (r.event !== "td_playback") continue;
        const act = r.p.action;
        if (!controlActionSet.has(act)) continue;
        controls[act] = (controls[act] || 0) + 1;
        if (!(playCount > 0 && r.time >= firstPlayTime)) earlyControls++;
      }
    }

    const g0 = group[0];
    const run = {
      visit: g0.p.visit, time: g0.time, outcome,
      script: start0?.p.action === "script",
      chunks: Number.isSafeInteger(ep.chunks) && ep.chunks >= 0 ? ep.chunks : null,
      reused: Number.isSafeInteger(ep.reused) && ep.reused >= 0 ? ep.reused : null,
      edited: typeof ep.edited === "boolean" ? ep.edited : null,
      warm: typeof ep.warm === "boolean" ? ep.warm : null,
      silent: typeof ep.silent === "boolean" ? ep.silent : null,
      audio_s: Number.isSafeInteger(ep.audio_s) && ep.audio_s >= 0 ? ep.audio_s : null,
      backend: ep.backend === "webgpu" || ep.backend === "wasm" ? ep.backend : null,
      generation_ms: Number.isSafeInteger(ep.ms) && ep.ms >= 0 ? ep.ms : null,
      starts: playCount, blocks: blockCount,
      playback_ms: timedCount === 1 ? timed0.ms : null,
      player: timed0 && (timed0.player === "web_audio" || timed0.player === "stream") ? timed0.player : null,
      recovered: ready && blockCount > 0 && playCount > 0 && lastPlayTime > lastBlockTime,
      requested, confirmed, declined,
      other_exports: otherExports,
      exports_paired: exportsPaired,
      copy_failed: copyFailed,
      context_sent: contextSent, context_failed: contextFailed,
      controls,
      early_controls: earlyControls,
    };
    runEvidence.set(run, { visit: g0.distinct_id, run: g0.p.run, start: start0 });
    runs.push(run);
  }
  return { runs: runs.sort((a, b) => a.time - b.time), unbound, standaloneRestores };
}

function emptySummary() {
  return {
    runs: 0, unbound: 0, incomplete: 0, ready: 0,
    started: 0, blocked_without_start: 0, recovered: 0, no_playback_observed: 0,
  };
}

function accumulateRunGroup(rows, summary, validVisits) {
  let startCount = 0, startTime = 0;
  let endCount = 0, endAction = null;
  let playCount = 0, maxPlayTime = -Infinity;
  let blockCount = 0, maxBlockTime = -Infinity;
  let minTime = Infinity;
  let nonLinked = 0;
  let allRestored = true;
  let checkedId = false;
  let boundOk = false;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const ev = row.event;
    const p = row.properties;
    if (ev === "td_host" && p.action === "linked") continue;
    if (!checkedId) {
      checkedId = true;
      const did = row.distinct_id;
      let visitOk = validVisits.has(did);
      if (!visitOk && isId(did)) { validVisits.add(did); visitOk = true; }
      boundOk = visitOk && isId(p.run);
    }
    if (!boundOk) {
      if (unboundEvents.has(ev)) summary.unbound++;
      continue;
    }
    nonLinked++;
    const act = p.action;
    if (ev !== "td_artifact" || act !== "restored") allRestored = false;
    const t = eventTime(row);
    if (t < minTime) minTime = t;
    if (ev === "td_run_started") {
      if (startCount === 0) startTime = t;
      startCount++;
    } else if (ev === "td_run_finished") {
      if (endCount === 0) endAction = act;
      endCount++;
    } else if (ev === "td_playback") {
      if (act === "started") {
        playCount++;
        if (t > maxPlayTime) maxPlayTime = t;
      } else if (act === "blocked") {
        blockCount++;
        if (t > maxBlockTime) maxBlockTime = t;
      }
    }
  }
  if (!nonLinked || allRestored) return;
  summary.runs++;
  const valid = startCount === 1 && endCount === 1 && minTime >= startTime;
  if (!valid || !outcomeSet.has(endAction)) {
    summary.incomplete++;
    return;
  }
  if (endAction === "ready") {
    summary.ready++;
    if (playCount) {
      summary.started++;
      if (blockCount && maxPlayTime > maxBlockTime) summary.recovered++;
    } else if (blockCount) {
      summary.blocked_without_start++;
    } else {
      summary.no_playback_observed++;
    }
  }
}

// Classify the whole run together. Never move just a block or an ending
// into another cohort when its panel version is missing or inconsistent.
export function panelVersions(events, build) {
  if (!checkBuild(build)) throw Error("Missing panel version");
  const groupsById = new Map();
  const fallback = new Map();
  const groupList = [];
  for (let i = 0; i < events.length; i++) {
    const row = events[i];
    const p = row.properties;
    if (p.tool !== "voice" || p.surface !== "panel" || p.client !== "openai" || isDiagnostic(row.event)) continue;
    const runId = p.run;
    const rel = p.release === undefined ? null : p.release;
    const did = row.distinct_id;
    let grp;
    if (typeof runId === "string") {
      grp = groupsById.get(runId);
      if (!grp) {
        grp = { release: rel, visit: did, rows: [], allMatch: true, next: null };
        groupsById.set(runId, grp);
        groupList.push(grp);
      } else {
        let cur = grp;
        while (cur.release !== rel || cur.visit !== did) {
          if (!cur.next) {
            cur.next = { release: rel, visit: did, rows: [], allMatch: true, next: null };
            groupList.push(cur.next);
            cur = cur.next;
            break;
          }
          cur = cur.next;
        }
        grp = cur;
      }
    } else {
      const key = JSON.stringify([rel, did, runId]);
      grp = fallback.get(key);
      if (!grp) {
        grp = { release: rel, visit: did, rows: [], allMatch: true, next: null };
        fallback.set(key, grp);
        groupList.push(grp);
      }
    }
    grp.rows.push(row);
    if (p.app_build !== build) grp.allMatch = false;
  }
  const matching = emptySummary();
  const stale_or_unknown = emptySummary();
  const validVisits = new Set();
  for (let i = 0; i < groupList.length; i++) {
    const grp = groupList[i];
    accumulateRunGroup(grp.rows, grp.allMatch ? matching : stale_or_unknown, validVisits);
  }
  return { matching, stale_or_unknown };
}

export function voiceSummary(events) {
  const summary = emptySummary();
  const groupsById = new Map();
  const groupList = [];
  const validVisits = new Set();
  for (let i = 0; i < events.length; i++) {
    const row = events[i];
    const p = row.properties;
    if (p.tool !== "voice" || p.surface !== "panel" || p.client !== "openai" || isDiagnostic(row.event)) continue;
    const ev = row.event;
    if (ev === "td_host" && p.action === "linked") continue;
    const did = row.distinct_id;
    let visitOk = validVisits.has(did);
    if (!visitOk && isId(did)) { validVisits.add(did); visitOk = true; }
    const runId = p.run;
    const rel = p.release;
    let grp = visitOk ? groupsById.get(runId) : undefined;
    if (!visitOk || (!grp && !isId(runId))) {
      if (unboundEvents.has(ev)) summary.unbound++;
      continue;
    }
    if (!grp) {
      grp = { release: rel, visit: did, rows: [], next: null };
      groupsById.set(runId, grp);
      groupList.push(grp);
    } else {
      let cur = grp;
      while (cur.release !== rel || cur.visit !== did) {
        if (!cur.next) {
          cur.next = { release: rel, visit: did, rows: [], next: null };
          groupList.push(cur.next);
          cur = cur.next;
          break;
        }
        cur = cur.next;
      }
      grp = cur;
    }
    grp.rows.push(row);
  }
  for (let i = 0; i < groupList.length; i++) {
    accumulateRunGroup(groupList[i].rows, summary, validVisits);
  }
  return summary;
}

// The link check for a signed-in initial trial. The window's one read_aloud
// offer hands its random call ID to the panel exactly once: by host:result when
// the panel had already opted in, or, when consent came after the offer, by
// host:linked beside the first run's start. No host:result is backfilled then.
// Only the first run carries a call ID, on its start and its finish. Nova and
// George also need that first take ready and played. Retry's first is cancelled.
function linkChecks(events, first, recipe) {
  const of = (event, action) => events.filter(e => e.event === event && (!action || e.properties.action === action));
  const called = e => e.properties.call_id != null;
  const offers = of("$mcp_tool_call").filter(e => e.properties.outcome === "panel_offered");
  const linked = of("td_host","linked"), results = of("td_host","result").filter(called);
  const starts = of("td_run_started").filter(called), finishes = of("td_run_finished").filter(called);
  const rows = {offers:offers.length, results:results.length, linked:linked.length,
    starts:starts.length, finishes:finishes.length};
  const own = first && runEvidence.get(first), call = offers[0]?.properties.call_id;
  if (offers.length !== 1 || !id.test(call) || !own?.start || first.outcome === "incomplete")
    return {rows, initial_link:false, linked_first_take:false};
  const time = e => Date.parse(e.timestamp), offered = time(offers[0]), started = own.start.time;
  const mine = e => e.distinct_id === own.visit && e.properties.call_id === call;
  const onFirst = e => mine(e) && e.properties.run === own.run;
  const [handoff] = [...linked, ...results];
  const route = linked.length + results.length === 1 && mine(handoff) && time(handoff) >= offered &&
    (linked.length ? onFirst(handoff) && Math.abs(time(handoff) - started) <= LINK_SKEW_MS : time(handoff) <= started);
  return {rows,
    initial_link:route && offered <= started && starts.length === 1 && onFirst(starts[0]),
    linked_first_take:finishes.length === 1 && onFirst(finishes[0]) &&
      (recipe === "retry" || first.outcome === "ready" && first.starts > 0)};
}

// With build, every in-scope panel run start and finish must carry exactly that
// app_build. A missing, "unknown" or different value fails the app_build check.
// With link, the initial offer must reach exactly the first run (linkChecks).
export function verifyVoice(input, sha, from, to, recipe, {controls=false, build=null, link=false} = {}) {
  const [lo,hi] = windowFor(sha,from,to);
  if (!["nova","george","retry","inspect"].includes(recipe)) throw Error("Unknown recipe");
  if (typeof controls !== "boolean") throw Error("controls must be true or false");
  if (controls && !["nova","george"].includes(recipe)) throw Error("Control checks require the nova or george recipe");
  if (typeof link !== "boolean") throw Error("link must be true or false");
  if (link && recipe === "inspect") throw Error("Link checks require the nova, george or retry recipe");
  build = checkBuild(build);
  if (build && recipe === "inspect") throw Error("Build checks require the nova, george or retry recipe");
  const {rows, legacy} = exportRows(input);
  if (build && legacy) throw Error("This export has no app_build column. Rerun --query and export again");
  const ids = new Set(), visits = new Map(), events = [];
  const builds = {matched:0, missing:0, mismatched:0};
  let outside = 0;
  for (const row of rows) {
    const {uuid, timestamp, distinct_id, event} = row, ms = parseInstant(timestamp);
    if (!id.test(uuid) || ids.has(uuid)) throw Error("Missing or duplicate event ID");
    ids.add(uuid);
    if (!Number.isFinite(ms)) throw Error("Event timestamps need a valid date, time and explicit zone");
    if (typeof event !== "string" || !event || typeof distinct_id !== "string" || !distinct_id ||
        columns.some(k => row[k] != null && !["string","number","boolean"].includes(typeof row[k])))
      throw Error("Malformed export row");
    // A row the query itself excludes means the export came from another query or window.
    const scoped = ms >= lo*1000 && ms < hi*1000 && row.release === sha && row.audit_release == null &&
      row.tool === "voice" && (event === "$mcp_tool_call"
        ? row.$mcp_tool_name === "read_aloud" && mcpClients.includes(row.$mcp_client_name)
        : row.surface === "panel" && row.client === "openai" && panelEvents.includes(event));
    if (!scoped) {
      outside++;
      continue;
    }
    if (build && (event === "td_run_started" || event === "td_run_finished")) {
      const b = row.app_build;
      builds[b === build ? "matched" : b == null || b === "" || b === "unknown" ? "missing" : "mismatched"]++;
    }
    if (!visits.has(distinct_id)) visits.set(distinct_id, visits.size+1);
    const properties = normalizeProperties(row);
    properties.visit = visits.get(distinct_id);
    events.push({event, uuid, timestamp:new Date(ms).toISOString(), distinct_id, properties});
  }
  const {runs,unbound,standaloneRestores} = groupRuns(events);
  const linked = handoffs(events);
  const offers = events.filter(e => e.event === "$mcp_tool_call" && e.properties.outcome === "panel_offered")
    .map(e => Date.parse(e.timestamp));
  const linkage = link ? linkChecks(events, runs[0], recipe) : null;
  let failed = null;
  if (recipe !== "inspect") {
    const [a,b] = runs, checks = {export_scope:!outside, unbound_events:!unbound,
      two_runs_one_visit:runs.length === 2 && a.visit === b.visit && a.time < b.time};
    if (build) checks.app_build = builds.matched > 0 && !builds.missing && !builds.mismatched;
    const ready = (r,n,reused,player) => r.outcome === "ready" && r.script && r.chunks === n && r.reused === reused &&
      r.generation_ms !== null && r.edited === (reused>0) && r.audio_s > 0 && r.silent === false && r.playback_ms !== null &&
      (player ? r.player === player : !!r.player) && !r.blocks;
    const saves = (r,requested,confirmed,declined) => r.requested === requested && r.confirmed === confirmed &&
      r.declined === declined && !r.other_exports && r.exports_paired;
    if (checks.two_runs_one_visit) {
      if (recipe !== "retry")
        checks.one_offer_before_first_run = linked.offered === 1 && offers.length === 1 && offers[0] <= a.time;
      if (recipe === "nova") Object.assign(checks, {
        first_take:ready(a,2,0,"web_audio"), edited_take:ready(b,2,1,"web_audio"),
        save_on_edit_only:saves(a,0,0,0) && saves(b,1,1,0)});
      if (recipe === "george") Object.assign(checks, {
        first_take:ready(a,6,0,"stream"), edited_take:ready(b,6,5,"stream"),
        save_then_decline_on_first:saves(a,2,1,1) && saves(b,0,0,0),
        copy_failed_on_first:a.copy_failed === 1 && !b.copy_failed,
        context_on_edit:b.context_sent === 1 && !a.context_sent && !a.context_failed && !b.context_failed});
      // Replay and pause happen after opting out, so they must not arrive.
      if (recipe === "retry") Object.assign(checks, {
        cancelled_before_playback:a.outcome === "cancelled" && !a.starts && !a.blocks,
        fresh_take:ready(b,6,0),
        no_replay_after_opt_out:b.starts === 1 && !b.controls.replayed && !b.controls.paused});
      if (controls) {
        const required = recipe === "nova" ? ["paused","resumed","ended","replayed","speed"] :
          ["paused","resumed","speed","seek"];
        Object.assign(checks, {
          single_start_per_take:a.starts === 1 && b.starts === 1,
          transport_controls:required.every(k => a.controls[k]>0) &&
            (recipe === "nova" ? b.controls.seek>0 : a.controls.speed>=2),
          controls_after_start:!a.early_controls && !b.early_controls});
      }
      if (linkage) Object.assign(checks,
        {initial_link:linkage.initial_link && linked.run_started === 1, linked_first_take:linkage.linked_first_take});
    }
    failed = Object.keys(checks).filter(k => !checks[k]);
  }
  return {sha,from,to,recipe,controls_required:controls,build_required:build,build_rows:build ? builds : null,
    link_required:link, link_rows:linkage?.rows ?? null,
    panel_checks_passed:failed && !failed.length,
    failed_checks:failed, offers:linked.offered, linked_starts:linked.run_started, unbound,
    source_rows:rows.length, out_of_scope:outside, standalone_restores:standaloneRestores, runs:runs.map(r=>({...r,time:new Date(r.time).toISOString()}))};
}

const usage = "Usage: node scripts/analytics/voice.mjs --query SHA FROM TO [--qa-run ID]\n" +
  "       node scripts/analytics/voice.mjs nova|george|retry|inspect SHA FROM TO [--controls] [--build APP_BUILD] [--require-link] < export";
// Returns {query:[SHA,FROM,TO,ID?]} or {mode,sha,from,to,controls,build,link}.
export function voiceArgs(argv) {
  if (argv[0] === "--query" && argv[4] === "--qa-run" && argv.length === 6) return {query:[...argv.slice(1,4),argv[5]]};
  const at = argv.indexOf("--build"), build = at < 0 ? null : argv[at+1];
  if (at >= 0 && (typeof build !== "string" || build.startsWith("-"))) throw Error(usage);
  const rest = at < 0 ? argv : [...argv.slice(0,at), ...argv.slice(at+2)];
  const flags = rest.filter(a => a.startsWith("-")), args = rest.filter(a => !a.startsWith("-"));
  if (at < 0 && flags.length === 1 && flags[0] === "--query" && args.length === 3) return {query:args};
  // An unknown or misspelt flag, or a second --build, must never fall back to a lenient check.
  if (args.length !== 4 || flags.some(f => !["--controls","--require-link"].includes(f))) throw Error(usage);
  const [mode,sha,from,to] = args;
  return {mode,sha,from,to,controls:flags.includes("--controls"),build:checkBuild(build),
    link:flags.includes("--require-link")};
}

function main(argv) {
  const cli = voiceArgs(argv);
  if (cli.query) return console.log(voiceQuery(...cli.query));
  const {mode,sha,from,to,controls,build,link} = cli;
  const text = readFileSync(0,"utf8").replace(/^\uFEFF/,"");
  if (!text.trim()) throw Error("Pipe the saved PostHog export to standard input");
  let input;
  try { input = JSON.parse(text); }
  catch { input = {results:text}; } // The connector's raw text still needs its exact header.
  const report = verifyVoice(input,sha,from,to,mode,{controls,build,link});
  console.log(JSON.stringify(report,null,2));
  if (report.panel_checks_passed === false) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
