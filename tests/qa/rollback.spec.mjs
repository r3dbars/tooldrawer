// The release is undone while people still have the new version open. Their pages and cards
// must keep working against the old Worker, and none of their reports may change sides.
//
//   ROLLBACK_DIR=<checkout of the version it would return to> npm run qa -- tests/qa/rollback.spec.mjs
//
// That checkout needs its built site and node_modules. Nothing leaves this computer: the old
// Worker runs in memory and its deliveries are kept in a list.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { cardHost, renewCard } from "./coverage-card.mjs";
import { newQaRun, currentQaRun } from "../../scripts/loop/qa-run.mjs";
import { TICKET_LIFETIME_MS } from "../../src/telemetry/ticket-shape.js";

const DIR = process.env.ROLLBACK_DIR;
test.skip(!DIR, "ROLLBACK_DIR names no older version");
const JFK = /ask not what your country can do for you/i, STORY = /red kite flew across the sky/i;
const jfk = "public/examples/jfk.wav", story = "public/examples/story.mp4";
const SITE = "https://tooldrawer.app", SECRET = "ab".repeat(32), OLD = "0".repeat(40), NEW = "1".repeat(40);
const older = path => import(pathToFileURL(join(DIR, path)).href);

// Both versions, sharing one signing key as they do live. `undo` moves traffic to the old one.
async function versions(page) {
  const workers = { [NEW]: (await import("../../src/worker/index.js")).default, [OLD]: (await older("src/worker/index.js")).default };
  const state = { release: NEW, rows: [], replies: [], missing: [], ahead: 0, undo() { state.release = OLD; } };
  async function post(path, body, type, release = state.release) {
    const env = { RELEASE_SHA: release, APP_METRICS: "on", MCP_SESSION_KEY: SECRET, POSTHOG_REGION: "us",
      POSTHOG_PROJECT_TOKEN: "synthetic", EVENT_LIMIT: { limit: async () => ({ success: true }) } };
    const jobs = [], previous = globalThis.fetch, now = Date.now;
    try {
      // The Worker's clock agrees with the page's after a test moves the page's forward.
      Date.now = () => now() + state.ahead;
      globalThis.fetch = async (url, options) => {
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
        state.rows.push(...JSON.parse(options.body).batch.map(row => ({ ...row, by: release })));
        return new Response();
      };
      const reply = await workers[release].fetch(new Request(SITE + path, {
        method: "POST", headers: { "content-type": type, origin: SITE }, body,
      }), env, { waitUntil: job => jobs.push(job) });
      await Promise.all(jobs);
      return reply;
    } finally { globalThis.fetch = previous; Date.now = now; }
  }
  state.post = post;
  let turn = Promise.resolve();
  await page.context().route(/\/api\/(panel-)?events$/, route => (turn = turn.then(async () => {
    const request = route.request();
    if (request.method() !== "POST") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" } });
    intercepted.add(request);
    const release = state.release, body = request.postData();
    const reply = await post(new URL(request.url()).pathname, body, request.headers()["content-type"]);
    state.replies.push({ release, status: reply.status, body: JSON.parse(body) });
    await route.fulfill({ status: reply.status, body: await reply.text(),
      headers: { ...Object.fromEntries(reply.headers), "access-control-allow-origin": "*" } });
  }).catch(() => {})));
  // The old deployment serves its own files. A part only the new one had is gone.
  await page.context().route(/\/[\w-]+-[a-z0-9]{8}\.js$/, route => {
    if (state.release === NEW) return route.fallback();
    const file = join(DIR, "public", new URL(route.request().url()).pathname);
    if (existsSync(file)) return route.fulfill({ contentType: "text/javascript", body: readFileSync(file),
      headers: { "access-control-allow-origin": "*" } });
    state.missing.push(file);
    return route.fulfill({ status: 404, body: "" });
  });
  return state;
}

const mark = row => row.properties.release === "local" ? row.properties.qa_run ?? "audit" : "ordinary";
// Every run of a card: which side each of its reports was filed on, and whether it has an end.
function filed(rows) {
  const runs = new Map();
  for (const row of rows) {
    const { run } = row.properties;
    if (!run) continue;
    const seen = runs.get(run) ?? { sides: new Set(), start: false, end: false, saved: false };
    seen.sides.add(mark(row));
    seen.start ||= row.event === "td_run_started";
    seen.end ||= row.event === "td_run_finished";
    seen.saved ||= row.event === "td_export";
    runs.set(run, seen);
  }
  return [...runs].map(([run, seen]) => ({ run, ...seen, sides: [...seen.sides] }));
}

test("@transcribe @telemetry @embedded a card opened before an undo keeps its reports in their own test run", async ({ page, request }) => {
  test.setTimeout(420_000);
  const state = await versions(page), first = currentQaRun(), second = newQaRun();
  await page.clock.install();
  const card = await cardHost(page, request, "transcribe");
  const output = card.locator("#tx-output"), input = card.locator("#tx-file");
  const finish = async (file, text) => {
    await input.setInputFiles(file);
    await expect(output).toHaveText(text, { timeout: 120_000 });
  };
  const save = async () => {
    const count = await page.evaluate(() => window.saves?.length ?? 0), text = await output.innerText();
    await card.locator("#tx-txtBtn").click();
    await card.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.saves?.length ?? 0)).toBe(count + 1);
    expect(await page.evaluate(() => window.saves.at(-1).text)).toBe(text + "\n");
  };
  const start = async file => {
    const count = () => filed(state.rows).filter(run => run.start).length, before = count();
    await input.setInputFiles(file);
    await expect.poll(count, { timeout: 30_000 }).toBe(before + 1);
  };
  await finish(jfk, JFK);
  await save();
  state.undo();

  // The same test run goes on.
  await renewCard(page, { audit: true, run: first });
  await finish(story, STORY);
  await save();
  // Another test run, then ordinary use, each beginning while a file is still being read.
  await start(jfk);
  await renewCard(page, { audit: true, run: second });
  await expect(output).toHaveText(JFK, { timeout: 120_000 });
  await finish(story, STORY);
  await save();
  await start(jfk);
  await renewCard(page, {});
  await expect(output).toHaveText(JFK, { timeout: 120_000 });
  await finish(story, STORY);
  await save();
  await expect.poll(() => filed(state.rows).filter(run => run.sides.includes("ordinary") && run.saved).length).toBe(1);

  const runs = filed(state.rows);
  expect(runs.map(run => run.sides)).toEqual([[first], [first], [first], [second], [second], ["ordinary"]]);
  // The two that were cut off by a new ticket have no end. They are counted as that, nothing else.
  expect(runs.map(run => [run.end, run.saved])).toEqual(
    [[true, true], [true, true], [false, false], [true, true], [false, false], [true, true]]);
  const ordinary = JSON.stringify(state.rows.filter(row => mark(row) === "ordinary"));
  for (const { run, sides } of runs) if (sides[0] !== "ordinary") expect(ordinary).not.toContain(run);
  expect(ordinary).not.toMatch(new RegExp(first + "|" + second));

  // An expired ticket sends nothing, however it got there, and the tool still works.
  const count = state.replies.length, rows = state.rows.length;
  await page.clock.fastForward(TICKET_LIFETIME_MS + 1000);
  state.ahead = TICKET_LIFETIME_MS + 1000;
  await finish(jfk, JFK);
  await save();
  const { issueTicket } = await older("src/worker/panel-ticket.js");
  const stale = await issueTicket(SECRET, Date.now() - TICKET_LIFETIME_MS, "other", { audit: true, run: first });
  await renewCard(page, { ticket: stale });
  await finish(story, STORY);
  await page.clock.runFor(5000);
  expect(state.replies.length).toBe(count);
  const event = state.replies.at(-1).body.events[0];
  expect((await state.post("/api/panel-events", JSON.stringify({ ticket: stale, events: [event] }), "text/plain")).status).toBe(403);
  expect(state.rows.length).toBe(rows);

  // A ticket the old version signs starts reports again, and Off still stops them.
  const later = await page.evaluate(() => Date.now());
  await renewCard(page, { ticket: await issueTicket(SECRET, later, "other", { audit: true, run: first }) });
  await start(jfk);
  await expect(output).toHaveText(JFK, { timeout: 120_000 });
  await page.clock.runFor(2000);
  await card.evaluate(() => [...document.querySelectorAll("button")].find(b => b.textContent === "Turn off diagnostics").click());
  await page.waitForTimeout(500);
  const off = state.replies.length;
  await finish(story, STORY);
  await save();
  await page.clock.runFor(30_000);
  expect(state.replies.length).toBe(off);
});

for (const audit of [true, false]) {
  test(`@transcribe @telemetry @site a page opened before an undo ${audit ? "stays a test" : "stays ordinary"} and still saves its file`, async ({ page }) => {
    test.setTimeout(300_000);
    const state = await versions(page), run = currentQaRun();
    await page.goto("/transcribe" + (audit ? "?td_probe=audit&td_qa_run=" + run : ""));
    const output = page.locator("#tx-output");
    const finish = async (file, text) => {
      await page.locator("#tx-file").setInputFiles(file);
      await expect(output).toHaveText(text, { timeout: 120_000 });
    };
    await finish(jfk, JFK);
    state.undo();
    await finish(story, STORY);
    const text = await output.innerText();
    expect((await download(page, page.locator("#tx-txtBtn"), /\.txt$/)).toString()).toBe(text + "\n");
    await expect.poll(() => state.rows.some(row => row.by === OLD && row.event === "td_export")).toBe(true);
    expect(new Set(state.rows.map(mark))).toEqual(new Set([audit ? run : "ordinary"]));
    expect(filed(state.rows).map(run => [run.start, run.end, run.saved])).toEqual([[true, true, false], [true, true, true]]);
    expect(state.replies.every(reply => reply.status === 202)).toBe(true);
    expect(state.missing, "the open page needs no file only the new version had").toEqual([]);
    // Turned off in another tab after the undo: nothing more is sent.
    await page.evaluate(() => localStorage.setItem("td-basic-v1", "off"));
    const off = state.replies.length;
    await finish(jfk, JFK);
    await page.waitForTimeout(3000);
    expect(state.replies.length).toBe(off);
  });
}

test("@telemetry @site the old version refuses only the reports it does not know", async ({ page }) => {
  const state = await versions(page);
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  // The choice alone sends nothing detailed. The next press on the page does.
  await expect(async () => {
    await page.locator("details.topic > summary").last().click();
    await expect.poll(() => state.replies.flatMap(reply => reply.body).some(e => !e.basic), { timeout: 1500 }).toBe(true);
  }).toPass({ timeout: 15_000 });
  const known = state.replies.flatMap(reply => reply.body).find(e => !e.basic);
  const fresh = () => ({ ...known, id: crypto.randomUUID(), event: "control", action: "studio.add_words", tool: "remove-music" });
  const send = events => state.post("/api/events", JSON.stringify(events), "application/json", OLD);
  const both = await send([fresh(), { ...known, id: crypto.randomUUID() }]);
  expect([both.status, both.headers.get("x-accepted-events")]).toEqual([202, "1"]);
  const before = state.rows.length;
  expect((await send([fresh()])).status).toBe(400);
  expect(state.rows.length).toBe(before);
});
