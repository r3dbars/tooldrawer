// A run whose tab dies mid-run comes back as run_interrupted on the next load
// in the same tab, and a run the person leaves comes back as run_closed only.
// Model downloads hang so the run stays in its load stage. Website basic
// diagnostics are on by default, so no opt-in is needed. Every report is
// captured locally and checked with the real collector validation.
import { test, expect } from "@playwright/test";
import { stripUnsafeFields, validEvent } from "../../src/worker/observability.js";

async function setup(page, baseURL) {
  const events = [];
  const local = new URL(baseURL).origin;
  // A tab the browser kills gets no pagehide. window.__killed makes the
  // page's own pagehide listeners skip, the way a memory kill would.
  await page.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      if (this === window && type === "pagehide" && typeof fn === "function") {
        const own = fn;
        fn = function (e) { if (!window.__killed) return own.call(this, e); };
      }
      return add.call(this, type, fn, opts);
    };
  });
  // Model files and every other outside request wait forever: the run stays mid-load.
  await page.route(url => url.origin !== local, () => {});
  await page.route("**/api/events", async route => {
    const req = route.request();
    if (req.method() === "POST") events.push(...[].concat(JSON.parse(req.postData())));
    await route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
  });
  return events;
}

const named = (events, ev) => events.filter(e => e.event === ev);

function accepted(events) {
  for (const e of events) {
    const copy = stripUnsafeFields(JSON.parse(JSON.stringify(e)));
    expect(copy, "nothing stripped").toEqual(e);
    expect(validEvent(copy), JSON.stringify(e)).toBe(true);
  }
}

async function startRun(page, events) {
  await page.goto("/transcribe");
  await page.locator("#tx-sampleBtn").click();
  await expect.poll(() => named(events, "run_started").filter(e => e.tool === "transcribe").length).toBe(1);
  const run = named(events, "run_started").find(e => e.tool === "transcribe").run;
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("td-run-v1"))).toContain(run);
  return run;
}

test("@telemetry a tab that dies mid-run reports run_interrupted after the reload", async ({ page, baseURL }) => {
  const events = await setup(page, baseURL);
  const run = await startRun(page, events);
  expect(named(events, "run_finished")).toEqual([]);
  await page.evaluate(() => { window.__killed = true; });
  await page.reload();
  await expect.poll(() => named(events, "run_interrupted").length).toBe(1);
  const e = named(events, "run_interrupted")[0];
  expect(e).toMatchObject({ action: "reload", tool: "transcribe", run, basic: true, surface: "web" });
  expect(["work", "load"]).toContain(e.stage);
  expect(["under_10s", "under_1m"]).toContain(e.elapsed_band);
  expect(named(events, "run_closed")).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.getItem("td-run-v1"))).toBeNull();
  accepted(events);
});

test("@telemetry a reload the person starts reports run_closed and no run_interrupted", async ({ page, baseURL }) => {
  const events = await setup(page, baseURL);
  const run = await startRun(page, events);
  // Playwright cannot see the keepalive report sent during a real unload, so
  // run the page's pagehide handlers once while it is still alive, then reload.
  await page.evaluate(() => dispatchEvent(new Event("pagehide")));
  await expect.poll(() => named(events, "run_closed").map(e => e.run)).toEqual([run]);
  // The note is now closed, or gone if the tool cancelled its run on pagehide.
  const note = await page.evaluate(() => JSON.parse(sessionStorage.getItem("td-run-v1")));
  expect(note === null || note.every(n => n.closed === true), JSON.stringify(note)).toBe(true);
  await page.reload();
  await expect.poll(() => named(events, "page_viewed").length).toBeGreaterThanOrEqual(2);
  // Give a late report time to arrive before asserting it never does.
  await page.waitForTimeout(1000);
  expect(named(events, "run_interrupted")).toEqual([]);
  expect(named(events, "run_closed")[0]).toMatchObject({ tool: "transcribe", basic: true, hidden: false });
  accepted(events);
});
