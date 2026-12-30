// The /tools search counts each query once, however it is committed, and never sends its words.
// Each row is [action, tools listed]. Reports stay on this computer.
import { request as ask, createServer } from "node:http";
import { test, expect } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";

const searches = events => events.filter(e => e.event === "action_taken" && e.action.startsWith("search_")).map(e => [e.action, e.matches]);

// Opening a match sends the report while the page is leaving. Playwright's routes miss
// requests made then, so a real local collector stands in front of the site instead.
const servers = [];
test.afterEach(() => { for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); } });
async function collector(page) {
  const events = [], site = new URL(test.info().project.use.baseURL);
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/events") {
      let body = "";
      req.on("data", part => { body += part; }).on("end", () => {
        events.push(...JSON.parse(body));
        res.writeHead(202).end();
      });
      return;
    }
    req.pipe(ask(new URL(req.url, site), { method: req.method, headers: { ...req.headers, host: site.host } }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    }).on("error", () => res.destroy()));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const origin = "http://127.0.0.1:" + server.address().port;
  page.on("request", request => { if (request.url() === origin + "/api/events") intercepted.add(request); });
  return { events, origin };
}

async function directory(page, share = true) {
  const { events, origin } = await collector(page);
  await page.goto(origin + "/support#usage");
  if (share) await page.locator("#usage-choice").check();
  else await page.locator("#basic-choice").uncheck();
  await page.goto(origin + "/tools");
  await page.waitForTimeout(700); // The last page's closing report.
  events.length = 0;
  return { events, search: page.locator("#dirSearch") };
}
// Hold the ranker, which loads when the search is first used.
async function holdRanker(page) {
  const waiting = [];
  let hold = true;
  await page.route("**/*.js", route => hold ? void waiting.push(route) : route.fallback());
  return { waiting, release: () => { hold = false; return Promise.all(waiting.map(route => route.continue())); } };
}
// Long enough for a second report to arrive, if there were one.
const settle = page => page.waitForTimeout(1500);

test("@site @telemetry Enter on an immediate match opens it and counts one hit", async ({ page }) => {
  const { events, search } = await directory(page);
  const { waiting, release } = await holdRanker(page);
  await search.pressSequentially("Speech to Text");
  await expect.poll(() => waiting.length).toBeGreaterThan(0);
  // The ranker is still held, so nothing but the page itself can open this.
  await search.press("Enter", { noWaitAfter: true });
  await expect(page).toHaveURL(/\/transcribe$/, { timeout: 5000 });
  await release();
  await expect.poll(() => searches(events)).toEqual([["search_hit", 2]]);
  await settle(page);
  expect(searches(events)).toEqual([["search_hit", 2]]);
  expect(JSON.stringify(events)).not.toMatch(/speech to text/i);
});

test("@site @telemetry Enter before the ranker loads opens the match later and counts one hit", async ({ page }) => {
  const { events, search } = await directory(page);
  const { waiting, release } = await holdRanker(page);
  await search.pressSequentially('"Transcribe audio.wav"');
  await search.press("Enter");
  await expect.poll(() => waiting.length).toBeGreaterThan(0);
  await settle(page);
  expect(searches(events)).toEqual([]);
  await release();
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect.poll(() => searches(events)).toEqual([["search_hit", 1]]);
  await settle(page);
  expect(searches(events)).toEqual([["search_hit", 1]]);
  expect(JSON.stringify(events)).not.toMatch(/audio\.wav/i);
});

test("@site @telemetry Enter on no match counts one miss, also after leaving the field", async ({ page }) => {
  const { events, search } = await directory(page);
  await search.pressSequentially("maple-harbor.wav");
  await search.press("Enter");
  await expect.poll(() => searches(events)).toEqual([["search_empty", 0]]);
  await search.press("Enter");
  await search.blur();
  await settle(page);
  expect(searches(events)).toEqual([["search_empty", 0]]);
  await expect(page).toHaveURL(/\/tools$/);
  expect(JSON.stringify(events)).not.toMatch(/maple|harbor/i);
});

test("@site @telemetry leaving the search without Enter counts each query once", async ({ page }) => {
  const { events, search } = await directory(page);
  await search.pressSequentially("Speech to Text");
  await search.blur();
  await expect.poll(() => searches(events)).toEqual([["search_hit", 2]]);
  await search.focus();
  await search.blur();
  await search.fill("");
  await search.blur();
  await settle(page);
  expect(searches(events)).toEqual([["search_hit", 2]]);
});

test("@site @telemetry with reports off Enter still opens the match and sends nothing", async ({ page }) => {
  const { events, search } = await directory(page, false);
  await search.pressSequentially("Speech to Text");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/transcribe$/);
  await settle(page);
  expect(events).toEqual([]);
});
