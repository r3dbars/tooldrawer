import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { issueTicket, verifyTicket } from "../src/worker/panel-ticket.js";
import { collect } from "../src/worker/observability.js";

test("panel tickets expire and cannot move between keys", async () => {
  const key = randomUUID(), now = Date.now(), ticket = await issueTicket(key, now);
  const tagged = await issueTicket(key,now,"cursor");
  assert.deepEqual(await verifyTicket(key,tagged,now),{family:"cursor"});
  assert.equal(await verifyTicket(key,tagged.replace(".cursor.",".grok."),now),false);
  assert.equal(await verifyTicket(key,tagged.replace(".cursor.","."),now),false);
  assert.equal((await issueTicket(key,now,"private machine name")).split(".").length,3);
  assert.deepEqual(await verifyTicket(key,ticket,now),{family:undefined});
  assert.equal(await verifyTicket(key,ticket,now-1),false);
  assert.equal(await verifyTicket(key,ticket,now+1800000),false);
  assert.equal(await verifyTicket(randomUUID(),ticket,now),false);
  assert.equal(await verifyTicket(key,ticket.replace(/^./,"9"),now),false);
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
  for (const change of [{mcp_family:"cursor"},{surface:"web"}, {client:"unknown-name"}, {device_class:"iPhone19,4"}, {direction:"free text"}, {position_s:-1}, {generation_pct:Infinity}, {text:"private"}])
    assert.equal(await submit({events:[{...event,...change}]}),400);
  env.EVENT_LIMIT={limit:async()=>({success:false})};
  assert.equal(await submit(),429);
});

test("PostHog receives both caller and card families without the reporting ticket", async t => {
  const key = randomUUID(), ticket = await issueTicket(key, Date.now(), "cursor");
  const event = {id:randomUUID(), visit:randomUUID(), surface:"panel", edition:"full", client:"grok",
    basic:true, event:"export", action:"host_requested", tool:"voice"};
  const env = {APP_METRICS:"on", MCP_SESSION_KEY:key, POSTHOG_REGION:"us", POSTHOG_PROJECT_TOKEN:"synthetic"};
  const jobs = [], bodies = [];
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    bodies.push(opts.body);
    return new Response();
  });
  const req = new Request("https://tooldrawer.app/api/panel-events", {method:"POST",
    headers:{origin:"null","content-type":"text/plain"}, body:JSON.stringify({ticket,events:[event]})});
  const res = await collect(req, env, {waitUntil:task=>jobs.push(task)}, true);
  await Promise.all(jobs);
  assert.equal(res.status, 202);
  assert.equal(bodies.length, 1);
  assert.ok(!bodies[0].includes(ticket));
  const [row] = JSON.parse(bodies[0]).batch;
  assert.equal(row.event, "td_export");
  assert.equal(row.properties.mcp_family, "cursor");
  assert.equal(row.properties.client, "grok");
  assert.equal(row.properties.call_id, undefined);
});
