import { test, expect } from "../fixture.mjs";

for (const tool of ["voice", "redact"]) {
  test(`@${tool} fresh /${tool} loads only its illustration and the selected preview assets while idle`, async ({ page, context }) => {
    const art = `/art/flat/${tool}.svg`;
    const assets = new Set();
    context.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/^\/(art|examples|samples)\/|\/jfk\.wav$/.test(path)) assets.add(path);
    });

    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === art);
    await page.goto(`/${tool}`);
    expect((await loaded).ok()).toBe(true);
    await page.waitForTimeout(3000); // Include delayed idle work.
    const expected = tool === "voice"
      ? [art, "/examples/speech/v1/timing.json", "/examples/speech/v1/af_heart-radio.mp3"]
      : [art];
    expect([...assets].sort()).toEqual(expected.sort());

    const heading = page.locator("#intro h1");
    await expect(heading).toBeVisible();
    const icon = heading.locator(`img[src="${art}"]`);
    await expect(icon).toBeVisible();
    await expect.poll(() => icon.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator("img:visible")).toHaveCount(1);
  });
}
