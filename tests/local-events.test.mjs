import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { localEvents, validLocalEvent } from "../src/worker/local-events.js";
const sample = {tool:"speak", version:"0.4.1", surface:"cli", agent:"terminal", os:"linux",
  hits:2, attempts:1, bytes:83, download_ms:8, ok:true, ms:100};
test("local runs accept only bounded metrics",async()=>{
  assert.ok(validLocalEvent(sample));
  for(const bad of [{path:"secret"}, {agent:"arbitrary"}, {ms:-1}, {version:"file"}, {bytes:Infinity}])
    assert.ok(!validLocalEvent({...sample,...bad}));
  const body=JSON.stringify(sample);
  const req=new Request("https://tooldrawer.app/api/local-events",{method:"POST",body,
    headers:{"content-length":String(body.length),"content-type":"application/json"}});
  const env={APP_METRICS:"on", POSTHOG_PROJECT_TOKEN:"test", PROBE:"smoke"};
  assert.equal((await localEvents(req.clone(),env,{})).status,204);
  env.EVENT_LIMIT={limit:async()=>({success:false})};
  assert.equal((await localEvents(req,env,{})).status,429);
});

test("every shipped local command has an allowed diagnostics label", () => {
  for (const {cliName} of LOCAL_TOOLS)
    assert.ok(validLocalEvent({...sample, tool:cliName}), cliName);
});

test("audit CLI rows are kept, marked as audit with their QA run, and smoke rows are dropped", async t => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_, init) => { sent.push(...JSON.parse(init.body).batch); return new Response(); });
  const body = JSON.stringify(sample);
  const post = headers => new Request("https://tooldrawer.app/api/local-events", {method:"POST", body,
    headers:{"content-length":String(body.length), "content-type":"application/json", ...headers}});
  const base = {APP_METRICS:"on", POSTHOG_PROJECT_TOKEN:"test", POSTHOG_REGION:"us", RELEASE_SHA:"abc1234"};
  const send = async (env, headers) => {
    const jobs = [];
    const status = (await localEvents(post(headers), env, {waitUntil:j => jobs.push(j)})).status;
    await Promise.all(jobs);
    return {status, rows:sent.splice(0)};
  };
  const run = "z1x2c3v4b5-m1linux";
  // Real traffic keeps its release.
  const real = await send(base);
  assert.equal(real.status, 204);
  assert.equal(real.rows[0].properties.release, "abc1234");
  assert.equal(real.rows[0].properties.audit_release, undefined);
  // Audit rows go out with release "local", so adoption queries skip them, and carry the run.
  const audit = await send({...base, PROBE:"audit", PROBE_RUN:run}, {"X-ToolDrawer-QA-Run":run});
  assert.equal(audit.status, 204);
  const p = audit.rows[0].properties;
  assert.deepEqual([p.release, p.audit_release, p.qa_run, p.tool], ["local", "abc1234", run, "speak"]);
  // An audit row with no run is kept without one.
  assert.equal((await send({...base, PROBE:"audit"})).rows[0].properties.qa_run, undefined);
  // Smoke sends nothing.
  assert.equal((await send({...base, PROBE:"smoke"})).rows.length, 0);
  // A run header on real traffic, or a malformed one, is refused.
  assert.equal((await send(base, {"X-ToolDrawer-QA-Run":run})).status, 400);
  assert.equal((await send({...base, PROBE:"audit"}, {"X-ToolDrawer-QA-Run":"Robin"})).status, 400);
  assert.equal(sent.length, 0);
});

test("the CLI package accepts exactly the same QA run format as the Worker", async () => {
  const { QA_RUN_RE } = await import("../src/telemetry/qa-run.js");
  const src = (await import("node:fs")).readFileSync(new URL("../packages/tooldrawer/src/core/diagnostics.mjs", import.meta.url), "utf8");
  assert.ok(src.includes(String(QA_RUN_RE)), "packages/tooldrawer diagnostics must copy QA_RUN_RE");
});
