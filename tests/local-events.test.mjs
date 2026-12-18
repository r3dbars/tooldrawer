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
