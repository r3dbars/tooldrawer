// Codex drops a server with provider-specific fields. Add those fields only
// inside the separate public review ZIP, never the installable default.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { HOSTED_MCP_URL } from "../src/connectors.js";

const config = JSON.parse(readFileSync("plugin/mcp.json", "utf8"));
const server = config.mcpServers.tooldrawer;
assert.deepEqual(config.mcpServers, { tooldrawer: { type: "streamable-http", url: HOSTED_MCP_URL } });

mkdirSync("dist", { recursive: true });
const temp = mkdtempSync("dist/plugin-");
try {
  const assets = ["plugin.json", "assets/tooldrawer.png"];
  for (const target of ["plugin", "openai-review"]) {
    const archive = resolve("dist", "tooldrawer-" + target + ".zip");
    const entry = target === "plugin" ? server : {
      ...server, extensions: { "com.openai": { auth: { type: "none" } } },
    };
    const contents = { ...config, mcpServers: { tooldrawer: entry } };
    writeFileSync(temp + "/mcp.json", JSON.stringify(contents, null, 2) + "\n");
    writeFileSync(archive, execFileSync("zip", ["-Xq", "-", ...assets], { cwd: "plugin" }));
    execFileSync("zip", ["-Xq", archive, "mcp.json"], { cwd: temp });
    execFileSync("unzip", ["-t", archive], { stdio: "inherit" });
    assert.deepEqual(JSON.parse(execFileSync("unzip", ["-p", archive, "mcp.json"])), contents);
    // Keep previous download paths from pointing at a stale version.
    if (target === "plugin") copyFileSync(archive, "dist/tooldrawer-portable.zip");
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
