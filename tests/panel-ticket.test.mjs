import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CLIENTS } from "../src/telemetry/client.js";
import { TICKET_RE } from "../src/telemetry/ticket-shape.js";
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

// The card drops a ticket of another shape, and with it every report it would send.
test("every client gets a ticket that the card accepts", async () => {
  const key = randomUUID();
  for (const client of [undefined, ...CLIENTS]) for (const probe of [{}, {audit:true}, {audit:true, parts:true, run:"a1b2c3d4e5"}, {audit:true, early:true}]) {
    const ticket = await issueTicket(key, Date.now(), client, probe), name = `${client} ${JSON.stringify(probe)}`;
    assert.match(ticket, TICKET_RE, name);
    assert.equal((await verifyTicket(key, ticket)).family, client ?? (probe.audit ? "other" : undefined), name);
  }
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
    ["?td_probe=audit&td_early=1", true], ["?td_early=1", false],
    ["?td_parts=1", false], ["", false], ["?td_probe=anything", false],
  ]) {
    const call = await post("/mcp" + query, {jsonrpc:"2.0", id:1, method:"tools/call",
      params:{name:"read_aloud", arguments:{text:"Canary private phrase"}}}, {"content-type":"application/json"});
    const ticket = (await call.json()).result._meta["tooldrawer/report"];
    const verified = await verifyTicket(env.MCP_SESSION_KEY, ticket);
    assert.ok(verified);
    assert.equal(!!verified.audit, audit);
    assert.equal(ticket.includes(".audit.parts."), audit && query.includes("td_parts=1"));
    assert.equal(ticket.includes(".audit.early."), audit && query.includes("td_early=1"));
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

test("an audit ticket signs its QA run, and a run never rides on a real ticket", async () => {
  const key = randomUUID(), now = Date.now(), run = "a1b2c3d4e5", hosted = "a1b2c3d4e5-m5mini";
  for (const id of [run, hosted]) {
    const ticket = await issueTicket(key, now, "claude", {audit:true, run:id});
    assert.ok(ticket.includes(".audit.qa-" + id + "."));
    assert.deepEqual(await verifyTicket(key, ticket, now), {family:"claude", audit:true, qa_run:id});
    // The run is signed: changing it breaks the ticket.
    assert.equal(await verifyTicket(key, ticket.replace(id, "zzzzzzzzzz"), now), false);
  }
  const parts = await issueTicket(key, now, "openai", {audit:true, parts:true, run});
  assert.ok(parts.includes(".audit.parts.qa-" + run + "."));
  assert.deepEqual(await verifyTicket(key, parts, now), {family:"openai", audit:true, qa_run:run});
  // No audit, no run. A malformed run is left out rather than signed.
  const real = await issueTicket(key, now, "claude", {run});
  assert.ok(!real.includes("qa-"));
  assert.deepEqual(await verifyTicket(key, real, now), {family:"claude"});
  for (const bad of ["UPPER12345", "short", "a1b2c3d4e5-", "a1b2c3d4e5-x", "a1b2c3d4e5.claude", "a1b2c3d4e5-aa-bb"]) {
    const t = await issueTicket(key, now, "claude", {audit:true, run:bad});
    assert.deepEqual(await verifyTicket(key, t, now), {family:"claude", audit:true}, bad);
  }
});

test("a native QA connector URL names its run on the tool call and on card reports", async t => {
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
  const run = "q9w8e7r6t5";
  for (const [query, headers, expected] of [
    ["?td_probe=audit&td_qa_run=" + run, {}, run],
    ["", {"X-ToolDrawer-Probe":"audit", "X-ToolDrawer-QA-Run":run}, run],
    // The first valid run wins, so a malformed header does not hide the one in the address.
    ["?td_probe=audit&td_qa_run=" + run, {"X-ToolDrawer-QA-Run":"Not-A-Run"}, run],
    // Never on real traffic, and never in a loose format.
    ["?td_qa_run=" + run, {}, undefined],
    ["", {"X-ToolDrawer-QA-Run":run}, undefined],
    ["?td_probe=audit&td_qa_run=Not-A-Run", {}, undefined],
  ]) {
    const call = await post("/mcp" + query, {jsonrpc:"2.0", id:1, method:"tools/call",
      params:{name:"read_aloud", arguments:{text:"Canary private phrase"}}}, {"content-type":"application/json", ...headers});
    const ticket = (await call.json()).result._meta["tooldrawer/report"];
    assert.equal((await verifyTicket(env.MCP_SESSION_KEY, ticket)).qa_run, expected, query);
    const events = [{id:randomUUID(), visit:randomUUID(), surface:"panel", edition:"full", client:"grok",
      basic:true, event:"playback", action:"started", tool:"voice"}];
    const res = await post("/api/panel-events", {ticket, events}, {origin:"null","content-type":"text/plain"});
    assert.equal(res.status, 202);
    assert.equal(res.headers.get("X-ToolDrawer-QA-Run"), expected ?? null);
    await Promise.all(jobs);
    assert.deepEqual(rows.map(r=>r.event).sort(), ["$mcp_tool_call", "td_playback"]);
    for (const {properties:p} of rows) assert.equal(p.qa_run, expected, query);
    rows.length = 0;
  }
});

test("verifyTicket never throws on crypto or decode failures and rejects non-strings", async t => {
  const key = randomUUID(), now = Date.now();
  const ticket = await issueTicket(key, now, "openai");
  assert.equal(await verifyTicket("", ticket, now), false);
  assert.equal(await verifyTicket(key, null, now), false);
  assert.equal(await verifyTicket(key, { ticket }, now), false);
  assert.equal(await issueTicket("", now), undefined);
  t.mock.method(crypto.subtle, "verify", () => { throw new Error("synthetic verify failure"); });
  assert.equal(await verifyTicket(key, ticket, now), false);
});

test("panel ticket HMAC key cache hits once per secret, invalidates on rotation, and never poisons on failed import", async t => {
  const keyA = randomUUID(), keyB = randomUUID(), keyC = randomUUID(), now = Date.now();
  const origImport = crypto.subtle.importKey.bind(crypto.subtle);
  let imports = 0, failOnce = false;
  t.mock.method(crypto.subtle, "importKey", (...args) => {
    imports++;
    if (failOnce) { failOnce = false; return Promise.reject(new Error("transient import failure")); }
    return origImport(...args);
  });

  // Repeated issue/verify with keyA should import the HMAC key exactly once.
  const tA1 = await issueTicket(keyA, now, "openai");
  const tA2 = await issueTicket(keyA, now + 1, "claude");
  assert.deepEqual(await verifyTicket(keyA, tA1, now), { family: "openai" });
  assert.deepEqual(await verifyTicket(keyA, tA2, now + 1), { family: "claude" });
  assert.equal(imports, 1, "cached key reused across repeated sign/verify");

  // Failed import on a new secret does not poison the cache for subsequent attempts.
  failOnce = true;
  await assert.rejects(() => issueTicket(keyC, now + 1, "cursor"), /transient import failure/);
  const tC = await issueTicket(keyC, now + 1, "cursor");
  assert.deepEqual(await verifyTicket(keyC, tC, now + 1), { family: "cursor" });

  // Rotating to keyB invalidates keyA tickets immediately and verifies keyB tickets cleanly.
  const tB = await issueTicket(keyB, now + 2, "cursor");
  assert.deepEqual(await verifyTicket(keyB, tB, now + 2), { family: "cursor" });
  assert.equal(await verifyTicket(keyB, tA1, now + 2), false);
  assert.equal(await verifyTicket(keyA, tB, now + 2), false);

  // Concurrent operations across alternating keys never cross-contaminate cached keys.
  const results = await Promise.all([
    verifyTicket(keyA, tA1, now),
    verifyTicket(keyB, tB, now + 2),
    verifyTicket(keyA, tB, now + 2),
    verifyTicket(keyB, tA1, now),
  ]);
  assert.deepEqual(results, [{ family: "openai" }, { family: "cursor" }, false, false]);
});
