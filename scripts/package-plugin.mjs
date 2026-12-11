// Keep provider metadata in the OpenAI submission, and omit the per-server
// extension for clients that enforce the Agent Plugins 1.0.0 MCP schema.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { HOSTED_MCP_URL } from "../src/connectors.js";

const config = JSON.parse(readFileSync("plugin/mcp.json", "utf8"));
const server = config.mcpServers.tooldrawer;
assert.equal(server.url, HOSTED_MCP_URL);
assert.equal(server.type, "streamable-http");
assert.deepEqual(server.extensions, { "com.openai": { auth: { type: "none" } } });

mkdirSync("dist", { recursive: true });
const temp = mkdtempSync("dist/plugin-");
try {
  const assets = ["plugin.json", "assets/tooldrawer.png"];
  for (const target of ["plugin", "portable"]) {
    const archive = resolve("dist", "tooldrawer-" + target + ".zip");
    if (target === "portable") delete server.extensions;
    writeFileSync(temp + "/mcp.json", JSON.stringify(config, null, 2) + "\n");
    writeFileSync(archive, execFileSync("zip", ["-Xq", "-", ...assets], { cwd: "plugin" }));
    execFileSync("zip", ["-Xq", archive, "mcp.json"], { cwd: temp });
    execFileSync("unzip", ["-t", archive], { stdio: "inherit" });
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
