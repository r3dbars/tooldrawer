import { test, expect } from "./fixture.mjs";

// Interaction speed, measured in the page with performance.now() and frame
// callbacks so Playwright round trips stay out of the numbers. Reports only:
// timings vary by machine, so nothing here asserts a time.
const TRIALS = 8;

// Run act(), check ready() once per frame, then stop at the next frame
// callback, which runs after the frame that showed the result was painted.
function install() {
  window.craftPaint = (act, ready) =>
    new Promise((resolve, reject) => {
      const start = performance.now();
      const frame = () => {
        if (performance.now() - start > 5000) return reject(Error("Not visible within 5 s"));
        if (!ready()) return requestAnimationFrame(frame);
        requestAnimationFrame(() => resolve(performance.now() - start));
      };
      act();
      requestAnimationFrame(frame);
    });
  window.craftShown = (el) => !!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

function report(name, times) {
  expect(times).toHaveLength(TRIALS);
  const sorted = [...times].sort((a, b) => a - b);
  const median = (sorted[(TRIALS - 1) >> 1] + sorted[TRIALS >> 1]) / 2;
  console.log(
    `[craft-speed] ${name}: median ${median.toFixed(1)} ms, worst ${sorted.at(-1).toFixed(1)} ms (${TRIALS} trials)`,
  );
}

test("@craft /voice tool switcher opens warm", async ({ page }) => {
  await page.goto("/voice");
  const drawer = page.locator("#toolDrawer");
  await expect(page.locator("#toolSwitch")).toBeVisible();
  // The first open loads search; close it so every trial is a warm open.
  await page.locator("#toolSwitch").click();
  await expect(drawer.locator("button.dr-item").first()).toBeVisible();
  await page.evaluate(install);
  const close = async () => {
    await page.evaluate(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    await expect(drawer).toBeHidden();
  };
  await close();
  const times = [];
  for (let i = 0; i < TRIALS; i++) {
    times.push(
      await page.evaluate(() => {
        const drawer = document.getElementById("toolDrawer");
        return window.craftPaint(
          () => document.getElementById("toolSwitch").click(),
          () =>
            drawer.classList.contains("open") && window.craftShown(drawer.querySelector("button.dr-item")),
        );
      }),
    );
    await close();
  }
  report("/voice switcher warm open", times);
});
