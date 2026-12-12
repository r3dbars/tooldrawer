import { test, expect, rpc } from "../fixture.mjs";

test("@mcp @widget OpenAI prefill and late globals work without an MCP handshake", async ({ page, request }) => {

  const openAI = (method, params) => rpc(request, method, params, { "User-Agent": "OpenAI-local-QA" });
  const text = "The paper kite flew above the orchard.";
  const result = await openAI("tools/call", { name: "redact", arguments: { text } });
  const { contents } = await openAI("resources/read", { uri: result._meta.ui.resourceUri });
  expect(contents[0]._meta["openai/widgetDomain"]).toBe("https://tooldrawer.app");

  await page.goto("/health");
  await page.route("**/*", async route => {
    const { pathname } = new URL(route.request().url());
    if (/^\/(art|examples)\/[a-z0-9.-]+$/.test(pathname))
      return route.fulfill({ response: await request.get(pathname) });
    return route.abort();
  });
  await page.addInitScript(toolOutput => {
    if (window !== window.top) window.openai = { toolOutput };
  }, result.structuredContent);
  await page.setContent('<iframe style="width:360px;height:780px"></iframe>');
  await page.evaluate(({ html, text }) => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    // Observe initialization but deliberately leave it unanswered.
    window.addEventListener("message", event => {
      if (event.source === frame.contentWindow && event.data?.jsonrpc === "2.0")
        window.methods.push(event.data.method);
      if (event.source === frame.contentWindow && event.data?.method === "ui/initialize") {
        const send = globals => frame.contentWindow.dispatchEvent(
          new frame.contentWindow.CustomEvent("openai:set_globals", { detail: { globals } }));
        send({ safeArea: { insets: { left: 14 } } });
        send({ safeArea: { insets: { top: 24 } } });
        send({ toolOutput: { tab: "audiobook", text: "An older invocation." } });
        send({ toolInput: { tool_id: "redact", text } });
      }
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, text });

  const app = page.frameLocator("iframe");
  const panel = app.getByRole("main");
  const methods = () => page.evaluate(() => window.methods);
  await expect.poll(methods).toContain("ui/initialize");
  await expect(panel).toHaveAttribute("data-panel", "redact");
  await expect(app.locator("body")).toHaveCSS("padding-left", "14px");
  await expect(app.locator("body")).toHaveCSS("padding-top", "24px");
  const editor = panel.getByRole("textbox");
  await expect(editor).toHaveValue(text);

  const notify = globals => panel.evaluate((main, globals) => {
    window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals } }));
  }, globals);
  await editor.fill("A local edit.");
  await notify({ toolOutput: result, theme: "dark", safeArea: { insets: { top: 32, bottom: 20 } } });
  await expect(app.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(app.locator("body")).toHaveCSS("padding-top", "32px");
  await expect(editor).toHaveValue("A local edit.");

  const voice = { text: "A second kite joined it.", voice: "af_nova" };
  await notify({ toolInput: voice, toolOutput: result.structuredContent });
  await expect(panel).toHaveAttribute("data-panel", "voice");
  await expect(panel.locator("#v-reader")).toHaveText(voice.text);
  await expect(panel.locator("#v-voiceMeta")).toContainText("Nova");
  await panel.getByRole("button", { name: "Copy text" }).click();
  await expect.poll(() => panel.evaluate(() => window.copied)).toBe(voice.text);

  const chapter = "Chapter one. A kite crossed the river.";
  await notify({ toolOutput: await openAI("tools/call", { name: "audiobook", arguments: { text: chapter } }) });
  await expect(panel).toHaveAttribute("data-panel", "audiobook");
  await expect(panel.getByRole("textbox")).toHaveValue(chapter);
  await expect(app.locator("#standaloneBar")).toBeHidden();
  expect((await methods()).filter(method => [
    "ui/notifications/initialized", "ui/update-model-context", "ui/message",
  ].includes(method))).toEqual([]);
});
