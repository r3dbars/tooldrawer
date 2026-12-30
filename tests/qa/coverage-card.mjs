// A local MCP host. Exercise the same sample controls as the website inside
// the actual resources/read document. No signed-in client is involved.
import { expect, rpc } from "./fixture.mjs";
import { routePublic } from "../../scripts/bench/mcp-perf-serve.mjs";
import { routeVideoRuntime } from "./helpers/video.mjs";
import { issueTicket } from "../../src/worker/panel-ticket.js";
import { currentQaRun, qaRunHeaders } from "../../scripts/loop/qa-run.mjs";

export async function cardHost(page, request, tool) {
  const run = currentQaRun(), headers = qaRunHeaders(run);
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  const script = "A yellow sail crossed the quiet harbor.";
  const result = await rpc(request, "tools/call", tool === "voice"
    ? { name: "read_aloud", arguments: { text: script, voice: "af_nova" } }
    : { name: "open_tool", arguments: { tool_id: tool } }, headers);
  const ticket = await issueTicket("ab".repeat(32), Date.now(), "other", { audit: true, run });
  const html = contents[0].text.replace("<head>", '<head><meta name="td-panel-ticket" content="' + ticket + '">');
  await page.goto("/health");
  await routePublic(page);
  await routeVideoRuntime(page, request);
  await page.setContent('<style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style><iframe></iframe>');
  await page.evaluate(({ html, result }) => {
    const frame = document.querySelector("iframe");
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized") {
        event.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*");
        window.cardReady = true;
      }
      if (id == null) return;
      if (method === "ui/update-model-context" && params?._meta?.["tooldrawer/run-outcome"]) (window.outcomes ||= []).push(params);
      if (method === "ui/download-file") {
        (window.saves ||= []).push(params.contents[0].resource);
        // A test can answer a save later, after something else has happened.
        if (window.holdSave) {
          window.answerSave = result => event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
          return;
        }
      }
      const reply = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Local QA", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result: reply }, "*");
    });
    frame.srcdoc = html;
  }, { html, result });
  await page.waitForFunction(() => window.cardReady, null, { timeout: 15000 });
  await page.evaluate(result => { window.cardResult = result; }, result);
  const frame = page.frames()[1];
  await expect(frame.locator(`main[data-panel="${tool}"]`)).toBeVisible({ timeout: 15000 });
  if (tool === "voice") await expect(frame.locator("#v-reader")).toHaveText(script);
  return frame;
}

// Give an open card another ticket now, the way a chat does: with a tool result. Nothing
// has to expire first. For a live check pass `ticket`, the `_meta["tooldrawer/report"]` of a
// tools/call made with the audit headers, so the live Worker signed it.
export async function renewCard(page, { ticket, ...marks } = {}) {
  ticket ??= await issueTicket("ab".repeat(32), Date.now(), "other", marks);
  await page.evaluate(ticket => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result",
    params: { ...window.cardResult, _meta: { "tooldrawer/report": ticket } },
  }, "*"), ticket);
  return ticket;
}
