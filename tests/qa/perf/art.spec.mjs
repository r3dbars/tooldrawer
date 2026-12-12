import { test, expect } from "../fixture.mjs";

for (const tool of ["voice", "redact"]) {
  test(`@${tool} fresh /${tool} loads only its own illustration and no samples while idle`, async ({ page, context }) => {
    const art = `/art/${tool}.webp`;
    const assets = new Set();
    context.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/^\/(art|examples|samples)\/|\/jfk\.wav$/.test(path)) assets.add(path);
    });

    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === art);
    await page.goto(`/${tool}`);
    expect((await loaded).ok()).toBe(true);
    await page.waitForTimeout(3000); // Include delayed idle work.
    expect([...assets]).toEqual([art]);

    if (tool === "voice") {
      const title = page.locator("#intro.speaker h1");
      await expect(title).toBeVisible();
      const background = await title.evaluate(el => {
        const style = getComputedStyle(el, "::before");
        return style.display !== "none" && style.backgroundImage;
      });
      expect(background).toContain(art);
    } else {
      const image = page.locator(`main[data-panel="redact"] img[src="${art}"]`);
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
    }
  });
}
