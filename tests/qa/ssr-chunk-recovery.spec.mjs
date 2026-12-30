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

async function chooseTool(page, id) {
  await page.locator("#toolSwitch").press("Enter");
  await page.locator(`#toolDrawer .dr-item[data-tool="${id}"]`).first().press("Enter");
}

test("@site a missing catalog still offers named destinations and keeps the draft", async ({ page }) => {
  const draft = "The lantern is on the porch.";
  await page.goto("/voice");
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(draft);
  await page.keyboard.press("Escape");
  // Neither the catalog nor the selected tool can be imported after this point.
  let directoryLoads = 0;
  page.on("request", req => {
    if (new URL(req.url()).pathname === "/tools") directoryLoads++;
  });
  await page.route("**/chunk-*.js", route => route.fulfill({ status: 404 }));
  for (const [id, name] of [["transcribe", "Speech to Text"], ["cutout", "Background Remover"]]) {
    await chooseTool(page, id);
    const recovery = page.locator(".td-boot-recovery");
    await expect(recovery).toContainText("Couldn’t load " + name);
    await recovery.getByRole("button", { name: "Stay here" }).click();
    await expect(page.locator("#toolSwitch")).toBeFocused();
    await expect(page.locator("#v-reader")).toHaveText(draft);
    await expect(page).toHaveURL("/voice");
  }
  expect(directoryLoads).toBe(1);
});

test("@site the drawer explains a missing directory and retries when reopened", async ({ page }) => {
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await page.route("**/chunk-*.js", route => route.fulfill({ status: 404 }));
  await page.route("**/tools", route => route.fulfill({ status: 503 }));
  const toggle = page.locator("#toolSwitch");
  const list = page.locator("#drawerList");
  const failed = page.locator("#drawerSheet .dr-failed");
  await toggle.press("Enter");
  await expect(failed).toContainText("The other tools didn’t load.");
  await expect(failed).toBeInViewport();
  await expect(list.locator(".dr-item")).toHaveCount(1);
  await expect(page.locator("#drawerSearch")).toHaveAttribute("placeholder", "Search tools");
  await page.keyboard.press("Escape");
  await page.unroute("**/tools");
  await toggle.press("Enter");
  await expect(list.locator('[data-tool="transcribe"]')).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expect(list).not.toHaveAttribute("aria-busy", "true");
});

async function holdTranscribe(page) {
  const chunk = [...TRANSCRIBE_CHUNKS].find(path => !SITE_TOOL_CHUNKS.voice.includes(path));
  expect(chunk).toBeTruthy();
  const held = Promise.withResolvers();
  await page.route(url => url.pathname === chunk, route => held.resolve(route), { times: 1 });
  return held;
}

for (const direct of [true, false]) {
  test(`@site delayed panel gives loading feedback on ${direct ? "first visit" : "switch"}`, async ({ page }) => {
    if (!direct) {
      await page.goto("/voice");
      await expect(page.locator("#v-playBtn")).toBeVisible();
    }
    const toggle = page.locator("#toolSwitch");
    const width = !direct && (await toggle.boundingBox()).width;
    const held = await holdTranscribe(page);
    if (direct) await page.goto("/transcribe", { waitUntil: "domcontentloaded" });
    else await chooseTool(page, "transcribe");
    const route = await held.promise;
    const loading = page.getByRole("status").filter({ hasText: /Opening Speech to Text/ });
    try {
      await expect(page.locator("#tool-panels")).toHaveAttribute("aria-busy", "true");
      // On a switch the name replaces the current label in its existing slot.
      // The live region always announces the destination, including on phones.
      await expect(loading).toHaveText("Opening Speech to Text…");
      const cue = direct ? loading : page.locator("#toolSwitchName");
      await expect(cue).toHaveText(direct ? "Opening Speech to Text…" : "Opening…");
      await expect(cue).toBeVisible();
      await expect(cue).toBeInViewport();
      if (!direct) {
        expect((await toggle.boundingBox()).width).toBeCloseTo(width, 0);
        await page.locator("#v-editBtn").press("Enter");
        await expect(page.locator("#v-editor")).toBeFocused();
      }
    } finally {
      await route.continue();
    }
    await expect(page.locator("#tx-pickBtn")).toBeVisible();
    await expect(page.locator("#tool-panels")).not.toHaveAttribute("aria-busy", "true");
    await expect(loading).toHaveCount(0);
    if (!direct) await expect(toggle).toBeFocused();
  });
}

for (const failed of [false, true]) {
  test(`@site superseded panel ${failed ? "failure" : "success"} leaves the chosen tool alone`, async ({ page }) => {
    await page.goto("/voice");
    await expect(page.locator("#v-playBtn")).toBeVisible();
    const held = await holdTranscribe(page);
    await chooseTool(page, "transcribe");
    const route = await held.promise;
    const selected = failed ? "cutout" : "voice";
    await chooseTool(page, selected);
    await expect(page.locator(`main[data-panel="${selected}"]`)).toBeVisible();
    const finished = page.waitForResponse(route.request().url());
    if (failed) await route.fulfill({ status: 404, contentType: "text/plain", body: "Not found" });
    else await route.continue();
    expect((await finished).status()).toBe(failed ? 404 : 200);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator("#toolSwitch")).toBeFocused();
    await expect(page.locator(`main[data-panel="${selected}"]`)).toBeVisible();
    await expect(page).toHaveURL("/" + selected);
    await expect(page.locator(".td-boot-recovery")).toHaveCount(0);
    await expect(page.locator("#tool-panels")).not.toHaveAttribute("aria-busy", "true");
  });
}

test("@site a recording started during a slow switch stays live", async ({ page }) => {
  // The person can still use the open panel while another tool loads.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = new AudioContext().createMediaStreamDestination().stream;
      window.testTrack = stream.getAudioTracks()[0];
      return stream;
    };
  });
  await page.route(/^https:\/\//, route => route.abort());
  await page.goto("/transcribe");
  const record = page.locator("#tx-recBtn");
  await expect(record).toBeVisible();
  const chunk = SITE_TOOL_CHUNKS.voice.find(path => !TRANSCRIBE_CHUNKS.has(path));
  const held = Promise.withResolvers();
  await page.route(url => url.pathname === chunk, route => held.resolve(route), { times: 1 });
  await chooseTool(page, "voice");
  const route = await held.promise;
  try {
    await record.click();
    await expect(record).toHaveAccessibleName("Stop recording");
  } finally {
    await route.continue();
  }
  await expect(page.locator("#hostStatus")).toHaveText("Finish recording before switching tools.");
  await expect(page).toHaveURL("/transcribe");
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await page.evaluate(() => testTrack.readyState)).toBe("live");
  await page.locator("#tx-cancel").click();
  await expect.poll(() => page.evaluate(() => testTrack.readyState)).toBe("ended");
  await chooseTool(page, "voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
});
