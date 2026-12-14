// Release checks read only the events needed to verify a signed-in ChatGPT run.
import { connectorRows, normalizeProperties } from "./export.mjs";
import { handoffs, LINK_SKEW_MS } from "./handoffs.mjs";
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
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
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

export function voiceQuery(sha, from, to) {
  const [lo,hi] = windowFor(sha,from,to);
  return [
    "SELECT uuid, timestamp, distinct_id, event,",
    columns.slice(4).map(k => "properties.`"+k+"` AS `"+k+"`").join(", "),
    "FROM events WHERE properties.release = '"+sha+"' AND properties.audit_release IS NULL",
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
  const groups = new Map();
  let unbound = 0;
  for (const {event, distinct_id, timestamp, properties:p} of events) {
    if (p.tool !== "voice" || p.surface !== "panel" || p.client !== "openai") continue;
    // A post-consent link names its run but is evidence about the call, not a
    // step of the run. It can arrive just before the start it accompanies.
    if (event === "td_host" && p.action === "linked") continue;
    if (!id.test(p.run) || !id.test(distinct_id)) {
      if (["td_run_started","td_run_finished","td_playback","td_export"].includes(event)) unbound++;
      continue;
    }
    const key = [p.release, distinct_id, p.run].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...p, event, distinct_id, time:Date.parse(timestamp) });
  }
  const runs = [];
  let standaloneRestores = 0;
  for (const group of groups.values()) {
    // A previously generated take can be restored inside this window. Keep
    // the receipt visible without inventing a new generation attempt.
    if (group.every(r => r.event === "td_artifact" && r.action === "restored")) {
      standaloneRestores++;
      continue;
    }
    group.sort((a,b) => a.time - b.time);
    const select = (name, action) => group.filter(r => r.event === "td_"+name && (!action || r.action === action));
    const starts = select("run_started"), ends = select("run_finished");
    const play = select("playback","started"), blocked = select("playback","blocked");
    const timed = play.filter(p => Number.isInteger(p.ms) && p.ms >= 0);
    const valid = starts.length === 1 && ends.length === 1 && group[0].time >= starts[0].time;
    const end = ends[0] ?? {};
    const ready = valid && end.action === "ready";
    const count = (e,a) => select(e,a).length;
    const flag = value => typeof value === "boolean" ? value : null;
    const number = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
    const outcome = valid && ["ready","failed","timeout","blocked","empty","cancelled"].includes(end.action)
      ? end.action : "incomplete";
    const exports = select("export"), resolved = exports.filter(r => r.action !== "requested");
    const run = {
      visit:group[0].visit, time:group[0].time, outcome,
      script:starts[0]?.action === "script", chunks:number(end.chunks), reused:number(end.reused),
      edited:flag(end.edited), warm:flag(end.warm), silent:flag(end.silent), audio_s:number(end.audio_s),
      backend:["webgpu","wasm"].includes(end.backend) ? end.backend : null,
      generation_ms:number(end.ms), starts:play.length, blocks:blocked.length,
      playback_ms:timed.length === 1 ? timed[0].ms : null,
      player:["web_audio","stream"].includes(timed[0]?.player) ? timed[0].player : null,
      recovered:ready && blocked.length > 0 && play.some(p => p.time > blocked.at(-1).time),
      requested:count("export","requested"), confirmed:count("export","host_confirmed"),
      declined:count("export","declined"),
      other_exports:exports.filter(r => !["requested","host_confirmed","declined"].includes(r.action)).length,
      // The panel holds one save dialog at a time: each request resolves once and
      // never before it was made. PostHog stamps arrival, so ties are allowed.
      exports_paired:exports.length === 2*resolved.length &&
        resolved.every((r,i) => exports.filter(q => q.action === "requested" && q.time <= r.time).length > i),
      copy_failed:count("action_taken","copy_failed"),
      context_sent:count("host","context_sent"), context_failed:count("host","context_failed"),
      controls:Object.fromEntries(controlActions
        .map(action => [action,count("playback",action)]).filter(([,n]) => n)),
      early_controls:group.filter(r => r.event === "td_playback" && controlActions.includes(r.action) &&
        !(r.time >= play[0]?.time)).length,
    };
    runEvidence.set(run, {visit:group[0].distinct_id, run:group[0].run, start:starts[0]});
    runs.push(run);
  }
  return {runs:runs.sort((a,b) => a.time - b.time), unbound, standaloneRestores};
}

// Classify the whole run together. Never move just a block or an ending
// into another cohort when its panel version is missing or inconsistent.
export function panelVersions(events, build) {
  if (!checkBuild(build)) throw Error("Missing panel version");
  const groups = new Map();
  for (const row of events) {
    const p = row.properties;
    if (p.tool !== "voice" || p.surface !== "panel" || p.client !== "openai") continue;
    const key = JSON.stringify([p.release, row.distinct_id, p.run]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const matching = [], other = [];
  for (const group of groups.values()) {
    const bucket = group.every(r => r.properties.app_build === build) ? matching : other;
    for (const row of group) bucket.push(row);
  }
  return { matching:voiceSummary(matching), stale_or_unknown:voiceSummary(other) };
}

export function voiceSummary(events) {
  const {runs,unbound} = groupRuns(events);
  const ready = runs.filter(r => r.outcome === "ready");
  return {runs:runs.length, unbound, incomplete:runs.filter(r=>r.outcome==="incomplete").length,
    ready:ready.length, started:ready.filter(r=>r.starts).length,
    blocked_without_start:ready.filter(r=>r.blocks && !r.starts).length,
    recovered:ready.filter(r=>r.recovered).length,
    no_playback_observed:ready.filter(r=>!r.blocks && !r.starts).length};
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

const usage = "Usage: node scripts/analytics/voice.mjs --query SHA FROM TO\n" +
  "       node scripts/analytics/voice.mjs nova|george|retry|inspect SHA FROM TO [--controls] [--build APP_BUILD] [--require-link] < export";
// Returns {query:[SHA,FROM,TO]} or {mode,sha,from,to,controls,build,link}.
export function voiceArgs(argv) {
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
