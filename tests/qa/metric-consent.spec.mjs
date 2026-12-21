import { test, expect } from "@playwright/test";
import { validEvent } from "../../src/worker/observability.js";

async function capture(context) {
  const events = [];
  await context.route("**/api/events", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      expect(req.headers().referer).toBeUndefined();
      expect(req.headers().cookie).toBeUndefined();
      events.push(...req.postDataJSON().filter((e) => !e.basic)); // detailed reports only
    }
    return route.fulfill({
      status: 202,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
      },
    });
  });
  return events;
}

test("@telemetry opt-out and re-enable in another tab rotates visit ID and clears td-report-day", async ({
  context,
  page,
}) => {
  const events = await capture(context);
  const privacy = await context.newPage();
  await privacy.goto("/privacy");
  const choice = privacy.locator("#usage-choice");
  await expect(choice).not.toBeChecked();
  await choice.check();

  await page.goto("/?demo=1");
  await expect.poll(() => events.find((e) => e.event === "page_viewed")).toBeTruthy();
  const firstVisit = events.find((e) => e.event === "page_viewed").visit;
  await expect.poll(() => page.evaluate(() => localStorage.getItem("td-report-day"))).toMatch(/^\d+$/);

  // Detailed off falls back to basic diagnostics; the basic switch stops both.
  await privacy.locator("#basic-choice").uncheck();
  await expect(choice).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("td-report-day"))).toBeNull();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("td-metrics-v1"))).toBeNull();

  const count = events.length;
  const find = page.locator("dialog#find");
  const search = find.getByRole("searchbox", { name: "Search tools" });
  await page.getByRole("button", { name: "Search tools" }).click();
  await expect(find).toBeVisible();
  await search.fill("redact");
  await expect(find.locator("#results a").first()).toBeVisible();
  await search.blur();
  await page.waitForTimeout(700);
  expect(events).toHaveLength(count);
  expect(await page.evaluate(() => localStorage.getItem("td-report-day"))).toBeNull();

  await choice.check();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("td-metrics-v1"))).not.toBeNull();
  await search.fill("transcribe");
  const hits = await find.locator("#results a").count();
  expect(hits).toBeGreaterThan(0);
  await search.blur();
  await expect
    .poll(() => events.slice(count).find((e) => e.event === "action_taken" && e.action === "search_hit"))
    .toBeTruthy();
  expect(events.slice(count).filter((e) => e.action === "search_hit")).toEqual([
    expect.objectContaining({ matches: hits }),
  ]);

  const resumed = events.slice(count);
  expect(resumed.every((e) => e.visit && e.visit !== firstVisit)).toBe(true);
  for (const e of events) {
    expect(e.surface).toBe("web");
    expect(validEvent(e), JSON.stringify(e)).toBe(true);
  }
});
