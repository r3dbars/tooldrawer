import { test, expect, rpc, localMedia } from "../fixture.mjs";

test.use({ isMobile: true, hasTouch: true, reducedMotion: "reduce" });

const portrait = { top: 47, right: 0, bottom: 34, left: 0 };
const clear = { top: 0, right: 0, bottom: 0, left: 0 };

async function connect(page, request, safeAreaInsets) {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.abort());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, safeAreaInsets }) => {
    const frame = document.querySelector("iframe");
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      if (method === "ui/notifications/initialized") window.initialized = true;
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { text: {} }, downloadFile: {} },
        hostContext: { platform: "mobile", displayMode: "inline", theme: "light", safeAreaInsets },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, safeAreaInsets });
  await page.waitForFunction(() => window.initialized === true, null, { timeout: 8000 });
  const app = page.frameLocator("iframe");
  await checkContext(app, "light", safeAreaInsets);
  return app;
}

async function changeContext(page, params) {
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params,
  }, "*"), params);
}

async function checkContext(app, theme, insets) {
  await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
  for (const [edge, px] of Object.entries(insets))
    await expect(app.locator("body")).toHaveCSS("padding-" + edge, px + "px");
}

// Playwright can tap behind simulated host chrome. Check the real hit point against
// the host's usable rectangle after scrolling, including for fixed sheet controls.
async function reachable(control, insets) {
  await control.evaluate(el => el.scrollIntoView({ block: "center", inline: "nearest" }));
  await control.tap({ trial: true });
  const point = await control.evaluate((el, inset) => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return {
      x, y, right: innerWidth - inset.right, bottom: innerHeight - inset.bottom,
      safe: x >= inset.left && x < innerWidth - inset.right &&
        y >= inset.top && y < innerHeight - inset.bottom,
      hit: el.contains(document.elementFromPoint(x, y)),
    };
  }, insets);
  expect.soft(point, `${control} center (${point.x}, ${point.y}) in safe bounds (${insets.left}, ${insets.top}) to (${point.right}, ${point.bottom})`)
    .toMatchObject({ safe: true, hit: true });
}

test("@mobile @mcp @embedded Claude theme and inset updates preserve the active tool in a short frame", async ({ page, request }) => {
  const app = await connect(page, request, portrait);
  const switcher = app.getByRole("button", { name: /Switch tool/ });
  await reachable(switcher, portrait);
  await switcher.tap();
  const drawer = app.getByRole("dialog", { name: "Tool drawer" });
  await drawer.getByRole("searchbox").fill("transcribe");
  await page.setViewportSize({ width: 320, height: 280 });
  await changeContext(page, { theme: "dark" });
  await checkContext(app, "dark", portrait);
  await expect(drawer.getByRole("searchbox")).toHaveValue("transcribe");
  const row = drawer.locator('button[data-tool="transcribe"]');
  await reachable(row, portrait);
  await row.tap();
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "transcribe");
  const record = app.getByRole("button", { name: "Start recording" });
  await reachable(record, portrait);
  await changeContext(page, { safeAreaInsets: clear });
  await checkContext(app, "dark", clear);
  await changeContext(page, { theme: "light" });
  await checkContext(app, "light", clear);
  await reachable(record, clear);
  await reachable(switcher, clear);
});

for (const [width, height, insets] of [
  [390, 360, portrait],
  [480, 280, { top: 0, right: 44, bottom: 21, left: 44 }],
]) {
  test(`@mobile @mcp @embedded Claude ${width}x${height} drawer controls avoid host insets`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    const app = await connect(page, request, clear);
    await app.getByRole("button", { name: /Switch tool/ }).tap();
    const drawer = app.getByRole("dialog", { name: "Tool drawer" });
    await expect(drawer).toBeVisible();
    await changeContext(page, { theme: "dark", safeAreaInsets: insets });
    await checkContext(app, "dark", insets);
    await reachable(drawer.getByRole("searchbox"), insets);
    await reachable(drawer.locator("button[data-tool]").last(), insets);
    await reachable(drawer.getByRole("link", { name: /Browse all/ }), insets);
    const close = drawer.getByRole("button", { name: "Close tool drawer" });
    await reachable(close, insets);
    await close.tap();
    await expect(drawer).toBeHidden();
  });
}

test("@mobile @mcp @keyboard Duo embedded search fits between the keyboard and host chrome", async ({ page, request }) => {
  await page.setViewportSize({ width: 466, height: 678 });
  const app = await connect(page, request, portrait);
  await app.locator("#toolSwitch").tap();
  const search = app.getByRole("searchbox");
  await search.fill("upscale");
  for (const width of [466, 951]) {
    await page.setViewportSize({ width, height: 669 });
    await search.evaluate(async () => {
      Object.defineProperties(visualViewport, {
        height: { configurable: true, value: 200 },
        offsetTop: { configurable: true, value: 30 },
      });
      visualViewport.dispatchEvent(new Event("resize"));
      await new Promise(requestAnimationFrame);
    });
    for (const control of [search, app.locator('.dr-cat[aria-pressed="true"]'), app.locator('.dr-item[data-tool="upscale"]'), app.locator(".dr-x")]) {
      const box = await control.boundingBox();
      expect(box.y).toBeGreaterThanOrEqual(47);
      expect(box.y + box.height).toBeLessThanOrEqual(230);
    }
  }
  const upscale = app.locator('.dr-item[data-tool="upscale"]');
  await expect.poll(() => upscale.locator("img").evaluate(el => el.naturalWidth)).toBe(220);
  await upscale.tap();
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "upscale");
  await expect.poll(() => app.locator("#toolSwitchIcon img").evaluate(el => el.naturalWidth)).toBe(220);
});

test("@mcp @keyboard tiny inset frame keeps category and result reachable", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 160 });
  const app = await connect(page, request, portrait);
  await app.locator("#toolSwitch").tap();
  const search = app.getByRole("searchbox");
  await search.fill("upscale");
  const item = app.locator('.dr-item[data-tool="upscale"]');
  await reachable(search, portrait);
  await reachable(app.locator('.dr-cat[data-cat="all"]'), portrait);
  await reachable(item, portrait);
  await item.tap();
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "upscale");
  await expect(app.locator("#toolDrawer")).toHaveAttribute("hidden", "");
});

test("@mcp @keyboard tiny scrolling drawer keeps Browse all in the tab order", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 160 });
  const app = await connect(page, request, portrait);
  await app.locator("#toolSwitch").tap();
  const search = app.getByRole("searchbox");
  await search.fill("upscale");
  const browse = app.getByRole("link", { name: /Browse all/ });
  // Host insets leave 79px and 170px for the drawer. Check focus before
  // reachable() scrolls anything on behalf of the user.
  for (const height of [160, 251]) {
    await page.setViewportSize({ width: 375, height });
    await search.press("Shift+Tab");
    await expect(browse).toBeFocused();
    await expect(browse).toBeInViewport({ ratio: 0.99 });
    await reachable(browse, portrait);
    await page.keyboard.press("Tab");
    await expect(search).toBeFocused();
    await expect(search).toBeInViewport({ ratio: 0.99 });
  }
});
