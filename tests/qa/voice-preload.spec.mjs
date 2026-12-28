import { expect, expectFocusRing, test } from "./fixture.mjs";

for (const keyboard of [false, true]) {
  const method = keyboard ? "@keyboard with large text and reduced motion" : "by touch";
  test(`@site @voice @mobile first download can be cancelled without scrolling ${method}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    if (keyboard) await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      localStorage.setItem("td-sound", "off");
      window.playbacks = [];
      HTMLMediaElement.prototype.play = async () => { window.playbacks.push("media"); };
      speechSynthesis.speak = () => window.playbacks.push("device");
      AudioBufferSourceNode.prototype.start = () => window.playbacks.push("buffer");
      // Hold the preload before any weights are requested. Exercise both the
      // initial message and measured progress through the real panel.
      window.Worker = class extends Worker {
        postMessage(message, ...rest) {
          if (message.kind !== "voice") return super.postMessage(message, ...rest);
          if (!message.input.prepare) window.playbacks.push("synthesis");
          window.showProgress = () => this.dispatchEvent(new MessageEvent("message", {
            data: { progress: { phase: "download", mb: 12, totalMb: 35 } },
          }));
        }
      };
    });
    await page.goto("/voice");
    if (keyboard) await page.addStyleTag({ content: `
      #v-reader, #v-editor { font-size: 24px !important }
      .transport button, .voices summary, .open-download button { font-size: 18px !important }
    ` });
    await page.evaluate(() => document.fonts.ready);
    const cancel = page.getByRole("button", { name: "Cancel model download" });
    const controls = () => page.locator("#v-editBtn, .voices summary, #v-playBtn, #v-speed, #v-wavBtn")
      .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    await expect(cancel).toBeVisible();
    const keys = await controls();
    const box = await cancel.boundingBox();
    const heading = await page.locator("#toolSwitch").boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    expect(box.y + box.height).toBeLessThanOrEqual((await page.locator("#v-reader").boundingBox()).y);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await page.waitForFunction(() => !!window.showProgress);
    await page.evaluate(() => window.showProgress());
    await expect(page.locator(".open-download [role=progressbar]")).toBeInViewport({ ratio: 1 });
    expect(await cancel.boundingBox()).toEqual(box);
    expect(await controls()).toEqual(keys);
    expect(await page.evaluate(() => [scrollY, document.documentElement.scrollWidth])).toEqual([0, 320]);

    if (keyboard) {
      for (let i = 0; i < 25 && !await cancel.evaluate(el => el === document.activeElement); i++) await page.keyboard.press("Tab");
      await expectFocusRing(cancel);
      await page.keyboard.press("Enter");
    } else {
      // A locator tap would scroll an offscreen button into view.
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    }
    await expect(cancel).toBeHidden();
    await expect(page.locator(".model-note")).toContainText("MB download");
    await expect(page.locator(".model-note a")).toBeFocused();
    expect(await controls()).toEqual(keys);
    if (keyboard) {
      await expectFocusRing(page.locator(".model-note a"));
      await page.keyboard.press("Tab");
      await expectFocusRing(page.locator("#sound"));
    }
    expect(await page.evaluate(() => window.playbacks)).toEqual([]);
  });
}
