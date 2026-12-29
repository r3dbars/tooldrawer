import { test, expect, rpc, localMedia, download, wav } from "../fixture.mjs";
import { currentQaRun } from "../../../scripts/loop/qa-run.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function openCard(page, request, supportsDownload, delayed = false, sandbox = false) {
  const tool = await rpc(request, "tools/call", { name: "open_tool", arguments: { tool_id: "voice" } });
  const { contents } = await rpc(request, "resources/read", { uri: tool._meta.ui.resourceUri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.abort());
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
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "voice");
  return app;
}

// A built-in story plays from its recorded take, so a save needs no model.
async function readyToSave(page, request, supportsDownload, sandbox = false) {
  const app = await openCard(page, request, supportsDownload, false, sandbox);
  await app.locator("#v-reader").click();
  await app.locator("#v-examples").click();
  await app.locator('[data-sample="story"]').click();
  await app.locator("#v-playBtn").click();
  const save = app.locator("#v-wavBtn");
  await expect(save).toBeEnabled({ timeout: 20_000 });
  const dialog = app.getByRole("dialog", { name: "Save file" });
  return { app, save, dialog, confirm: dialog.getByRole("button", { name: "Save", exact: true }) };
}
const requested = page => page.evaluate(() => window.exportsToHost.map(m => m.method));

test("@mobile @mcp a chat that cannot save files downloads the finished file and sends nothing", async ({ page, request }) => {
  const { save, dialog, confirm } = await readyToSave(page, request, false);
  await save.click();
  await expect(dialog).toContainText("This chat app can’t save files for you.");
  await expect(confirm).toHaveCount(0);
  await expect(dialog.getByRole("link")).toHaveText(["Download", "Open tool"]);
  const direct = dialog.getByRole("link", { name: "Download" });
  expect(wav(await download(page, direct, /\.wav$/))).toBeGreaterThan(1);
  await expect(dialog, "a page cannot tell whether the file arrived").not.toContainText(/\bsaved\b/i);
  const open = dialog.getByRole("link", { name: "Open tool" });
  await expect(open).toHaveAttribute("href", "https://tooldrawer.app/voice");
  const offset = await open.evaluate(link => {
    const label = document.createRange();
    label.selectNodeContents(link);
    const box = link.getBoundingClientRect(), text = label.getBoundingClientRect();
    return Math.abs(text.left + text.width / 2 - box.left - box.width / 2);
  });
  expect(offset).toBeLessThan(2);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await requested(page)).toEqual([]);
});

test("@mobile @mcp a chat that also blocks downloads still leads to the browser", async ({ page, request }) => {
  const { save, dialog } = await readyToSave(page, request, false, true);
  const arrived = [];
  page.on("download", file => arrived.push(file.suggestedFilename()));
  await save.click();
  const direct = dialog.getByRole("link", { name: "Download" }), at = await direct.boundingBox();
  await direct.click();
  await page.waitForTimeout(300);
  expect(await direct.boundingBox(), "the keys stay where they were").toEqual(at);
  await expect(dialog).toContainText("If nothing arrives, open the tool in your browser and run it there.");
  await dialog.getByRole("link", { name: "Open tool" }).click();
  await expect.poll(() => page.evaluate(() => window.opened)).toBe("https://tooldrawer.app/voice");
  expect(arrived).toEqual([]);
  expect(await requested(page)).toEqual([]);
});

test("@mobile @mcp saving again right after Close asks for fresh consent", async ({ page, request }) => {
  const { save, dialog, confirm } = await readyToSave(page, request, true);
  await save.click();
  await expect(confirm).toBeVisible();
  // Save stays off until the first dialog has closed.
  await save.evaluate(() => document.querySelector("dialog[open]").close());
  await save.click();
  await expect(dialog).toHaveCount(1);
  await expect(confirm).toBeVisible();
  expect(await requested(page)).toEqual([]);
  await page.evaluate(() => { window.allowDownload = true; });
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  expect(await requested(page)).toEqual(["ui/download-file"]);
  const blob = await page.evaluate(() => window.exportsToHost[0].params.contents[0].resource.blob);
  expect(wav(Buffer.from(blob, "base64"))).toBeGreaterThan(1);
});

test("@mobile @mcp a refused browser handoff keeps the audit label without sending the draft or file", async ({ page, request }) => {
  const marker = "?td_probe=audit&td_qa_run=" + currentQaRun();
  const audit = { post: (path, options) => request.post(path + marker + "&ignored=example", options) };
  const { app, save, dialog } = await readyToSave(page, audit, false);
  await save.click();
  const open = dialog.getByRole("link", { name: "Open tool" });
  const href = "https://tooldrawer.app/voice" + marker;
  await expect(open).toHaveAttribute("href", href);
  expect(await page.evaluate(() => window.opened)).toBeUndefined();
  await open.click();
  await expect(dialog).toContainText("Copy this address into your browser. " + href);
  expect(await page.evaluate(() => window.opened)).toBe(href);
  await dialog.getByRole("button", { name: "Close" }).click();
  await app.locator("#toolSwitch").click();
  await expect(app.locator("#drawerBrowse")).toHaveAttribute("href", "https://tooldrawer.app/" + marker);
  expect(await requested(page)).toEqual([]);
});

test("@mobile @mcp a refused save explains itself and a retry asks again", async ({ page, request }) => {
  const { save, dialog, confirm } = await readyToSave(page, request, true);
  await save.click();
  await expect(confirm).toBeVisible();
  expect(await requested(page)).toEqual([]);
  await confirm.click();
  await expect(dialog).toContainText("The save did not finish.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.evaluate(() => { window.allowDownload = true; });
  await save.click();
  await expect(confirm).toBeVisible();
  expect(await requested(page)).toEqual(["ui/download-file"]);
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  const files = await page.evaluate(() => window.exportsToHost.map(m => m.params.contents[0].resource));
  expect(files.map(f => f.uri)).toEqual([files[0].uri, files[0].uri]);
  expect(wav(Buffer.from(files[1].blob, "base64"))).toBeGreaterThan(1);
});

test("@mcp @embedded Duo save dialog avoids host insets, and an interrupted save ignores its late success", async ({ page, request }) => {
  const { save, dialog, confirm } = await readyToSave(page, request, true);
  await save.tap();
  for (const [width, height] of [[951, 669], [320, 280], [466, 678]]) {
    await page.setViewportSize({ width, height });
    // The card hears about its new size one frame later, and then the question moves.
    await expect(async () => {
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(32);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 32);
      expect(box.y).toBeGreaterThanOrEqual(20);
      expect(box.y + box.height).toBeLessThanOrEqual(height - 28);
    }).toPass({ timeout: 1000 });
  }
  await page.evaluate(() => { window.stall = true; });
  await confirm.tap();
  await page.waitForFunction(() => !!window.finishSave);
  await dialog.getByRole("button", { name: "Stop waiting" }).tap();
  await expect(dialog).toHaveCount(0);
  await save.tap();
  await page.evaluate(() => { window.stall = false; window.allowDownload = true; window.finishSave(); });
  await expect(confirm).toBeVisible();
  expect(await requested(page)).toHaveLength(1);
  await confirm.tap();
  await expect(dialog).toHaveCount(0);
  expect(await requested(page)).toHaveLength(2);
});

test("@mcp @keyboard held Enter and drawer shortcuts never consent to a host save", async ({ page, request }) => {
  const { app, save, dialog } = await readyToSave(page, request, true, true);
  await save.focus();
  await page.keyboard.down("Enter");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(dialog).toBeHidden();
  await save.press("Enter");
  await page.keyboard.press("Control+k");
  await expect(app.locator("#toolDrawer")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await requested(page)).toEqual([]);
});

test("@mcp @embedded switching tools from the host dismisses a pending save without sending the file", async ({ page, request }) => {
  const { app, save, dialog, confirm } = await readyToSave(page, request, true);
  await save.click();
  await expect(confirm).toBeVisible();
  await notify(page, "tool-result", await rpc(request, "tools/call", { name: "cutout", arguments: {} }));
  await expect(dialog).toBeHidden();
  await expect(app.getByRole("main")).toHaveAttribute("data-panel", "cutout");
  expect(await requested(page)).toEqual([]);
});

test("@mcp @embedded Duo protects a focused draft and selection from delayed Voice prefill", async ({ page, request }) => {
  await page.setViewportSize({ width: 466, height: 678 });
  const app = await openCard(page, request, false, true);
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
  const frame = await openCard(page, request, false);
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
  await expect(frame.locator("#hostStatus")).toHaveText("Couldn’t open that tool. Press Text to Speech above to pick another.");
  // Explicitly asking for A again is allowed.
  await notify(page, "tool-input", { arguments: voice("Script A") });
  await expect(frame.locator("#v-reader")).toHaveText("Script A");
});

test("@mcp @mic denied microphone followed by silent picker still gives an escape", async ({ page, request }) => {
  const frame = await openCard(page, request, false);
  await frame.locator("#toolSwitch").tap();
  await frame.locator('[data-tool="transcribe"]').tap();
  await frame.locator("#tx-file").evaluate(input => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    input.click = () => {};
  });
  await frame.locator("#tx-recBtn").tap();
  await expect(frame.locator("#tx-err")).toContainText(/microphone/i);
  await frame.locator("#tx-pickBtn").tap();
  await expect(frame.locator("#tx-err a")).toHaveAttribute("href", "https://tooldrawer.app/transcribe", { timeout: 5000 }); // the panel waits 2.5 s for a picker
  await expect(frame.locator("#tx-sampleBtn")).toBeEnabled();
  expect(await page.evaluate(() => window.exportsToHost)).toEqual([]);
});

for (const reason of ["host cancellation", "timeout"]) {
  test("@mcp @embedded save retry requires fresh consent after " + reason, async ({ page, request }) => {
    const { save, dialog, confirm } = await readyToSave(page, request, true);
    await page.clock.install();
    await page.evaluate(() => { window.stall = true; });
    await save.click();
    await confirm.click();
    await page.waitForFunction(() => !!window.finishSave);
    if (reason === "timeout") {
      await page.clock.fastForward(61000);
      await expect(dialog).toContainText("Check Downloads");
      await dialog.getByRole("button", { name: "Close" }).click();
    } else await notify(page, "tool-cancelled", {});
    await expect(dialog).toHaveCount(0);
    await save.click();
    await page.evaluate(() => { window.stall = false; window.allowDownload = true; window.finishSave(); });
    await expect(confirm).toBeVisible();
    expect(await requested(page)).toHaveLength(1);
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    expect(await requested(page)).toHaveLength(2);
  });
}
