import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { verifyVoice, voiceArgs, voiceQuery } from "../scripts/analytics/voice.mjs";
import { report } from "../scripts/agent-report.mjs";

const args = ["a".repeat(40), "2026-12-14T20:00:00Z","2026-12-14T20:03:00Z"];
function example() {
  const distinct_id = randomUUID(), call_id = randomUUID(), rows = [];
  let run = randomUUID();
  function add(event,action,props={}) {
    rows.push({uuid:randomUUID(),timestamp:new Date(Date.parse(args[1])+1000*rows.length).toISOString(),
      distinct_id,run,event,action,tool:"voice",surface:"panel",client:"openai",release:args[0],...props});
  }
  add("$mcp_tool_call",null,{$mcp_client_name:"openai",$mcp_tool_name:"read_aloud",surface:"mcp",
    distinct_id:randomUUID(),run:null,call_id,outcome:"panel_offered"});
  for (let i=0;i<2;i++){
    run = randomUUID();
    add("td_run_started","script");
    add("td_run_finished","ready",{chunks:"2.0",reused:i,edited:!!i,silent:false,audio_s:6,ms:"421.0"});
    add("td_playback","started",{ms:"501.0",player:"web_audio"});
  }
  add("td_export","requested");
  add("td_export","host_confirmed");
  return rows;
}
const check = rows => verifyVoice(rows,...args,"nova");
test("bounded, scoped query and no content, account details or IDs in receipts", () => {
  assert.match(voiceQuery(...args),/LIMIT 501/);
  assert.throws(()=>voiceQuery("bad",...args.slice(1)));
  assert.throws(()=>voiceQuery(args[0],args[1],"2026-12-15T20:03:00Z"));
  const rows = example();
  rows[1].script = "hidden-canary";
  rows[3].timestamp = rows[2].timestamp;
  const r = check(rows.reverse());
  assert.equal(r.panel_checks_passed,true);
  assert.equal(r.linked_starts,0);
  assert.equal(r.runs[0].generation_ms,421);
  assert.equal(r.runs[1].playback_ms,501);
  assert.doesNotMatch(JSON.stringify(r),/hidden-canary|[a-f0-9]{8}-[a-f0-9]{4}-/);
});
test("missing, crossed, replay-only or duplicate evidence cannot pass", () => {
  const rows = example();
  for (const patch of [{distinct_id:randomUUID()},{run:randomUUID()},{client:"other"},
    {release:"b".repeat(40)},{audit_release:"a"},{surface:"web"},{tool:"redact"},{timestamp:"2020-01-01T00:00:00Z"}]) {
    assert.equal(check([...rows.slice(0,-1),{...rows.at(-1),...patch}]).panel_checks_passed,false);
  }
  assert.throws(()=>check([...rows,rows[2]]));
  assert.throws(()=>check(Array(501).fill(rows[2])));
  assert.equal(check([...rows,{...rows[2],uuid:randomUUID()}]).panel_checks_passed,false);
  rows[3].ms = null;
  assert.equal(check(rows).panel_checks_passed,false);
});
test("weekly agent report distinguishes a ready take from blocked playback and later recovery", () => {
  const rows = example();
  rows[3].action="blocked";
  const r = report(rows);
  assert.equal(r.chatgpt_voice.blocked_without_start,1);
  assert.equal(r.chatgpt_voice.started,1);
  assert.ok(r.next.some(s=>s.includes("blocked playback")));
  rows.push({...rows[3],action:"started",uuid:randomUUID(),timestamp:rows.at(-1).timestamp});
  assert.equal(report(rows).chatgpt_voice.recovered,1);
});

test("nearest-rank latency keeps small tails explicit and rejects missing samples", async () => {
  const {percentiles,benchmarkSummary} = await import("../scripts/voice/qa.mjs");
  assert.deepEqual(percentiles(Array.from({length:100},(_,i)=>100-i)),
    {n:100,p50:50,p90:90,p95:95,p99:99,max:100,p99_is_max:false});
  assert.equal(percentiles([1,4,3]).p99_is_max,true);
  assert.throws(()=>percentiles([null,3]));
  assert.throws(()=>benchmarkSummary([],[]));
});

test("a late PCM block shifts the clock so the next source cannot overlap it", async () => {
  const {SpeechQueue} = await import("../src/tools/voice-stream.mjs");
  const q = new SpeechQueue(()=>{}), times=[];
  q.ctx={currentTime:0,createBuffer:()=>({duration:1,copyToChannel(){}}),
    createBufferSource:()=>({connect(){},start:t=>times.push(t)})};
  const part = start=>({start,end:start+1,bytes:new Uint8Array(48000)});
  q.start([part(0)],1);
  q.ctx.currentTime=1.5;
  q.append(part(1));
  q.append(part(2));
  assert.deepEqual(times,[.045,1.5,2.5]);
  assert.ok(Math.abs(q.time-1) < 1e-9);
});

test("strict receipts require the actual transport actions on the intended takes", () => {
  const rows = example();
  const verify = () => verifyVoice(rows,...args,"nova",{controls:true}).panel_checks_passed;
  assert.equal(verify(),false);
  for (const action of ["paused","resumed","ended","replayed","speed","seek"])
    rows.push({...rows[action==="seek"?6:3], action, uuid:randomUUID(),ms:null});
  assert.equal(verify(),true);
  rows.push({...rows[3],uuid:randomUUID(),ms:null});
  assert.equal(verify(),false);
});

test("long streaming script needs the decline, copy failure and revised context on the right runs", () => {
  const rows = example();
  Object.assign(rows[2],{chunks:6});
  Object.assign(rows[5],{chunks:6,reused:5});
  rows[3].player = rows[6].player = "stream";
  for (const r of rows.slice(7)) r.run = rows[1].run;
  for (const [event,action] of [["td_export","requested"],["td_export","declined"],["td_action_taken","copy_failed"],["td_host","context_sent"]])
    rows.push({...rows[7],event,action,uuid:randomUUID(),run:rows[event==="td_host"?4:1].run});
  const verify = () => verifyVoice(rows,...args,"george").panel_checks_passed;
  assert.equal(verify(),true);
  rows.at(-1).run = rows[1].run;
  assert.equal(verify(),false);
});

test("retry receipts need cancellation before any playback and a fresh six-part result", () => {
  const rows = example().slice(0,7);
  rows[2].action = "cancelled";
  Object.assign(rows[5],{chunks:6,edited:false,reused:0});
  const verify = () => verifyVoice(rows,...args,"retry").panel_checks_passed;
  assert.equal(verify(),false);
  rows.splice(3,1);
  assert.equal(verify(),true);
  rows.at(-2).silent = "untrusted";
  assert.equal(verify(),false);
});

test("a browser grep that accidentally misses a required case cannot certify the suite", async () => {
  const { verifySuite } = await import("../scripts/voice/qa.mjs");
  const data = {stats:{expected:1},suites:[{specs:[{title:"repeated navigation and click",tests:[
    {status:"expected",results:[{status:"passed"}]}]}]}]};
  assert.equal(verifySuite(data,"bench").passed,1);
  assert.throws(()=>verifySuite(data,"quick"));
  data.stats.skipped=1;
  assert.throws(()=>verifySuite(data,"bench"));
});

// The December 14 windows, rebuilt from their saved receipts in the connector's
// format: arrival timestamps with microseconds and +00:00, a server-side offer,
// panel noise without a run and the old build's repeated untimed starts.
const SHA = "372c42f39e8b321facda2530486ea4bfbb0967e9";
const ready = (chunks,reused,audio_s,ms,warm=true) =>
  ({chunks,reused,edited:reused>0,warm,silent:false,audio_s,backend:"webgpu",ms});
const WINDOWS = {
  inspect:["2026-12-14T20:13:00Z","2026-12-14T20:14:30Z",10,[[20,"host","connected"],
    [51.493,"run_started","script",0],[52.245,"run_finished","ready",0,ready(2,0,6,752)],
    [52.4,"playback","blocked",0,{player:"web_audio"}]]],
  nova:["2026-12-14T20:14:30Z","2026-12-14T20:16:55Z",8,[[20,"host","connected"],
    [27.206,"run_started","script",0],[28.048,"run_finished","ready",0,ready(2,0,6,842)],
    [28.124,"playback","started",0,{ms:918,player:"web_audio"}],[36,"playback","started",0,{player:"web_audio"}],
    [44,"playback","started",0,{player:"web_audio"}],[64.767,"run_started","script",1],
    [65.019,"run_finished","ready",1,ready(2,1,6,252)],[65.07,"playback","started",1,{ms:303,player:"web_audio"}],
    [70,"playback","started",1,{player:"web_audio"}],[80,"export","requested",1],[86,"export","host_confirmed",1]]],
  george:["2026-12-14T20:16:55Z","2026-12-14T20:19:10Z",12,[[25,"host","connected"],
    [41.007,"run_started","script",0],[42.737,"playback","started",0,{ms:1730,player:"stream"}],
    [45.03,"run_finished","ready",0,ready(6,0,22,4023)],
    ...[50,53,55,58].map(s => [s,"playback","started",0,{player:"stream"}]),
    [60,"export","requested",0],[66,"export","host_confirmed",0],[70,"export","requested",0],
    [73,"export","declined",0],[76,"action_taken","copy_failed",0],[92.425,"run_started","script",1],
    [92.82,"playback","started",1,{ms:395,player:"stream"}],[92.858,"run_finished","ready",1,ready(6,5,22,433)],
    [110,"host","context_sent",1]]],
  retry:["2026-12-14T20:24:00Z","2026-12-14T20:25:58Z",null,[[30,"host","connected"],
    [48.961,"run_started","script",0],[50.449,"run_finished","cancelled",0,{ms:1488,warm:true,reused:0}],
    [53.572,"run_started","script",1],[55.479,"playback","started",1,{ms:1907,player:"stream"}],
    [58.621,"run_finished","ready",1,ready(6,0,21,5049,false)]]],
};
// visit, start, outcome, chunks, reused, edited, generation, starts, blocks, playback, player, saves, copy, context
const RECEIPTS = {
  inspect:[[2,"2026-12-14T20:13:51.493Z","ready",2,0,false,752,0,1,null,null,0,0,0,0,0]],
  nova:[[2,"2026-12-14T20:14:57.206Z","ready",2,0,false,842,3,0,918,"web_audio",0,0,0,0,0],
    [2,"2026-12-14T20:15:34.767Z","ready",2,1,true,252,2,0,303,"web_audio",1,1,0,0,0]],
  george:[[2,"2026-12-14T20:17:36.007Z","ready",6,0,false,4023,5,0,1730,"stream",2,1,1,1,0],
    [2,"2026-12-14T20:18:27.425Z","ready",6,5,true,433,1,0,395,"stream",0,0,0,0,1]],
  retry:[[1,"2026-12-14T20:24:48.961Z","cancelled",null,0,null,1488,0,0,null,null,0,0,0,0,0],
    [1,"2026-12-14T20:24:53.572Z","ready",6,0,false,5049,1,0,1907,"stream",0,0,0,0,0]],
};
const fields = ["visit","time","outcome","chunks","reused","edited","generation_ms","starts","blocks","playback_ms",
  "player","requested","confirmed","declined","copy_failed","context_sent"];
const stamp = (from,s) => new Date(Date.parse(from)+Math.round(s*1000)).toISOString().replace("T"," ").replace("Z","000+00:00");
function windowRows(recipe) {
  const [from,,offer,steps] = WINDOWS[recipe], visit = randomUUID(), runs = [randomUUID(),randomUUID()], rows = [];
  const base = {release:SHA,tool:"voice"};
  if (offer !== null) rows.push({...base,uuid:randomUUID(),timestamp:stamp(from,offer),distinct_id:randomUUID(),
    event:"$mcp_tool_call",$mcp_client_name:"openai",$mcp_tool_name:"read_aloud",outcome:"panel_offered",call_id:randomUUID()});
  for (const [s,event,action,run,props] of steps) rows.push({...base,uuid:randomUUID(),timestamp:stamp(from,s),
    distinct_id:visit,event:"td_"+event,action,surface:"panel",client:"openai",run:runs[run] ?? null,...props});
  return rows.sort((x,y) => x.timestamp.localeCompare(y.timestamp));
}
const cell = (k,v) => v == null ? "(null)" : typeof v === "boolean" ? (v ? "True" : "False") :
  typeof v === "number" ? v.toFixed(1) : v;
const projection = ["uuid","timestamp","distinct_id","event","release","surface","client","tool","action","run",
  "call_id","outcome","$mcp_client_name","$mcp_tool_name","player","chunks","edited","reused","ms","audio_s",
  "warm","backend","silent"];
const connectorText = rows => ["<taxonomy_warnings>", "Property audio_s has mixed types", "</taxonomy_warnings>",
  projection.join("|"), ...rows.map(r => projection.map(k => cell(k,r[k])).join("|"))].join("\n") + "\n";
const verifyWindow = (recipe,input = windowRows(recipe),opts) =>
  verifyVoice(input,SHA,...WINDOWS[recipe].slice(0,2),recipe,opts);
const picked = r => r.runs.map(run => fields.map(k => run[k]));

test("the four December 14 windows still give their saved receipts in every accepted export shape", () => {
  for (const recipe of Object.keys(WINDOWS)) {
    const rows = windowRows(recipe);
    for (const input of [rows, {results:connectorText(rows)},
      {columns:projection, results:rows.map(r => projection.map(k => r[k] ?? null)), hasMore:false, offset:0}]) {
      const r = verifyWindow(recipe,input);
      assert.equal(r.panel_checks_passed, recipe === "inspect" ? null : true, recipe);
      assert.deepEqual(r.failed_checks, recipe === "inspect" ? null : [], recipe);
      assert.deepEqual(picked(r), RECEIPTS[recipe], recipe);
      assert.deepEqual([r.offers,r.unbound,r.out_of_scope,r.source_rows], [recipe === "retry" ? 0 : 1,0,0,rows.length]);
      assert.doesNotMatch(JSON.stringify(r), /[a-f0-9]{8}-[a-f0-9]{4}-/);
    }
  }
  // The old build repeated starts, so the strict control mode still refuses those takes.
  for (const recipe of ["nova","george"])
    assert.ok(verifyWindow(recipe,undefined,{controls:true}).failed_checks.includes("single_start_per_take"));
});

test("paged, reshaped, partial or malformed exports are refused instead of scored", () => {
  const rows = windowRows("nova"), arrays = rows.map(r => projection.map(k => r[k] ?? null));
  const at = (i,patch) => rows.map((r,j) => j === i ? {...r,...patch} : r);
  for (const input of [null, 5, "rows", {}, {results:{}}, {results:null},
    {results:rows,hasMore:true}, {results:rows,next:"/next"}, {results:rows,offset:500}, {results:rows,offset:"x"},
    {results:rows,error:"Query timed out"}, {results:connectorText(rows),hasMore:true},
    {results:arrays}, {columns:[...projection].reverse(),results:arrays}, {columns:projection.slice(1),results:arrays},
    {columns:projection,results:[...arrays.slice(1),arrays[0].slice(1)]},
    {results:connectorText(rows).replace(/\|[^|\n]*\n$/,"\n")}, {results:connectorText(rows).replace("\nuuid|","\nid|")},
    [...rows,null], [...rows,[1,2]], at(3,{run:{}}), at(3,{ms:[918]}), at(3,{event:""}), at(3,{distinct_id:null}),
    at(3,{timestamp:"2026-12-14 20:14:58.124000"}), at(3,{timestamp:"2026-12-14T20:14:58"}),
    at(3,{timestamp:"2026-02-30T20:14:58Z"}), at(3,{timestamp:"2026-12-14T24:00:00Z"}),
    at(3,{timestamp:"2026-12-14T20:14:58+25:00"}), at(3,{timestamp:1797279298124}), at(3,{uuid:rows[3].uuid.toUpperCase()}),
    Array.from({length:501},() => ({...rows[3],uuid:randomUUID()}))])
    assert.throws(() => verifyWindow("nova",input), e => !(e instanceof TypeError), JSON.stringify(input)?.slice(0,80));
  for (const [from,to] of [["2026-02-30T00:00:00Z","2026-02-30T00:10:00Z"],["2026-12-14T20:00:00","2026-12-14T20:10:00"]])
    assert.throws(() => verifyVoice(rows,SHA,from,to,"nova"));
  assert.throws(() => verifyVoice(rows,[SHA],...WINDOWS.nova.slice(0,2),"nova"));
  assert.throws(() => verifyWindow("nova",rows,{controls:"yes"}));
  assert.throws(() => verifyWindow("retry",windowRows("retry"),{controls:true}));
  // An explicit offset is the same instant, so it still passes.
  const shifted = rows.map(r => ({...r,timestamp:new Date(Date.parse(r.timestamp.replace(" ","T")) - 6*3600e3)
    .toISOString().replace("Z","-06:00")}));
  assert.equal(verifyWindow("nova",shifted).panel_checks_passed,true);
});

test("an export from another window or query cannot pass, even if the recipe's own rows are present", () => {
  const rows = windowRows("nova"), last = rows.at(-1);
  const failing = extra => verifyWindow("nova",[...rows,{...last,uuid:randomUUID(),...extra}]);
  for (const extra of [{timestamp:stamp(WINDOWS.nova[0],-1)}, {timestamp:stamp(WINDOWS.nova[1],0)},
    {audit_release:""}, {release:SHA.slice(0,39)+"0"}, {event:"td_page_viewed"}, {client:"claude"}, {tool:"redact"},
    {event:"$mcp_tool_call",$mcp_tool_name:"open_tool"}, {event:"$mcp_tool_call",$mcp_client_name:"claude"}]) {
    const r = failing(extra);
    assert.equal(r.panel_checks_passed,false,JSON.stringify(extra));
    assert.deepEqual([r.failed_checks,r.out_of_scope],[["export_scope"],1],JSON.stringify(extra));
  }
  // A wider query that also covers the George session is not this window's export.
  assert.deepEqual(verifyWindow("nova",[...rows,...windowRows("george")]).failed_checks,["export_scope"]);
});

test("offers, saves and context outcomes must be singular, ordered and on the intended take", () => {
  const cases = {
    nova:[
      ["one_offer_before_first_run", rows => { rows[0].timestamp = stamp(WINDOWS.nova[0],30); }],
      ["one_offer_before_first_run", rows => { rows.push({...rows[0],uuid:randomUUID(),call_id:randomUUID()}); }],
      ["save_on_edit_only", rows => { rows.push({...rows.at(-1),uuid:randomUUID(),action:"failed"}); }],
      ["save_on_edit_only", rows => { rows.push({...rows.at(-1),uuid:randomUUID(),action:"unconfirmed"}); }],
      ["save_on_edit_only", rows => { [rows.at(-1).timestamp,rows.at(-2).timestamp] = [rows.at(-2).timestamp,rows.at(-1).timestamp]; }],
      ["save_on_edit_only", rows => { for (const r of rows.slice(-2)) r.run = rows[2].run; }],
      ["save_on_edit_only", rows => { rows.push({...rows.at(-2),uuid:randomUUID(),run:rows[2].run}); }],
    ],
    george:[
      ["save_then_decline_on_first", rows => { rows.find(r => r.action === "declined").action = "timeout"; }],
      ["save_then_decline_on_first", rows => rows.filter(r => r.event === "td_export").slice(2)
        .forEach((r,i) => Object.assign(r,{run:rows.at(-1).run,timestamp:stamp(WINDOWS.george[0],100+i)}))],
      ["copy_failed_on_first", rows => { rows.push({...rows.at(-1),uuid:randomUUID(),event:"td_action_taken",action:"copy_failed"}); }],
      ["context_on_edit", rows => { rows.push({...rows.at(-1),uuid:randomUUID(),action:"context_failed"}); }],
      ["context_on_edit", rows => { rows.push({...rows.at(-1),uuid:randomUUID(),run:rows[2].run}); }],
    ],
    retry:[
      ["no_replay_after_opt_out", rows => { rows.push({...rows.at(-2),uuid:randomUUID(),timestamp:stamp(WINDOWS.retry[0],70),ms:null}); }],
      ["no_replay_after_opt_out", rows => { rows.push({...rows.at(-2),uuid:randomUUID(),timestamp:stamp(WINDOWS.retry[0],70),action:"replayed",ms:null}); }],
      ["cancelled_before_playback", rows => { rows.push({...rows.at(-2),uuid:randomUUID(),run:rows[1].run,action:"blocked",ms:null}); }],
    ],
  };
  for (const [recipe,list] of Object.entries(cases)) for (const [check,mutate] of list) {
    const rows = windowRows(recipe);
    mutate(rows);
    assert.deepEqual(verifyWindow(recipe,rows).failed_checks,[check],recipe+" "+check+" "+mutate);
  }
});

test("strict control receipts refuse a control that arrived before its take started", () => {
  const rows = example();
  for (const action of ["paused","resumed","ended","replayed","speed","seek"])
    rows.push({...rows[action==="seek"?6:3], action, uuid:randomUUID(), ms:null});
  const verify = () => verifyVoice(rows,...args,"nova",{controls:true});
  assert.deepEqual(verify().failed_checks,[]);
  rows.at(-2).timestamp = rows[1].timestamp;
  assert.deepEqual(verify().failed_checks,["controls_after_start"]);
});

test("the command line refuses unknown flags and unreadable input instead of falling back", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = fileURLToPath(new URL("../scripts/analytics/voice.mjs", import.meta.url));
  const window = WINDOWS.nova.slice(0,2), rows = windowRows("nova");
  const cli = (argv,input = JSON.stringify(rows)) => spawnSync(process.execPath,[script,...argv],{input,encoding:"utf8"});
  const ok = cli(["nova",SHA,...window]);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(JSON.parse(ok.stdout).panel_checks_passed,true);
  assert.equal(cli(["nova",SHA,...window],"﻿"+connectorText(rows)).status,0);
  const strict = cli(["--controls","nova",SHA,...window]);
  assert.equal(strict.status,1);
  assert.equal(JSON.parse(strict.stdout).controls_required,true);
  for (const [argv,input] of [[["nova",SHA,...window,"--contrls"]], [["nova",SHA,...window,"-c"]],
    [["nova",SHA,...window,"extra"]], [["nova",SHA,window[0]]], [[]], [["--query",SHA,...window,"--controls"]],
    [["nova",SHA,...window],""], [["nova",SHA,...window],"{\"results\":"], [["nova",SHA,...window],"null"]]) {
    const r = cli(argv,input);
    assert.equal(r.status,2,argv.join(" ")+" "+input);
    assert.equal(r.stdout,"");
  }
  const query = cli(["--query",SHA,...window],"");
  assert.equal(query.status,0);
  assert.match(query.stdout,/LIMIT 501$/m);
});

test("a marked test run is selected by its id and exported as the release it tested", () => {
  const run = "a1b2c3d4e5", query = voiceQuery(...args,run);
  assert.match(query,/ properties\.release = 'local' AND properties\.audit_release = '[a-f0-9]{40}' AND properties\.qa_run = 'a1b2c3d4e5'\n/);
  assert.match(query,/properties\.`audit_release` AS `release`/);
  // Same columns in the same order as an unmarked export, so one checker reads both.
  const names = q => q.split("\n")[1].match(/(?<= AS `)[^`]+/g);
  assert.deepEqual(names(query),names(voiceQuery(...args)));
  assert.throws(()=>voiceQuery(...args,"x' OR 1=1"),/QA run/);
  assert.deepEqual(voiceArgs(["--query",...args,"--qa-run",run]),{query:[...args,run]});
  for (const argv of [["nova",...args,"--qa-run",run],["--query",...args,"--qa-run"]]) assert.throws(()=>voiceArgs(argv),/Usage/);
});
