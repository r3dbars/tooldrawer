import { test, expect } from "../fixture.mjs";

import {TOOL_REGISTRY} from "../../../src/tools/registry.js";
const panels=TOOL_REGISTRY.map(tool=>tool.id);

const interactive = [
  "a[href]", "button", "input", "select", "textarea", "summary",
  '[contenteditable="true"]', '[tabindex="0"]',
  ...["button", "link", "checkbox", "radio", "switch", "slider", "tab", "combobox",
    "textbox", "searchbox", "spinbutton", "listbox", "menuitem"].map(role => `[role="${role}"]`),
].join(", ");

for (const panel of panels) {
  test(`@accessibility /${panel} exposes one main and names enabled controls`, async ({ page }) => {
    await page.goto("/" + panel);
    const main = page.getByRole("main");
    await expect(main).toHaveCount(1);
    await expect(main).toBeVisible();
    await expect(main).toHaveAttribute("data-panel", panel);
    await expect(main.getByRole("button", { disabled: false }).first()).toBeVisible();

    // Include the standalone navigation as well as the active tool. Never activate controls.
    const controls = page.locator(interactive).filter({ visible: true });
    for (const control of await controls.all()) {
      if (await control.isEnabled())
        await expect.soft(control).toHaveAccessibleName(/\S/, { timeout: 1000 });
    }
  });
}
