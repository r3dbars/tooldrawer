import { test, expect } from "@playwright/test";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { validEvent } from "../../src/worker/observability.js";

test("@telemetry all 44 opted-in website tool routes emit exact valid route events locally", async ({
  page,
  baseURL,
}) => {
  const tools = TOOLS_CATALOG.filter((tool) => tool.status === "live");
  expect(tools).toHaveLength(44);

  const localOrigin = new URL(baseURL).origin;
  const batches = [];
  const events = [];
  const external = [];
  const pageErrors = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));

  // Keep every request local and fulfil the collector in Playwright so no real collector or vendor is contacted.
  await page.route(
    (url) => url.origin !== localOrigin,
    (route) => {
      external.push(route.request().url());
      return route.abort();
    },
  );
  await page.route("**/api/events", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const batch = req.postDataJSON();
      batches.push({ url: req.url(), headers: req.headers(), batch });
      if (Array.isArray(batch)) events.push(...batch.filter((e) => !e.basic)); // detailed reports only
    }
    await route.fulfill({
      status: 202,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
      },
    });
  });

  // Suppress the independent Voice model preloader on this route-only test.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", {value:{saveData:true}}));
  await page.goto("/privacy");
  const choice = page.locator("#usage-choice");
  await expect(choice).not.toBeChecked();
  expect(events).toEqual([]);
  await choice.check();
  await expect(choice).toBeChecked();

  for (const tool of tools) {
    const start = events.length;
    const response = await page.goto(tool.path, { waitUntil: "domcontentloaded" });
    expect(response?.ok(), tool.path).toBe(true);
    await expect(page.locator(`main[data-panel="${tool.id}"]`)).toBeVisible();
    await expect
      .poll(
        () =>
          events
            .slice(start)
            .filter((e) => e.event === "tool_opened" && e.action === "route")
            .map((e) => e.tool),
        { intervals: [100, 100, 100, 200], message: `Expected route telemetry for ${tool.path}` },
      )
      .toEqual([tool.id]);
  }

  expect(pageErrors).toEqual([]);
  expect(external).toEqual([]);
  expect(batches.length).toBeGreaterThanOrEqual(tools.length);
  for (const { url, headers, batch } of batches) {
    expect(new URL(url).origin).toBe(localOrigin);
    expect(new URL(url).pathname).toBe("/api/events");
    expect(headers.referer).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers["content-type"]).toBe("application/json");
    expect(Array.isArray(batch)).toBe(true);
    expect(batch.length).toBeGreaterThan(0);
    expect(batch.length).toBeLessThanOrEqual(8);
  }

  const routeOpens = events.filter((e) => e.event === "tool_opened" && e.action === "route");
  expect(routeOpens.map((e) => e.tool)).toEqual(tools.map((t) => t.id));
  for (const event of events) {
    expect(event.surface).toBe("web");
    expect(event.edition).toBe("full");
    expect(validEvent(event), JSON.stringify(event)).toBe(true);
  }
});
