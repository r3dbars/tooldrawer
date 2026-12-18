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
    const events = JSON.parse(opts.body);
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
    [[...records,records[0]],sentry],[records.map(e=>({...e,action:"ready"})),sentry]])
    assert.equal(verifyProbe(m,r,s).ok,false);
  assert.throws(()=>probeQuery({...m,ids:m.ids.map(()=>"bad")}));
});
test("no collector post if the public release differs", async()=>{
  let calls=0;
  await assert.rejects(sendProbe(release,async()=>{ calls++; return Response.json({release:"stale"}); }),/mismatch/);
  assert.equal(calls,1);
});
