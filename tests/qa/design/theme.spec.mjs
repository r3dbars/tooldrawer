import { test, expect, rpc, localMedia } from "../fixture.mjs";

test.use({ viewport: { width: 720, height: 900 }, reducedMotion: "reduce" });

async function mountVoice(page, request) {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.setContent('<body style="margin:0"><iframe style="width:100%;height:100vh;border:0"></iframe>');
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.hostDownloads = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      if (method === "ui/download-file") window.hostDownloads.push(method);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "theme-qa", version: "1" },
        hostCapabilities: { downloadFile: {} },
        hostContext: { theme: "light", displayMode: "inline" },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  const app = page.frameLocator("iframe");
  await expect(app.locator("html")).toHaveAttribute("data-theme", "light");
  return app;
}

// Check the foreground against every opaque stop on gradient backgrounds.
async function expectContrast(locator, minimum) {
  await expect(locator).toBeVisible();
  const contrast = await locator.evaluate(el => {
    function luminance(rgb) {
      const [r, g, b] = rgb.map(value => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const channels = color => color.match(/[\d.]+/g).map(Number);
    const ink = channels(getComputedStyle(el).color);
    let alpha = ink[3] ?? 1;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      alpha *= Number(style.opacity);
      const stops = style.backgroundImage.match(/rgb\([^)]+\)/g) ?? [];
      if (!stops.length && style.backgroundColor.startsWith("rgb(")) stops.push(style.backgroundColor);
      if (!stops.length) continue;
      return Math.min(...stops.map(stop => {
        const bg = channels(stop);
        const a = luminance(bg);
        const b = luminance(bg.map((c, i) => c + alpha * (ink[i] - c)));
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      }));
    }
    return 0;
  });
  expect(contrast, String(locator)).toBeGreaterThanOrEqual(minimum);
}

test("@design AI setup stays readable on the dark website, with increased contrast and in either device theme", async ({ page }) => {
  for (const [url, selector, label, ink, face] of [
    // The header link appears once its counterpart on the first screen scrolls away.
    ["/", '#open a[href="#ask"]', "Use it in ChatGPT or Claude", "rgb(247, 247, 248)", "rgb(25, 26, 32)"],
    ["/#tools", 'header a[href="#ask"]', "Use it in ChatGPT or Claude", "rgb(185, 187, 198)", "rgba(0, 0, 0, 0)"],
    ["/voice", "#topbar .add-btn", "Add to AI", "rgb(247, 247, 248)", "rgb(25, 26, 32)"],
  ]) {
    await page.emulateMedia({ colorScheme: "light", contrast: "no-preference" });
    await page.goto(url);
    const button = page.locator(selector);
    await expect(button).toHaveText(label, { useInnerText: true });
    await expect(button).toHaveCSS("color", ink);
    await expect(button).toHaveCSS("background-color", face);
    await expectContrast(button, 4.5);
    await page.emulateMedia({ contrast: "more" });
    await expectContrast(button, 4.5);
    await page.emulateMedia({ colorScheme: "dark", contrast: "no-preference" });
    await expectContrast(button, 4.5);
  }
});

test("@design @mcp @embedded Voice preserves edits, selection and control hierarchy across host themes", async ({ page, context, request }) => {
  const downloads = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  await page.goto("/health");
  await context.route(/^https?:/, async route => {
    const url = new URL(route.request().url());
    const art = localMedia(route);
    if (art) return art;
    downloads.push(url.href);
    return route.abort();
  });

  const app = await mountVoice(page, request);
  const editor = app.getByRole("textbox", { name: "Text to read aloud" });
  const reader = app.locator("#v-reader");
  const play = app.getByRole("button", { name: "Play", exact: true });
  const speed = app.locator("#v-speed");
  const fontSize = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  const draft = "Keep this revised opening.";
  await app.locator(".voices summary").click();
  await app.getByRole("radio", { name: /^George,/ }).click();
  await reader.click();
  await editor.fill(draft);
  const start = draft.indexOf("revised");
  const end = start + "revised".length;
  await editor.evaluate((el, [start, end]) => el.setSelectionRange(start, end), [start, end]);

  for (const editing of [true, false]) {
    if (!editing) await editor.press("Escape");
    for (const theme of ["dark", "light"]) {
      await page.evaluate(theme => {
        document.body.style.background = theme === "dark" ? "#121212" : "#fff";
        document.querySelector("iframe").contentWindow.postMessage({
          jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme },
        }, "*");
      }, theme);
      await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
      if (editing) {
        await expect(editor).toBeFocused();
        await expect(editor).toHaveValue(draft);
        expect(await editor.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([start, end]);
      } else {
        await expect(reader).toBeVisible();
        await expect(reader).toHaveText(draft);
      }
      const text = editing ? editor : reader.locator(".w").first();
      await expect(text).toBeInViewport({ ratio: 1 });
      await expectContrast(text, 4.5);
      await expectContrast(app.locator("#v-voiceMeta"), 4.5);
      await expect(app.locator("#v-voiceMeta")).toContainText("George");
      const selected = app.locator(".v-label small");
      await expect(selected).toHaveText("Classic, UK");
      await expectContrast(selected, 4.5);
      await expect(play).toBeEnabled();
      await expect(play.locator(".cap")).toHaveCSS("background-color", theme === "dark" ? "rgb(247, 247, 248)" : "rgb(23, 23, 23)");
      await expectContrast(play.locator(".cap"), 4.5);
      await expectContrast(play.locator(".i-play"), 3);
      await expect(speed).toBeVisible();
      expect(await fontSize(text)).toBeGreaterThan(await fontSize(selected));
      expect((await play.boundingBox()).width).toBeGreaterThan((await speed.boundingBox()).width);
    }
  }
  expect(await page.evaluate(() => window.hostDownloads)).toEqual([]);
  expect(downloads).toEqual([]);
});

test("@design embedded Voice keeps playback speed and text when toggling sound", async ({ page, request }) => {
  const frame = await mountVoice(page, request);
  const text = await frame.locator("#v-reader").innerText();
  await expect(frame.locator("[data-mode], .speed-dial")).toHaveCount(0);
  await frame.locator("#v-speed").click();
  const sound = frame.getByRole("button", {name:"Sound effects"});
  await expect(sound).toHaveAttribute("aria-pressed","true");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed","false");
  await expect(frame.locator("#v-speed")).toHaveText("1.25×");
  expect(await frame.locator("#v-reader").innerText()).toEqual(text);
  expect(await page.evaluate(() => window.hostDownloads)).toEqual([]);
});

test("@voice @mcp a host script survives auditioning another voice on a phone", async ({ page, request, context }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto("/health");
  await context.route(/^https?:/, route => localMedia(route, { examples: true }) || route.abort());
  const panel = await mountVoice(page, request);
  const text = "Welcome to ToolDrawer. Your local voice is ready.";
  await page.evaluate(text => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { text, voice: "af_heart" } },
  }, "*"), text);
  await expect(panel.locator("#v-reader")).toHaveText(text);
  await expect(panel.locator(".transport button")).toHaveCount(3);
  await expect(panel.locator(".hd #sound svg")).toBeVisible();
  await panel.locator(".voices summary").tap();
  const sample = panel.getByRole("button", { name: "Hear Bella", includeHidden: true });
  await sample.tap();
  await expect(sample).toHaveAttribute("aria-pressed", "true");
  await expect(sample.locator("svg rect")).toBeVisible();
  await expect(panel.locator("#v-voiceMeta")).toHaveText("Heart");
  await panel.getByRole("radio", { name: /^Bella,/ }).tap();
  await expect(sample).toHaveAttribute("aria-pressed", "false");
  await expect(panel.locator("#v-voiceMeta")).toHaveText("Bella");
  await expect(panel.locator("#v-reader")).toHaveText(text);
  await expect(panel.locator("details.voices")).not.toHaveAttribute("open", "");
  expect(await panel.locator("body").evaluate(el => el.scrollWidth <= innerWidth)).toBe(true);
});

for (const [device, width, hasTouch] of [["phone", 390, true], ["tablet", 720, true], ["desktop", 1280, false]]) {
  test.describe(device, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch });
    test("@site-art the dark site pairs light controls with a white Play key and a vermilion accent", async ({ page }) => {
      await page.goto("/voice");
      await expect(page.locator("body")).toHaveCSS("background-color", "rgb(5, 5, 6)");
      const play = page.locator("#v-playBtn .cap");
      await expect(play).toHaveCSS("color", "rgb(38, 38, 38)");
      await expect(play).toHaveCSS("background-color", "rgb(247, 247, 248)");
      await expect(play).toHaveCSS("font-size", "18px");
      await expectContrast(play, 4.5);
      for (const selector of ["#toolSwitch", "#sound", "#v-voiceMeta"]) {
        await expect(page.locator(selector)).toHaveCSS("color", "rgb(247, 247, 248)");
        await expectContrast(page.locator(selector), 4.5);
      }
      await expect(page.locator("#v-speed")).toHaveCSS("color", "rgb(247, 247, 248)");
      await page.evaluate(() => document.fonts.ready);
      const lines = await page.locator("#toolSwitchName").evaluate(el => el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight));
      expect(lines).toBeCloseTo(1, 1);
      const brand = page.locator(".tb-brand");
      await expect(brand).toHaveCSS("color", "rgb(247, 247, 248)");
      await expect(brand.locator("svg .td-handle")).toHaveCSS("fill", "rgb(255, 84, 40)");
      await page.emulateMedia({ contrast: "more" });
      await expectContrast(play, 4.5);
    });
  });
}
