// The device check in front of Remove Fillers & Pauses and Text to Speech
// (docs/device-check-spec.md). No model is downloaded: every request for a model or its
// runtime is counted, then refused or left waiting. QA_DESIGN=1 keeps a picture of each
// outcome in the report.
import { test, expect, expectFocusRing } from "./fixture.mjs";

const PAGE = "/edit-video?td_device_check=1";
const MODEL = /huggingface\.co|models\.tooldrawer\.app|jsdelivr\.net|files\.pythonhosted\.org|\/edit-video-(?:runtime|local)/;
/** Every address asked for a model or its runtime. `answer` refuses it, or leaves it waiting. */
async function watch(page, answer = route => route.abort()) {
  const models = [];
  await page.context().route(MODEL, route => { models.push(route.request().url()); return answer(route); });
  return models;
}
// The panel's own code loads, and the video worker starts but never answers. Everything else waits.
const waits = route => {
  const url = route.request().url();
  if (/edit-video-local/.test(url)) return route.continue();
  return /edit-video-runtime\/worker\.js/.test(url) ? route.fulfill({ contentType: "text/javascript", body: "self.onmessage = () => {};",
    headers: { "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } }) : new Promise(() => {});
};
const roomy = async keys => {
  for (const box of await keys.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))) {
    expect(box.height, "tall enough for a thumb").toBeGreaterThanOrEqual(44);
    expect(Math.min(box.left, innerWidth(keys) - box.right), "clear of the card's edge").toBeGreaterThanOrEqual(20);
  }
};
const innerWidth = locator => locator.page().viewportSize().width;
const shot = async (page, name) => process.env.QA_DESIGN &&
  test.info().attach(name, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
async function open(page, change, answer) {
  const models = await watch(page, answer);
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
  await shot(page, "pass");
  await page.waitForLoadState("networkidle");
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
    await expect(key("Try a sample")).toBeVisible();
    await fits(page);
    expect(models).toEqual([]);
    expect((await key("Try anyway").boundingBox()).height).toBeGreaterThanOrEqual(44);
    await shot(page, "borderline-" + width);
    for (let i = 0; i < 40 && !await key("Try anyway").evaluate(node => node === document.activeElement); i++) await page.keyboard.press("Tab");
    await expectFocusRing(key("Try anyway"));
    await page.keyboard.press("Enter");
    await expect(offer).toHaveCount(0);
    await expect(choose).toBeFocused();
    await page.reload();
    await expect(choose).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(offer).toHaveCount(0);
  });
}

test("@edit-video device check: a video added before a choice starts nothing, and Cancel and another try are not asked again", async ({ page }) => {
  const { models, panel, offer, choose, key } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 2 });
  }, waits);
  await expect(key("Try anyway")).toBeVisible();
  // The sample comes with its words. Only a real video asks for the model.
  const add = () => panel.locator('input[type="file"]').setInputFiles("public/examples/story.mp4");
  await add();
  await expect(key("Try anyway")).toBeFocused();
  expect(models).toEqual([]);
  await key("Try anyway").click();
  for (let round = 1; round <= 2; round++) {
    const asked = () => models.filter(url => !/edit-video-local/.test(url)).length, before = asked();
    await add();
    await expect.poll(asked, "the job asks for its model only now").toBeGreaterThan(before);
    await key("Cancel").click();
    await expect(key("Cancel")).toBeHidden();
    await expect(choose).toBeVisible();
    await expect(offer).toHaveCount(0);
  }
});

test("@edit-video device check: a computer short of memory can open the sample without the model, and its own video still waits", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const { models, panel, offer, key } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 2 });
  }, waits);
  // The panel's own code carries no model.
  const asked = () => models.filter(url => !/edit-video-local/.test(url));
  await expect(key("Try anyway")).toBeVisible();
  await key("Try a sample").click();
  await expect(panel.locator(".ev-note")).toHaveText("Found 2 fillers and 1 long pause.", { timeout: 30_000 });
  await key("Remove fillers").click();
  await expect(panel.locator(".ev-text .cut")).toHaveCount(2);
  await panel.locator('input[type="file"]').setInputFiles("public/examples/story.mp4");
  await expect(key("Try anyway")).toBeFocused();
  await expect(offer).toContainText("this computer has about 2 GB for everything");
  await expect(panel.locator(".ev-text")).toContainText("Quick update before Friday");
  await fits(page);
  await shot(page, "sample-then-own-video");
  await page.waitForLoadState("networkidle");
  expect(asked(), "nothing for a model or its runtime").toEqual([]);
  await key("Try anyway").click();
  await expect(offer).toHaveCount(0);
  await expect(key("Play")).toBeFocused();
  await expect(panel.locator(".ev-text .cut"), "the sample keeps its edits").toHaveCount(2);
});

// Opens the picker with the keyboard and closes it with no file. A native picker takes the
// focus with it. Where it should land: "Focus after a wait" in the component guide.
async function closePicker(page, panel, choose) {
  await choose.focus();
  const picker = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await picker;
  await page.evaluate(() => document.activeElement.blur());
  await expect(choose).not.toBeFocused();
  await panel.locator('input[type="file"]').first().dispatchEvent("cancel");
}

test("@edit-video @keyboard device check: closing the picker with no file puts the keyboard back on Choose a video", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { panel, offer, choose } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 16 });
    Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { configurable: true, get: () => 8 });
  });
  await expect(offer).toContainText("Your device can run this for free.");
  await closePicker(page, panel, choose);
  await expectFocusRing(choose);
  await shot(page, "focus-after-picker");
});

test("@edit-video @keyboard device check: Cancel puts the keyboard on Transcribe again, and closing the picker after it on Choose a video", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { panel, offer, choose, key } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 2 });
  }, waits);
  await key("Try anyway").focus();
  await page.keyboard.press("Enter");
  await expectFocusRing(choose);
  await panel.locator('input[type="file"]').setInputFiles("public/examples/story.mp4");
  await expect(key("Cancel")).toBeVisible();
  await key("Cancel").focus();
  await page.keyboard.press("Enter");
  await expect(key("Cancel")).toBeHidden();
  await expect(key("Transcribe again")).toBeVisible();
  await expectFocusRing(key("Transcribe again"));
  await shot(page, "focus-after-cancel");
  await closePicker(page, panel, choose);
  await expectFocusRing(choose);
  await expect(key("Transcribe again"), "the stopped video can still be tried again").toBeVisible();
  await expect(key("Transcribe again")).toBeEnabled();
  await expect(offer).toHaveCount(0);
  await shot(page, "focus-after-cancel-then-picker");
});

test("@edit-video device check: Check again reads the device again", async ({ page }) => {
  const { models, offer, choose, key } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 16 });
    Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { configurable: true, get: () => 8 });
    window.roomMB = 300;
    navigator.storage.estimate = async () => ({ quota: window.roomMB * 1e6, usage: 0 });
  });
  await expect(offer).toContainText("This browser has 300 MB left for a 580 MB model");
  await expect(choose).toBeHidden();
  // A new answer brings a new message. Wait for it, or the space below is freed before the first check looks.
  await offer.evaluate(node => { node.dataset.before = "true"; });
  await key("Check again").click();
  await expect(offer).not.toHaveAttribute("data-before", "true");
  await expect(offer).toContainText("This browser has 300 MB left for a 580 MB model");
  await expect(key("Check again")).toBeFocused();
  await page.evaluate(() => { window.roomMB = 90_000; });
  await key("Check again").click();
  await expect(offer).toContainText("Your device can run this for free.");
  await expect(choose).toBeFocused();
  expect(models).toEqual([]);
});

test("@edit-video @error device check: when the check cannot load, the tool opens as usual", async ({ page }) => {
  let refused = 0;
  await page.route(/\.js(?:\?|$)/, async route => {
    const response = await route.fetch();
    if (!(await response.text()).includes("device-offer")) return route.fulfill({ response });
    refused++;
    return route.abort();
  });
  const { offer, choose } = await open(page, () => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 2 });
  });
  await expect.poll(() => refused).toBeGreaterThan(0);
  await expect(choose).toBeVisible();
  const picker = page.waitForEvent("filechooser");
  await choose.click();
  await picker;
  await expect(offer).toHaveCount(0);
});

async function openVoice(page, answer) {
  await page.setViewportSize({ width: 320, height: 800 });
  const models = await watch(page, answer);
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 1 }));
  await page.goto("/voice?td_device_check=1");
  const panel = page.locator('[data-panel="voice"]'), offer = panel.locator(".device-offer");
  await expect(offer).toContainText("We estimate it needs about 950 MB of memory");
  await page.waitForLoadState("networkidle");
  expect(models, "nothing is fetched before a choice").toEqual([]);
  return { models, panel, offer, play: panel.locator("#v-playBtn"), key: name => offer.getByRole("button", { name, exact: true }) };
}

test("@voice device check: a computer short of memory switches to the smaller voice", async ({ page }) => {
  const { models, panel, offer, key } = await openVoice(page);
  await fits(page);
  await roomy(offer.getByRole("button"));
  await shot(page, "voice-smaller");
  await key("Use a smaller voice, Luna (28 MB)").click();
  await expect(panel.locator("#v-voiceMeta")).toHaveText("Luna");
  await expect(offer).toContainText("it downloads 28 MB");
  await fits(page);
  await shot(page, "voice-pass");
  await expect.poll(() => models.length).toBeGreaterThan(0);
  expect(models.filter(url => /Kokoro/.test(url))).toEqual([]);
});

test("@voice device check: Play waits for a choice, then can be cancelled and pressed again", async ({ page }) => {
  const { models, panel, offer, play, key } = await openVoice(page, waits);
  await panel.locator("#v-editBtn").click();
  await panel.locator("#v-editor").fill("The garden gate is open.");
  await play.click();
  await expect(offer.getByRole("button").first()).toBeFocused();
  expect(models).toEqual([]);
  await key("Try anyway").click();
  await expect(play).toBeFocused();
  for (let round = 1; round <= 2; round++) {
    const before = models.length;
    await play.click();
    await expect.poll(() => models.length, "Play asks for the model").toBeGreaterThan(before);
    await panel.locator("#v-cancel").click();
    await expect(panel.locator("#v-cancel")).toBeHidden();
    await expect(play).toBeEnabled();
    await expect(offer).toHaveCount(0);
  }
  await expect(panel.locator("#v-voiceMeta")).toHaveText("Heart");
});

test("@edit-video device check: a fail gives the free fix, then the Pro placeholder", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const { models, offer, choose, key } = await open(page, () => { delete window.VideoEncoder; });
  await expect(offer).toContainText("Chrome on a computer can, for free.");
  await expect(offer).toContainText("Pro would run it on ToolDrawer's server. It isn't open.");
  await expect(choose).toBeHidden();
  await expect(key("Try a sample")).toBeHidden();
  await roomy(offer.getByRole("button"));
  await shot(page, "fail");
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
