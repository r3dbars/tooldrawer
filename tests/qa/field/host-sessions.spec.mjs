import { test, expect, rpc, localMedia } from "../fixture.mjs";

test("@mcp @privacy two chat panels and a fresh conversation keep drafts and focus separate", async ({ page, request }) => {
  const call = text => rpc(request, "tools/call", { name: "read_aloud", arguments: { text } });
  const first = await call("The ferry arrives at six.");
  const second = await call("Meet beside the ticket office.");
  const fresh = await rpc(request, "tools/call", { name: "open_tool", arguments: { tool_id: "voice" } });
  const { contents } = await rpc(request, "resources/read", { uri: first._meta.ui.resourceUri });
  await page.setViewportSize({ width: 820, height: 720 });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.abort());
  await page.setContent('<style>iframe{width:390px;height:680px;border:0}</style><iframe id="left"></iframe><iframe id="right"></iframe>');
  await page.evaluate(({ html, first, second, fresh }) => {
    const left = document.querySelector("#left"), right = document.querySelector("#right");
    const sessions = new Map([[left, first], [right, second]]);
    window.transfers = [];
    window.startFresh = () => {
      sessions.set(right, fresh);
      right.srcdoc = html;
    };
    window.addEventListener("message", event => {
      const target = [left, right].find(frame => frame.contentWindow === event.source);
      if (!target || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      if (["ui/message", "ui/update-model-context", "ui/download-file", "ui/open-link"].includes(method)) {
        window.transfers.push([target.id, method]);
      }
      if (method === "ui/notifications/initialized") {
        event.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: sessions.get(target) }, "*");
      }
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { text: {} }, downloadFile: {} },
        hostContext: { theme: sessions.get(target) === fresh ? "light" : "dark" },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    left.srcdoc = right.srcdoc = html;
  }, { html: contents[0].text, first, second, fresh });

  const left = page.frameLocator("#left"), right = page.frameLocator("#right");
  await expect(left.locator("#v-reader")).toHaveText(first.structuredContent.text);
  await expect(right.locator("#v-reader")).toHaveText(second.structuredContent.text);
  const draft = "The ferry arrives at seven.";
  await left.locator("#v-reader").click();
  const editor = left.locator("#v-editor");
  await editor.fill(draft);
  await editor.evaluate(el => el.setSelectionRange(4, 9));
  await page.evaluate(() => window.startFresh());
  await expect(right.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(right.locator("#v-reader")).toBeVisible();
  await expect(right.locator("#v-reader")).not.toContainText(/ferry|ticket office/);
  await expect(left.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(editor).toHaveValue(draft);
  await expect(editor).toBeFocused();
  expect(await editor.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([4, 9]);
  expect(await page.evaluate(() => window.transfers)).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/ferry|ticket office/);
});
