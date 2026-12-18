import { test, expect } from "../fixture.mjs";

// A job no tool can finish says so and offers only a related tool, on every
// website search that uses the shared site ranking.
const surfaces = {
  "home dialog": {
    path: "/",
    open: page => page.getByRole("button", { name: "Search tools" }).click(),
    items: "dialog#find #results a",
    message: page => page.locator("dialog#find .find-hint"),
  },
  directory: {
    path: "/tools",
    items: ".tool[data-tool]",
    message: page => page.locator("#empty p"),
  },
  drawer: {
    path: "/voice",
    open: page => page.locator("#toolSwitch").click(),
    items: "#drawerList button[data-tool]",
  },
};

for (const [surface, { path, open, items, message }] of Object.entries(surfaces)) {
  test(`@site ${surface} answers unsupported jobs honestly and ranks plain requests`, async ({ page }) => {
    await page.goto(path);
    await open?.(page);
    const search = page.getByRole("searchbox", { name: "Search tools" }).locator("visible=true");
    const visible = () => page.locator(items).evaluateAll(els => els.filter(el => el.checkVisibility())
      .map(el => el.dataset.tool || new URL(el.href).pathname.slice(1)));

    await search.fill("clean up a voice memo");
    await expect.poll(visible).toContain("clean-audio");
    expect((await visible())[0]).toBe("clean-audio");
    expect(await visible()).not.toContain("clean-contacts");

    await search.fill("convert a PDF to Word");
    // The drawer switcher shows its own empty state; the other two offer Copy Text.
    const expected = message ? ["extract"] : [];
    await expect.poll(visible).toEqual(expected);
    if (message) await expect(message(page)).toContainText("can't make Word files");

    await search.fill("compress a pdf");
    await expect.poll(visible).toEqual([]);
    if (message) await expect(message(page)).toContainText("can't compress files");

    await search.fill("make this photo bigger");
    await expect.poll(async () => (await visible())[0]).toBe("upscale");
    if (message && surface === "directory") await expect(page.locator("#empty")).toBeHidden();
  });
}
