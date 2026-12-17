import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { issueTicket, validTicket } from "../src/worker/panel-ticket.js";
import { collect } from "../src/worker/observability.js";

test("panel tickets expire and cannot move between keys", async () => {
  const key = randomUUID(), now = Date.now(), ticket = await issueTicket(key, now);
  assert.equal(await validTicket(key,ticket,now),true);
  assert.equal(await validTicket(key,ticket,now-1),false);
  assert.equal(await validTicket(key,ticket,now+1800000),false);
  assert.equal(await validTicket(randomUUID(),ticket,now),false);
  assert.equal(await validTicket(key,ticket.replace(/^./,"9"),now),false);
});

test("only signed panel batches reach the separate collector", async () => {
  const key = randomUUID(), ticket = await issueTicket(key);
  const event = {id:randomUUID(),visit:randomUUID(),surface:"panel",edition:"full",client:"grok",
    event:"playback",action:"started",tool:"voice"};
  const env = {APP_METRICS:"on",PROBE:"smoke",MCP_SESSION_KEY:key};
  async function submit({origin="null",events=[event],token=ticket,card=true}={}) {
    const req = new Request("https://tooldrawer.app/api/panel-events",{method:"POST",
      headers:{origin,"content-type":card?"text/plain;charset=UTF-8":"application/json"},
      body:JSON.stringify(card ? {ticket:token,events} : events)});
    return (await collect(req,env,{waitUntil(){}},card)).status;
  }
  assert.equal(await submit(),202);
  assert.equal(await submit({origin:"sand-mcp-app://card"}),202);
  assert.equal(await submit({origin:"https://other.example"}),403);
  assert.equal(await submit({card:false}),403);
  assert.equal(await submit({token:""}),403);
  assert.equal(await submit({token:await issueTicket(randomUUID())}),403);
  env.PANEL_ORIGINS = "https://panel.example";
  for (const client of ["claude","openai","t3","other"]) {
    const events = [{...event,client,basic:true}];
    assert.equal(await submit({events}),202);
    assert.equal(await submit({origin:env.PANEL_ORIGINS,events}),202);
  }
  for (const change of [{surface:"web"}, {client:"unknown-name"}, {device_class:"iPhone19,4"}, {direction:"free text"}, {position_s:-1}, {generation_pct:Infinity}, {text:"private"}])
    assert.equal(await submit({events:[{...event,...change}]}),400);
  env.EVENT_LIMIT={limit:async()=>({success:false})};
  assert.equal(await submit(),429);
});
