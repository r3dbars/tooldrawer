// Where graded tool lists come from: the Worker's own handler (no network), the
// local stdio server started in an empty home with no model downloads, any MCP
// URL, or a saved tools/list reply.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { qaRunUrl } from "../loop/qa-run.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ACCEPT = "application/json, text/event-stream";

export async function hostedTools(endpoint) {
  const { default: worker } = await import(path.join(ROOT, "src/worker/index.js"));
  const res = await worker.fetch(new Request("https://tooldrawer.app" + endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  return JSON.parse(await res.text()).result.tools;
}

export async function urlTools(url) {
  // Our own server counts its calls, so a grading run says that it is a test.
  if (/(^|\.)tooldrawer\.app$/.test(new URL(url).hostname)) url = qaRunUrl(url);
  const post = (body, headers = {}) => fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT, "mcp-protocol-version": "2025-06-18", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tool-grader", version: "1" } } });
  const session = init.headers.get("mcp-session-id");
  const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, session ? { "mcp-session-id": session } : {});
  const text = await res.text();
  const json = text.trim().startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5));
  return json.result.tools;
}

export async function fileTools(file) {
  const json = JSON.parse(await readFile(file, "utf8"));
  const tools = json.result?.tools ?? json.tools ?? json;
  if (!Array.isArray(tools)) throw new Error(`${file} has no tools array`);
  return tools;
}

// Every hosted call, listed or not. tools/list stops at the direct-list cap;
// a tool past it still answers by name, so its description is graded from this.
export async function allHostedTools() {
  const { ALL_TOOLS } = await import("../../src/worker/mcp.js");
  return ALL_TOOLS;
}

// Start `tooldrawer mcp` the way a registry inspects it and read tools/list over stdio.
export async function localTools() {
  const home = await mkdtemp(path.join(os.tmpdir(), "tool-grade-"));
  const child = spawn(process.execPath, [path.join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs"), "mcp"], {
    env: { ...process.env, HOME: home, USERPROFILE: home, TOOLDRAWER_CACHE_DIR: path.join(home, "cache"), TOOLDRAWER_DIAGNOSTICS: "0", DO_NOT_TRACK: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        waiting.get(msg.id)?.(msg);
      } catch { /* ignore non-JSON noise */ }
    }
  });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const request = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`local MCP server did not answer ${method}: ${stderr.slice(-400)}`)), 20000);
    waiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  try {
    await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tool-grader", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const reply = await request(2, "tools/list");
    if (reply.error) throw new Error("tools/list failed: " + JSON.stringify(reply.error));
    return reply.result.tools;
  } finally {
    child.kill();
    await rm(home, { recursive: true, force: true });
  }
}

export const SERVERS = {
  "/mcp": () => hostedTools("/mcp"),
  "/mcp/claude": () => hostedTools("/mcp/claude"),
  all: () => allHostedTools(),
  local: () => localTools(),
};
