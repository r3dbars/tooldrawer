import { test, expect } from "./fixture.mjs";

// The homepage search, the directory and the in-tool switcher should agree
// on the first match. null means the phrase is ambiguous: only parity is checked.
const phrases = {
  "read this aloud": "voice",
  "text to speech": "voice",
  "transcribe this youtube link": "youtube",
  "remove background": "cutout",
  "clean up audio": "clean-audio",
  "make my photo bigger": "upscale",
  "spreadsheet": "spreadsheet",
  "redact": "redact",
  "voiceover": "voice",
  "captions": null,
  "remove noise": "clean-audio",
  "upscale": "upscale",
  "transcirbe": "transcribe",
  "spreadsheeet": "spreadsheet",
};

test("@site search returns the same top match on home, all tools and the switcher", async ({ page }) => {
  const tops = {};
  await page.goto("/");
  await page.getByRole("button", { name: "Search tools" }).click();
  const home = page.locator("dialog#find");
  for (const phrase in phrases) {
    await home.getByRole("searchbox", { name: "Search tools" }).fill(phrase);
    tops[phrase] = [await home.locator("#results a").first().evaluate(a => a.pathname.slice(1))];
  }
  await page.goto("/tools");
  for (const phrase in phrases) {
    await page.getByRole("searchbox").fill(phrase);
    tops[phrase].push(await page.locator(".tool:visible").first().getAttribute("data-tool"));
  }
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  const search = page.locator("#drawerSearch");
  for (const phrase in phrases) {
    await search.fill(phrase);
    tops[phrase].push(await page.locator("button.dr-item:visible").first().getAttribute("data-tool"));
  }
  for (const [phrase, want] of Object.entries(phrases)) {
    const [first] = tops[phrase];
    expect(tops[phrase], phrase).toEqual([want ?? first, want ?? first, want ?? first]);
  }
  await search.fill("zqxj kettle");
  await page.getByRole("button", { name: "Show all tools" }).click();
  await expect(page.locator("button.dr-item:visible")).toHaveCount(44);
  await search.fill("spreadsheet");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/spreadsheet$/);
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "spreadsheet");
});

test("@site pressing Enter while search loads uses the final match", async ({ page }) => {
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  await page.route("**/chunk-*.js", async route => {
    await ready;
    await route.continue();
  });
  await page.locator("#toolSwitch").click();
  const search = page.locator("#drawerSearch");
  await search.fill("spreadsheeet");
  await expect(page.getByText("Searching…", {exact: true})).toBeVisible();
  await search.press("Enter");
  release();
  await expect(page).toHaveURL(/\/spreadsheet$/);
});
