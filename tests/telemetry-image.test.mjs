import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { imageEvent } from "../src/tools/image-events.js";
import { diagnosticLog } from "../src/ui/metrics.js";
import imageControls from "../src/telemetry/controls/image.js";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { validEvent } from "../src/worker/event-schema.js";
import { collect } from "../src/worker/observability.js";

const labels = ["download_started", "download_completed", "generate_started", "generate_completed",
  "generate_failed", "unsupported", "saved", "pro_interest"];
const row = () => ({ tool: "generate-image", surface: "web", edition: "full",
  visit: randomUUID(), id: randomUUID(), event: "control", action: "image.saved" });

test("image dispatcher records only eight fixed actions and no caller data", () => {
  assert.deepEqual(imageControls, labels.map(label => "image." + label).sort());
  const start = diagnosticLog().length;
  const content = { prompt: "a red kite", name: "kite.png", url: "https://example.com/" };
  for (const bad of [null, undefined, ["saved"], content, Symbol(), { toString: () => "saved" },
    "saved ", "image.saved", "other", "a red kite", "constructor"]) imageEvent(bad);
  for (const label of labels) imageEvent(label, content);
  assert.deepEqual(diagnosticLog().slice(start).map(({ t: _time, ...entry }) => entry),
    labels.map(label => ({ event: "control", action: "image." + label, fields: { tool: "generate-image" }, sent: false })));
});

test("image controls are web only and detailed only, while basic shell events still validate", () => {
  const opened = { ...row(), event: "tool_opened", action: "route", basic: true };
  assert.ok(validEvent(opened));
  assert.equal(validEvent({ ...opened, surface: "panel" }), false);
  for (const action of imageControls) {
    const e = { ...row(), action };
    assert.ok(validEvent(e));
    for (const extra of [{ surface: "panel" }, { tool: "voice" }, { basic: true },
      { prompt: "a red kite" }, { action: "image.other" }]) assert.equal(validEvent({ ...e, ...extra }), false);
  }
});

test("image audit batch stays on local release with its QA run in mocked delivery", async t => {
  const jobs = [], rows = [], qa_run = newQaRun(), base = row();
  t.mock.method(globalThis, "fetch", async (_, init) => {
    rows.push(...JSON.parse(init.body).batch);
    return new Response();
  });
  const events = imageControls.map(action => ({ ...base, id: randomUUID(), action, probe: "audit", qa_run }));
  const request = new Request("https://tooldrawer.app/api/events", { method: "POST",
    headers: { origin: "https://tooldrawer.app", "content-type": "application/json" }, body: JSON.stringify(events) });
  const response = await collect(request, { APP_METRICS: "on", POSTHOG_PROJECT_TOKEN: "test",
    POSTHOG_REGION: "us", RELEASE_SHA: "abc123", EVENT_LIMIT: { limit: async () => ({ success: true }) } }, { waitUntil: job => jobs.push(job) });
  await Promise.all(jobs);
  assert.equal(response.headers.get("X-Accepted-Events"), "8");
  assert.deepEqual(rows.map(r => r.properties.action).sort(), imageControls);
  for (const { event, properties } of rows) {
    assert.equal(event, "td_control");
    assert.equal(properties.tool, "generate-image");
    assert.equal(properties.release, "local");
    assert.equal(properties.audit_release, "abc123");
    assert.equal(properties.qa_run, qa_run);
  }
});
