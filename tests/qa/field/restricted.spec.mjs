import { test, expect, rpc } from "../fixture.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function openRedact(page, request, supportsDownload) {
  const tool = await rpc(request, "tools/call", { name: "redact", arguments: {} });
  const { contents } = await rpc(request, "resources/read", { uri: tool._meta.ui.resourceUri });
  await page.goto("/health");
  await page.route("**/*", route => route.abort());
  await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, supportsDownload }) => {
    const frame = document.querySelector("iframe");
    window.exportsToHost = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized") window.ready = true;
      if (["ui/download-file", "ui/message", "ui/update-model-context"].includes(method))
        window.exportsToHost.push({ method, params });
      if (id == null) return;
      const reply = { jsonrpc: "2.0", id };
      if (method === "ui/initialize") {
        reply.result = {
          protocolVersion: params.protocolVersion, hostInfo: { name: "restricted", version: "1" },
          hostCapabilities: { updateModelContext: { text: {} }, ...(supportsDownload && { downloadFile: {} }) },
          hostContext: { platform: "mobile" },
        };
      } else if (method === "ui/download-file" && !window.allowDownload) {
        reply.error = { code: -32000, message: "Download refused" };
      } else reply.result = {};
      event.source.postMessage(reply, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, supportsDownload });
  await page.waitForFunction(() => window.ready, null, { timeout: 8000 });
  await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), tool);
  const app = page.frameLocator("iframe");
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "redact");
  return app;
}

for (const mode of ["missing", "refused"]) {
  test(`@mobile @mcp @redact recovery when downloadFile is ${mode}`, async ({ page, request }) => {
    const downloads = [];
    page.on("download", file => downloads.push(file.suggestedFilename()));
    const app = await openRedact(page, request, mode === "refused");
    const panel = app.getByRole("main");
    const dialog = app.getByRole("dialog", { name: "Save file" });
    const save = panel.getByRole("button", { name: "Save TXT" });
    const confirm = dialog.getByRole("button", { name: "Save via chat app" });
    const output = panel.getByLabel("Review redacted text");
    const exportsToHost = () => page.evaluate(() => window.exportsToHost);
    const download = text => ({
      method: "ui/download-file",
      params: { contents: [{ type: "resource", resource: { uri: "file:///redacted.txt", mimeType: "text/plain", text } }] },
    });

    await panel.getByLabel("Or paste text to redact…").fill("Contact alex@example.org today.");
    await panel.getByRole("button", { name: "Review text" }).click();
    const masked = "Contact [redacted] today.";
    await expect(output).toHaveValue(masked);
    await save.click();
    await expect(dialog).toBeVisible();
    expect(await exportsToHost()).toEqual([]);
    if (mode === "missing") {
      await expect(dialog).toContainText("Select and copy your result.");
      await expect(confirm).toHaveCount(0);
      await expect(dialog.getByRole("textbox")).toHaveValue(masked);
      await expect(dialog.getByRole("textbox")).toHaveJSProperty("readOnly", true);
    } else {
      await confirm.click();
      await expect(dialog).toContainText("Download did not finish. You can try again.");
      expect(await exportsToHost()).toEqual([download(masked)]);
    }
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(output).toHaveValue(masked);
    const edited = masked + " Reviewed.";
    await output.fill(edited);
    await panel.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(() => output.evaluate(el => el.ownerDocument.defaultView.copied)).toBe(edited);

    if (mode === "refused") await page.evaluate(() => { window.allowDownload = true; });
    await save.click();
    if (mode === "missing") {
      await expect(dialog.getByRole("textbox")).toHaveValue(edited);
      await dialog.getByRole("button", { name: "Close" }).click();
      expect(await exportsToHost()).toEqual([]);
    } else {
      await expect(confirm).toBeVisible();
      expect(await exportsToHost()).toEqual([download(masked)]);
      await confirm.click();
      await expect.poll(exportsToHost).toEqual([download(masked), download(edited)]);
    }
    await expect(dialog).toHaveCount(0);
    await expect(output).toHaveValue(edited);
    expect(downloads).toEqual([]);
  });
}
