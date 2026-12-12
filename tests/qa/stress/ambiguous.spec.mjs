import { test, expect, rpc } from "../fixture.mjs";

for (const [name, text] of [
  ["redact", "Contact alex@example.org about the draft."],
  ["audiobook", "Chapter one. The night train arrived."],
]) {
  test(`@mcp @embedded text-only ${name} input leaves Voice untouched through replay`, async ({ page, request }) => {
    const { resources } = await rpc(request, "resources/list");
    const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
    const args = { text };
    const result = await rpc(request, "tools/call", { name, arguments: args });
    expect(result.structuredContent).toMatchObject({ tab: name, text });

    await page.goto("/health");
    await page.route("**/*", route => route.abort());
    await page.setContent('<iframe style="width:100%;height:95vh;border:0"></iframe>');
    await page.evaluate(html => {
      const frame = document.querySelector("iframe");
      window.addEventListener("message", event => {
        if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
        const { method, params, id } = event.data;
        if (method === "ui/notifications/initialized") window.initialized = true;
        if (id == null) return;
        const result = method === "ui/initialize" ? {
          protocolVersion: params.protocolVersion,
          hostInfo: { name: "stress", version: "1" },
          hostCapabilities: {},
          hostContext: { theme: "light" }, // No toolInfo to disambiguate the text.
        } : {};
        event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
      });
      frame.srcdoc = html;
    }, contents[0].text);
    await page.waitForFunction(() => window.initialized, null, { timeout: 8000 });

    const app = page.frameLocator("iframe");
    const panel = app.getByRole("main");
    const reader = app.locator("#v-reader");
    const editor = app.locator("#v-editor");
    const draft = "Keep my own Voice draft.";
    await expect(app.locator("html")).toHaveAttribute("data-theme", "light");
    await app.locator("#v-editBtn").click();
    await editor.fill(draft);
    await editor.press("Escape");
    await expect(reader).toHaveText(draft);

    async function deliver(method, params, theme) {
      await page.evaluate(({ method, params, theme }) => {
        const host = document.querySelector("iframe").contentWindow;
        const notify = (name, params) => host.postMessage({
          jsonrpc: "2.0", method: "ui/notifications/" + name, params,
        }, "*");
        notify(method, params);
        // Wait for the following message before asserting unchanged state.
        notify("host-context-changed", { theme });
      }, { method, params, theme });
      await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(reader).toHaveText(draft);
      await expect(editor).toHaveValue(draft);
    }

    await deliver("tool-input", { arguments: args }, "dark");
    await expect(panel).toHaveAttribute("data-panel", "voice");
    await deliver("tool-result", result, "light");
    await expect(panel).toHaveAttribute("data-panel", name);
    const textbox = panel.getByRole("textbox");
    await expect(textbox).toHaveValue(text);

    const revised = "My local revision.";
    await textbox.fill(revised);
    await deliver("tool-input", { arguments: args }, "dark");
    await expect(panel).toHaveAttribute("data-panel", name);
    await expect(textbox).toHaveValue(revised);
    await deliver("tool-result", result, "light");
    await expect(panel).toHaveAttribute("data-panel", name);
    await expect(textbox).toHaveValue(revised);
  });
}
