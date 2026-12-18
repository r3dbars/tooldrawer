import { test, expect } from "../fixture.mjs";
import { AGENT_COMMANDS } from "../../../src/connectors.js";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

test("@desktop @voice @connect standalone Voice ignores background file drops while the connection dialog is open", async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(url => url.origin !== origin || /\.(onnx|bin|wasm)$/i.test(url.pathname),
    route => route.abort());
  await page.goto("/voice");
  const reader = page.locator("#v-reader");
  await expect(reader).toBeVisible();
  const script = await reader.innerText();
  await page.locator("#topbar [data-open-add]").click();
  const dialog = page.locator("#addModal");
  await expect(dialog).toBeVisible();

  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["synthetic audio"], "background.wav", { type: "audio/wav" }));
    return data;
  });
  await reader.dispatchEvent("dragenter", { dataTransfer: transfer });
  await reader.dispatchEvent("dragover", { dataTransfer: transfer });
  await expect(page.locator("#dropzone")).not.toHaveClass(/\bshow\b/);
  // Ignoring the file must still suppress the browser's default file navigation.
  const prevented = await reader.evaluate((target, dataTransfer) => {
    const drop = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer });
    target.dispatchEvent(drop);
    return drop.defaultPrevented;
  }, transfer);
  await transfer.dispose();

  expect(prevented).toBe(true);
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/voice$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(reader).toBeVisible();
  await expect(reader).toHaveText(script);
});

test("@desktop @connect a tool page's Add dialog offers Claude, ChatGPT, Copy URL and Coding agents", async ({ page }) => {
  await page.goto("/voice");
  await page.locator("#topbar [data-open-add]").click();
  const dialog = page.locator("#addModal");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab")).toHaveText(["Claude", "ChatGPT"]);
  await expect(dialog.locator('[data-copy="mcp"]')).toBeVisible();
  const more = dialog.locator("details.advanced");
  await expect(more.locator("summary")).toHaveText("Coding agents");
  await more.locator("summary").click();
  await expect(more.locator(".cli-row")).toHaveCount(AGENT_COMMANDS.length);
  await expect(more.getByRole("link", { name: "All agents and editors" })).toHaveAttribute("href", "/install");
  await expect(more.locator(".app-key")).toHaveText([/LM Studio/]);
  await expect(more.locator(".app-key")).toHaveAttribute("href", /^lmstudio:/);
  await expect(dialog).not.toContainText(/Grok Build|VS Code/);
});
