import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { qaRunHeaders } from "../../../scripts/loop/qa-run.mjs";
import { issueTicket } from "../../../src/worker/panel-ticket.js";
import { expect, rpc } from "../fixture.mjs";
import { routeVideoRuntime } from "./video.mjs";

// The CLI cache is separate from QA_MODEL_CACHE. Verify every pin before
// opening the tool, even if this input only needs part of the model.
export async function savedModels(id, dir = join(homedir(), ".cache/tooldrawer", id)) {
  const origins = JSON.parse(readFileSync(`src/tools/${id}/origins.json`));
  const files = new Map();
  for (const [name, entry] of Object.entries(origins)) {
    const repo = entry.repo ?? "onnx-community/" + name;
    const base = entry.base ?? `https://huggingface.co/${repo}/resolve/${entry.revision}/`;
    for (const [file, pin] of Object.entries(entry.files)) {
      const path = join(dir, pin.sha256 + ".bin");
      expect(statSync(path).size, file).toBe(pin.bytes);
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      expect(hash.digest("hex"), file).toBe(pin.sha256);
      files.set(base + file, { path, pin });
    }
  }
  expect(files.size).toBeGreaterThan(0);
  return files;
}

// Stream on loopback instead of sending the weights through Chrome's debugger.
export async function withModels(page, baseURL, files, run) {
  const audit = qaRunHeaders();
  const paths = new Map([...files.values()].map(f => ["/" + f.pin.sha256, f]));
  const served = new Set();
  const server = createServer((req, res) => {
    const file = paths.get(req.url);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, {
      "content-length": file.pin.bytes, "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
    });
    const stream = createReadStream(file.path);
    res.on("finish", () => served.add(file));
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy()).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    await page.context().route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === baseURL) return route.continue({ headers: { ...req.headers(), ...audit } });
      if (url.origin === origin) return route.continue();
      const file = files.get(req.url());
      if (!file || req.method() !== "GET") return route.abort();
      return route.fulfill({ status: 302, headers: {
        "access-control-allow-origin": "*", location: origin + "/" + file.pin.sha256,
      } });
    });
    await run();
    for (const file of files.values()) expect(served.has(file), file.pin.sha256).toBe(true);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export async function openPanel(page, request, id) {
  const call = (method, params = {}) => rpc(request, method, params, qaRunHeaders());
  const { resources } = await call("resources/list");
  const { contents } = await call("resources/read", { uri: resources[0].uri });
  const result = await call("tools/call", { name: "open_tool", arguments: { tool_id: id } });
  const ticket = await issueTicket("ab".repeat(32), Date.now(), "other", { audit: true, run: process.env.QA_RUN });
  const html = contents[0].text.replace("<head>", `<head><meta name="td-panel-ticket" content="${ticket}">`);
  await routeVideoRuntime(page, request);
  await page.goto("/health");
  await page.setContent('<iframe style="width:100%;height:100vh;border:0"></iframe>');
  await page.evaluate(({ html, result }) => {
    const frame = document.querySelector("iframe");
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized")
        event.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*");
      if (method === "ui/download-file") window.received = params.contents[0].resource;
      if (id == null) return;
      const reply = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Local QA", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result: reply }, "*");
    });
    frame.srcdoc = html;
  }, { html, result });
  return page.frameLocator("iframe");
}
