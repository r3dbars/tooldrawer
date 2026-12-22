import { test, expect } from "../fixture.mjs";

// The artwork, the selected voice's preview and the example result under the tool.
// Nothing for the other tools, and no sample before someone asks for it.
const shown = {
  voice: ["/examples/speech/v1/timing.json", "/examples/speech/v1/af_heart-radio.mp3"],
  cutout: ["/examples/studio.webp", "/examples/studio-cutout.webp"],
};

for (const [tool, previews] of Object.entries(shown)) {
  test(`@${tool} fresh /${tool} loads only its artwork and the previews it shows while idle`, async ({ page, context }) => {
    const art = `/art/tools/${tool}.svg`;
    const assets = new Set();
    context.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/^\/(art|examples|samples)\/|\/jfk\.wav$/.test(path)) assets.add(path);
    });

    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === art);
    await page.goto(`/${tool}`);
    expect((await loaded).ok()).toBe(true);
    await page.waitForTimeout(3000); // Include delayed idle work.
    expect([...assets].sort()).toEqual([art, "/art/apps/github-white.svg", ...previews].sort());

    const icon = page.locator(`#intro h1 img[src="${art}"]`);
    await expect(icon).toBeVisible();
    await expect.poll(() => icon.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
  });
}
