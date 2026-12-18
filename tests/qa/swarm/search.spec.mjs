import { test, expect } from "../fixture.mjs";

const searches = [
  ["remove hiss from my voice memo", "clean-audio"],
  ["shorten pauses", "clean-audio"],
  ["enlarge my photo", "upscale"],
  ["make this picture a sticker", "cutout"],
  ["MP4 to text", "transcribe"],
];

// The homepage search dialog, the /tools directory and the in-tool switcher.
const surfaces = {
  home: {
    path: "/",
    open: page => page.getByRole("button", { name: "Search tools" }).click(),
    scope: page => page.locator("dialog#find"),
    result: (scope, id) => scope.locator(`#results a[href="/${id}"]`),
  },
  directory: {
    path: "/tools",
    scope: page => page.locator("body"),
    result: (scope, id) => scope.locator(`.tool[data-tool="${id}"]`),
  },
  drawer: {
    path: "/voice",
    open: page => page.locator("#toolSwitch").click(),
    scope: page => page.getByRole("dialog", { name: "Tool drawer" }),
    result: (scope, id) => scope.locator(`button[data-tool="${id}"]`),
  },
};

for (const [surface, { path, open, scope: within, result: find }] of Object.entries(surfaces)) {
  for (const [query, tool] of searches) {
    test(`@site ${surface} search keeps "${query}" local and shows ${tool}`, async ({ page }) => {
      await page.clock.install();
      await page.goto(path);
      await open?.(page);
      const scope = within(page);
      const search = scope.getByRole("searchbox", { name: "Search tools" });
      const result = id => find(scope, id);
      const other = tool === "upscale" ? "voice" : "upscale";

      // A disabled filter would leave every app visible.
      await expect(result(other)).toBeVisible();
      const leaks = [];
      const phrase = new RegExp(query.split(" ").join("(?:\\s|%20|\\+)+"), "i");
      page.context().on("request", request => {
        if ([request.url(), request.postData(), ...Object.values(request.headers())]
          .some(value => value && phrase.test(value))) {
          leaks.push(`${request.method()} ${request.url()}`);
        }
      });

      await search.fill(query);
      await expect(result(other)).toBeHidden();
      await expect(result(tool)).toBeVisible();
      await page.clock.runFor(1000); // Include debounced requests.
      expect(leaks, "Requests containing the search phrase").toEqual([]);
    });
  }
}
