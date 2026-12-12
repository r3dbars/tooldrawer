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
      const modal = page.locator("#addModal");
      await expect(modal.getByRole("tab", { name: host, selected: true })).toBeVisible();
      const chatGPT = host === "ChatGPT";
      const action = modal.getByRole("link", { name: chatGPT ? /Open ChatGPT/ : /Connect Claude/ });
      await expect(action).toBeVisible();
      await expect(modal.getByRole("tabpanel")).toContainText(path === "/" && !chatGPT ? "11-second sample" : "Choose a sample and press Play");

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
      await expect(page).toHaveURL(path);
    });
  }
}

test("@connect @keyboard setup tabs point to the first usable sample", async ({ page }) => {
  await page.goto("/voice#add-claude");
  const modal = page.locator("#addModal");
  const claude = modal.getByRole("tab", { name: "Claude" });
  const gpt = modal.getByRole("tab", { name: "ChatGPT" });
  await expect(modal.getByRole("tabpanel")).toContainText("Enable ToolDrawer in chat");
  await claude.press("ArrowRight");
  await expect(gpt).toBeFocused();
  await expect(modal.getByRole("tabpanel")).toContainText("type @ and select ToolDrawer");
  await page.keyboard.press("Tab");
  await expect(modal.getByRole("link", { name: /Open ChatGPT/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".topbar [data-open-add]")).toBeFocused();
});
