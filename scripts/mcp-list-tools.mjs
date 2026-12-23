#!/usr/bin/env node
// Starts a stdio MCP server, runs initialize and tools/list, and prints one
// JSON object: { server, version, protocolVersion, tools: [names] }.
//
//   node scripts/mcp-list-tools.mjs npx -y tooldrawer mcp
//
// Exit 1 if the server does not answer, or writes anything to stdout that is
// not JSON-RPC (that breaks real MCP clients).
import { StdioMcpClient } from "../tests/local-package/stdio-client.mjs";
import { refuse } from "./args.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command || command.startsWith("-")) refuse("Name the command that starts the server.", import.meta);
const client = new StdioMcpClient({ command, args, env: process.env, name: "tooldrawer-tools-list" }).start();
try {
  const init = await client.initialize({ timeoutMs: 300_000 });
  const tools = (await client.listTools()).map((tool) => tool.name);
  if (client.stdoutNoise.length) throw new Error(`Non-protocol lines on stdout:\n${client.stdoutNoise.slice(0, 5).join("\n")}`);
  console.log(JSON.stringify({ server: init.serverInfo?.name, version: init.serverInfo?.version, protocolVersion: init.protocolVersion, tools }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.close({ timeoutMs: 10_000 });
}
