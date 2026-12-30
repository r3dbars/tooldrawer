// The device check in front of Remove Fillers & Pauses and Text to Speech
// (docs/device-check-spec.md). No model is downloaded: the video tests stop before a
// video is chosen, and the speech test blocks the model files.
import { test, expect } from "./fixture.mjs";

const PAGE = "/edit-video?td_device_check=1";
async function open(page, change) {
  const models = [];
  page.on("request", req => { if (/huggingface\.co|models\.tooldrawer\.app|\/edit-video-(?:runtime|local)/.test(req.url())) models.push(req.url()); });
  if (change) await page.addInitScript(change);
  await page.goto(PAGE);
  const panel = page.locator('[data-panel="edit-video"]');
  return { models, panel, offer: panel.locator(".device-offer"), choose: panel.locator(".pick"), key: name => panel.getByRole("button", { name, exact: true }) };
}
const fits = async page => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test("@edit-video device check: a capable computer sees one line and its usual start", async ({ page }) => {
  const { models, offer, choose } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 16 });
    Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { configurable: true, get: () => 8 });
  });
  await expect(offer).toHaveText("Your device can run this for free. The first time, it downloads 580 MB.");
  await expect(choose).toBeVisible();
  await fits(page);
  expect(models).toEqual([]);
});

for (const width of [320, 1280]) {
  test(`@edit-video @keyboard device check: a warning holds the download until Try anyway, once, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const { models, offer, choose, key } = await open(page, () => {
      Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 2 });
    });
    await expect(offer).toContainText("this computer has about 2 GB for everything");
    await expect(choose).toBeHidden();
    await expect(key("Try a sample")).toBeHidden();
    await fits(page);
    expect(models).toEqual([]);
    await key("Try anyway").focus();
    await page.keyboard.press("Enter");
    await expect(offer).toHaveCount(0);
    await expect(choose).toBeFocused();
    await page.reload();
    await expect(choose).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(offer).toHaveCount(0);
  });
}

test("@voice device check: a computer short of memory switches to the smaller voice", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const models = [];
  await page.route(/huggingface\.co|models\.tooldrawer\.app/, route => { models.push(route.request().url()); return route.abort(); });
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 1 }));
  await page.goto("/voice?td_device_check=1");
  const panel = page.locator('[data-panel="voice"]'), offer = panel.locator(".device-offer");
  await expect(offer).toContainText("We estimate it needs about 950 MB of memory");
  await fits(page);
  await page.waitForLoadState("networkidle");
  expect(models).toEqual([]);
  await offer.getByRole("button", { name: "Use a smaller voice, Luna (28 MB)" }).click();
  await expect(panel.locator("#v-voiceMeta")).toHaveText("Luna");
  await expect(offer).toContainText("it downloads 28 MB");
  await fits(page);
  await expect.poll(() => models.length).toBeGreaterThan(0);
  expect(models.filter(url => /Kokoro/.test(url))).toEqual([]);
});

test("@edit-video device check: a fail gives the free fix, then the Pro placeholder", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const { models, offer, choose, key } = await open(page, () => { delete window.VideoEncoder; });
  await expect(offer).toContainText("Chrome on a computer can, for free.");
  await expect(offer).toContainText("Pro would run it on ToolDrawer's server. It isn't open.");
  await expect(choose).toBeHidden();
  const address = page.url();
  await key("Use Pro in the cloud").click();
  await expect(offer).toContainText("Nothing was sent and there's nothing to pay.");
  await expect(offer.getByRole("link", { name: "What Pro would be" })).toHaveAttribute("href", "/pro");
  expect(page.url()).toBe(address);
  await fits(page);
  expect(models).toEqual([]);
});

test("@edit-video device check: without the preview address nothing changes", async ({ page }) => {
  await page.goto("/edit-video");
  await expect(page.locator('[data-panel="edit-video"] .pick')).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".device-offer")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("td-device-v1"))).toBeNull();
});
