import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fullMatrix, browserMatrix, eventsFor, post, protocolMatrix, stdioMatrix, hourlyMatrix } from "../scripts/qa-matrix.mjs";
import { CONTROLS } from "../src/telemetry/controls/index.js";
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
  assert.equal(protocolMatrix("").rows.length,TOOLS_CATALOG.length*2+1);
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

test("required cases use declared tools and surfaces even when titles mention another tool", () => {
  const make = (id, tags) => ({ ...spec(id, "expected", CONTROLS[0]), tags,
    title: "website instructions mention cutout in a card" });
  const panel = make("a", ["@required", "read_aloud", "directory-acceptance"]);
  const web = make("b", ["required", "clean_audio"]);
  const shared = make("c", ["required", "site"]);
  const plan = { specs: [panel, web, shared] };
  const { rows } = fullMatrix({ specs: [web, shared] }, plan);
  const summary = id => {
    const row = rows.find(r => r.qa_id === id);
    return [row.tool, row.qa_surface, row.qa_status];
  };
  assert.deepEqual(summary(panel.id), ["voice", "panel", "blocked"]);
  assert.deepEqual(summary(web.id), ["clean-audio", "web", "passed"]);
  assert.deepEqual(summary(shared.id), ["shell", "web", "passed"]);
  assert.ok(rows.some(r => r.tool === "cutout" && r.qa_case === "missing" && r.qa_surface === "web"));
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
  off.title = "@voice card stays silent with card switch through a sample and a save";
  assert.equal(browserMatrix({ specs: [off] }).rows[0].qa_case, "off");
  off.title = "@voice card: saves through the host with basic diagnostics, then the off switch stops them";
  assert(!fullMatrix(report, report).rows.some(r => r.tool === "voice" && r.qa_surface === "panel" && r.qa_case === "missing"));
});

test("a page load cannot replace a scheduled job that never saved a result", () => {
  const job = { ...spec("a", "skipped", CONTROLS[0]), tags: ["@required", "@voice", "@site"] };
  const load = { ...spec("b", "expected", CONTROLS[1]), tags: ["@site", "@atelier", "@voice"],
    title: "@site @atelier /voice loads standalone in dark" };
  const plan = { suites: [{ specs: [job, load] }] };
  const missing = () => fullMatrix(plan, plan).rows.some(row =>
    row.tool === "voice" && row.qa_surface === "web" && row.qa_case === "missing");
  assert.ok(missing());
  job.tests[0].status = "expected";
  assert.ok(!missing());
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
  const source = readFileSync(new URL("../packages/tooldrawer/test/mcp-stdio.test.mjs", import.meta.url), "utf8");
  const names = [...source.matchAll(/^ {2}it\("([^"]+)"/gm)].map(([, name]) => name);
  const tap = names.map((name, i) => `    ok ${i + 1} - ${name}`);
  const rows = stdioMatrix(tap.join("\n")).rows;
  assert.deepEqual(rows.map(r => r.tool).sort(), LOCAL_TOOLS.map(t => t.mcpName).sort());
  assert(rows.every(r => r.qa_status === "passed"));
  const duplicate = stdioMatrix([...tap, tap.find(line => line.includes(" - upscales "))].join("\n")).rows;
  assert.equal(duplicate.find(r => r.tool === "upscale").qa_status, "blocked");
  for (const tool of ["reframe_video", "find_moments", "identify_speakers", "remove_music"]) {
    const line = tap.find(l => l.includes(" - runs " + tool + " "));
    const remaining = tap.filter(l => l !== line);
    const status = lines => stdioMatrix(lines.join("\n")).rows.find(r => r.tool === tool).qa_status;
    assert.equal(status(remaining), "blocked");
    assert.equal(status([...remaining, line + " - canceled before saving"]), "blocked");
    assert.equal(status([...remaining, line + " with invalid input"]), "blocked");
    assert.equal(status([...remaining, line + " # SKIP no cached model"]), "skipped");
    assert.equal(status([...remaining, line + " # TODO export"]), "skipped");
    assert.equal(status([...remaining, line.replace("ok ", "not ok ")]), "failed");
  }
});

test("the nightly report lists every control, seen or not", () => {
  const { controls } = fullMatrix({}, {});
  assert.deepEqual(controls.map(row => row.control), CONTROLS);
  assert(controls.every(row => !row.observed));
});
