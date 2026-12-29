// A script the browser injects, or one from another origin, can throw on our pages. WebKit hands
// such an error to window listeners muted: no thrown value, no stack, no file. Firefox on iPhone
// injects scripts into every page, and production showed exactly that shape on Voice: a
// `td_issue` and `td_error` at stage `script` with err_name `other` and err_code `unknown`, in
// visits whose runs all finished and played. This flow loads Voice in WebKit, lets a cross-origin
// script throw, then throws one error of our own, and counts what the page reports.
//
// It appends score records (check `qa.foreign-script`) so `npm run score -- compare` can judge a fix.
import { test, expect } from "@playwright/test";
import { appendScores, score } from "../../scripts/loop/contracts.mjs";

test.use({ browserName: "webkit", channel: "", bypassCSP: true, hasTouch: true,
  launchOptions: { executablePath: process.env.QA_WEBKIT_PATH || undefined } });

const FOREIGN = "https://injected.example/content.js";

test("@telemetry @voice WebKit: a muted cross-origin script error is not reported as our failure", { tag: "@webkit" }, async ({ page }) => {
  const events = [];
  // Every event, basic ones included: production saw this on basic website reports.
  await page.route(/\/api\/(panel-)?events$/, async route => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = JSON.parse(req.postData());
      events.push(...(body.events ?? body));
    }
    return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
  });
  // The stand-in for a browser-injected script: another origin, loaded without CORS.
  await page.route(FOREIGN, route => route.fulfill({
    status: 200, contentType: "application/javascript", body: "window.__injected = 1; null.boom;",
  }));

  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await expect.poll(() => events.some(e => e.event === "page_viewed")).toBe(true);

  // What the window listener sees for the foreign script, as WebKit delivers it.
  const seen = await page.evaluate(src => new Promise(resolve => {
    const onError = e => resolve({ error: e.error == null ? "none" : typeof e.error, file: e.filename ? "set" : "empty" });
    window.addEventListener("error", onError, { once: true });
    const s = document.createElement("script");
    s.src = src;
    s.onerror = () => resolve({ error: "load_failed" });
    document.head.append(s);
  }), FOREIGN);
  expect(seen, "WebKit mutes a cross-origin script error").toEqual({ error: "none", file: "empty" });

  // One error from our own origin, so a fix cannot simply stop reporting script errors.
  await page.evaluate(() => {
    const s = document.createElement("script");
    s.textContent = "setTimeout(() => { throw new RangeError('own'); });";
    document.head.append(s);
  });
  await expect.poll(() => events.some(e => e.event === "error" && e.action === "script" && e.err_name === "RangeError"),
    { timeout: 15_000 }).toBe(true);

  const scriptErrors = events.filter(e => e.event === "error" && e.action === "script");
  const muted = scriptErrors.filter(e => e.err_name === "other" && e.err_code === "unknown").length;
  const own = scriptErrors.filter(e => e.err_name === "RangeError").length;
  const issues = events.filter(e => e.event === "issue" && e.action === "script").length;
  appendScores([
    score({ check: "qa.foreign-script", tool: "voice", metric: "muted_errors_reported", value: muted, unit: "count",
      better: "lower", threshold: { op: "<=", value: 0 }, run_id: process.env.QA_RUN }),
    score({ check: "qa.foreign-script", tool: "voice", metric: "script_issues", value: issues, unit: "count",
      better: "lower", threshold: { op: "<=", value: 1 }, run_id: process.env.QA_RUN }),
    score({ check: "qa.foreign-script", tool: "voice", metric: "own_errors_reported", value: own, unit: "count",
      better: "higher", threshold: { op: ">=", value: 1 }, run_id: process.env.QA_RUN }),
  ]);

  expect(muted, "muted foreign script errors sent as td_error").toBe(0);
  expect(issues, "td_issue script events: only our own error").toBe(1);
  expect(own, "our own script error still reported").toBe(1);
});
