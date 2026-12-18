import test from "node:test";
import assert from "node:assert/strict";
import {sendProbe, verifyProbe, probeQuery} from "../scripts/voice-probe.mjs";
import {forward} from "../src/worker/observability.js";
const release = "f".repeat(40);
test("controlled probe requires six exact PostHog records and only the blocked Sentry receipt", async () => {
  const records = [], sentry = [];
  const m = await sendProbe(release,async (url,opts) => {
    assert.equal(opts.headers["X-ToolDrawer-Probe"],"audit");
    if (url.endsWith("/health")) return Response.json({release});
    // The collector adds the run named by the audit request header to each event.
    const run = opts.headers["X-ToolDrawer-QA-Run"];
    assert.match(run, /^[a-z0-9]{10}$/);
    const events = JSON.parse(opts.body).map(e => ({...e, qa_run:run}));
    await forward({PROBE:"audit",RELEASE_SHA:release,POSTHOG_PROJECT_TOKEN:"test",POSTHOG_REGION:"us",
      SENTRY_DSN:"https://"+"a".repeat(32)+"@o1.ingest.us.sentry.io/1"},events,async(url,{body})=>{
      if (url.includes("posthog")) for (const r of JSON.parse(body).batch)
        records.push({uuid:r.uuid, event:r.event, ...r.properties});
      else {
        const {event_id, environment, release} = JSON.parse(body.split("\n")[2]);
        sentry.push({event_id,environment,release});
      }
      return new Response(null,{status:200});
    });
    return new Response(null,{status:202,headers:{"X-Accepted-Events":String(events.length)}});
  });
  assert.ok(m.ids.every(id => probeQuery(m).includes(id)));
  assert.equal(verifyProbe(m,records.reverse(),sentry).ok,true);
  for (const [r,s] of [[records.slice(1),sentry],[records,[]],[records,[...sentry,...sentry]],
    [[...records,records[0]],sentry],[records.map(e=>({...e,action:"ready"})),sentry],
    [records.map(e=>({...e,qa_run:"zzzzzzzzzz"})),sentry]])
    assert.equal(verifyProbe(m,r,s).ok,false);
  assert.throws(()=>probeQuery({...m,ids:m.ids.map(()=>"bad")}));
  assert.match(probeQuery(m), /properties\.qa_run AS qa_run/);
  assert.equal(verifyProbe(m,records,sentry).qa_run, m.qa_run);
  assert.throws(()=>probeQuery({...m,qa_run:"Robin Example"}));
  // A manifest from before QA runs still verifies on its six IDs.
  const {qa_run, ...old} = m;
  assert.equal(verifyProbe(old,records,sentry).ok,true);
});
test("no collector post if the public release differs", async()=>{
  let calls=0;
  await assert.rejects(sendProbe(release,async()=>{ calls++; return Response.json({release:"stale"}); }),/mismatch/);
  assert.equal(calls,1);
});
test("a pipe export of a run-named probe needs the run on every row", () => {
  const ids = Array.from({length:6}, (_, i) => `c0ffee0${i}-babe-4fed-a11c-0123456789ab`);
  const steps = ["run_started|script","run_finished|ready","playback|blocked","playback|started","export|requested","export|declined"];
  const m = {release, qa_run:"h1j2k3l4m5", ids};
  const pipe = run => ({results:["uuid|event|action|release|audit_release|qa_run",
    ...steps.map((s, i) => { const [e, a] = s.split("|"); return `${ids[i]}|td_${e}|${a}|local|${release}|${run}`; })].join("\n")});
  assert.equal(verifyProbe(m, pipe("h1j2k3l4m5"), []).matched_posthog, 6);
  assert.equal(verifyProbe(m, pipe("zzzzzzzzzz"), []).matched_posthog, 0);
});
