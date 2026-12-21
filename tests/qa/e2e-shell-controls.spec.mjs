import { test, expect, download } from "./fixture.mjs";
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

test("@e2e website: play and save both alternate homepage audio samples, copy the transcript and compare images", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reported = await detailed(page, "/?atelier=1");
  for (const id of ["voice", "transcribe", "clean-audio"]) {
    const demo = page.locator("#show-" + id);
    if (id === "clean-audio") {
      const cleaned = demo.getByRole("button", { name: "Cleaned" });
      await cleaned.click();
      await expect(cleaned).toHaveAttribute("aria-pressed", "true");
    }
    await demo.locator(".track input").press("PageUp");
    await demo.locator(".listen").click();
    await expect(demo.locator(".sample-result")).toBeVisible({ timeout: 15000 });
    if (id === "transcribe") {
      await demo.getByText("Copy quote").click();
      await expect.poll(() => page.evaluate(() => window.copied)).toBe("We started this podcast in a closet. Now we have a studio.");
    } else {
      const link = demo.locator("a[download]");
      const sample = await page.request.get(await link.getAttribute("href"));
      expect(sample.ok()).toBe(true);
      const bytes = await download(page, link, /\.mp3$/);
      expect(bytes.length).toBeGreaterThan(10000);
      expect(bytes.equals(await sample.body())).toBe(true);
    }
  }
  for (const id of ["cutout", "upscale"]) {
    const demo = page.locator("#show-" + id);
    const range = demo.locator(".compare input");
    await range.press("ArrowRight");
    await expect(range).toHaveAttribute("aria-valuetext", "51% original");
    await demo.locator(".zoom").click();
    await expect(demo.locator(".compare")).toHaveClass(/enlarged/);
  }
  await reported(["atelier.sample_play", "atelier.sample_seek", "atelier.sample_clean",
    "atelier.sample_copy_quote", "atelier.sample_save", "atelier.sample_compare_drag", "atelier.sample_zoom"]);
});

test("@e2e website: alternate homepage chooser and previous and next buttons", async ({ page }) => {
  const reported = await detailed(page, "/?atelier=1&walk=0");
  const selected = page.locator("#chooser [aria-pressed=true]");
  await page.locator('#chooser [data-index="2"]').click();
  await expect(selected).toHaveAttribute("data-index", "2");
  await page.locator('[data-step="1"]').click();
  await expect(selected).toHaveAttribute("data-index", "3");
  await page.locator('[data-step="-1"]').click();
  await expect(selected).toHaveAttribute("data-index", "2");
  await reported(["atelier.sample_choose", "atelier.sample_step"]);
});

test("@e2e website: guided homepage tour reports edits and exports without sending the edited value", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reported = await detailed(page, "/?classic=1&tour=1");
  const example = name => page.locator('.previews [aria-controls="' + name + '"]').click();
  await page.locator(".bridge").click();
  await example("hide-address");
  await page.locator(".mask-address").click();
  const save = page.locator(".redact-save");
  await expect(save).toHaveAttribute("aria-disabled", "false");
  const masked = await download(page, save, /redacted\.png$/);
  expect(masked.readUInt32BE(16)).toBe(880);
  expect(masked.readUInt32BE(20)).toBe(436);
  await example("narrate");
  await page.locator("#seek").press("ArrowRight");
  await page.locator("#voice-choice").selectOption("george");
  await page.locator("#play").click();
  await expect.poll(() => page.locator("#voice audio").last().evaluate(a => a.currentTime)).toBeGreaterThan(0);
  const voice = await download(page, page.locator("#download-audio"), /george\.mp3$/);
  expect(voice.equals(await (await page.request.get("/examples/george.mp3")).body())).toBe(true);
  await example("lemon");
  await page.locator(".wipe input").press("ArrowRight");
  const lemon = page.locator("#download-lemon");
  await expect(lemon).toHaveAttribute("href", /^blob:/);
  expect((await download(page, lemon, /lemon\.png$/))[25]).toBe(6);
  await example("receipts");
  const amount = page.getByLabel("Sun Grove amount in dollars");
  await amount.fill("9381.42");
  await amount.blur();
  const csv = await download(page, page.locator(".csv"), /lemonade\.csv$/);
  expect(csv.toString()).toMatch(/Sun Grove.*9381\.42/);
  await reported(["home.demo_connect", "home.example", "home.demo_mask", "home.demo_mask_save",
    "home.demo_play", "home.demo_voice", "home.demo_seek", "home.demo_voice_save", "home.demo_wipe",
    "home.demo_lemon_save", "home.demo_amount", "home.demo_csv"]);
});
