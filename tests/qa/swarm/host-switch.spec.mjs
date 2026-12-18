import { test, expect, rpc } from "../fixture.mjs";

test("@mcp @embedded switching tools from the host dismisses pending download consent without sending a file", async ({ page, request }) => {
  const redact = await rpc(request, "tools/call", { name: "redact", arguments: { text: "Email alex@example.org today." } });
  const extract = await rpc(request, "tools/call", { name: "extract", arguments: {} });
  const { contents } = await rpc(request, "resources/read", { uri: redact._meta.ui.resourceUri });
  await page.goto("/health");
  await page.route("**/*", route => route.abort());
  await page.setContent('<iframe style="width:100%;height:95vh;border:0"></iframe>');
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.exportsToHost = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized") window.ready = true;
      if (["ui/download-file", "ui/message", "ui/update-model-context"].includes(method))
        window.exportsToHost.push(method);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "QA", version: "1" },
        hostCapabilities: { downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.ready);
  const deliver = result => page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);

  const app = page.frameLocator("iframe");
  const panel = app.getByRole("main");
  await deliver(redact);
  await expect(panel).toHaveAttribute("data-panel", "redact");
  await panel.getByRole("button", { name: "Review text" }).click();
  await expect(panel.getByLabel("Review redacted text")).toHaveValue("Email [redacted] today.");
  await panel.getByRole("button", { name: "Save TXT" }).click();
  const dialog = app.getByRole("dialog", { name: "Save file" });
  await expect(dialog.getByRole("button", { name: "Save via chat app" })).toBeVisible();
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);

  await deliver(extract);
  await expect(dialog).toBeHidden();
  await expect(panel).toHaveAttribute("data-panel", "extract");
  await expect(panel.getByRole("button", { name: "Choose an image or PDF" })).toBeVisible();
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
});
