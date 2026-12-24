import { intercepted } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { liveTools } from "./live-tools.mjs";

// End to end for the website shell: the homepage, /tools, a tool and
// /support#usage. Reports are read from the real request
// bodies and fulfilled locally. Nothing reaches the collector or a vendor.

async function reports(context) {
  const events = [];
  const bodies = [];
  await context.route("**/api/events", async route => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      expect(req.headers().cookie).toBeUndefined();
      expect(req.headers().referer).toBeUndefined();
      bodies.push(req.postData() || "");
      events.push(...JSON.parse(req.postData()));
    }
    await route.fulfill({ status: 202 });
  });
  return { events, bodies };
}

function noContent(bodies) {
  expect(bodies.join("\n").toLowerCase()).not.toMatch(/https?:\/\/|claude mcp add|npx /);
}

// Reports leave on a 450 ms timer. Let each page flush before it is left, so
// the test reads what a live page sends rather than racing unload delivery.
const settle = page => page.waitForTimeout(700);
async function go(page, url) {
  await settle(page);
  await page.goto(url);
  await settle(page);
}

async function pressDirectory(page) {
  await go(page, "/tools");
  await expect(page.locator("#tools a.tool")).toHaveCount(liveTools.length);
  await expect(page.getByRole("searchbox", { name: "Search tools" })).toBeVisible();
  await settle(page);
}

test("@e2e @telemetry @site a fresh website visit sends basic diagnostics only, through home, /tools and a tool", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { events, bodies } = await reports(context);
  await go(page, "/");
  await expect.poll(() => events.some(e => e.event === "page_viewed")).toBe(true);
  await pressDirectory(page);
  await go(page, "/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await go(page, "/support#usage");
  await expect(page.locator("#basic-choice")).toBeChecked();
  await expect(page.locator("#usage-choice")).not.toBeChecked();
  await go(page, "about:blank");

  expect(events.map(e => e.event + ":" + e.action)).toEqual(expect.arrayContaining([
    "page_viewed:home", "page_viewed:tools", "page_viewed:support", "tool_opened:route",
  ]));
  for (const e of events) {
    expect(e.basic, JSON.stringify(e)).toBe(true);
    expect(e.surface).toBe("web");
    expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
    for (const key of Object.keys(e)) expect(BASIC_FIELD_SET.has(key), e.event + "." + key).toBe(true);
    expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  }
  expect(events.some(e => ["control", "action_taken", "interaction"].includes(e.event))).toBe(false);
  // One random visit across pages, kept in session storage only.
  expect(new Set(events.map(e => e.visit)).size).toBe(1);
  expect(await page.context().cookies()).toEqual([]);
  noContent(bodies);
});

test("@e2e @telemetry @site detailed reports use their own visit, and the basic switch stops everything", async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const { events, bodies } = await reports(context);
  await go(page, "/support#usage");
  await page.locator("#usage-choice").check();
  await go(page, "/");
  await expect.poll(() => events.some(e => !e.basic && e.event === "page_viewed" && e.action === "home")).toBe(true);
  const detailedVisit = events.find(e => !e.basic && e.action === "home").visit;

  await pressDirectory(page);
  await go(page, "about:blank");

  for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  // Detailed and basic never share a visit.
  expect(events.filter(e => !e.basic).every(e => e.visit !== events.find(b => b.basic)?.visit)).toBe(true);
  expect(events.filter(e => !e.basic).map(e => e.visit)).toContain(detailedVisit);
  noContent(bodies);

  // The basic switch also stops detailed reports.
  await go(page, "/support#usage");
  await page.locator("#basic-choice").uncheck();
  await expect(page.locator("#usage-choice")).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("td-basic-v1"))).toBe("off");
  const before = events.length;
  await go(page, "/");
  await pressDirectory(page);
  await go(page, "/voice");
  await go(page, "about:blank");
  expect(events.slice(before)).toEqual([]);
});

for (const signal of ["globalPrivacyControl", "doNotTrack"]) {
  test(`@e2e @telemetry @site ${signal} keeps the website silent through home, /tools and a tool`, async ({ page, context }) => {
    await context.addInitScript(key => {
      Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true });
    }, signal);
    const { events } = await reports(context);
    await go(page, "/");
    await pressDirectory(page);
    await go(page, "/voice");
    await go(page, "/support#usage");
    await go(page, "about:blank");
    expect(events).toEqual([]);
  });
}
