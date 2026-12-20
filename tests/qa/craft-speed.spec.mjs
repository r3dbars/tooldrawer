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

test("@craft home search opens to its next painted frame", async ({ page }) => {
  await page.goto("/?demo=1");
  await expect(page.locator("[data-search]")).toBeVisible();
  await page.evaluate(install);
  const times = [];
  for (let i = 0; i < TRIALS; i++) {
    times.push(
      await page.evaluate(() => {
        const find = document.getElementById("find");
        return window.craftPaint(
          () => document.querySelector("[data-search]").click(),
          () => find.open && window.craftShown(find.querySelector("#results a")),
        );
      }),
    );
    await page.evaluate(() => document.getElementById("find").close());
  }
  report("home search open", times);
});

test("@craft home search shows the first result for a query", async ({ page }) => {
  // Each phrase has a different top match, so every trial must repaint.
  const phrases = [
    ["remove background", "cutout"],
    ["youtube", "youtube"],
    ["transcribe", "transcribe"],
    ["make my photo bigger", "upscale"],
  ];
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: "Search tools" }).click();
  await expect(page.locator("dialog#find #results a").first()).toBeVisible();
  await page.evaluate(install);
  const times = [];
  for (let i = 0; i < TRIALS; i++) {
    times.push(
      await page.evaluate(
        ([phrase, want]) => {
          const find = document.getElementById("find");
          const input = find.querySelector('input[type="search"]');
          const old = find.querySelector("#results a");
          return window.craftPaint(
            () => {
              input.value = phrase;
              input.dispatchEvent(new Event("input", { bubbles: true }));
            },
            () => {
              const first = find.querySelector("#results a");
              return first !== old && first?.pathname === "/" + want && window.craftShown(first);
            },
          );
        },
        phrases[i % phrases.length],
      ),
    );
  }
  report("home search query to first result", times);
});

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
