import { workflows } from "../../src/tools/workflow-list.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { directoryIds } from "../../src/edition.js";
import { test, expect, localMedia } from "./fixture.mjs";

// The focused directory resource from /mcp/claude inside a simulated chat host
// with a typical sandbox policy: inline scripts, no eval.
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline' https://tooldrawer.app; style-src 'self' 'unsafe-inline' https://tooldrawer.app; " +
  "img-src 'self' data: blob: https://tooldrawer.app; font-src 'self' data: https://tooldrawer.app; connect-src 'self' https://tooldrawer.app; " +
  "media-src 'self' data: blob: https://tooldrawer.app; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'";

async function call(request, method, params = {}) {
  const response = await request.post("/mcp/claude", { data: { jsonrpc: "2.0", id: 1, method, params } });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

async function open(page, request) {
  const { resources: [{ uri }] } = await call(request, "resources/list");
  expect(uri).toMatch(/^ui:\/\/tooldrawer\/claude-/);
  const { contents: [resource] } = await call(request, "resources/read", { uri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route) ?? route.abort());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, policy }) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], sent: [], saves: [], heights: [] });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/notifications/size-changed") window.heights.push(params.height);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (id == null || !method) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} },
        hostContext: { theme: "light", displayMode: "inline", platform: "web", styles: { variables: { "--font-sans": "system-ui" } } },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  }, { html: resource.text, policy });
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 8000 });
  await expect.poll(() => page.evaluate(() => window.heights.length)).toBeGreaterThan(0);
  return page.frameLocator("iframe");
}

const post = (page, method, params) => page.evaluate(([method, params]) =>
  document.querySelector("iframe").contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*"), [method, params]);

test("@directory @embedded every directory tool opens from its own call without sending context", async ({ page, request }) => {
  const app = await open(page, request);
  const panel = app.getByRole("main");
  for (const id of directoryIds) {
    const tool = TOOL_REGISTRY.find(t => t.id === id);
    const flow = workflows.find(t => t.id === id);
    await test.step(id, async () => {
      const args = ["compare", "client-check", "fit-thread", "redact", "cluster"].includes(id) ? { text: "Sample draft for alex@example.org." } : {};
      await post(page, "ui/notifications/tool-input", { arguments: args });
      await post(page, "ui/notifications/tool-result", await call(request, "tools/call", { name: tool.mcpToolName, arguments: args }));
      await expect(panel).toHaveAttribute("data-panel", id);
      await expect(app.getByRole("button", { name: "Switch tool. " + (flow?.name ?? tool.label) + " is open." })).toBeVisible();
      if (args.text) await expect(panel.getByRole("textbox").first()).toHaveValue(args.text);
    });
  }
  await post(page, "ui/notifications/tool-result", await call(request, "tools/call", { name: "open_tool", arguments: { tool_id: "home" } }));
  await expect(panel).toHaveAttribute("data-panel", "home");
  await expect(panel.locator(".lib-open")).toHaveCount(directoryIds.length);
  expect(await page.evaluate(() => window.methods.filter(m => m === "ui/update-model-context" || m === "ui/message"))).toEqual([]);
});

test("@directory @host-output redact saves through the host and shares only on request", async ({ page, request }) => {
  const app = await open(page, request);
  const panel = app.getByRole("main");
  const text = "Write to alex@example.org about the invoice.";
  await post(page, "ui/notifications/tool-input", { arguments: { text } });
  await post(page, "ui/notifications/tool-result", await call(request, "tools/call", { name: "redact", arguments: { text } }));
  await expect(panel).toHaveAttribute("data-panel", "redact");
  await panel.getByRole("button", { name: "Review text", exact: true }).click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 60_000 });
  await panel.getByRole("button", { name: "Save TXT", exact: true }).click();
  expect(await page.evaluate(() => [window.saves.length, window.sent.length])).toEqual([0, 0]);
  await app.getByRole("button", { name: "Save via chat app" }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const file = await page.evaluate(() => window.saves[0]);
  expect(file.uri).toMatch(/^file:\/\/\/.+\.txt$/);
  expect(file.text).toContain("invoice");
  expect(file.text).not.toContain("alex@example.org");
  expect(await page.evaluate(() => window.sent.length)).toBe(0);
  await panel.getByRole("button", { name: "Send to chat", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
  const [sent] = await page.evaluate(() => window.sent);
  expect(sent).not.toHaveProperty("content");
  expect(JSON.stringify(sent.structuredContent)).not.toContain("alex@example.org");
});

test("@directory @host-output a workflow sample saves its CSV through the host", async ({ page, request }) => {
  const app = await open(page, request);
  const panel = app.getByRole("main");
  await post(page, "ui/notifications/tool-result", await call(request, "tools/call", { name: "clean_contacts", arguments: {} }));
  await expect(panel).toHaveAttribute("data-panel", "clean-contacts");
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 60_000 });
  await panel.getByRole("button", { name: "Save CSV", exact: true }).first().click();
  await app.getByRole("button", { name: "Save via chat app" }).click();
  await expect.poll(() => page.evaluate(() => window.saves.length)).toBe(1);
  const file = await page.evaluate(() => window.saves[0]);
  expect(file.uri).toMatch(/^file:\/\/\/.+\.csv$/);
  expect(file.text.split("\n").length).toBeGreaterThan(2);
  expect(await page.evaluate(() => window.sent.length)).toBe(0);
});

test("@directory @embedded teardown answers the host and stops accepting tool results", async ({ page, request }) => {
  const app = await open(page, request);
  const panel = app.getByRole("main");
  await post(page, "ui/notifications/tool-result", await call(request, "tools/call", { name: "extract", arguments: {} }));
  await expect(panel).toHaveAttribute("data-panel", "extract");
  const reply = await page.evaluate(() => new Promise(resolve => {
    addEventListener("message", event => event.data?.id === 77 && resolve(event.data));
    document.querySelector("iframe").contentWindow.postMessage({ jsonrpc: "2.0", id: 77, method: "ui/resource-teardown", params: {} }, "*");
  }));
  expect(reply).toEqual({ result: {}, jsonrpc: "2.0", id: 77 });
  await post(page, "ui/notifications/tool-result", await call(request, "tools/call", { name: "spreadsheet", arguments: {} }));
  await page.waitForTimeout(300);
  await expect(panel).toHaveAttribute("data-panel", "extract");
});
