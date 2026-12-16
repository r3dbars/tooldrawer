import { test, expect } from "../fixture.mjs";

const mcp = "https://tooldrawer.app/mcp";
test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });

for (const path of ["/", "/voice"]) {
  for (const host of ["ChatGPT", "Claude"]) {
    test(`@mobile @connect ${path} ${host} shortcut and manual copy after clipboard denial`, async ({ page, context, baseURL }) => {
      // Intercept even the first request of a new tab. Never reach a live account.
      await context.route(url => url.origin !== new URL(baseURL).origin, route =>
        route.fulfill({ contentType: "text/plain", body: "Mock setup" }));

      const shortcut = path + "#add-" + host.toLowerCase();
      if (path === "/") {
        await page.goto("/docs");
        await page.getByRole("link", { name: "Add to " + host, exact: true }).click();
      } else {
        await page.goto(shortcut);
      }
      await expect(page).toHaveURL(shortcut);
      // Docs opens the current inline setup. Exercise the previous dialog's
      // clipboard-denial path separately, retaining the original host.
      if (path === "/") {
        await expect(page.locator("td-add-to-ai").getByRole("tab", { name: host, selected: true })).toBeVisible();
        await page.goto("/?atelier=1#add-" + host.toLowerCase());
      }
      const modal = page.locator("#addModal");
      await expect(modal.getByRole("tab", { name: host, selected: true })).toBeVisible();
      const chatGPT = host === "ChatGPT";
      const action = modal.getByRole("link", { name: chatGPT ? /Open ChatGPT/ : /Connect Claude/ });
      await expect(action).toBeVisible();
      await expect(modal.getByRole("tabpanel")).toContainText(
        path === "/" ? "search box and tool cards" : "Choose a sample and press Play"
      );

      // Override the fixture's in-memory clipboard and disable the legacy system copy path.
      await page.evaluate(() => {
        window.copyAttempts = [];
        navigator.clipboard.writeText = async text => {
          window.copyAttempts.push(text);
          throw new DOMException("Denied", "NotAllowedError");
        };
        document.execCommand = command => {
          window.copyAttempts.push(command);
          return false;
        };
      });
      const copy = modal.locator('[data-copy="mcp"]');
      await copy.click();
      const help = modal.getByRole(path === "/" ? "alert" : "status");
      await expect(help).toContainText(/Copy (failed|blocked).*Select the (URL|text) above/i);
      await expect(help).toBeVisible();
      expect(await page.evaluate(() => window.copyAttempts)).toEqual([mcp, "copy"]);
      await expect(copy).not.toHaveText(/Copied/i);
      const url = modal.getByText(mcp, { exact: true });
      await expect(url).toBeVisible();
      await expect(url).toBeFocused();
      expect(context.pages()).toHaveLength(1);
      expect(await page.evaluate(() => window.getSelection().toString())).toBe(mcp);
      const [popup] = await Promise.all([page.waitForEvent("popup"), action.click()]);
      await expect(popup.locator("body")).toHaveText("Mock setup");
      const target = new URL(popup.url());
      await popup.close();
      if (chatGPT) expect(target.href).toBe("https://chatgpt.com/plugins");
      else {
        expect(target.origin + target.pathname).toBe("https://claude.ai/customize/connectors");
        expect(target.searchParams.get("modal")).toBe("add-custom-connector");
        expect(target.searchParams.get("connectorName")).toBe("ToolDrawer");
        expect(target.searchParams.get("connectorUrl")).toBe(mcp);
      }
      expect(await page.evaluate(() => window.copyAttempts)).toEqual([mcp, "copy"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await page.evaluate(() => { navigator.clipboard.writeText = async value => { window.copied = value; }; });
      await copy.click();
      expect(await page.evaluate(() => window.copied)).toBe(mcp);
      if (path === "/") await expect(help).toBeHidden();
      else await expect(help).toHaveText("");
      await modal.getByRole("button", { name: "Close", exact: true }).click();
      await expect(modal).toBeHidden();
      await expect(page).toHaveURL(path === "/" ? "/?atelier=1" : path);
    });
  }
}

test("@connect @keyboard setup tabs point to the first usable sample", async ({ page }) => {
  await page.goto("/voice#add-claude");
  const modal = page.locator("#addModal");
  const claude = modal.getByRole("tab", { name: "Claude" });
  const gpt = modal.getByRole("tab", { name: "ChatGPT" });
  await expect(modal.getByRole("tabpanel")).toContainText("Turn on ToolDrawer in chat");
  await claude.press("ArrowRight");
  await expect(gpt).toBeFocused();
  await expect(modal.getByRole("tabpanel")).toContainText("type @ and select ToolDrawer");
  await page.keyboard.press("Tab");
  await expect(modal.getByRole("link", { name: /Open ChatGPT/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".topbar [data-open-add]")).toBeFocused();
});

test("@connect a shared URL opens the intended setup without sharing the sender’s plugin or draft", async ({ page, context }) => {
  await context.route("https://chatgpt.com/**", route => route.fulfill({ body: "Mock plugins" }));
  await page.goto("/?atelier=1&draft=private#add-chatgpt");
  const panel = page.locator("#panel-chatgpt");
  await panel.getByRole("button", { name: "Copy setup link" }).click();
  expect(await page.evaluate(() => window.copied)).toBe("https://tooldrawer.app/#add-chatgpt");
  await expect(panel).toContainText("Create as a plugin, then Install");
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    panel.getByRole("link", { name: /Open ChatGPT/ }).click(),
  ]);
  await expect(tab).toHaveURL("https://chatgpt.com/plugins");
  await tab.close();
  expect(await page.evaluate(() => window.copied)).toBe(mcp);
  await panel.getByRole("button", { name: "Copy prompt" }).click();
  expect(await page.evaluate(() => window.copied)).toContain("open_tool with tool_id home");
  await page.getByRole("tab", { name: "Claude" }).click();
  await page.getByRole("button", { name: "Copy Claude invite" }).click();
  const invite = new URL(await page.evaluate(() => window.copied));
  expect(invite.origin).toBe("https://claude.ai");
  expect(invite.searchParams.get("connectorUrl")).toBe(mcp);
  await page.locator("#panel-claude summary").click();
  await page.getByRole("link", { name: "browse the tools here" }).click();
  await expect(page.locator("#addModal")).toBeHidden();
  await expect(page.locator("#find input")).toBeFocused();
});

test("@connect clipboard denial keeps the shareable link selectable", async ({ page }) => {
  await page.goto("/?atelier=1#add-chatgpt");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    document.execCommand = () => false;
  });
  await page.getByRole("button", { name: "Copy setup link" }).click();
  await expect(page.locator("#panel-chatgpt .manual-value")).toBeFocused();
  expect(await page.evaluate(() => window.getSelection().toString())).toBe("https://tooldrawer.app/#add-chatgpt");
});

test("@connect the transcription sample survives a blocked primary runtime host", async ({ page, context }) => {
  await context.route("https://cdn.jsdelivr.net/**", route => route.abort("namenotresolved"));
  await page.goto("/transcribe");
  await page.locator("#tx-sampleBtn").tap();
  await expect(page.locator("#tx-output")).toContainText(/my fellow americans/i, { timeout: 120000 });
});
