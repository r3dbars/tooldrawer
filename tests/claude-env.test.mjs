// A script that starts Claude Code must leave the person's own servers and connectors out, or our
// testing reaches the live site unmarked and is counted as real use.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { NO_MCP, claudeEnv } from "../scripts/claude-env.mjs";

const scripts = new URL("../scripts/", import.meta.url);

test("the shared settings name an empty list and turn account connectors off", () => {
  assert.equal(NO_MCP[0], "--strict-mcp-config");
  assert.deepEqual(JSON.parse(NO_MCP[NO_MCP.indexOf("--mcp-config") + 1]), { mcpServers: {} });
  assert.deepEqual(claudeEnv({ HOME: "/tmp/example", ENABLE_CLAUDEAI_MCP_SERVERS: "true" }), { HOME: "/tmp/example", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
});

test("every script that starts Claude Code uses them", () => {
  const starts = /(?:spawn\w*|exec\w*|run)\(\s*["']claude["'],(?!\s*\["--version"\])|\bcmd: "claude"|\["claude", \[/;
  const found = [];
  for (const name of readdirSync(scripts, { recursive: true }).filter(name => name.endsWith(".mjs"))) {
    const text = readFileSync(new URL(name, scripts), "utf8");
    if (!starts.test(text)) continue;
    found.push(name);
    // The agent trials bring their own server list and a throwaway home.
    assert.ok(/claudeEnv\(/.test(text) || /ENABLE_CLAUDEAI_MCP_SERVERS: "false"/.test(text), `${name} loads the account's connectors`);
    if (/"-p"/.test(text)) assert.ok(/NO_MCP/.test(text) || /"--strict-mcp-config", "--mcp-config"/.test(text), `${name} loads the person's servers`);
  }
  assert.ok(found.length >= 5, "found " + found.join(", "));
});
