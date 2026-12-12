import { test, expect, rpc } from "../fixture.mjs";

test("@voice @mcp @embedded delayed first host text leaves the sample and Undo draft intact", async ({ page, request }) => {
  const readAloud = text => rpc(request, "tools/call", { name: "read_aloud", arguments: { text } });
  const delayed = await readAloud("The host prepared this script before editing began.");
  const { contents } = await rpc(request, "resources/read", { uri: delayed._meta.ui.resourceUri });
  await page.goto("/health");
  await page.route("**/*", async route => {
    const { pathname } = new URL(route.request().url());
    if (/^\/(art|examples)\/[a-z0-9.-]+$/.test(pathname))
      return route.fulfill({ response: await request.get(pathname) });
    return route.abort();
  });
  await page.setContent('<iframe style="width:100%;height:100vh;border:0"></iframe>');
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, id, params } = event.data;
      if (method === "ui/notifications/initialized") window.initialized = true;
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "draft-qa", version: "1" },
        hostCapabilities: {}, hostContext: { theme: "light" },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.initialized);

  const app = page.frameLocator("iframe");
  const reader = app.locator("#v-reader");
  const editor = app.locator("#v-editor");
  const undo = app.getByRole("button", { name: "Undo sample", exact: true });
  const draft = "The train leaves at noon.\nBring the tickets.";
  await expect(app.locator("html")).toHaveAttribute("data-theme", "light");
  await app.locator("#v-editBtn").click();
  await editor.fill(draft);
  await app.getByRole("button", { name: "Done", exact: true }).click();
  await expect(reader).toHaveText(draft);
  await app.locator('[data-sample="story"]').click();
  await expect(reader).toContainText("lighthouse");
  await expect(undo).toBeVisible();
  const sample = await editor.inputValue();

  const deliver = result => page.evaluate(result => {
    const host = document.querySelector("iframe").contentWindow;
    const notify = (name, params) => host.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/" + name, params,
    }, "*");
    notify("tool-result", result);
    // Wait for the next notification before asserting that the text stayed put.
    notify("host-context-changed", { theme: "dark" });
  }, result);
  await deliver(delayed);
  await expect(app.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(reader).toHaveText(sample);
  await expect(editor).toHaveValue(sample);
  await undo.click();
  await expect(reader).toHaveText(draft);
  await expect(editor).toHaveValue(draft);
  await expect(undo).toBeHidden();

  // Confirm this host can deliver a genuinely new script.
  const next = "The host sent a second script.";
  await deliver(await readAloud(next));
  await expect(reader).toHaveText(next);
});
