import { readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";

// Website basic diagnostics are on by default. Read the actual report bodies a
// fresh browser sends, without opting in, and check what they carry.
const canary = "halvorsen-private-4417";

async function reports(page) {
  const bodies = [];
  await page.route("**/api/events", async route => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      bodies.push(req.postData() || "");
    }
    await route.fulfill({ status: 202 });
  });
  return { bodies, events: () => bodies.flatMap(b => JSON.parse(b)) };
}

function basicOnly(events) {
  expect(events.length).toBeGreaterThan(0);
  for (const e of events) {
    expect(e.basic, JSON.stringify(e)).toBe(true);
    expect(e.surface).toBe("web");
    expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
    for (const key of Object.keys(e)) expect(BASIC_FIELD_SET.has(key), key).toBe(true);
    expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  }
}

test("@telemetry @transcribe website basic diagnostics report model loading and time to first words, never the words", async ({ page }) => {
  test.setTimeout(240_000);
  const { bodies, events } = await reports(page);
  await page.goto("/transcribe");
  const speech = await readFile("public/examples/george.mp3");
  await page.locator("#tx-file").setInputFiles({ name: canary + ".mp3", mimeType: "audio/mpeg", buffer: speech });
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/\w{4,}/, { timeout: 180_000 });
  await expect.poll(() => events().some(e => e.event === "ttfv"), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => events().some(e => e.event === "run_finished"), { timeout: 30_000 }).toBe(true);

  const all = events();
  basicOnly(all);
  const loads = all.filter(e => e.event === "model_load" && e.model_id === "moonshine").map(e => e.action);
  for (const stage of ["start", "fetch_start", "fetch_done", "session_created", "ready"]) expect(loads).toContain(stage);
  // One load: every stage shares its ID and says exactly which file and library ran.
  const stages = all.filter(e => e.event === "model_load" && e.model_id === "moonshine");
  const load = stages[0].load;
  expect(load).toMatch(/^[0-9a-f-]{36}$/);
  for (const e of stages) expect(e, e.action).toMatchObject({ load, model_rev: "moonshine-tiny-onnx-a6da124", model_variant: "q8" });
  expect(["transformers-4-3-2", "tooldrawer-js"]).toContain(stages.find(e => e.action === "ready").runtime);
  expect(all.find(e => e.event === "run_finished" && e.tool === "transcribe")?.load, "the run names its load").toBe(load);
  const ttfv = all.find(e => e.event === "ttfv");
  expect(ttfv).toMatchObject({ tool: "transcribe", action: "first_words", input_kind: "file" });
  expect(ttfv.ttfv_ms).toBeGreaterThan(0);
  expect(ttfv.load).toBe(load);

  // Nothing the person supplied: not the file name, not the transcript.
  const text = (await output.textContent()).toLowerCase();
  const words = [...new Set(text.match(/[a-z]{6,}/g) || [])];
  expect(words.length).toBeGreaterThan(0);
  const sent = bodies.join("\n").toLowerCase();
  expect(sent).not.toContain(canary);
  expect(sent).not.toContain(".mp3");
  for (const word of words) expect(sent, word).not.toContain(word);
  await test.info().attach("basic-web-events.json", { body: JSON.stringify(all, null, 1), contentType: "application/json" });
});

test("@telemetry @transcribe a blocked model download reports the failed load and its error code by default", async ({ page }) => {
  test.setTimeout(120_000);
  const { bodies, events } = await reports(page);
  const origin = new URL(test.info().project.use.baseURL).origin;
  // Every third-party request fails, like a network or content blocker would.
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.fallback() : route.abort("blockedbyclient"));
  await page.goto("/transcribe");
  const speech = await readFile("public/examples/george.mp3");
  await page.locator("#tx-file").setInputFiles({ name: canary + ".mp3", mimeType: "audio/mpeg", buffer: speech });
  await expect.poll(() => events().some(e => e.event === "error" && e.err_code && !e.fallback), { timeout: 90_000 }).toBe(true);
  await expect.poll(() => events().some(e => e.event === "model_load" && e.action === "failed" && !e.fallback), { timeout: 30_000 }).toBe(true);

  const all = events();
  basicOnly(all);
  const loads = all.filter(e => e.event === "model_load" && e.action === "failed");
  const failed = loads.filter(e => !e.fallback);
  const background = loads.filter(e => e.fallback);
  expect(background.length).toBeLessThanOrEqual(1);
  expect(new Set(loads.map(e => e.load)).size).toBe(loads.length);
  expect(failed).toHaveLength(1);
  expect(failed[0]).toMatchObject({ tool: "transcribe", model_id: "moonshine", err_code: expect.any(String) });
  const errors = all.filter(e => e.event === "error" && e.model_id === "moonshine" && !e.fallback);
  expect(errors).toHaveLength(1);
  expect(errors[0].load).toBe(failed[0].load);
  expect(errors[0]).toMatchObject({ tool: "transcribe", err_name: expect.any(String), err_code: expect.any(String) });
  expect(errors[0].action).toMatch(/^model_|^worker$/);
  expect(all.some(e => "err_msg" in e), "basic reports never carry messages").toBe(false);
  const sent = bodies.join("\n");
  expect(sent).not.toContain(canary);
  expect(sent).not.toMatch(/https?:|jsdelivr|huggingface/);
  await test.info().attach("basic-web-failure-events.json", { body: JSON.stringify(all, null, 1), contentType: "application/json" });
});

test("@telemetry an audit page marks the reports it sends while closing and on later pages in the tab", async ({ page }) => {
  // The Worker answers a request that carried the probe header like this.
  const bodies = [];
  await page.route("**/api/events", async route => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      bodies.push(req.postData() || "");
    }
    await route.fulfill({ status: 202, headers: { "X-ToolDrawer-Probe": "audit", "Access-Control-Expose-Headers": "X-Accepted-Events, X-ToolDrawer-Probe" } });
  });
  const events = () => bodies.flatMap(b => JSON.parse(b));
  await page.goto("/");
  await expect.poll(() => events().some(e => e.event === "page_viewed"), { timeout: 15_000 }).toBe(true);
  const first = events().length;
  expect(events().every(e => e.probe === undefined)).toBe(true);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("td-probe"))).toBe("audit");
  // The close path: pagehide queues the exit report and sends it with keepalive.
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(() => events().slice(first).find(e => e.event === "lifecycle" && e.action === "exit")?.probe, { timeout: 15_000 }).toBe("audit");
  await page.goto("/voice");
  await expect.poll(() => events().slice(first).some(e => e.event === "page_viewed"), { timeout: 15_000 }).toBe(true);
  const later = events().slice(first);
  for (const e of later) {
    expect(e.probe, e.event + "/" + e.action).toBe("audit");
    const { probe, ...rest } = e;
    expect(validEvent(rest), JSON.stringify(e)).toBe(true);
  }
  // A fresh tab starts unmarked unless the address says otherwise.
  const fresh = await page.context().newPage();
  await fresh.goto("/voice?td_probe=audit");
  await expect.poll(() => fresh.evaluate(() => sessionStorage.getItem("td-probe"))).toBe("audit");
  await fresh.close();
});

test("@telemetry an audit page named for a QA run puts that run on every report, including on close", async ({ page }) => {
  const run = process.env.QA_RUN;
  const bodies = [];
  await page.route("**/api/events", async route => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      bodies.push(req.postData() || "");
    }
    await route.fulfill({ status: 202 });
  });
  const events = () => bodies.flatMap(b => JSON.parse(b));
  await page.goto("/voice?td_probe=audit&td_qa_run=" + run);
  await expect.poll(() => events().some(e => e.event === "page_viewed"), { timeout: 15_000 }).toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem("td-qa-run"))).toBe(run);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(() => events().some(e => e.event === "lifecycle" && e.action === "exit"), { timeout: 15_000 }).toBe(true);
  for (const e of events()) {
    expect([e.probe, e.qa_run], e.event + "/" + e.action).toEqual(["audit", run]);
    const { probe, qa_run, ...rest } = e;
    expect(validEvent(rest), JSON.stringify(e)).toBe(true);
  }
  // A later page in the tab keeps the run; ?td_probe=0 clears it with the probe.
  await page.goto("/?td_probe=0");
  expect(await page.evaluate(() => sessionStorage.getItem("td-qa-run"))).toBe(null);
});
