import { test, expect } from "./fixture.mjs";
import { liveTools } from "./live-tools.mjs";

// Back on a phone closes the open sheet, and closing by tap leaves no extra Back step.
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

const sheets = {
  picker: { open: page => page.locator("#toolSwitch").click(), sheet: "#toolDrawer", close: ".dr-x" },
  "Add to AI": { open: page => page.locator("#topbar [data-open-add]").click(), sheet: "#addModal", close: "[data-close-add]" },
  Actions: { open: page => page.locator("#td-actions").click(), sheet: "#td-commands", close: "[data-close]" },
  "How it works": { open: page => page.locator("#standaloneBar").getByText("How it works").click(), sheet: "#tx-help", close: "form button" },
};

async function start(page) {
  await page.goto("/support");
  await page.goto("/cutout");
  await expect(page.locator("#td-actions")).toBeVisible();
}
const stepGone = page => expect.poll(() => page.evaluate(() => !!history.state?.tdSheet)).toBe(false);

for (const [name, { open, sheet, close }] of Object.entries(sheets)) {
  test(`@mobile Back closes ${name} and keeps the page`, async ({ page }) => {
    await start(page);
    const box = page.locator(sheet);
    await open(page);
    await expect(box).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(box).toBeHidden();
    await expect(page).toHaveURL(/\/cutout$/);

    await open(page);
    await expect(box).toBeVisible();
    await box.locator(close).click();
    await expect(box).toBeHidden();
    await stepGone(page);
    await expect(page).toHaveURL(/\/cutout$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/support$/);
  });
}

test("@mobile Back after choosing a tool returns to the tool before it", async ({ page }) => {
  await start(page);
  await sheets.picker.open(page);
  await page.locator('#toolDrawer [data-tool="upscale"]').click();
  await expect(page).toHaveURL(/\/upscale$/);
  await expect(page.locator("#toolDrawer")).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/cutout$/);
  await expect(page.locator('main[data-panel="cutout"]')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/support$/);
});

test("@mobile one sheet can open another and Back still closes it", async ({ page }) => {
  await start(page);
  await sheets.Actions.open(page);
  await page.getByRole("option", { name: "How to use this tool" }).click();
  const help = page.locator("#tx-help");
  await expect(help).toBeVisible();
  await expect(page.locator("#td-commands")).toBeHidden();
  await page.evaluate(() => history.back());
  await expect(help).toBeHidden();
  await expect(page).toHaveURL(/\/cutout$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/support$/);
});

test("@mobile the picker holds its size while the list loads, and offers it again when it fails", async ({ page }) => {
  await start(page);
  let fail = true;
  await page.route("**/chunk-*.js", async route => {
    await new Promise(done => setTimeout(done, 400));
    return fail ? route.abort() : route.fallback();
  });
  // The public tool list can stand in for a missing catalog. Take it away too.
  await page.route("**/tools", route => fail ? route.abort() : route.fallback());
  await sheets.picker.open(page);
  const sheet = page.locator("#drawerSheet"), rows = sheet.locator("button[data-tool]");
  await expect(sheet.locator(".dr-item.dr-wait")).toHaveCount(liveTools.length);
  const height = (await sheet.boundingBox()).height;
  await expect(sheet.locator(".dr-failed")).toBeVisible();
  await expect(rows).toHaveCount(1);
  fail = false;
  await sheet.getByRole("button", { name: "Load tools again" }).click();
  await expect(rows).toHaveCount(liveTools.length);
  await expect(sheet.locator(".dr-failed")).toHaveCount(0);
  await expect(sheet.locator("button[data-cat]")).toHaveCount(4);
  await page.locator("#drawerSearch").fill("caption");
  await expect(rows).toHaveCount(2);
  expect((await sheet.boundingBox()).height).toBe(height);
});
