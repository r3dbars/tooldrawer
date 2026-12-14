import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/observability.js";

test("explicit retries, restored takes and opt-out keep the right run and visit", async t => {
  const storage = () => {
    const data = new Map();
    return {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v), removeItem:k => data.delete(k)};
  };
  const events = [];
  for (const [key,value] of Object.entries({
    self:globalThis, window:new EventTarget(), innerWidth:380, sessionStorage:storage(), localStorage:storage(),
    fetch:async (_,init) => { events.push(...JSON.parse(init.body)); },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  const { startMetrics, begin, opened, rememberArtifact, restoreArtifact, outcome } = await import("../src/ui/metrics.js");
  localStorage.setItem("td-metrics-v1","on");
  startMetrics("app");
  opened("voice","route");
  const take = {};
  const done = begin("voice","script");
  rememberArtifact(take);
  done("ready");
  begin("voice","script")("failed");
  begin("voice","script",{retry:true})("ready");
  restoreArtifact(take);
  outcome("export")("requested");
  const pending = begin("voice","script");
  for (const value of ["off","on"]) {
    localStorage.setItem("td-metrics-v1",value);
    window.dispatchEvent(new Event("storage"));
  }
  pending("ready");
  restoreArtifact(take);
  outcome("export")("requested");
  window.dispatchEvent(new Event("pagehide"));
  assert.ok(events.every(validEvent));
  const [first,failed,retry] = events.filter(e => e.event === "run_started");
  assert.equal(retry.retry_of,failed.run);
  assert.equal(retry.workflow,failed.run);
  assert.equal(events.filter(e => e.event === "run_finished").length,3);
  const [saved,unlinked] = events.filter(e => e.event === "export");
  assert.equal(saved.run,first.run);
  assert.equal(saved.workflow,first.run);
  assert.notEqual(unlinked.visit,first.visit);
  assert.equal(unlinked.run,undefined);
});
