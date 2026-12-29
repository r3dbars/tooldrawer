// Report only bounded synthetic evidence. Never forward titles, requests, traces or errors.
//
//   node scripts/qa-matrix.mjs <protocol|stdio|hourly|browser|followup> <report> <build> <output> [--publish]
//
// Writes the report as telemetry events. browser also reads the plan named by TD_QA_PLAN. --publish
// sends them to PostHog with POSTHOG_PROJECT_TOKEN. docs/qa-fleet.md has the whole sequence.
import { randomUUID } from "node:crypto";
import { validQaRun } from "../src/telemetry/qa-run.js";
import { readFileSync, writeFileSync } from "node:fs";
import { guardArgs, isMain, refuse } from "./args.mjs";
import { CONTROLS, CONTROL_SET } from "../src/telemetry/controls/index.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { specLabels, specsIn, toolIndexFrom } from "./qa/flows.mjs";

const live = TOOLS_CATALOG.filter(t => t.status === "live");
const tools = new Set(live.map(t => t.id));
const toolIndex = toolIndexFrom(live);
const statusOf = (spec, test) => {
  if (test.status === "flaky") return "flaky";
  if (test.status === "skipped") return "skipped";
  if (!test.results?.length) return "blocked";
  if (test.results.length > 1) return test.results.at(-1).status === "passed" ? "flaky" : "failed";
  return spec.ok && test.status === "expected" && test.results[0].status === "passed" ? "passed" : "failed";
};
const duration = n => Number.isFinite(n) && n >= 0 ? { duration_ms: Math.min(Math.round(n),86400000) } : {};
const hosts = [["Grok Bot","grok"],["Claude","claude"],["ChatGPT","chatgpt"],["T3 Code","t3"],["Codex","codex"],["Links only","links"]];
function scenario(title) {
  if (/doNotTrack|Do Not Track/.test(title)) return "dnt";
  if (/globalPrivacyControl|Global Privacy Control/.test(title)) return "gpc";
  if (/@error\b|forced failure|blocked model|unreadable/.test(title) && !/every control/.test(title)) return "error";
  if (/every control|every .*control/.test(title)) return "controls";
  if (/privacy page keeps|card switch stops|stays silent with card switch|(?:website|web|card|telemetry the) off switch (?:stops|sends)/i.test(title)) return "off";
  if (/basic/.test(title)) return "basic";
  if (/export|WAV|TXT|save/.test(title)) return "export";
  return "journey";
}
function attribution(spec) {
  const { tags, toolSet, surfaces } = specLabels(spec, toolIndex);
  const required = tags.includes("required");
  const declared = required || tags.includes("site") || surfaces.has("panel");
  // A shared prerequisite cannot earn a tool a pass just by mentioning it.
  // Older journeys without tags still name their tool or surface in the title.
  let tool = toolSet.size === 1 ? [...toolSet][0] : "shell";
  if (!required && !toolSet.size && !/shell-/.test(spec.file))
    tool = spec.title.toLowerCase().split(/[^a-z0-9-]+/).find(label => tools.has(label)) || "shell";
  if (declared) return { tool, web: surfaces.has("web"), panel: surfaces.has("panel") };
  return {
    tool,
    web: /\b(web|website|site)\b/i.test(spec.title) || /shell-web|audio-controls|telemetry-basic/.test(spec.file),
    panel: /\b(card|panel|mcp|simulated)\b/i.test(spec.title) || /shell-panel|directory-acceptance/.test(spec.file),
  };
}
export function browserMatrix(report, collectControls=true) {
  const rows=[], observed = new Map(), cases = new Set();
  function visit(group) {
    for (const spec of group.specs || []) for (const t of spec.tests) {
      const name = spec.title;
      const { tool, web, panel } = attribution(spec);
      const host = hosts.find(([pattern])=>name.includes(pattern))?.[1];
      const result = t.results?.at(-1);
      const qa_status = statusOf(spec,t);
      if (!/^[a-f0-9-]{20,72}$/.test(spec.id) || cases.has(spec.id)) throw Error("Missing or duplicate case ID");
      cases.add(spec.id);
      rows.push({qa_case:scenario(name),qa_id:spec.id,tool,qa_status,
        qa_surface:panel ? web ? "both":"panel" : web ? "web":"other",
        ...(host ? {qa_host:host}:{}),...duration(result?.duration)});
      if (qa_status!=="passed" || !collectControls) continue;
      const labels = result.attachments?.find(a=>a.name==="qa-control-labels");
      if (!labels?.body) continue;
      for (const value of JSON.parse(Buffer.from(labels.body,"base64").toString())) {
        const [surface,label,...extra]=value.split("/");
        if (extra.length || !["web","panel"].includes(surface) || !CONTROL_SET.has(label)) throw Error("Unexpected control");
        if (!observed.has(label)) observed.set(label,new Set());
        observed.get(label).add(surface);
      }
    }
    for (const child of group.suites || []) visit(child);
  }
  visit(report);
  if (report.errors?.length) rows.push({tool:"shell",qa_case:"runner",qa_status:"failed",qa_surface:"local"});
  return {rows,controls:collectControls ? CONTROLS.map(control=>({
    control,web:!!observed.get(control)?.has("web"),panel:!!observed.get(control)?.has("panel"),
    observed:observed.has(control),
  })):[]};
}
// For the full sweep, a removed test or absent capture must not quietly turn green.
export function fullMatrix(report, plan) {
  const matrix=browserMatrix(report);
  const ids=new Set(matrix.rows.map(row=>row.qa_id));
  const expected=browserMatrix(plan,false).rows;
  // The scheduled plan names the jobs that prove each surface with @required.
  // A route load or a controls check cannot stand in for one of those jobs.
  const jobs = new Set(specsIn({ suites: [plan] })
    .filter(({ spec }) => specLabels(spec, toolIndex).tags.includes("required"))
    .map(({ spec }) => spec.id));
  for (const row of expected) {
    if (!ids.has(row.qa_id)) matrix.rows.push({...row,qa_status:"blocked"});
  }
  for (const tool of tools) for (const qa_surface of ["web","panel"]) {
    if (!matrix.rows.some(row=>row.tool===tool && [qa_surface,"both"].includes(row.qa_surface)
      && (!jobs.size || jobs.has(row.qa_id))
      && row.qa_status==="passed" && !["dnt","gpc","off","error"].includes(row.qa_case))) {
      matrix.rows.push({tool,qa_case:"missing",qa_status:"blocked",qa_surface});
    }
  }
  for (const qa_surface of ["web","panel"]) {
    if (!matrix.controls.some(row=>row[qa_surface]))
      matrix.rows.push({tool:"shell",qa_case:"capture",qa_status:"blocked",qa_surface});
  }
  return matrix;
}
export function protocolMatrix(log) {
  const labels = new Set([...log.matchAll(/^tools\/call ([a-z_0-9()-]+) OK:/gm)].map(m=>m[1]));
  const rows=TOOLS_CATALOG.flatMap(({id,mcpToolName})=>
    [[mcpToolName,"direct"],["open_tool("+id+")","open_tool"]].map(([label,qa_case])=>({
      tool:id,qa_surface:"loopback",qa_case,qa_status:labels.has(label)?"passed":"blocked"
    })));
  rows.push({tool:"catalog",qa_surface:"loopback",qa_case:"find_tool",
    qa_status:labels.has("find_tool()")?"passed":"blocked"});
  return {rows};
}
export function stdioMatrix(log) {
  const checks={
    speak:"runs speak and supports takeId revision at a different speed",
    transcribe:"runs transcribe on the generated WAV",
    clean_audio:"runs clean_audio on a synthetic noisy WAV with pause shortening",
    cutout:"runs cutout on a synthetic PNG",
    add_captions:"runs add_captions and reuses timed words",
    edit_video:"runs edit_video and transcribes its saved MP4",
    reframe_video:"runs reframe_video analyzeOnly, then re-exports from local cache with size and overrides",
    find_moments:"runs find_moments on a synthetic video",
    identify_speakers:"runs identify_speakers on a synthetic WAV",
    remove_music:"runs remove_music on a synthetic WAV",
    upscale:"upscales a transparent image with the requested width and detail",
  };
  // A negative test can start with the same words as the successful export.
  const results = log.split("\n").map(line =>
    line.trim().match(/^(?<failed>not )?ok \d+ - (?<title>.+?)(?: # (?<skip>SKIP|TODO)\b.*)?$/i)?.groups).filter(Boolean);
  const rows=Object.entries(checks).map(([tool,name])=>{
    const matches = results.filter(result => result.title === name);
    const qa_status = matches.length !== 1 ? "blocked" : matches[0].skip ? "skipped" :
      matches[0].failed ? "failed" : "passed";
    return {tool,qa_case:tool,qa_surface:"stdio",qa_status};
  });
  return {rows};
}
export function hourlyMatrix(report) {
  const cases={cli:["cutout","cli"],mcp:["cutout","stdio"],speech:["voice","cli"],
    transcribe:["transcribe","cli"],png:["image","local"],diagnostics:["cutout","local"],hostedAudit:["cutout","hosted"]};
  const rows=Object.entries(cases).map(([qa_case,[tool,qa_surface]])=>{
    const r=report.hourly?.checks?.[qa_case];
    return {qa_case,tool,qa_surface,qa_status:r?.ok===true?"passed":r?"failed":"blocked",...duration(r?.ms),
      ...(qa_case==="hostedAudit" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(r?.call)?{call_id:r.call}:{})};
  });
  const run = report.hourly?.qa_run;
  if (run !== undefined && !validQaRun(run)) throw Error("Invalid hourly QA run");
  return run === undefined ? {rows} : {rows, qa_run:run};
}
// qa_run is the runner's QA run id when it has one (src/telemetry/qa-run.js), so
// these receipts join the audit events that run sent; otherwise a fresh UUID.
export function eventsFor({rows,controls=[],qa_run:reported},qa_suite,qa_build,qa_target,run) {
  if (!rows.length || !["browser","hourly","protocol","stdio","quick","repeat","gpu","baseline","candidate","followup"].includes(qa_suite) ||
    !["mac_arm64","linux_arm64"].includes(qa_target) || !/^([a-f0-9]{40}|\d{1,4}\.\d{1,4}\.\d{1,4})$/.test(qa_build))
    throw Error("Invalid QA manifest");
  // The publisher may be a separate process. Only the hourly receipt can
  // identify the probes it already sent. Older receipts have no such field.
  const qa_run=qa_suite==="hourly" && validQaRun(reported) ? reported : validQaRun(run)?run:randomUUID();
  const event=(name,fields)=>({uuid:randomUUID(),event:"tooldrawer_qa_"+name,properties:{
    distinct_id:qa_run,$process_person_profile:false,$geoip_disable:true,release:"local",synthetic:true,
    qa_run,qa_target,qa_build,qa_suite,...fields}});
  const passed=rows.filter(r=>r.qa_status==="passed").length;
  const skipped=rows.filter(r=>r.qa_status==="skipped").length;
  const failed=rows.length-passed-skipped;
  return [...rows.map(row=>event("check",row)), ...controls.map(row=>event("control",row)),
    event("run",{planned:rows.length,passed,failed,skipped,controls:controls.length,observed:controls.filter(c=>c.observed).length,
      qa_status:failed?"failed":skipped?"skipped":"passed"})];
}
export async function post(events,env=process.env,send=fetch) {
  if(env.DO_NOT_TRACK==="1" || env.TOOLDRAWER_DIAGNOSTICS!=="1") throw Error("QA reporting disabled");
  if (!/^phc_[a-zA-Z0-9_-]+$/.test(env.POSTHOG_PROJECT_TOKEN) || !/^https:\/\/(us|eu)\.i\.posthog\.com$/.test(env.POSTHOG_HOST))
    throw Error("Missing QA configuration");
  for (let i=0;i<events.length;i+=75) {
    const response=await send(env.POSTHOG_HOST+"/batch/",{method:"POST",redirect:"error",credentials:"omit",
      headers:{"content-type":"application/json"},signal:AbortSignal.timeout(15000),
      body:JSON.stringify({api_key:env.POSTHOG_PROJECT_TOKEN,batch:events.slice(i,i+75)})});
    if (!response.ok) throw Error("QA ingestion HTTP "+response.status);
  }
}
if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const [suite,input,build,output,flag]=process.argv.slice(2);
  if (!output) refuse("Name the suite, its report, the build and the file to write.", import.meta);
  const raw=readFileSync(input,"utf8");
  const matrix=suite==="protocol"?protocolMatrix(raw):suite==="stdio"?stdioMatrix(raw):suite==="hourly"?hourlyMatrix(JSON.parse(raw)):
    suite==="browser"?fullMatrix(JSON.parse(raw),JSON.parse(readFileSync(process.env.TD_QA_PLAN,"utf8"))):browserMatrix(JSON.parse(raw),suite==="followup");
  if (suite==="followup") matrix.controls=matrix.controls.filter(c=>c.observed);
  const target=process.platform==="darwin"?"mac_arm64":"linux_arm64";
  if (process.arch!=="arm64" || !["darwin","linux"].includes(process.platform)) throw Error("Unconfigured QA device");
  // A Playwright report keeps the run in config.metadata (tests/qa/playwright.config.mjs).
  const reported=["protocol","stdio"].includes(suite)?undefined:JSON.parse(raw).config?.metadata?.qa_run;
  const events=eventsFor(matrix,suite,build,target,validQaRun(reported)?reported:process.env.QA_RUN);
  writeFileSync(output,JSON.stringify(events,null,2)+"\n",{mode:0o600,flag:"wx"});
  console.log(JSON.stringify(events.at(-1).properties));
  if (flag==="--publish") await post(events);
}
