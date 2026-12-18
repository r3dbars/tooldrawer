import { test, expect, rpc } from "../fixture.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function openRedact(page, request, supportsDownload, delayed = false, sandbox = false) {
  const tool = await rpc(request, "tools/call", { name: "redact", arguments: {} });
  const { contents } = await rpc(request, "resources/read", { uri: tool._meta.ui.resourceUri });
  await page.goto("/health");
  await page.route("**/*", route => route.abort());
  await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe ${sandbox ? 'sandbox="allow-scripts"' : ""}></iframe>`);
  await page.evaluate(({ html, supportsDownload, delayed }) => {
    const frame = document.querySelector("iframe");
    window.exportsToHost = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized") window.ready = true;
      if (["ui/download-file", "ui/message", "ui/update-model-context"].includes(method) && !params?._meta?.["tooldrawer/run-outcome"])
        window.exportsToHost.push({ method, params });
      if (id == null) return;
      const reply = { jsonrpc: "2.0", id };
      if (method === "ui/initialize") {
        reply.result = {
          protocolVersion: params.protocolVersion, hostInfo: { name: "restricted", version: "1" },
          hostCapabilities: { openLinks: {}, updateModelContext: { text: {} }, ...(supportsDownload && { downloadFile: {} }) },
          hostContext: { platform: "mobile", safeAreaInsets: { top: 20, bottom: 28, left: 32, right: 32 } },
        };
        if (delayed) {
          window.finishHandshake = () => event.source.postMessage(reply, "*");
          return;
        }
      } else if (method === "ui/update-model-context" && window.delayShare && !params?._meta?.["tooldrawer/run-outcome"]) {
        window.finishShare = () => event.source.postMessage({ ...reply, result: {} }, "*");
        return;
      } else if (method === "ui/open-link") {
        window.opened = params.url;
        reply.result = { isError: true };
      } else if (method === "ui/download-file" && window.stall) {
        window.finishSave = () => event.source.postMessage({ ...reply, result: {} }, "*");
        return;
      } else if (method === "ui/download-file" && !window.allowDownload) {
        reply.error = { code: -32000, message: "Download refused" };
      } else reply.result = {};
      event.source.postMessage(reply, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, supportsDownload, delayed });
  if (delayed) {
    await page.waitForFunction(() => !!window.finishHandshake);
    return page.frameLocator("iframe");
  }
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
      await expect(dialog.getByRole("textbox")).toHaveValue(masked);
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

test("@mcp @embedded local TXT reviewed before initialization can be shared after connecting", async ({ page, request }) => {
  const app = await openRedact(page, request, false, true);
  await app.locator("#toolSwitch").tap();
  await app.locator('[data-tool="redact"]').tap();
  const panel = app.getByRole("main");
  const picker = page.waitForEvent("filechooser");
  await panel.getByRole("button", { name: "Choose a file" }).tap();
  await (await picker).setFiles({
    name: "local.txt", mimeType: "text/plain", buffer: Buffer.from("Write to test@example.org tomorrow."),
  });
  const output = panel.getByLabel("Review redacted text");
  await expect(output).toHaveValue("Write to [redacted] tomorrow.");
  const send = panel.getByRole("button", { name: "Send to chat" });
  await expect(send).toBeHidden();
  await page.evaluate(() => window.finishHandshake());
  await page.waitForFunction(() => window.ready);
  await expect(send).toBeVisible({ timeout: 2000 });
  await output.fill("Write to [redacted] today.");
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
  await page.evaluate(() => { window.delayShare = true; });
  await send.tap();
  await expect.poll(() => page.evaluate(() => window.exportsToHost)).toEqual([{
    method: "ui/update-model-context",
    params: { content: [{ type: "text", text: "Write to [redacted] today." }] },
  }]);
  await output.fill("A later local edit.");
  await page.evaluate(() => window.finishShare());
  await expect(send).toHaveAttribute("aria-busy", "false");
  await expect(send).toHaveText("Send to chat");
  expect(await page.evaluate(() => window.exportsToHost)).toHaveLength(1);
});

test("@mcp @embedded Duo interrupted save leaves edits usable and ignores late success", async ({ page, request }) => {
  const app = await openRedact(page, request, true);
  const panel = app.getByRole("main");
  await page.setViewportSize({ width: 466, height: 678 });
  await panel.getByRole("textbox").fill("Email alex@example.org.");
  await panel.getByRole("button", { name: "Review text" }).tap();
  const output = panel.getByLabel("Review redacted text");
  await output.fill("Email [redacted] today.");
  const save = panel.getByRole("button", { name: "Save TXT" });
  const dialog = app.getByRole("dialog", { name: "Save file" });
  const confirm = dialog.getByRole("button", { name: "Save via chat app" });
  await save.tap();
  for (const [width, height] of [[951, 669], [320, 280], [466, 678]]) {
    await page.setViewportSize({ width, height });
    const box = await dialog.boundingBox();
    expect.soft(box.x).toBeGreaterThanOrEqual(32);
    expect.soft(box.x + box.width).toBeLessThanOrEqual(width - 32);
    expect.soft(box.y).toBeGreaterThanOrEqual(20);
    expect.soft(box.y + box.height).toBeLessThanOrEqual(height - 28);
  }
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
  await page.evaluate(() => { window.stall = true; });
  await confirm.tap();
  await page.waitForFunction(() => !!window.finishSave);
  await dialog.getByRole("button", { name: "Stop waiting" }).tap({ timeout: 2000 });
  await expect(dialog).toHaveCount(0);
  await expect(output).toHaveValue("Email [redacted] today.");
  await output.fill("Email [redacted] again.");
  await save.tap();
  await page.evaluate(() => { window.stall = false; window.allowDownload = true; window.finishSave(); });
  await expect(confirm).toBeVisible();
  expect(await page.evaluate(() => window.exportsToHost)).toHaveLength(1);
  await confirm.tap();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.exportsToHost.map(m => m.params.contents[0].resource.text)))
    .toEqual(["Email [redacted] today.", "Email [redacted] again."]);
});

test("@mcp @keyboard held Enter and drawer shortcuts never consent to a host save", async ({ page, request }) => {
  const app = await openRedact(page, request, true, false, true);
  const panel = app.getByRole("main");
  await panel.getByRole("textbox").fill("Email alex@example.org.");
  await panel.getByRole("button", { name: "Review text" }).click();
  const save = panel.getByRole("button", { name: "Save TXT" });
  const dialog = app.getByRole("dialog", { name: "Save file" });
  await save.focus();
  await page.keyboard.down("Enter");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(dialog).toBeHidden();
  await save.press("Enter");
  await page.keyboard.press("Control+k");
  await expect(app.locator("#toolDrawer")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
});

test("@mcp @embedded host cancellation discards a late file and blocked navigation shows a clean URL", async ({ page, request }) => {
  const app = await openRedact(page, request, false);
  const panel = app.getByRole("main");
  const pick = panel.getByRole("button", { name: "Choose a file" });
  const chooser = page.waitForEvent("filechooser");
  await pick.click();
  const stale = (await chooser).element();
  await page.evaluate(() => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: { reason: "Cancelled" },
  }, "*"));
  await expect.poll(() => stale.evaluate(input => input.isConnected)).toBe(false);
  await stale.evaluate(input => {
    const data = new DataTransfer();
    data.items.add(new File(["Old test@example.org"], "old.txt", { type: "text/plain" }));
    input.files = data.files;
    input.dispatchEvent(new Event("change"));
  });
  await expect(pick).toBeVisible();
  await panel.locator('input[type="file"]').evaluate(input => { input.click = () => {}; });
  await pick.click();
  await panel.getByRole("link", { name: "tooldrawer.app/redact" }).click();
  await expect(panel.getByText(/Copy this address/)).toContainText("https://tooldrawer.app/redact");
  expect(await page.evaluate(() => window.opened)).toBe("https://tooldrawer.app/redact");
  await panel.locator('input[type="file"]').setInputFiles({
    name: "old.txt", mimeType: "text/plain", buffer: Buffer.from("Old test@example.org"),
  });
  await expect(panel.getByLabel("Review redacted text")).toHaveValue("Old [redacted]");
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
});

test("@mcp @embedded Duo protects a focused draft and selection from delayed Voice prefill", async ({ page, request }) => {
  await page.setViewportSize({ width: 466, height: 678 });
  const app = await openRedact(page, request, false, true);
  await app.locator("#v-reader").tap();
  const editor = app.locator("#v-editor");
  await editor.fill("The blue kite landed.");
  await editor.evaluate(el => el.setSelectionRange(4, 8));
  await page.setViewportSize({ width: 951, height: 669 });
  await page.evaluate(() => window.finishHandshake());
  await page.waitForFunction(() => window.ready);
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text: "The old draft.", voice: "af_nova" } });
  await page.evaluate(result => {
    const notify = (method, params) => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/" + method, params,
    }, "*");
    notify("tool-input", { arguments: { text: result.structuredContent.text, voice: result.structuredContent.voice } });
    notify("tool-result", result);
    notify("host-context-changed", { theme: "dark" });
  }, result);
  await expect(app.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.setViewportSize({ width: 466, height: 678 });
  await expect(editor).toHaveValue("The blue kite landed.");
  await expect(editor).toBeFocused();
  expect(await editor.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([4, 8]);
});

async function notify(page, name, params) {
  await page.evaluate(({ name, params }) => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/" + name, params,
  }, "*"), { name, params });
}

test("@mcp @embedded failed launch and stale result leave the latest draft alone", async ({ page, request }) => {
  const frame = await openRedact(page, request, false);
  const voice = text => ({ tool_id: "voice", text });
  for (const text of ["Script A", "Script B"])
    await notify(page, "tool-input", { arguments: voice(text) });
  const editor = frame.locator("#v-editor");
  await expect(frame.locator("#v-reader")).toHaveText("Script B");
  await frame.locator("#v-reader").click();
  await editor.fill("My revision");
  const launch = args => rpc(request, "tools/call", { name: "open_tool", arguments: args });
  await notify(page, "tool-result", await launch(voice("Script A")));
  await notify(page, "tool-result", { structuredContent: { status: "not_found", tool_id: "Clean Audio" }, content: [] });
  await notify(page, "host-context-changed", { theme: "dark" });
  await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(editor).toHaveValue("My revision", { timeout: 1200 });
  await expect(editor).toBeFocused();
  await expect(frame.locator("#hostStatus")).toContainText("Switch tool");
  // Explicitly asking for A again is allowed.
  await notify(page, "tool-input", { arguments: voice("Script A") });
  await expect(frame.locator("#v-reader")).toHaveText("Script A");
});

test("@mcp @mic denied microphone followed by silent picker still gives an escape", async ({ page, request }) => {
  const frame = await openRedact(page, request, false);
  await frame.locator("#toolSwitch").tap();
  await frame.locator('[data-tool="transcribe"]').tap();
  await frame.locator("#tx-file").evaluate(input => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    input.click = () => {};
  });
  await frame.locator("#tx-recBtn").tap();
  await expect(frame.locator("#tx-err")).toContainText(/microphone/i);
  await frame.locator("#tx-pickBtn").tap();
  await expect(frame.locator("#tx-err a")).toHaveAttribute("href", "https://tooldrawer.app/transcribe", { timeout: 2500 });
  await expect(frame.locator("#tx-sampleBtn")).toBeEnabled();
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
});

for (const reason of ["host cancellation", "timeout"]) {
  test("@mcp @embedded save retry requires fresh consent after " + reason, async ({ page, request }) => {
    const app = await openRedact(page, request, true);
    const panel = app.getByRole("main");
    await panel.getByRole("textbox").fill("Email one@example.org.");
    await panel.getByRole("button", { name: "Review text" }).click();
    const save = panel.getByRole("button", { name: "Save TXT" });
    const dialog = app.getByRole("dialog");
    const confirm = dialog.getByText("Save via chat app");
    await page.clock.install();
    await page.evaluate(() => { window.stall = true; });
    await save.click();
    await confirm.click();
    await page.waitForFunction(() => !!window.finishSave);
    if (reason === "timeout") {
      await page.clock.fastForward(61000);
      await expect(dialog).toContainText("Check Downloads");
      await expect(dialog.getByRole("textbox")).toHaveValue("Email [redacted].");
      await dialog.getByText("Close").click();
    } else await notify(page, "tool-cancelled", {});
    await expect(dialog).toHaveCount(0);
    await save.click();
    await page.evaluate(() => { window.stall = false; window.allowDownload = true; window.finishSave(); });
    await expect(confirm).toBeVisible();
    expect(await page.evaluate(() => window.exportsToHost.length)).toBe(1);
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.exportsToHost.length)).toBe(2);
  });
}

test("@mcp embedded drops and mixed paste leave an editor and a pending save alone", async ({ page, request }) => {
  const app = await openRedact(page, request, true);
  const panel = app.getByRole("main");
  const editor = panel.getByRole("textbox");
  await editor.fill("Local draft one@example.org");
  expect(await editor.evaluate(el => {
    const data = new DataTransfer();
    data.items.add(new File(["Synthetic"], "sample.png", { type: "image/png" }));
    data.setData("text/plain", "Synthetic");
    const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    return el.dispatchEvent(paste);
  })).toBe(true);
  await panel.getByRole("button", { name: "Review text" }).click();
  await panel.getByRole("button", { name: "Save TXT" }).click();
  const dialog = app.getByRole("dialog");
  expect(await dialog.evaluate(el => {
    const data = new DataTransfer();
    data.items.add(new File(["Other draft"], "other.txt", { type: "text/plain" }));
    return el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  })).toBe(false);
  await expect(dialog.getByText("Save via chat app")).toBeVisible();
  await dialog.getByText("Close").click();
  await expect(panel.getByLabel("Review redacted text")).toHaveValue("Local draft [redacted]");
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
});
