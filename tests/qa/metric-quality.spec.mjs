import { test, expect } from "@playwright/test";
import { download } from "./fixture.mjs";
import { validEvent } from "../../src/worker/observability.js";

const canary = "private-merchant-4378";
const addedCanary = "private-entry-9124";

async function capture(page) {
  const events = [];
  // Fulfil locally. No vendor or real collector.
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

test("@telemetry spreadsheet sample, edit and export reports sheet_fixes counts on matching workflow without cell text", async ({
  page,
}) => {
  const events = await capture(page);
  await page.goto("/privacy");
  await page.locator("#usage-choice").check();

  await page.goto("/spreadsheet");
  const panel = page.locator("main:visible .studio");
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const cell = (row, column) => panel.getByLabel(`Row ${row}, column ${column}`, { exact: true });

  await button("Try a sample").click();
  await expect(cell(2, 4)).toHaveValue("32.95", { timeout: 120_000 });
  await expect(panel.locator("progress")).toBeHidden();
  await expect(panel.locator("tr")).toHaveCount(3);

  await cell(2, 2).fill(canary);
  await button("+ Row").click();
  await expect(panel.locator("tr")).toHaveCount(4);
  await cell(4, 1).fill(addedCanary);

  const csv = (await download(page, button("Save CSV"), /^spreadsheet\.csv$/)).toString("utf8");
  expect(csv).toContain(canary);
  expect(csv).toContain(addedCanary);

  await expect
    .poll(() => events.some((e) => e.event === "export" && e.action === "browser_started"))
    .toBe(true);
  await expect
    .poll(() => events.some((e) => e.event === "quality" && e.check === "sheet_fixes"))
    .toBe(true);

  const started = events.find((e) => e.event === "run_started" && e.tool === "spreadsheet");
  const finished = events.find((e) => e.event === "run_finished" && e.tool === "spreadsheet");
  const exported = events.find((e) => e.event === "export" && e.action === "browser_started");
  const quality = events.filter((e) => e.event === "quality");
  const fixes = quality.filter((e) => e.check === "sheet_fixes");

  expect(started).toBeDefined();
  expect(started.workflow).toBeTruthy();
  expect(finished).toMatchObject({
    tool: "spreadsheet",
    action: "step_complete",
    run: started.run,
    workflow: started.workflow,
  });
  expect(exported).toMatchObject({
    tool: "spreadsheet",
    run: started.run,
    workflow: started.workflow,
  });
  expect(fixes).toHaveLength(1);
  expect(fixes[0]).toMatchObject({
    event: "quality",
    action: "checked",
    tool: "spreadsheet",
    check: "sheet_fixes",
    items: 4,
    issues: 2,
    run: started.run,
    workflow: started.workflow,
  });
  for (const check of quality) {
    expect(check).toMatchObject({
      action: "checked",
      tool: "spreadsheet",
      run: started.run,
      workflow: started.workflow,
    });
  }

  const serialized = JSON.stringify(events);
  for (const secret of [canary, addedCanary, "River Market", "Lake Books", "32.95", "18.50"]) {
    expect(serialized).not.toContain(secret);
  }
  for (const e of events) {
    expect(e.surface).toBe("web");
    expect(validEvent(e), JSON.stringify(e)).toBe(true);
  }
});
