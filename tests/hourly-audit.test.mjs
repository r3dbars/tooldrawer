import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { hourlyAudit, hourlyProbe } from "../scripts/qa/hourly-audit.mjs";
import { eventsFor, hourlyMatrix } from "../scripts/qa-matrix.mjs";
import { workerHarness, SITE, RELEASE } from "../scripts/faults/capture.mjs";

const enabled = { TOOLDRAWER_DIAGNOSTICS: "1" };
const url = SITE + "/api/local-events";

test("hourly probes share one fresh ID and the publisher reads it from the saved checks", () => {
  const parent = { ...enabled, QA_RUN:"abcdefghij", SECRET:"private" };
  const audit = hourlyAudit(parent);
  assert.notEqual(audit.qa_run, parent.QA_RUN);
  assert.notEqual(hourlyAudit(parent).qa_run, audit.qa_run);
  assert.deepEqual(audit.childEnv, { QA_RUN:audit.qa_run, TOOLDRAWER_QA_RUN:audit.qa_run });
  assert.equal(audit.headers["X-ToolDrawer-QA-Run"], audit.qa_run);
  const matrix = hourlyMatrix({hourly:{qa_run:audit.qa_run, checks:{}}});
  const receipts = eventsFor(matrix, "hourly", "0.5.2", "mac_arm64", parent.QA_RUN);
  assert.equal(receipts.length, 8);
  assert(receipts.every(e => e.properties.qa_run === audit.qa_run && e.properties.distinct_id === audit.qa_run));
  assert.equal(eventsFor(matrix,"quick","0.5.2","mac_arm64",parent.QA_RUN)[0].properties.qa_run,parent.QA_RUN);
  assert.throws(() => hourlyMatrix({hourly:{qa_run:"private.txt"}}));
  assert.match(eventsFor(hourlyMatrix({}),"hourly","0.5.2","mac_arm64")[0].properties.qa_run,/^[a-f0-9-]{36}$/);
});

test("hourly attribution refuses conflicting IDs and never decorates unrelated requests", () => {
  const post = { method:"POST", body:"private" };
  const env = { ...enabled, ...hourlyAudit(enabled).childEnv };
  for (const disabled of [{}, {...env, DO_NOT_TRACK:"1"}]) {
    assert.equal(hourlyAudit(disabled), null);
    assert.throws(() => hourlyProbe(url, post, disabled));
  }
  for (const bad of [enabled, {...env, QA_RUN:"private.txt"}, {...env, QA_RUN:"abcdefghij"}])
    assert.throws(() => hourlyProbe(url, post, bad));
  assert.throws(() => hourlyProbe(url, {...post,headers:{"x-tooldrawer-probe":"smoke"}}, env));
  assert.equal(hourlyProbe("https://example.org/api/local-events", post, env), post);
  assert.equal(hourlyProbe(url, {method:"GET"}, env).headers, undefined);
  const tagged = hourlyProbe(url, post, env);
  assert.equal(tagged.redirect, "error");
  assert.equal(tagged.body, post.body);
  assert.equal(tagged.headers.get("X-ToolDrawer-QA-Run"), env.QA_RUN);
});

test("the Worker keeps hosted and legacy CLI and stdio events on the same hourly receipt", {
  skip: !existsSync("src/worker/html.generated.js") && "run npm run build:ui first",
}, async t => {
  const h = await workerHarness();
  t.after(() => h.close());
  const audit = hourlyAudit(enabled);
  const env = { ...enabled, ...audit.childEnv };
  const capture = await h.record(async ctx => {
    for (const surface of ["cli", "stdio"]) {
      const body = JSON.stringify({tool:"redact", version:"0.5.2", surface, agent:"terminal", os:"linux",
        hits:0, attempts:0, bytes:0, download_ms:0, ok:true, ms:10});
      const init = hourlyProbe(url, {method:"POST",body,headers:{"content-length":String(body.length),
        "content-type":"application/json"}}, env);
      assert.equal((await h.send(ctx, new Request(url, init))).status, 204);
    }
    const response = await h.send(ctx, new Request(SITE+"/mcp", {method:"POST",
      headers:{...audit.headers,"content-type":"application/json",accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"open_tool",arguments:{tool_id:"cutout"}}})}));
    assert.equal(response.status, 200);
  });
  assert.deepEqual(capture.posthog.map(e=>e.event).sort(), ["$mcp_tool_call","tooldrawer_local_run","tooldrawer_local_run"]);
  for (const {properties:p} of capture.posthog)
    assert.deepEqual([p.release,p.audit_release,p.qa_run],["local",RELEASE,audit.qa_run]);
});
