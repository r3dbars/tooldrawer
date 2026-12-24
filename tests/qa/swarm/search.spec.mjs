import { test, expect } from "../fixture.mjs";

const searches = [
  ["remove hiss from my voice memo", "clean-audio"],
  ["shorten pauses", "clean-audio"],
  ["enlarge my photo", "upscale"],
  ["make this picture a sticker", "cutout"],
  ["MP4 to text", "transcribe"],
];

for (const [query, tool] of searches) {
  test(`@site drawer search keeps "${query}" local and puts ${tool} first`, async ({ page }) => {
    await page.clock.install();
    await page.goto("/voice");
    await page.locator("#toolSwitch").click();
    const drawer = page.getByRole("dialog", { name: "Tool drawer" });
    const results = drawer.locator("button[data-tool]");
    // Text to Speech is open, so it leads until the search moves another tool up.
    await expect(results.first()).toHaveAttribute("data-tool", "voice");
    const listed = await results.count();
    const leaks = [];
    const phrase = new RegExp(query.split(" ").join("(?:\\s|%20|\\+)+"), "i");
    page.context().on("request", request => {
      if ([request.url(), request.postData(), ...Object.values(request.headers())]
        .some(value => value && phrase.test(value))) {
        leaks.push(`${request.method()} ${request.url()}`);
      }
    });

    await drawer.getByRole("searchbox", { name: "Search tools" }).fill(query);
    await expect(results.first()).toHaveAttribute("data-tool", tool);
    const showOther = drawer.locator("[data-show-all]");
    if (await showOther.count()) {
      await showOther.click();
    }
    await expect(results).toHaveCount(listed);
    await page.clock.runFor(1000); // Include debounced requests.
    expect(leaks, "Requests containing the search phrase").toEqual([]);
  });
}
