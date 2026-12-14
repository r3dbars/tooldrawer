import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { verifyVoice, voiceQuery } from "../scripts/analytics/voice.mjs";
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
  const {percentiles,benchmarkSummary} = await import("../scripts/voice-qa.mjs");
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
  const { verifySuite } = await import("../scripts/voice-qa.mjs");
  const data = {stats:{expected:1},suites:[{specs:[{title:"repeated navigation and click",tests:[
    {status:"expected",results:[{status:"passed"}]}]}]}]};
  assert.equal(verifySuite(data,"bench").passed,1);
  assert.throws(()=>verifySuite(data,"quick"));
  data.stats.skipped=1;
  assert.throws(()=>verifySuite(data,"bench"));
});
