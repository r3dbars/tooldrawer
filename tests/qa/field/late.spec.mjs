import { test, expect, rpc, localMedia } from "../fixture.mjs";

test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });

test("@desktop @mcp @embedded late handshake preserves Voice edits when the result repeats input", async ({ page, request }) => {

  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route) ?? route.abort());
  await page.setContent('<body style="margin:0"><iframe style="display:block;width:100%;height:100vh;border:0"></iframe>');
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.sent = [];
    window.notify = (name, params) => frame.contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/" + name, params,
    }, "*");
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      if (method === "ui/notifications/initialized") window.initialized = true;
      if ((method === "ui/update-model-context" && !params?._meta?.["tooldrawer/run-outcome"]) || method === "ui/message") window.sent.push({ method, params });
      if (id == null) return;
      const reply = result => event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
      if (method === "ui/update-model-context" && window.dropSend) return;
      if (method === "ui/update-model-context" && window.refuseSend) {
        return event.source.postMessage({ jsonrpc: "2.0", id, error: { code: -32000, message: "Refused" } }, "*");
      }
      if (method !== "ui/initialize") return reply({});
      window.started = performance.now();
      window.connectHost = () => reply({
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "late-desktop-qa", version: "1" },
        hostCapabilities: { updateModelContext: { text: {}, structuredContent: {} } },
        hostContext: { theme: "light" },
      });
    });
    frame.srcdoc = html;
  }, contents[0].text);

  const app = page.frameLocator("iframe");
  // Hold the response beyond the widget fallback, measured from the actual request.
  await page.waitForFunction(() => performance.now() - window.started > 2700, null, { timeout: 10000 });
  await expect(app.locator("#v-reader")).toBeVisible();
  await expect(app.locator("#standaloneBar")).toBeHidden();
  await app.locator("#v-reader").click();
  const copy = app.getByRole("button", { name: "Copy text" });
  const initialText = await app.locator("#v-editor").inputValue();
  await copy.focus();
  await page.keyboard.down("Space");
  await page.evaluate(() => window.connectHost());
  await page.waitForFunction(() => window.initialized, null, { timeout: 8000 });
  const send = app.getByRole("button", { name: "Send text to chat" });
  await expect(send).toBeVisible();
  await expect(copy).toBeFocused();
  await page.keyboard.up("Space");
  await expect(copy).toHaveClass(/done/);
  expect(await copy.evaluate(() => window.copied)).toBe(initialText);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  await expect(app.locator("html")).toHaveAttribute("data-theme", "light");

  const args = { text: "The original host script.", voice: "af_nova" };
  await page.evaluate(args => window.notify("tool-input", { arguments: args }), args);
  await expect(app.locator("#v-reader")).toHaveText(args.text);
  await expect(app.locator("#v-voiceMeta")).toContainText("Nova");

  const edited = "My revised script for the recording.";
  await app.locator("#v-reader").click();
  await app.locator("#v-editor").fill(edited);
  await app.locator("#v-editor").press("Escape");
  await app.locator(".voices summary").click();
  await app.getByRole("radio", { name: /^George,/ }).click();
  await expect(app.locator("#v-reader")).toHaveText(edited);
  await expect(app.locator("#v-voiceMeta")).toContainText("George");

  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: args });
  expect(result.structuredContent).toMatchObject({ tab: "voice", ...args });
  await page.evaluate(result => {
    window.notify("tool-result", result);
    // Observe the following notification before checking for a stale overwrite.
    window.notify("host-context-changed", { theme: "dark" });
  }, result);
  await expect(app.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(app.locator("#v-reader")).toHaveText(edited);
  await expect(app.locator("#v-voiceMeta")).toContainText("George");
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  await page.evaluate(() => {
    window.refuseSend = true;
    document.querySelector("iframe").style.cssText += ";width:390px;height:420px";
  });
  await app.locator("#v-reader").click();
  await send.click();
  await expect(app.locator("#v-err")).toContainText("Couldn’t send to chat");
  await expect(app.locator("#v-err")).toBeInViewport({ ratio: 1 });
  await expect(app.locator("#v-reader")).toHaveText(edited);
  await page.clock.install();
  await page.evaluate(() => {
    window.refuseSend = false;
    window.dropSend = true;
    window.sent = [];
    // A narrow panel wraps the alert onto a second line.
    document.querySelector("iframe").style.width = "320px";
  });
  await send.click();
  await expect(send).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
  await page.clock.fastForward(15100);
  await expect(send).toBeEnabled();
  await expect(app.locator("#v-err")).toContainText("Couldn’t send to chat");
  await expect(app.locator("#v-err")).toBeInViewport({ ratio: 1 });
  await expect(app.locator("#v-reader")).toHaveText(edited);
  await page.evaluate(() => { window.dropSend = false; window.sent = []; });
  await send.click();
  await expect(app.locator("#v-err")).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.sent)).toMatchObject([{
    method: "ui/update-model-context", params: {
      content: [{ type: "text", text: expect.stringContaining("\n\n" + edited) }],
      structuredContent: { text: edited, voice: "bm_george" },
    },
  }]);

  // Same script with a different requested voice is a new invocation.
  const changed = await rpc(request, "tools/call", { name: "read_aloud", arguments: { ...args, voice: "af_bella" } });
  await page.evaluate(result => window.notify("tool-result", result), changed);
  await expect(app.locator("#v-reader")).toHaveText(args.text);
  await expect(app.locator("#v-voiceMeta")).toContainText("Bella");

  await app.getByRole("button", { name: "Restore my draft" }).click();
  await expect(app.locator("#v-reader")).toHaveText(edited);
  await expect(app.locator("#v-voiceMeta")).toContainText("George");

  // A different script with the same requested narrator must restore that narrator too.
  const next = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text: "A different script.", voice: "af_bella" } });
  await page.evaluate(result => window.notify("tool-result", result), next);
  await expect(app.locator("#v-reader")).toHaveText("A different script.");
  await expect(app.locator("#v-voiceMeta")).toContainText("Bella");

  await page.evaluate(args => window.notify("tool-input", { arguments: args }), args);
  await expect(app.locator("#v-voiceMeta")).toContainText("Nova");
  const script = { tool_id: "voice", text: "Listen for the quiet part." };
  await page.evaluate(args => window.notify("tool-input", { arguments: args }), script);
  // This call names no voice, so the card keeps the one it has.
  await expect(app.locator("#v-reader")).toHaveText(script.text);
  await expect(app.locator("#v-voiceMeta")).toContainText("Nova");
  await app.locator("#v-reader").click();
  await app.locator("#v-examples").click();
  await app.locator('[data-sample="story"]').click();
  const replay = await rpc(request, "tools/call", { name: "open_tool", arguments: script });
  await page.evaluate(result => {
    window.notify("tool-result", result);
    window.notify("host-context-changed", { theme: "light" });
  }, replay);
  await expect(app.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(app.locator("#v-reader")).toContainText("lighthouse");
});
