// Opens a tool on the website or in a pretend chat card, and finds the files that
// hold code loaded after a file is chosen.
import { readFileSync, readdirSync } from "node:fs";
import { expect, rpc } from "../fixture.mjs";
import { routeVideoRuntime } from "./video.mjs";

export const movie = { name: "clip.mov", mimeType: "video/quicktime", buffer: readFileSync("tests/fixtures/camera-clip.mov") };

// The files of this build that hold a check, for the website and for the panels.
export const holding = name => readdirSync("public").filter(file => /^(chunk|tool-local)-.*\.js$/.test(file)
  && new RegExp(`export\\{[^}]*\\b${name}\\b`).test(readFileSync("public/" + file, "utf8"))).map(file => "/" + file);

export async function website(page, _request, id) {
  await page.goto("/" + id);
  return page.locator(`main[data-panel="${id}"]`);
}

export async function panel(page, request, id) {
  const headers = { "User-Agent": "Claude-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  const { tools } = await rpc(request, "tools/list", {}, headers);
  const name = { transcribe: "transcribe_audio" }[id] ?? id.replaceAll("-", "_");
  expect(tools.map(tool => tool.name)).toContain(name);
  const result = await rpc(request, "tools/call", { name, arguments: {} }, headers);
  await routeVideoRuntime(page, request);
  await page.goto("/health");
  await page.setContent('<!doctype html><iframe style="width:100%;height:95vh;border:0"></iframe>');
  await page.evaluate(({ html, result }) => {
    const frame = document.querySelector("iframe");
    addEventListener("message", event => {
      const { method, params, id, jsonrpc } = event.data ?? {};
      if (event.source !== frame.contentWindow || jsonrpc !== "2.0") return;
      const post = data => frame.contentWindow.postMessage({ jsonrpc, ...data }, "*");
      if (method === "ui/notifications/initialized") post({ method: "ui/notifications/tool-result", params: result });
      if (id != null) post({ id, result: method === "ui/initialize"
        ? { protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" }, hostCapabilities: { downloadFile: {} }, hostContext: {} } : {} });
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, result });
  return page.frameLocator("iframe").locator(`main[data-panel="${id}"]`);
}
