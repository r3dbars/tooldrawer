import { test, expect } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";

async function detailed(page, path) {
  await page.setViewportSize({ width: 1280, height: 860 });
  const events = await capture(page);
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  await page.goto(path);
  return async controls => {
    await expect.poll(() => controls.filter(action =>
      !events.some(e => e.event === "control" && e.surface === "web" && e.action === action)
    )).toEqual([]);
    expect(events.every(e => validEvent(structuredClone(e)))).toBe(true);
    expect(JSON.stringify(events)).not.toContain("synthetic-cedar");
    expect(JSON.stringify(events)).not.toContain("9381.42");
  };
}

test("@e2e @voice website: Actions menu, keyboard and sound controls", async ({ page }) => {
  const reported = await detailed(page, "/voice");
  await page.locator("#sound").click();
  await page.keyboard.press("Control+Shift+K");
  await expect(page.locator("#td-commands")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#td-actions").click();
  await page.locator("#td-commands input").fill("edit");
  await page.keyboard.press("Enter");
  await expect(page.locator("#v-editor")).toBeFocused();
  await page.locator("#v-editBtn").click();
  await reported(["extras.sound", "atelier.actions_open", "atelier.actions_close",
    "atelier.actions_choose", "atelier.actions_shortcut"]);
});

test("@e2e website: connector instructions, copy, closing and reopening", async ({ page }) => {
  const reported = await detailed(page, "/voice");
  const add = page.locator(".topbar [data-open-add]").first();
  await add.click();
  const modal = page.locator("#addModal");
  await expect(modal).toBeVisible();
  for (const host of ["chatgpt", "claude", "chatgpt"]) {
    const tab = modal.locator('[data-host="' + host + '"]');
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
  }
  await modal.locator('[data-copy="mcp"]').click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe("https://tooldrawer.app/mcp");
  await modal.locator(".advanced summary").click();
  const commands = modal.locator(".advanced [data-copy]");
  expect(await commands.count()).toBeGreaterThan(0);
  for (const button of await commands.all()) {
    await page.evaluate(() => { window.copied = ""; });
    await button.click();
    await expect.poll(() => page.evaluate(() => window.copied)).toContain("tooldrawer");
  }
  await modal.locator("[data-close-add]").click();
  await expect(modal).toBeHidden();
  await add.click();
  await expect(modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  await reported(["extras.add_open", "extras.add_close", "extras.add_dismiss", "extras.add_host_chatgpt",
    "extras.add_host_claude", "extras.add_copy_url", "extras.add_copy_cli", "extras.add_advanced"]);
});
