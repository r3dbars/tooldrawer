import { intercepted } from "./capture-metrics.mjs";
import { test, expect, fits } from "./fixture.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { SITE_TOOL_CHUNKS } from "../../src/worker/html.generated.js";

// Regressions for SSR tool title/header rendering and deploy chunk-mismatch
// (`module_load_failed`) recovery across standalone tool routes.

const TRANSCRIBE_CHUNKS = new Set(SITE_TOOL_CHUNKS.transcribe || []);
const SHARED_CHUNKS = new Set(SITE_TOOL_CHUNKS.shared || []);

test("@site SSR standalone routes render each route's real header and switcher title before JS runs", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    const routes = [
      ["/transcribe", "Speech to Text"],
      ["/cutout", "Background Remover"],
      ["/clean-audio", "Clean Up Audio"],
      ["/upscale", "Image Upscaler"],
      ["/voice", "Text to Speech"],
    ];
    for (const [path, label] of routes) {
      const res = await page.goto(path);
      expect(res.ok(), path).toBe(true);
      await expect(page.locator("#intro h1")).toHaveText(label);
      await expect(page.locator("#toolSwitchName")).toHaveText(label);
      await expect(page.locator("#toolSwitch")).toHaveAttribute("aria-label", `Switch tool. ${label} is open.`);
      if (path !== "/voice") {
        await expect(page.locator("#toolSwitchName")).not.toHaveText("Text to Speech");
      }
    }
  } finally {
    await context.close();
  }
});

test("@site @telemetry dynamic tool chunk 404 on /transcribe triggers one guarded reload and recovers cleanly", async ({ page }) => {
  expect(TRANSCRIBE_CHUNKS.size).toBeGreaterThan(0);

  let failedOnce = false;
  let docLoads = 0;
  let sawReloadParam = false;
  page.on("request", (req) => {
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      docLoads++;
      if (new URL(req.url()).searchParams.get("td_reload") === "1") sawReloadParam = true;
    }
  });

  // Fail only the dynamic transcribe chunk on the initial (unguarded) load.
  await page.route("**/chunk-*.js", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (TRANSCRIBE_CHUNKS.has(path) && !sawReloadParam) {
      failedOnce = true;
      return route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
    }
    return route.continue();
  });

  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await page.goto("/transcribe");
  await expect(page.locator("#tx-pickBtn")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#toolSwitchName")).toHaveText("Speech to Text");
  await expect(page).toHaveURL(/\/transcribe$/);
  expect(failedOnce).toBe(true);
  expect(sawReloadParam).toBe(true);
  expect(docLoads).toBe(2);
  expect(pageErrors).toEqual([]);
});

for (const restrictedStorage of [false, true]) {
  test(`@site @mobile @telemetry persistent dynamic chunk 404 on /transcribe prevents reload loop, logs clean telemetry, and renders recovery UI (restrictedStorage=${restrictedStorage})`, async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const events = [];
    const bodies = [];
    await context.route("**/api/events", async (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        intercepted.add(req);
        const raw = req.postData() || "";
        bodies.push(raw);
        events.push(...JSON.parse(raw));
      }
      await route.fulfill({ status: 202 });
    });

    if (restrictedStorage) {
      await page.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          configurable: true,
          get() {
            throw new DOMException("Storage disabled", "SecurityError");
          },
        });
      });
    }

    let blockDynamic = true;
    let docLoads = 0;
    page.on("request", (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) docLoads++;
    });

    await page.route("**/chunk-*.js", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (blockDynamic && TRANSCRIBE_CHUNKS.has(path)) {
        return route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
      }
      return route.continue();
    });

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("/transcribe");
    const alert = page.locator("#tool-panels .td-boot-recovery[role='alert']");
    await expect(alert).toBeVisible({ timeout: 15_000 });
    await expect(alert).toContainText("Couldn’t load Speech to Text");
    await expect(page.locator("#toolSwitchName")).toHaveText("Speech to Text");
    await expect(page.locator("#toolSwitchName")).not.toHaveText("Text to Speech");

    const reloadBtn = alert.getByRole("button", { name: "Reload" });
    await expect(reloadBtn).toBeVisible();
    const box = await reloadBtn.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    await fits(page);

    // Wait for telemetry flush and verify no reload loop (initial load + 1 guarded reload = 2).
    await page.waitForTimeout(700);
    expect(docLoads).toBe(2);
    expect(pageErrors).toEqual([]);

    if (!restrictedStorage) {
      const errors = events.filter((e) => e.event === "error");
      expect(errors.some((e) => e.action === "network" && e.tool === "transcribe" && e.err_code === "module_load_failed")).toBe(true);
      expect(errors.some((e) => e.action === "promise")).toBe(false);
      for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
      expect(bodies.join("\n")).not.toMatch(/chunk-[a-z0-9]+\.js|td_reload/i);
    }

    // Unblock chunks and click Reload: page recovers cleanly without td_reload in URL.
    blockDynamic = false;
    await reloadBtn.click();
    await expect(page.locator("#tx-pickBtn")).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/transcribe$/);
    await expect(alert).toHaveCount(0);
  });
}

test("@site entry script or static shared chunk 404 on /transcribe triggers inline guarded reload and fallback recovery UI", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let blockStatic = true;
  let docLoads = 0;
  page.on("request", (req) => {
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) docLoads++;
  });

  await page.route("**/*.js*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (blockStatic && (path === "/tools.js" || SHARED_CHUNKS.has(path))) {
      return route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
    }
    return route.continue();
  });

  await page.goto("/transcribe");
  const alert = page.locator("#tool-panels .td-boot-recovery[role='alert']");
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#intro h1")).toHaveText("Speech to Text");
  await expect(alert).toContainText("Couldn’t load Speech to Text");
  const reloadBtn = alert.getByRole("button", { name: "Reload" });
  await expect(reloadBtn).toBeVisible();
  await fits(page);

  await page.waitForTimeout(400);
  expect(docLoads).toBe(2);

  // Unblock entry/shared script and reload.
  blockStatic = false;
  await reloadBtn.click();
  await expect(page.locator("#tx-pickBtn")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#toolSwitchName")).toHaveText("Speech to Text");
  await expect(page).toHaveURL(/\/transcribe$/);
});

test("@site mid-session tool switch chunk 404 preserves active tool and offers dismissible recovery banner", async ({ page }) => {
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible({ timeout: 15_000 });

  // Simulate a deploy after /voice loaded: new tool chunk requests now 404.
  let blockChunks = true;
  await page.route("**/chunk-*.js", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (blockChunks && TRANSCRIBE_CHUNKS.has(path)) {
      return route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
    }
    return route.continue();
  });

  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();

  const alert = page.locator("#tool-panels .td-boot-recovery[role='alert']");
  await expect(alert).toBeVisible({ timeout: 10_000 });
  await expect(alert).toContainText("Couldn’t load Speech to Text");
  // Active Voice panel stays intact so unsaved drafts are never lost.
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await expect(page).toHaveURL(/\/voice$/);

  // Dismissing keeps the user on Voice cleanly.
  await alert.getByRole("button", { name: "Stay here" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#v-playBtn")).toBeVisible();

  // A dropped recording needs the same code. Unblock chunks, and click Reload to land directly on /transcribe.
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(64)], "note.wav", { type: "audio/wav" }));
    window.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(alert).toBeVisible({ timeout: 10_000 });
  await expect(alert).toContainText("Couldn’t load Speech to Text");
  blockChunks = false;
  await alert.getByRole("button", { name: "Reload" }).click();
  await expect(page.locator("#tx-pickBtn")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#toolSwitchName")).toHaveText("Speech to Text");
  await expect(page).toHaveURL(/\/transcribe$/);
});
