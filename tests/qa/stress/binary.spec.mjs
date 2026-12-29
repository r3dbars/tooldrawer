import { test, expect, rpc, localMedia } from "../fixture.mjs";
import { RNNOISE_URLS } from "../rnnoise-stand-in.mjs";

test("@mcp @embedded @clean-audio without downloadFile offers a browser link and keeps the WAV local", async ({ page, request }) => {
  const tool = await rpc(request, "tools/call", { name: "clean_audio", arguments: {} });
  const { contents } = await rpc(request, "resources/read", { uri: tool._meta.ui.resourceUri });
  await page.goto("/health");
  const transfers = [];
  page.on("download", file => transfers.push(file.suggestedFilename()));
  page.on("popup", () => transfers.push("popup"));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (RNNOISE_URLS.includes(url.href)) return route.continue();
    const media = localMedia(route, { examples: true });
    if (media) return media;
    transfers.push(route.request().url());
    await route.abort();
  });
  await page.setContent('<iframe style="width:100%;height:95vh;border:0"></iframe>');
  await page.evaluate(({ html, tool }) => {
    const frame = document.querySelector("iframe");
    window.hostActions = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized") {
        event.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: tool }, "*");
      }
      if (["ui/download-file", "ui/message", "ui/update-model-context", "ui/open-link", "tools/call"].includes(method) && !params?._meta?.["tooldrawer/run-outcome"])
        window.hostActions.push(method);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "restricted", version: "1" },
        hostCapabilities: { openLinks: {}, updateModelContext: { text: {} } }, hostContext: {},
      } : { isError: true };
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, tool });

  const app = page.frameLocator("iframe");
  const panel = app.getByRole("main");
  await expect(panel).toHaveAttribute("data-panel", "clean-audio");
  await panel.getByRole("button", { name: "Try a sample" }).click();
  const save = panel.getByRole("button", { name: "Save clean WAV" });
  await expect(save).toBeVisible({ timeout: 120_000 });
  await save.click();
  const dialog = app.getByRole("dialog", { name: "Save file" });
  await expect(dialog).toContainText("This chat app can’t save files for you.");
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Download" })).toBeVisible();
  const link = dialog.getByRole("link", { name: "Open tool" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "https://tooldrawer.app/clean-audio");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /\bnoopener\b/);
  await expect(link).toHaveAttribute("rel", /\bnoreferrer\b/);
  await link.click();
  await expect(dialog.getByText(/Copy this address/)).toContainText("https://tooldrawer.app/clean-audio");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => window.hostActions)).toEqual(["ui/open-link"]);
  expect(transfers).toEqual([]);
});
