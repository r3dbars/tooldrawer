import { intercepted } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL } from "../../src/connectors.js";

// End to end for the website shell: the homepage story, search dialog, Add to
// your AI, /tools and /privacy#usage. Reports are read from the real request
// bodies and fulfilled locally. Nothing reaches the collector or a vendor.

const PHRASE = "fennimore ledger";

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
  // Keep provider pages local.
  for (const url of [CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL])
    await context.route(url, route => route.fulfill({ body: "Mock provider page" }));
  return { events, bodies };
}

function noContent(bodies) {
  const sent = bodies.join("\n").toLowerCase();
  for (const word of [PHRASE, "fennimore", "ledger"]) expect(sent, word).not.toContain(word);
  expect(sent).not.toMatch(/https?:\/\/|claude mcp add|npx /);
}

// Reports leave on a 450 ms timer. Let each page flush before it is left, so
// the test reads what a live page sends rather than racing unload delivery.
const settle = page => page.waitForTimeout(700);
async function go(page, url) {
  await settle(page);
  await page.goto(url);
  await settle(page);
}

async function pressSearch(page) {
  const find = page.locator("dialog#find");
  const search = find.getByRole("searchbox", { name: "Search tools" });
  await page.getByRole("button", { name: "Search tools" }).first().click();
  await expect(find).toBeVisible();
  await search.fill(PHRASE);
  await search.blur();
  await search.fill("transcribe");
  await search.blur();
  await find.getByRole("button", { name: "Close search" }).click();
  await expect(find).toBeHidden();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("/");
  await expect(find).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(find).toBeHidden();
}

async function pressSetup(page) {
  await page.locator('a[data-td-control="atelier.add_header"]').click();
  const guide = page.locator("td-add-to-ai");
  await expect(guide.getByRole("heading", { name: "Add to your AI" })).toBeVisible();
  for (const name of ["ChatGPT", "Claude"]) {
    const popup = page.waitForEvent("popup");
    await guide.getByRole("link", { name: "Add to " + name, exact: true }).click();
    await (await popup).close();
  }
  await guide.getByRole("button", { name: "Copy URL", exact: true }).click();
  await guide.locator(".terminal summary").click();
  for (const name of ["Claude Code", "Codex CLI", "Gemini CLI"])
    await guide.getByRole("button", { name: "Copy " + name + " command" }).click();
}

async function pressDirectory(page) {
  await go(page, "/tools");
  const search = page.locator('input[aria-controls="tools"]');
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill(PHRASE);
  await search.blur();
  await search.fill("");
  await search.fill("cutout");
  await search.press("Escape");
  await settle(page);
}

test("@e2e @telemetry @site a fresh website visit sends basic diagnostics only, through home, search, setup, /tools and a tool", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { events, bodies } = await reports(context);
  await go(page, "/");
  await expect.poll(() => events.some(e => e.event === "page_viewed")).toBe(true);
  await pressSearch(page);
  await pressSetup(page);
  await page.locator('a[data-td-control="atelier.back_to_top"]').click();
  await pressDirectory(page);
  await go(page, "/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await go(page, "/privacy#usage");
  await expect(page.locator("#basic-choice")).toBeChecked();
  await expect(page.locator("#usage-choice")).not.toBeChecked();
  await go(page, "about:blank");

  expect(events.map(e => e.event + ":" + e.action)).toEqual(expect.arrayContaining([
    "page_viewed:home", "page_viewed:tools", "page_viewed:privacy", "tool_opened:route",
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

test("@e2e @telemetry @site detailed opt-in at /privacy#usage records every shell control by ID, then the basic switch stops everything", async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const { events, bodies } = await reports(context);
  await go(page, "/privacy#usage");
  await page.locator("#usage-choice").check();
  await go(page, "/");
  await expect.poll(() => events.some(e => !e.basic && e.event === "page_viewed" && e.action === "home")).toBe(true);
  const detailedVisit = events.find(e => !e.basic && e.action === "home").visit;

  await page.locator('button[data-td-control="atelier.replay_opening"]').click();
  await pressSearch(page);
  await pressSetup(page);
  await page.locator('a[data-td-control="atelier.back_to_top"]').click();
  // Links that leave the page send their press on pagehide with a keepalive
  // request, which Playwright cannot fulfil. Hold each navigation so the
  // press is read from a live page. Production delivery is checked separately.
  for (const id of ["atelier.nav_docs", "atelier.nav_tools", "atelier.footer_privacy", "atelier.footer_docs", "atelier.footer_tools", "atelier.footer_support"]) {
    const link = page.locator(`a[data-td-control="${id}"]`).first();
    await link.evaluate(el => el.addEventListener("click", e => e.preventDefault(), { once: true }));
    await link.click({ force: true });
  }
  await pressDirectory(page);
  await go(page, "about:blank");

  const controls = events.filter(e => e.event === "control").map(e => e.action);
  for (const id of controls) expect(CONTROL_SET.has(id), id).toBe(true);
  expect([
    "atelier.replay_opening", "atelier.search_open", "atelier.search_close", "atelier.search_shortcut",
    "atelier.add_header", "atelier.back_to_top", "atelier.nav_docs", "atelier.nav_tools", "atelier.footer_privacy",
    "atelier.footer_docs", "atelier.footer_tools", "atelier.footer_support",
    "atelier.directory_search_shortcut",
  ].filter(id => !controls.includes(id)), "controls missing").toEqual([]);
  const actions = events.filter(e => e.event === "action_taken").map(e => e.action + ":" + (e.target ?? ""));
  expect([
    "search_empty:", "search_hit:", "setup_seen:", "install_open:chatgpt", "install_open:claude",
    "setup_host:chatgpt", "setup_host:claude", "copied:mcp", "copied:claude-code", "copied:codex", "copied:gemini",
  ].filter(a => !actions.includes(a)), "actions missing").toEqual([]);
  for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  // Detailed and basic never share a visit.
  expect(events.filter(e => !e.basic).every(e => e.visit !== events.find(b => b.basic)?.visit)).toBe(true);
  expect(events.filter(e => !e.basic).map(e => e.visit)).toContain(detailedVisit);
  noContent(bodies);

  // The basic switch also stops detailed reports.
  await go(page, "/privacy#usage");
  await page.locator("#basic-choice").uncheck();
  await expect(page.locator("#usage-choice")).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("td-basic-v1"))).toBe("off");
  const before = events.length;
  await go(page, "/");
  await pressSearch(page);
  await pressSetup(page);
  await pressDirectory(page);
  await go(page, "/voice");
  await go(page, "about:blank");
  expect(events.slice(before)).toEqual([]);
});

for (const signal of ["globalPrivacyControl", "doNotTrack"]) {
  test(`@e2e @telemetry @site ${signal} keeps the website silent through home, search, setup and /tools`, async ({ page, context }) => {
    await context.addInitScript(key => {
      Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true });
    }, signal);
    const { events } = await reports(context);
    await go(page, "/");
    await pressSearch(page);
    await pressSetup(page);
    await pressDirectory(page);
    await go(page, "/privacy#usage");
    await go(page, "about:blank");
    expect(events).toEqual([]);
  });
}
