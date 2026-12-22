import { test, expect } from "@playwright/test";
import { validEvent } from "../../src/worker/observability.js";

async function capture(page) {
  const events = [];
  // Intercept collector requests locally so no real collector is contacted.
  await page.route("**/api/events", async (route) => {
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

test("@telemetry voice sample helpful feedback requires opt-in and sends once for the run", async ({ page }) => {
  const events = await capture(page);
  const feedback = page.getByRole("group", { name: "Was this result helpful?" });

  await page.goto("/voice");
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-wave")).toHaveAttribute("aria-disabled", "false", { timeout: 120_000 });
  await expect(feedback).toHaveCount(0);

  await page.goto("/privacy#usage");
  const choice = page.locator("#usage-choice");
  await expect(choice).not.toBeChecked();
  expect(events).toEqual([]);

  await choice.check();
  await page.goto("/voice");
  await page.locator("#v-playBtn").click();
  await expect(feedback).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => events.some((e) => e.event === "run_finished" && e.tool === "voice" && e.action === "ready")).toBe(true);
  expect(events.filter((e) => e.event === "feedback")).toEqual([]);

  await feedback.getByRole("button", { name: "Helpful", exact: true }).click();
  await expect(feedback).toContainText("Thanks");
  await expect(feedback.getByRole("button")).toHaveCount(0);
  await expect.poll(() => events.filter((e) => e.event === "feedback").length).toBe(1);

  await page.goto("/privacy#usage");
  await expect(choice).toBeChecked();

  const started = events.find((e) => e.event === "run_started" && e.tool === "voice" && e.action === "sample");
  const finished = events.find((e) => e.event === "run_finished" && e.tool === "voice" && e.action === "ready");
  const votes = events.filter((e) => e.event === "feedback");
  expect(started?.run).toBeTruthy();
  expect(finished?.run).toBe(started.run);
  expect(votes).toHaveLength(1);
  expect(votes[0]).toMatchObject({
    event: "feedback",
    action: "helpful",
    tool: "voice",
    surface: "web",
    run: started.run,
    workflow: started.workflow,
    visit: started.visit,
  });
  for (const e of events) {
    expect(e.surface).toBe("web");
    expect(validEvent(e), JSON.stringify(e)).toBe(true);
  }
});
