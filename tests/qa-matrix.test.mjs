import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { fullMatrix, browserMatrix, eventsFor, post, protocolMatrix, stdioMatrix, hourlyMatrix } from "../scripts/qa-matrix.mjs";
import { CONTROLS } from "../src/telemetry/controls/index.js";
import { hostedMcpOmits } from "../src/edition.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

function spec(id, status, control) {
  return { id: id.repeat(40), file: "e2e-audio.spec.mjs", title: "@voice card: private-example.xyz",
    ok: true, tests: [{ status, results: [{ status: "passed", duration: 9, error: "private-example.xyz",
      attachments: [{ name:"qa-control-labels", body:Buffer.from(JSON.stringify(["panel/"+control])).toString("base64") }]
    }] }] };
}
test("QA keeps skipped and flaky cases separate and only credits controls from a passing journey",()=>{
  const cases=[spec("a","expected",CONTROLS[0]),spec("b","flaky",CONTROLS[1]),spec("c","skipped",CONTROLS[2])];
  const data=browserMatrix({suites:[{specs:cases}]});
  const batch=eventsFor(data,"browser","a".repeat(40),"mac_arm64");
  assert.equal(batch.at(-1).properties.observed,1);
  assert.equal(batch.at(-1).properties.failed,1);
  assert.equal(batch.at(-1).properties.skipped,1);
  assert.equal(data.controls[0].panel,true);
  assert(!JSON.stringify(batch).includes("private-example"));
  assert(batch.every(e=>e.properties.synthetic && e.properties.release==="local" && !e.properties.$process_person_profile));
  assert.throws(()=>browserMatrix({specs:[cases[0],cases[0]]}));
  assert.throws(()=>browserMatrix({specs:[spec("a","expected","unknown.text")]}));
});
test("QA never infers tool coverage from an empty, partial or skipped report",()=>{
  assert.equal(protocolMatrix("").rows.length,TOOLS_CATALOG.filter(t=>!hostedMcpOmits.includes(t.id)).length*2+1);
  assert(protocolMatrix("").rows.every(r=>r.qa_status==="blocked"));
  assert.equal(stdioMatrix("").rows.length,LOCAL_TOOLS.length);
  assert.equal(stdioMatrix("ok 1 - runs cutout on a synthetic PNG # SKIP").rows.find(r=>r.tool==="cutout").qa_status,"skipped");
  assert(hourlyMatrix({}).rows.every(r=>r.qa_status==="blocked"));
  assert.throws(()=>eventsFor(browserMatrix({}),"browser","0.5.2","mac_arm64"));
});
test("QA publishing is opt-in, respects DNT and reports partial delivery",async()=>{
  const env={POSTHOG_PROJECT_TOKEN:"phc_example",POSTHOG_HOST:"https://us.i.posthog.com"};
  const events=eventsFor(browserMatrix({specs:[spec("a","expected",CONTROLS[0])]}),"browser","0.5.2","mac_arm64");
  let calls=0;
  const send=async()=>new Response(null,{status:++calls===1?200:503});
  await assert.rejects(post(events,env,send),/disabled/);
  env.TOOLDRAWER_DIAGNOSTICS="1";
  await assert.rejects(post(events,{...env,DO_NOT_TRACK:"1"},send),/disabled/);
  assert.equal(calls,0);
  await assert.rejects(post(events,env,send),/503/);
  assert.equal(calls,2);
});
test("a partial browser report cannot pass the full web and panel matrix",()=>{
  const a=spec("a","expected",CONTROLS[0]), b=spec("b","expected",CONTROLS[1]);
  const {rows}=fullMatrix({specs:[a]},{specs:[a,b]});
  assert(rows.some(r=>r.qa_id===b.id && r.qa_status==="blocked"));
  assert(rows.some(r=>r.tool==="voice" && r.qa_surface==="web" && r.qa_case==="missing"));
  assert(rows.some(r=>r.qa_surface==="web" && r.qa_case==="capture"));
  assert(!rows.some(r=>r.qa_surface==="panel" && r.qa_case==="capture"));
});

test("a skipped journey or a privacy suppression check cannot fill a tool slot", () => {
  const skipped = spec("a","skipped",CONTROLS[0]);
  const off = spec("b","expected",CONTROLS[1]);
  off.title = "@voice card switch stops every report through save";
  const failed = spec("c","unexpected",CONTROLS[2]);
  failed.tests[0].results = [{status:"failed"}, {status:"timedOut"}];
  const report = {specs:[skipped, off, failed]};
  const {rows} = fullMatrix(report, report);
  assert.equal(rows.find(r => r.qa_id === failed.id).qa_status, "failed");
  assert.equal(rows.find(r => r.qa_id === off.id).qa_case, "off");
  assert(rows.some(r => r.tool === "voice" && r.qa_surface === "panel" && r.qa_case === "missing"));
  off.title = "@voice card: saves through the host with basic diagnostics, then the off switch stops them";
  assert(!fullMatrix(report, report).rows.some(r => r.tool === "voice" && r.qa_surface === "panel" && r.qa_case === "missing"));
});
test("QA receipts reuse the runner's QA run id so they join its audit events",()=>{
  const data=browserMatrix({specs:[spec("a","expected",CONTROLS[0])]});
  const joined=eventsFor(data,"browser","0.5.2","mac_arm64","p0o9i8u7y6-m5");
  assert(joined.every(e=>e.properties.qa_run==="p0o9i8u7y6-m5" && e.properties.distinct_id==="p0o9i8u7y6-m5"));
  for (const bad of [undefined,"Robin Example","x' OR 1=1"]) {
    const fresh=eventsFor(data,"browser","0.5.2","mac_arm64",bad);
    assert.match(fresh[0].properties.qa_run,/^[0-9a-f-]{36}$/);
  }
});

test("hosted tools require website, panel, protocol and local stdio checks", () => {
  const {rows} = fullMatrix({}, {});
  for (const tool of TOOLS_CATALOG.map(t => t.id)) {
    assert(rows.some(r => r.tool === tool && r.qa_surface === "web" && r.qa_status === "blocked"));
    assert(rows.some(r => r.tool === tool && r.qa_surface === "panel" && r.qa_status === "blocked"));
    assert.equal(protocolMatrix("").rows.filter(r => r.tool === tool).length, 2);
  }
  assert(stdioMatrix("").rows.some(r => r.tool === "cutout" && r.qa_status === "blocked"));
});

test("stdio receipts track the current package tests and reject duplicate results", () => {
  const tap = [
    "runs speak and supports takeId revision",
    "runs transcribe on the generated WAV",
    "upscales a transparent image with the requested width and detail",
    "runs cutout on a synthetic PNG",
    "runs clean_audio on a synthetic noisy WAV with pause shortening",
    "runs add_captions and reuses timed words",
    "runs edit_video and transcribes its saved MP4",
    "runs reframe_video and saves a vertical MP4 beside the video",
    "runs find_moments on a synthetic video",
    "runs identify_speakers on a synthetic WAV",
    "runs remove_music on a synthetic WAV",
  ].map((name, i) => `    ok ${i + 1} - ${name}`);
  const rows = stdioMatrix(tap.join("\n")).rows;
  assert.deepEqual(rows.map(r => r.tool).sort(), LOCAL_TOOLS.map(t => t.mcpName).sort());
  assert(rows.every(r => r.qa_status === "passed"));
  const duplicate = stdioMatrix([...tap, tap[2]].join("\n")).rows;
  assert.equal(duplicate.find(r => r.tool === "upscale").qa_status, "blocked");
});

test("nightly controls retain unobserved live actions and exclude retired video actions", () => {
  const {controls} = fullMatrix({}, {});
  assert(controls.some(row => row.control === "vision.cutout_compare" && !row.observed));
  assert(!controls.some(row => row.control === "video.clip_play"));
});
