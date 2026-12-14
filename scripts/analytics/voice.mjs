// Release checks read only the events needed to verify a signed-in ChatGPT run.
import { connectorRows, normalizeProperties } from "./export.mjs";
import { handoffs } from "./handoffs.mjs";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const columns = ["uuid","timestamp","distinct_id","event","release","surface","client","tool","action",
  "run","call_id","outcome","$mcp_client_name","$mcp_tool_name","player","chunks","edited","reused",
  "ms","audio_s","warm","backend","silent"];
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const limit = 500;
function windowFor(sha, from, to) {
  const times = [from,to].map(s => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) ? Date.parse(s)/1000 : NaN);
  const duration = times[1] - times[0];
  if (!/^[a-f0-9]{40}$/.test(sha) || !(duration > 0 && duration <= 3600)) throw Error("Expected a full release SHA and up to one hour UTC");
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
    "(event = '$mcp_tool_call' AND properties.$mcp_client_name IN ('openai','chatgpt') AND properties.$mcp_tool_name = 'read_aloud')",
    "OR (properties.surface = 'panel' AND properties.client = 'openai' AND event IN",
    "('td_host','td_run_started','td_run_finished','td_playback','td_export','td_action_taken','td_feedback','td_artifact','td_issue')))",
    "ORDER BY timestamp, uuid LIMIT "+(limit+1)
  ].join("\n");
}

function groupRuns(events) {
  const groups = new Map();
  let unbound = 0;
  for (const {event, distinct_id, timestamp, properties:p} of events) {
    if (p.tool !== "voice" || p.surface !== "panel" || p.client !== "openai") continue;
    if (!id.test(p.run) || !id.test(distinct_id)) {
      if (["td_run_started","td_run_finished","td_playback","td_export"].includes(event)) unbound++;
      continue;
    }
    const key = [p.release, distinct_id, p.run].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...p, event, time:Date.parse(timestamp) });
  }
  const runs = [];
  for (const group of groups.values()) {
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
    runs.push({
      visit:group[0].visit, time:group[0].time, outcome,
      script:starts[0]?.action === "script", chunks:number(end.chunks), reused:number(end.reused),
      edited:flag(end.edited), warm:flag(end.warm), silent:flag(end.silent), audio_s:number(end.audio_s),
      backend:["webgpu","wasm"].includes(end.backend) ? end.backend : null,
      generation_ms:number(end.ms), starts:play.length, blocks:blocked.length,
      playback_ms:timed.length === 1 ? timed[0].ms : null,
      player:["web_audio","stream"].includes(timed[0]?.player) ? timed[0].player : null,
      recovered:ready && blocked.length > 0 && play.some(p => p.time > blocked.at(-1).time),
      requested:count("export","requested"), confirmed:count("export","host_confirmed"),
      declined:count("export","declined"), copy_failed:count("action_taken","copy_failed"),
      context_sent:count("host","context_sent"),
      controls:Object.fromEntries(["paused","resumed","replayed","seek","speed","ended"]
        .map(action => [action,count("playback",action)]).filter(([,n]) => n)),
    });
  }
  return {runs:runs.sort((a,b) => a.time - b.time), unbound};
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

export function verifyVoice(input, sha, from, to, recipe, {controls=false} = {}) {
  const [lo,hi] = windowFor(sha,from,to);
  if (!["nova","george","retry","inspect"].includes(recipe)) throw Error("Unknown recipe");
  const rows = typeof input.results === "string" ? connectorRows(input.results, columns) : input.results ?? input;
  if (!Array.isArray(rows) || rows.length > limit || input.hasMore || input.next) throw Error("Incomplete export");
  const ids = new Set(), visits = new Map(), events = [];
  for (const row of rows) {
    const {uuid, timestamp, distinct_id, event} = row;
    const time = Date.parse(timestamp)/1000;
    if (!id.test(uuid) || ids.has(uuid)) throw Error("Missing or duplicate event ID");
    ids.add(uuid);
    if (!(time >= lo && time < hi) || row.release !== sha || row.audit_release || row.tool !== "voice") continue;
    if (event === "$mcp_tool_call") {
      if (row.$mcp_tool_name !== "read_aloud" || !["openai","chatgpt"].includes(row.$mcp_client_name)) continue;
    } else if (row.surface !== "panel" || row.client !== "openai") continue;
    if (!visits.has(distinct_id)) visits.set(distinct_id, visits.size+1);
    const properties = normalizeProperties(row);
    properties.visit = visits.get(distinct_id);
    events.push({event, uuid, timestamp, distinct_id, properties});
  }
  const {runs,unbound} = groupRuns(events);
  const linked = handoffs(events);
  const [a,b] = runs;
  const ready = (r,n,reused,player) => r.outcome === "ready" && r.script && r.chunks === n && r.reused === reused &&
    r.generation_ms !== null && r.edited === (reused>0) && r.audio_s > 0 && r.silent === false && r.playback_ms !== null &&
    (player ? r.player === player : !!r.player) && !r.blocks;
  const pair = runs.length === 2 && !unbound && a.visit === b.visit && a.time < b.time;
  let passed = null;
  if (recipe === "nova") passed = pair && linked.offered === 1 &&
    ready(a,2,0,"web_audio") && ready(b,2,1,"web_audio") && b.requested === 1 && b.confirmed === 1;
  if (recipe === "george") passed = pair && linked.offered === 1 &&
    ready(a,6,0,"stream") && ready(b,6,5,"stream") && a.requested === 2 &&
    a.confirmed === 1 && a.declined === 1 && a.copy_failed === 1 && b.context_sent === 1;
  if (recipe === "retry") passed = pair && a.outcome === "cancelled" && !a.starts && ready(b,6,0);
  if (controls) {
    if (!["nova","george"].includes(recipe)) throw Error("Control checks require the nova or george recipe");
    const required = recipe === "nova" ? ["paused","resumed","ended","replayed","speed"] :
      ["paused","resumed","speed","seek"];
    passed = passed && a.starts === 1 && b.starts === 1 && required.every(k => a.controls[k]>0)
      && (recipe === "nova" ? b.controls.seek>0 : a.controls.speed>=2);
  }
  return {sha,from,to,recipe,controls_required:controls,panel_checks_passed:passed, offers:linked.offered,
    linked_starts:linked.run_started, unbound, runs:runs.map(r=>({...r,time:new Date(r.time).toISOString()}))};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode,sha,from,to] = process.argv.slice(2);
  if (mode === "--query") console.log(voiceQuery(sha,from,to));
  else {
    const report = verifyVoice(JSON.parse(readFileSync(0,"utf8")),sha,from,to,mode,{controls:process.argv.includes("--controls")});
    console.log(JSON.stringify(report,null,2));
    if (report.panel_checks_passed === false) process.exitCode = 1;
  }
}
