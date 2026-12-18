// A small, dependency-free MCP client for stdio servers. It speaks
// newline-delimited JSON-RPC 2.0 the way agent hosts do, and records anything
// on stdout that is not a JSON-RPC message, since that breaks real hosts.
import { spawn } from "node:child_process";

export const PROTOCOL_VERSION = "2025-06-18";

export class StdioMcpClient {
  constructor({ command, args = [], cwd, env, name = "tooldrawer-package-verify", version = "1.0.0" }) {
    this.options = { command, args, cwd, env };
    this.clientInfo = { name, version };
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutNoise = [];
    this.stderr = "";
    this.exit = null;
  }

  start() {
    const { command, args, cwd, env } = this.options;
    this.child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.exited = new Promise((resolve) => {
      this.child.on("exit", (code, signal) => {
        this.exit = { code, signal };
        for (const { reject, timer } of this.pending.values()) {
          clearTimeout(timer);
          reject(new Error(`MCP server exited (code=${code}, signal=${signal}).\nstderr:\n${this.stderr.slice(-4000)}`));
        }
        this.pending.clear();
        resolve(this.exit);
      });
    });
    this.child.on("error", (error) => {
      this.stderr += `\n[spawn error] ${error.message}`;
    });
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    let buffer = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.trim()) this.#onLine(line);
      }
    });
    return this;
  }

  #onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.stdoutNoise.push(line);
      return;
    }
    if (message?.jsonrpc !== "2.0") {
      this.stdoutNoise.push(line);
      return;
    }
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(`JSON-RPC error ${message.error.code}: ${message.error.message}`);
        error.rpc = message.error;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.id !== undefined && message.method) {
      // Server-to-client requests (roots, sampling, elicitation) are not
      // offered by this client, so decline them the way a minimal host would.
      this.#send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  }

  #send(message) {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  request(method, params, { timeoutMs = 60_000 } = {}) {
    if (this.exit) return Promise.reject(new Error(`MCP server already exited: ${JSON.stringify(this.exit)}`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms.\nstderr:\n${this.stderr.slice(-4000)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  notify(method, params) {
    this.#send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  async initialize({ timeoutMs } = {}) {
    const result = await this.request(
      "initialize",
      { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: this.clientInfo },
      { timeoutMs },
    );
    this.notify("notifications/initialized");
    return result;
  }

  async listTools() {
    const tools = [];
    let cursor;
    do {
      const page = await this.request("tools/list", cursor ? { cursor } : {});
      tools.push(...(page.tools ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  callTool(name, args, { timeoutMs = 300_000 } = {}) {
    return this.request("tools/call", { name, arguments: args }, { timeoutMs });
  }

  // Closing stdin is how hosts stop a stdio server. Reports whether it exited
  // on its own; kills it otherwise.
  async close({ timeoutMs = 5_000 } = {}) {
    if (!this.child) return { code: null, signal: null, forced: false };
    if (this.exit) return { ...this.exit, forced: false };
    this.child.stdin.end();
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const exit = await Promise.race([this.exited, timedOut]);
    clearTimeout(timer);
    if (exit) return { ...exit, forced: false };
    this.child.kill();
    return { ...(await this.exited), forced: true };
  }
}
