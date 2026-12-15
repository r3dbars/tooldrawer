import { test, expect } from "../fixture.mjs";

const searches = [
  ["remove hiss from my voice memo", "clean-audio"],
  ["shorten pauses", "clean-audio"],
  ["enlarge my photo", "upscale"],
  ["make this picture a sticker", "cutout"],
  ["MP4 to text", "transcribe"],
];

for (const surface of ["home", "drawer"]) {
  for (const [query, tool] of searches) {
    test(`@site ${surface} search keeps "${query}" local and shows ${tool}`, async ({ page }) => {
      await page.clock.install();
      const home = surface === "home";
      await page.goto(home ? "/" : "/voice");
      if (!home) await page.locator("#toolSwitch").click();
      const scope = home ? page : page.getByRole("dialog", { name: "Tool drawer" });
      const search = scope.getByRole("searchbox", { name: "Search tools" });
      const result = id => scope.locator(home ? `#liveGroup a[href="/${id}"]` : `button[data-tool="${id}"]`);

      // A disabled filter would leave every app visible.
      await expect(result(tool === "upscale" ? "voice" : "upscale")).toBeVisible();
      const leaks = [];
      const phrase = new RegExp(query.split(" ").join("(?:\\s|%20|\\+)+"), "i");
      page.context().on("request", request => {
        if ([request.url(), request.postData(), ...Object.values(request.headers())]
          .some(value => value && phrase.test(value))) {
          leaks.push(`${request.method()} ${request.url()}`);
        }
      });

      await search.fill(query);
      await expect(result(tool === "upscale" ? "voice" : "upscale")).toBeHidden();
      await expect(result(tool)).toBeVisible();
      await page.clock.runFor(1000); // Include debounced requests.
      expect(leaks, "Requests containing the search phrase").toEqual([]);
    });
  }
}
