// Optional Chrome integration test. Run against a local Worker with Playwright installed.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { DRAWERS } from "../src/tools/drawers.js";
const base = new URL(process.argv[2] || "http://127.0.0.1:8787");
assert(["localhost", "127.0.0.1"].includes(base.hostname));
const browser = await chromium.launchPersistentContext("", {
  channel: "chrome",
  args: ["--mute-audio"],
  viewport: { width: 390, height: 844 },
});
const errors = [];
try {
  const p = browser.pages()[0];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (["POST", "PUT", "PATCH"].includes(r.method()))
      errors.push("Unexpected " + r.method() + " " + new URL(r.url()).hostname);
  });
  for (const { id, path } of DRAWERS) {
    await p.goto(base.origin + path);
    const panel = p.locator("main:not([hidden]) .studio");
    const click = (name) => panel.getByRole("button", { name, exact: true }).click();
    async function ready() {
      await panel.locator("progress").waitFor({ state: "hidden", timeout: 150000 });
      assert.equal(await panel.locator(".readout").innerText(), "", id);
    }
    await click("Try a sample");
    await ready();
    if (id === "audiobook") {
      await click("Make audiobook");
      await ready();
    }
    if (id === "spreadsheet") {
      assert.equal(await panel.locator("tr").count(), 3);
      assert.equal(await panel.locator("tr").nth(1).locator("input").last().inputValue(), "32.95");
      await click("+ Row");
      assert.equal(await panel.locator("tr").count(), 4);
    }
    if (id === "redact") {
      const count = () => panel.locator(".rail .note").innerText();
      const n = parseInt(await count());
      assert(n >= 2);
      await click("Undo mask");
      assert.equal(parseInt(await count()), n - 1);
    }
    if (id === "extract") assert.match(await panel.locator(".output textarea").inputValue(), /lemon/i);
    if (id === "cutout") {
      await click("White");
      assert(
        await panel
          .locator(".checker img")
          .first()
          .evaluate(async (img) => {
            await img.decode();
            return img.naturalWidth > 300;
          }),
      );
    }
    if (id === "clip") {
      await panel.locator("input[type=search]").fill("kite");
      assert(await panel.getByText("Play clip").isEnabled());
      await click("Play clip");
      await p.waitForFunction(() => document.querySelector("main:not([hidden]) audio").currentTime > 0);
    }
    if (id === "clean-audio" || id === "audiobook") {
      await click("Play");
      await p.waitForFunction(() => document.querySelector("main:not([hidden]) audio").currentTime > 0.1);
      if (id === "clean-audio") {
        await click("Original");
        await click("Cleaned");
      }
      if (id === "audiobook") await click("1×");
    }
    if (id === "caption") {
      const cue = panel.locator(".cue").first();
      assert.match(await cue.inputValue(), /kite/i);
      await cue.fill("This is a test.");
      await click("Create video");
      await ready();
      assert.equal(await panel.locator("video").count(), 2);
    }
    for (const width of [360, 1280]) {
      await p.setViewportSize({ width, height: 850 });
      assert(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), id + " overflow at " + width);
    }
    if (process.env.STUDIO_SHOTS) {
      await p.setViewportSize({ width: 390, height: 844 });
      await p.screenshot({ path: process.env.STUDIO_SHOTS + "/" + id + ".png", fullPage: true });
    }
    await click("Start over");
    assert(await panel.getByText("Try a sample").isVisible());
    console.log("Verified", id);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
