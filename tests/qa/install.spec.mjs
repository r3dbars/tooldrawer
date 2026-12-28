import { test, expect } from "@playwright/test";
import { clientSetup } from "../../src/client-setup.js";
import { SETUP_PROMPT } from "../../src/setup-prompt.js";

for (const width of [320, 390, 1440]) {
  test(`@site install setup and clipboard at ${width}px`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async text => { window.lastCopy = text; },
    }}));
    const tabs = page.getByRole("tab");
    const panel = page.getByRole("tabpanel");
    async function checkCopy() {
      const box = panel.locator(".code:visible").first();
      const command = await box.locator("pre").textContent();
      expect(command).toContain("tooldrawer");
      await page.evaluate(() => { window.lastCopy = null; });
      await box.locator(".copy").click();
      await expect.poll(() => page.evaluate(() => window.lastCopy)).toBe(command.trim());
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    for (const id of ["chatgpt", "claude", "agents"]) {
      await page.goto("/install#" + id);
      await expect(tabs).toHaveText(["ChatGPT", "Claude", "Agents & terminal"]);
      await expect(panel).toHaveCount(1);
      await expect(panel).toHaveAttribute("id", id);
      await expect(page.locator("#tab-" + id)).toBeInViewport();
      if (id === "chatgpt") await panel.locator("#chat-steps summary").click();
      if (id === "claude") await panel.locator("summary").click();
      if (id === "agents") {
        await page.locator("#copy-prompt").click();
        await expect(page.locator("#setup-prompt")).toHaveText(SETUP_PROMPT);
        await expect.poll(() => page.evaluate(() => window.lastCopy)).toBe(SETUP_PROMPT);
        const picker = page.getByRole("combobox");
        for (const agent of await picker.locator("option").evaluateAll(options => options.map(o => o.value))) {
          await picker.selectOption(agent);
          await expect(panel.locator(".panel:visible")).toHaveCount(1);
          await expect(page.locator("#" + agent)).toBeVisible();
          if (agent === "any") continue;
          expect(new URL(page.url()).hash).toBe("#" + agent);
          // One obvious thing to do: the editors get a button, everyone else a copyable block.
          const button = panel.locator(".primary:visible");
          if (["cursor", "vscode"].includes(agent)) {
            await expect(button).toHaveAttribute("href", clientSetup(agent).local.links.web);
            await panel.getByText("Add it by hand").locator("visible=true").click();
          } else await expect(button).toHaveCount(0);
          if (agent === "claude-code") {
            await page.locator("#claude-code summary").click();
            await expect(page.locator("#claude-code .check")).toContainText(clientSetup(agent).local.note);
          }
          await checkCopy();
        }
      } else await checkCopy();
    }
    await page.goto("/install#codex");
    await expect(page.locator("#codex")).toBeVisible();
    await page.goto("/install#terminal");
    await page.reload();
    const terminal = page.locator("#terminal");
    await expect(terminal).toBeVisible();
    await terminal.locator("summary").click();
    await expect(terminal).toContainText("ENOTCACHED");
    for (const id of ["cmd-cli", "cmd-subtitles", "cmd-prepare", "cmd-retry"]) {
      const command = await terminal.locator("#" + id).textContent();
      await page.evaluate(() => { window.lastCopy = null; });
      await terminal.locator(`button[aria-describedby="${id}"]`).click();
      await expect.poll(() => page.evaluate(() => window.lastCopy)).toBe(command.trim());
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await tabs.last().press("ArrowRight");
    await expect(page.locator("#chatgpt")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("@site blocked clipboard leaves the server URL selected", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.goto("/install");
  await page.locator("#chat-steps summary").click();
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("status")).toContainText("Copy was blocked");
  expect(await page.evaluate(() => getSelection().toString())).toBe("https://tooldrawer.app/mcp");
});

test("@site a blocked ChatGPT copy keeps the selected URL in view on a phone", async ({ page, context }) => {
  await context.route("https://chatgpt.com/**", route => route.fulfill({ contentType: "text/html", body: "Plugins" }));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    writeText: async () => { throw new DOMException("", "NotAllowedError"); },
  } }));
  await page.goto("/install#chatgpt");
  const opened = page.waitForEvent("popup");
  await page.locator("#open-chatgpt").click();
  await (await opened).close();
  await expect(page.locator("#mcp-url")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => getSelection().toString())).toBe("https://tooldrawer.app/mcp");
});

test("@site ChatGPT copies the URL and opens Plugins in one click", async ({ page, context }) => {
  await context.route("https://chatgpt.com/**", route => route.fulfill({ contentType:"text/html", body:"Plugins" }));
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    writeText: async text => { window.lastCopy = text; },
  }}));
  await page.goto("/install#chatgpt");
  const opened = page.waitForEvent("popup");
  await page.locator("#open-chatgpt").click();
  const popup = await opened;
  await expect(popup).toHaveURL("https://chatgpt.com/plugins");
  await popup.close();
  expect(await page.evaluate(() => window.lastCopy)).toBe("https://tooldrawer.app/mcp");
  await expect(page.locator("#mcp-url")).toBeVisible();
});

test("@site blocked agent copy reveals and selects the prompt", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    writeText: async () => { throw new Error("blocked"); },
  }}));
  await page.goto("/install#agents");
  await page.locator("#copy-prompt").click();
  await expect(page.locator("#setup-prompt")).toBeVisible();
  expect(await page.evaluate(() => getSelection().toString())).toBe(await page.locator("#setup-prompt").textContent());
  await page.goto("/install#cli");
  await expect(page.locator("#terminal")).toBeVisible();
});

test("@site without scripts every setup is listed and no dead control shows", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto("/install");
  for (const dead of [".tabs", "#copy-prompt", "#agent"]) await expect(page.locator(dead)).toBeHidden();
  for (const shown of ["#chatgpt", "#claude", "#setup-prompt", "#cmd-codex", "#cmd-cli"]) await expect(page.locator(shown)).toBeVisible();
  await context.close();
});

test("@site a link to a hidden setup panel keeps the tabs in reach after scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 680 });
  await page.goto("/install#claude");
  await expect(page.locator("#claude")).toBeVisible();
  await page.locator("footer").scrollIntoViewIfNeeded();
  await expect(page.locator("#tab-agents")).not.toBeInViewport();
  await page.evaluate(() => { location.hash = "#agents"; });
  await expect(page.locator("#agents")).toBeVisible();
  await expect(page.locator("#tab-agents")).toBeInViewport();
});
