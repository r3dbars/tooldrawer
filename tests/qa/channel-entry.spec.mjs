// How a website visit arrived, in a real browser: the first page_viewed carries
// a referrer category and an allowed ?via= label, never the referrer's host or
// address; via leaves the address bar; GPC turns it all off. Reports are
// captured here and never leave the machine.
//
// CHANNEL_PROOF=<dir> writes the captured page_viewed payloads and screenshots
// of the local Diagnostics log there.
import { mkdir, writeFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";

const PROOF = process.env.CHANNEL_PROOF;
// The fake referrer: a search with a query a person typed.
const SEARCH_REFERRER = "https://www.google.com/search?q=Wrenfield+Quenby+private+notes";
const LEAK = /google|Wrenfield|Quenby|private|search\?|https?:|glama\.ai|@/i;

async function reports(page) {
  const events = [];
  await page.route(/\/api\/events$/, async route => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      expect(req.headers().referer, "reports never carry a referrer").toBeUndefined();
      events.push(...JSON.parse(req.postData()));
    }
    return route.fulfill({ status: 202, body: "{}", headers: { "content-type": "application/json" } });
  });
  return events;
}

async function proof(name, value) {
  if (!PROOF) return;
  await mkdir(PROOF, { recursive: true });
  await writeFile(`${PROOF}/${name}.json`, JSON.stringify(value, null, 2) + "\n");
}

// The first page view after the visit starts, once its batch is sent.
async function firstView(page, events) {
  await page.evaluate(() => dispatchEvent(new Event("pagehide")));
  await expect.poll(() => events.filter(e => e.event === "page_viewed").length).toBeGreaterThan(0);
  return events.find(e => e.event === "page_viewed");
}

test("a listing link and a search referrer become two fixed labels @web @telemetry", async ({ page }) => {
  const events = await reports(page);
  await page.goto("/voice?via=glama&td_debug=1#start", { referer: SEARCH_REFERRER });
  // via left the address bar; the debug flag and the fragment stayed.
  await expect.poll(() => new URL(page.url()).search).toBe("?td_debug=1");
  expect(new URL(page.url()).hash).toBe("#start");
  expect(await page.evaluate(() => document.referrer)).toContain("google");
  const canonical = await page.locator('link[rel="canonical"]').getAttribute("href");
  expect(canonical).not.toMatch(/via|\?/);

  // The local Diagnostics log shows the same labels.
  await page.locator("details.td-diagnostics-log summary").click();
  const log = page.locator("details.td-diagnostics-log");
  await expect(log).toContainText("page_viewed");
  await expect(log).toContainText("glama");
  await expect(log).toContainText("search");
  if (PROOF) await log.screenshot({ path: `${PROOF}/debug-log-via-glama-search.png` });

  const view = await firstView(page, events);
  expect(view).toMatchObject({ event: "page_viewed", basic: true, ref_cat: "search", via: "glama", debug: true });
  expect(validEvent({ ...view })).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(LEAK);
  expect(events.filter(e => "ref_cat" in e || "via" in e)).toHaveLength(1);
  await proof("page-viewed-via-glama-search", view);
});

test("an unknown via or one holding an address is dropped and still removed @web @telemetry", async ({ page }) => {
  const events = await reports(page);
  await page.goto("/?via=quenby%40example.test&td_debug=1", { referer: "https://glama.ai/mcp/servers/some-listing?ref=x" });
  await expect.poll(() => new URL(page.url()).search).toBe("?td_debug=1");
  const view = await firstView(page, events);
  expect(view.ref_cat).toBe("mcp_dir");
  expect(view).not.toHaveProperty("via");
  expect(JSON.stringify(events)).not.toMatch(LEAK);
  await proof("page-viewed-unknown-via", view);
});

test("Global Privacy Control sends nothing, and via still leaves the address @web @telemetry", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true }));
  const events = await reports(page);
  await page.goto("/voice?via=glama&td_debug=1", { referer: SEARCH_REFERRER });
  await expect.poll(() => new URL(page.url()).search).toBe("?td_debug=1");
  await page.locator("details.td-diagnostics-log summary").click();
  const log = page.locator("details.td-diagnostics-log");
  await expect(log).toContainText("page_viewed");
  if (PROOF) await log.screenshot({ path: `${PROOF}/debug-log-gpc.png` });
  await page.evaluate(() => dispatchEvent(new Event("pagehide")));
  await page.waitForTimeout(1000);
  expect(events).toEqual([]);
  await proof("gpc-sent-events", { gpc: true, events_sent: events.length });
});
