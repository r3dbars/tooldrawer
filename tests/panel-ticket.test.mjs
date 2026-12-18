import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { issueTicket, verifyTicket } from "../src/worker/panel-ticket.js";
import { collect } from "../src/worker/observability.js";

test("panel tickets expire, tolerate brief edge clock skew, and cannot move between keys", async () => {
  const key = randomUUID(), now = Date.now(), ticket = await issueTicket(key, now);
  const tagged = await issueTicket(key,now,"cursor");
  assert.deepEqual(await verifyTicket(key,tagged,now),{family:"cursor"});
  assert.equal(await verifyTicket(key,tagged.replace(".cursor.",".grok."),now),false);
  assert.equal(await verifyTicket(key,tagged.replace(".cursor.","."),now),false);
  assert.equal((await issueTicket(key,now,"private machine name")).split(".").length,3);
  assert.deepEqual(await verifyTicket(key,ticket,now),{family:undefined});
  // Brief cross-PoP / post-deploy clock skew up to 60s is tolerated; far-future is rejected.
  assert.deepEqual(await verifyTicket(key,ticket,now-1),{family:undefined});
  assert.deepEqual(await verifyTicket(key,ticket,now-60000),{family:undefined});
  assert.equal(await verifyTicket(key,ticket,now-60001),false);
  assert.deepEqual(await verifyTicket(key,ticket,now+1799999),{family:undefined});
  assert.equal(await verifyTicket(key,ticket,now+1800000),false);
  assert.equal(await verifyTicket(randomUUID(),ticket,now),false);
  assert.equal(await verifyTicket(key,ticket.replace(/^./,"9"),now),false);
});

test("only signed panel batches reach the separate collector", async () => {
  const key = randomUUID(), ticket = await issueTicket(key);
  const event = {id:randomUUID(),visit:randomUUID(),surface:"panel",edition:"full",client:"grok",
    event:"playback",action:"started",tool:"voice"};
  const env = {APP_METRICS:"on",PROBE:"smoke",MCP_SESSION_KEY:key};
  async function send({origin="null",events=[event],token=ticket,card=true}={}) {
    const headers = {"content-type":card?"text/plain;charset=UTF-8":"application/json"};
    if (origin !== null) headers.origin = origin;
    const req = new Request("https://tooldrawer.app/api/panel-events",{method:"POST",
      headers,
      body:JSON.stringify(card ? {ticket:token,events} : events)});
    return collect(req,env,{waitUntil(){}},card);
  }
  const submit = async opts => (await send(opts)).status;
  assert.equal(await submit(),202);
  assert.equal(await submit({origin:"sand-mcp-app://card"}),202);
  assert.equal(await submit({origin:"vscode-webview://0123456789abcdef"}),202);
  assert.equal(await submit({origin:"https://tooldrawer.app"}),202);
  assert.equal(await submit({origin:"https://web-sandbox.oaiusercontent.com"}),202);
  assert.equal(await submit({origin:"https://mcp-endpoint-e74a9ad090979cfb584a2afb5bd468cb.web-sandbox.oaiusercontent.com"}),202);
  assert.equal(await submit({origin:"https://asdk_app_0123456789abcdef0123456789abcdef.web-sandbox.oaiusercontent.com"}),202);
  assert.equal(await submit({origin:"https://0123456789abcdef0123456789abcdef.claudemcpcontent.com"}),202);
  // Missing Origin header is allowed on the signed collector without emitting Access-Control-Allow-Origin.
  const noOrigin = await send({origin:null});
  assert.equal(noOrigin.status,202);
  assert.equal(noOrigin.headers.get("access-control-allow-origin"),null);
  // Rejected ticket still echoes CORS for an allowed origin so the client can read 403 and stop cleanly.
  const badTicket = await send({origin:"https://web-sandbox.oaiusercontent.com",token:""});
  assert.equal(badTicket.status,403);
  assert.equal(badTicket.headers.get("access-control-allow-origin"),"https://web-sandbox.oaiusercontent.com");
  // Unknown, non-HTTPS, custom-port or spoofed origins are still rejected on the signed collector.
  for (const badOrigin of [
    "https://other.example",
    "http://tooldrawer-app.web-sandbox.oaiusercontent.com",
    "https://tooldrawer-app.web-sandbox.oaiusercontent.com:8443",
    "https://tooldrawer-app.web-sandbox.oaiusercontent.com.example",
    "https://a.b.web-sandbox.oaiusercontent.com",
    "https://not-32-hex.claudemcpcontent.com",
    "",
  ]) {
    const denied = await send({origin:badOrigin});
    assert.equal(denied.status,403,badOrigin);
    assert.equal(denied.headers.get("access-control-allow-origin"),null,badOrigin);
  }
  // The unsigned collector continues rejecting opaque, missing and wildcard-pattern origins.
  for (const unsignedBad of [
    null,
    "null",
    "https://web-sandbox.oaiusercontent.com",
    "https://asdk_app_0123456789abcdef0123456789abcdef.web-sandbox.oaiusercontent.com",
    "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com",
    "sand-mcp-app://card",
    "vscode-webview://0123456789abcdef",
    "https://grok.com",
  ]) {
    assert.equal(await submit({card:false,origin:unsignedBad}),403,String(unsignedBad));
  }
  assert.equal(await submit({token:""}),403);
  assert.equal(await submit({token:await issueTicket(randomUUID())}),403);
  env.PANEL_ORIGINS = "https://panel.example";
  for (const client of ["claude","openai","t3","other"]) {
    const events = [{...event,client,basic:true}];
    assert.equal(await submit({events}),202);
    const res = await send({origin:env.PANEL_ORIGINS,events});
    assert.equal(res.status,202);
    assert.equal(res.headers.get("access-control-allow-origin"),env.PANEL_ORIGINS);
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

test("a signed QA label cannot be added, removed or forged", async () => {
  const key = randomUUID(), now = Date.now();
  const qa = await issueTicket(key, now, "cursor", {audit:true});
  assert.deepEqual(await verifyTicket(key, qa), {family:"cursor", audit:true});
  assert.equal(await verifyTicket(key, qa.replace(".audit.", ".")), false);
  assert.equal(await verifyTicket(key, qa.replace(".audit.", ".audit.parts.")), false);
  const normal = await issueTicket(key, now, "cursor");
  assert.equal(await verifyTicket(key, normal.replace(".cursor.", ".cursor.audit.")), false);
});

test("native MCP audit URL marks both tool and headerless card reports, scoped to that ticket", async t => {
  const {default:worker} = await import("../src/worker/index.js");
  const env = {APP_METRICS:"on", MCP_POSTHOG:"on", MCP_SESSION_KEY:randomUUID(),
    POSTHOG_REGION:"us", POSTHOG_PROJECT_TOKEN:"synthetic", RELEASE_SHA:"abc1234", EVENT_LIMIT:{limit:async()=>({success:true})}};
  const jobs = [], rows = [], ctx = {waitUntil:task=>jobs.push(task)};
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    rows.push(...JSON.parse(opts.body).batch);
    return new Response();
  });
  const post = (path, body, headers) => worker.fetch(new Request("https://tooldrawer.app" + path,
    {method:"POST", headers, body:JSON.stringify(body)}), env, ctx);
  for (const [query, audit] of [
    ["?td_probe=audit", true], ["?td_probe=audit&td_parts=1", true],
    ["?td_parts=1", false], ["", false], ["?td_probe=anything", false],
  ]) {
    const call = await post("/mcp" + query, {jsonrpc:"2.0", id:1, method:"tools/call",
      params:{name:"read_aloud", arguments:{text:"Canary private phrase"}}}, {"content-type":"application/json"});
    const ticket = (await call.json()).result._meta["tooldrawer/report"];
    const verified = await verifyTicket(env.MCP_SESSION_KEY, ticket);
    assert.ok(verified);
    assert.equal(!!verified.audit, audit);
    assert.equal(ticket.includes(".audit.parts."), audit && query.includes("td_parts=1"));
    const events = [{id:randomUUID(), visit:randomUUID(), surface:"panel", edition:"full", client:"grok",
      basic:true, event:"playback", action:"started", tool:"voice"}];
    const res = await post("/api/panel-events", {ticket, events}, {origin:"null","content-type":"text/plain"});
    assert.equal(res.status, 202);
    await Promise.all(jobs);
    assert.deepEqual(rows.map(r=>r.event).sort(), ["$mcp_tool_call", "td_playback"]);
    for (const {properties:p} of rows) {
      assert.equal(p.release, audit ? "local" : env.RELEASE_SHA);
      assert.equal(p.audit_release, audit ? env.RELEASE_SHA : undefined);
    }
    assert.equal(rows.find(r=>r.event==="td_playback").properties.call_id, undefined);
    assert.ok(!JSON.stringify(rows).includes(ticket));
    assert.ok(!JSON.stringify(rows).includes("Canary private phrase"));
    rows.length = 0;
  }
});
