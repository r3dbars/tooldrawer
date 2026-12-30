import { devices } from "@playwright/test";
import { test, expect } from "../fixture.mjs";

const pixel = devices["Pixel 7"];
test.use(pixel);

test("@mobile @voice @keyboard Pixel 7 rotates while editing Voice and searching the drawer", async ({ page }, info) => {
  const portrait = pixel.viewport;
  const landscape = { width: portrait.height, height: portrait.width };
  const editor = page.locator("#v-editor");
  const search = page.locator("#drawerSearch");
  const draft = "Read this after I rotate the phone.";

  async function checkLayout(label, selectors) {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect.soft(await page.evaluate(() => visualViewport.scale), label).toBeCloseTo(1);
    for (const selector of selectors) {
      const control = page.locator(selector);
      await control.scrollIntoViewIfNeeded();
      await expect.soft(control, label + " " + selector).toBeInViewport({ ratio: 0.98, timeout: 1500 });
    }
    await info.attach(label + ".png", { body: await page.screenshot({ scale: "css" }), contentType: "image/png" });
  }

  await page.goto("/voice");
  await page.locator("#v-editBtn").tap();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText(draft);
  await checkLayout("portrait-edit", ["#v-editor", "#v-editBtn"]);
  await page.setViewportSize(landscape);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await editor.press("Escape");
  await expect(page.locator("#v-reader")).toHaveText(draft);

  const transport = ["#v-playBtn", "#v-speed", "#v-wavBtn"];
  await checkLayout("landscape-voice", transport);
  await page.locator("#toolSwitch").tap();
  await expect(page.locator('.dr-item[data-tool="voice"]')).toBeFocused();
  await search.tap();
  await page.keyboard.type("transcribe");
  const drawer = ["#drawerSearch", "#drawerClear", ".dr-x", '.dr-item[data-tool="transcribe"]'];
  await checkLayout("landscape-search", drawer);
  for (const key of await page.locator("#drawerClear, #drawerCats button.dr-cat").all()) {
    const box = await key.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.5);
  }
  // Approximate a keyboard reducing the usable height. Chrome emulation has no Android IME.
  await page.setViewportSize({ ...landscape, height: landscape.height - 180 });
  await checkLayout("short-landscape-search", drawer);
  await expect.soft(page.locator('.dr-cat[aria-pressed="true"]'), "Active filter clipped above search results")
    .toBeInViewport({ ratio: 0.98, timeout: 1500 });
  await page.setViewportSize(portrait);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("transcribe");
  await checkLayout("portrait-search", drawer);
  await page.locator("#drawerClear").tap();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(search).toBeHidden();
  await expect(page.locator("#v-reader")).toHaveText(draft);
  await checkLayout("portrait-voice", transport);
});
