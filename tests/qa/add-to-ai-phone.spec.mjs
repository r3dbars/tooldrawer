import { test, expect } from "./fixture.mjs";
import { AGENT_COMMANDS, FILE_PRIVACY, HOSTED_MCP_URL, SETUP } from "../../src/connectors.js";

// A first-time visitor on a phone: plain next steps for each app, reachable keys and a Close that never scrolls away.
test.use({ reducedMotion: "reduce" });
test.beforeEach(async ({ page, context }) => {
  await page.route(/https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, route => route.abort());
  // Never visit a real account or change connector settings.
  await context.route(/https:\/\/(chatgpt\.com|claude\.ai)\//, route => route.fulfill({ body: "Mock settings" }));
});

const atLeast44 = async locator => {
  for (const key of await locator.all()) {
    const box = await key.boundingBox();
    expect(box.height, await key.getAttribute("aria-label") ?? await key.innerText()).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
};
// The element under the centre of Close is Close itself, not content scrolled over it.
const reachable = locator => locator.evaluate(el => {
  const r = el.getBoundingClientRect();
  return r.top >= 0 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
});

for (const [width, height] of [[320, 568], [390, 844]]) {
  test(`@mobile @connect a tool's Add dialog keeps Close, steps and Copy keys usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/voice#add-chatgpt");
    const modal = page.locator("#addModal");
    await expect(modal.getByRole("tab", { name: "ChatGPT", selected: true })).toBeVisible();
    const panel = modal.getByRole("tabpanel");
    await expect(panel.locator(".add-steps li")).toHaveText(SETUP.chatgpt.steps);
    await expect(modal.locator(".add-private")).toContainText(FILE_PRIVACY);
    await modal.getByRole("tab", { name: "Claude" }).click();
    await expect(panel.locator(".add-steps li")).toHaveText(SETUP.claude.steps);
    await expect(panel.getByRole("link", { name: /Connect Claude/ })).toBeVisible();

    // Open the coding-agent commands, then scroll to the very end of the sheet.
    await modal.getByText("Coding agents", { exact: true }).click();
    await expect(modal.locator(".cli-row")).toHaveCount(AGENT_COMMANDS.length);
    const close = modal.getByRole("button", { name: "Close", exact: true });
    const sheet = modal.locator("#addSheet");
    expect(await sheet.evaluate(el => el.scrollHeight > el.clientHeight), "the sheet scrolls at this size").toBe(true);
    await sheet.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(modal.getByRole("link", { name: "LM Studio" })).toBeInViewport();
    await expect.poll(() => reachable(close)).toBe(true);
    await atLeast44(modal.locator("[data-copy]:visible"));
    await atLeast44(close);

    // Every command copies exactly what it shows, and says so on the key at once.
    for (const [i, { id, cmd }] of AGENT_COMMANDS.entries()) {
      const row = modal.locator(".cli-row").nth(i);
      const key = row.locator(`[data-copy="${id}"]`);
      await key.click();
      await expect(key.locator(".l-done")).toBeVisible();
      expect(await page.evaluate(() => window.copied)).toBe(cmd);
      await expect(row.locator("code")).toHaveText(cmd);
    }
    await expect(page.locator("#addCopied")).toHaveText("Command copied.");
    await expect(modal.getByRole("link", { name: "All agents and editors" })).toHaveAttribute("href", "/install");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    // Close works from the bottom of the sheet, and Escape works after reopening.
    await close.click();
    await expect(modal).toBeHidden();
    await expect(page).toHaveURL(/\/voice$/);
    const add = page.locator(".topbar [data-open-add]").first();
    await add.click();
    await expect(modal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await expect(add).toBeFocused();
  });

  test(`@mobile @connect home setup shows each app's steps and the privacy rule at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#add-chatgpt");
    const guide = page.locator("td-add-to-ai");
    await expect(guide.getByRole("link", { name: "Add to ChatGPT", exact: true })).toBeInViewport();
    const steps = guide.locator(".next li");
    await expect(steps).toHaveText([...SETUP.chatgpt.steps, ...SETUP.claude.steps]);
    await expect(guide.locator(".private")).toContainText(FILE_PRIVACY);
    const copy = guide.getByRole("button", { name: "Copy URL" });
    await atLeast44(copy);
    await copy.click();
    await expect(copy).toHaveText("Copied");
    expect(await page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
    // Opening ChatGPT copies the URL and says where to paste it.
    const [popup] = await Promise.all([page.waitForEvent("popup"), guide.getByRole("link", { name: "Add to ChatGPT", exact: true }).click()]);
    await popup.close();
    await expect(guide.getByRole("status")).toHaveText(/URL copied\. In ChatGPT, choose \+ → Add custom MCP server/);
    await guide.getByText("Coding agents", { exact: true }).click();
    await atLeast44(guide.locator(".commands button"));
    await guide.getByRole("button", { name: "Copy Other agents command" }).click();
    expect(await page.evaluate(() => window.copied)).toBe("npx -y tooldrawer mcp");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });

  test(`@mobile @connect /install sends chat users to their steps at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/install");
    await page.getByRole("link", { name: "Add ToolDrawer to your chat app" }).click();
    const section = page.locator("#chat-apps");
    await expect(section.getByRole("heading", { level: 2 })).toBeInViewport();
    await expect(section.getByRole("heading", { level: 3 })).toHaveText(["Claude on desktop, web and iPhone", "ChatGPT on the web and iPhone"]);
    await expect(section).toContainText(FILE_PRIVACY);
    // The key's own label changes to Copied, so find it by its place rather than its name.
    const copy = section.locator("button.copy");
    await atLeast44(copy);
    await copy.click();
    await expect(copy).toHaveText("Copied");
    expect(await page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
    const link = section.getByRole("link", { name: "open the connector form" });
    const target = new URL(await link.getAttribute("href"));
    expect(target.searchParams.get("connectorUrl")).toBe(HOSTED_MCP_URL);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
