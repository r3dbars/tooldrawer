#!/usr/bin/env node
// Adds ToolDrawer to every MCP client CLI installed on this machine, exactly as
// src/client-setup.js tells people to, then lists the tools each server offers.
//
// Every client runs with a throwaway HOME and config directory, so your own
// editor and agent settings are never read or changed. The scratch folder is
// removed at the end.
//
//   node scripts/verify-client-configs.mjs [--json] [--keep]
//
// Clients without a CLI here are reported as "not installed". Exit 1 if any
// installed client fails. Needs the network: the remote server is
// https://tooldrawer.app/mcp with the audit mark, so these calls stay out of
// adoption counts, and the local one is the published npm package. The remote
// must list the calls in this checkout's catalog. The local one must list what
// `tooldrawer list` prints for the published version, which can differ from
// this checkout before a publish.
//
// Gemini CLI and OpenClaw install from npm. To include them without touching
// your setup, install them in a scratch folder and put its node_modules/.bin on PATH.
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { HOSTED_MCP_URL, LOCAL_NAME, LOCAL_PREFETCH, REMOTE_NAME } from "../src/connectors.js";
import { clientSetup } from "../src/client-setup.js";
import { hostedMcpOmits } from "../src/edition.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { StdioMcpClient } from "../tests/local-package/stdio-client.mjs";

const { values: options } = parseArgs({ options: { json: { type: "boolean" }, keep: { type: "boolean" } } });
const AUDIT_URL = HOSTED_MCP_URL + "?td_probe=audit";
const audited = (text) => text.replaceAll(HOSTED_MCP_URL, AUDIT_URL);
const hostedCalls = () => [...new Set([
  ...TOOLS_CATALOG.filter((tool) => tool.status === "live" && !hostedMcpOmits.includes(tool.id)).map((tool) => tool.mcpToolName),
  "find_tool", "open_tool",
])];

function run(command, args, { env, cwd, timeoutMs = 240_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", stdout = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (chunk) => { out += chunk; stdout += chunk; });
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("error", (error) => resolve({ code: -1, out: String(error.message), stdout }));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, stdout });
    });
  });
}

// Shell-style split for the catalog's commands, which only use plain words.
const words = (command) => audited(command).split(" ");
async function addBoth(id, options) {
  const setup = clientSetup(id);
  for (const side of ["remote", "local"]) {
    if (!setup[side]) continue;
    const [bin, ...args] = words(setup[side].command);
    const added = await run(bin, args, options);
    if (added.code !== 0) throw new Error(`${setup[side].command}\n${added.out}`);
  }
  return setup;
}
// The published version and its own list of MCP names.
async function publishedPackage(home) {
  const [bin, ...args] = words(LOCAL_PREFETCH.replace(/ --version$/, " list --json"));
  const listed = await run(bin, args, { env: { ...process.env, HOME: home }, cwd: home });
  const json = JSON.parse(listed.stdout);
  return { version: json.version, names: json.tools.map((tool) => tool.mcpName) };
}
const difference = (got, want) => [
  ...want.filter((name) => !got.includes(name)).map((name) => `missing ${name}`),
  ...got.filter((name) => !want.includes(name)).map((name) => `unexpected ${name}`),
];

async function version(bin) {
  const result = await run(bin, ["--version"], { env: process.env });
  return result.code === 0 ? result.out.trim().split("\n")[0] : null;
}

async function remoteTools(url) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  const post = async (body) => {
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    const json = text.trimStart().startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").find((line) => line.startsWith("data:")).slice(5));
    if (json.error) throw new Error(json.error.message);
    return json.result;
  };
  await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tooldrawer-config-check", version: "1.0.0" } } });
  return (await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })).tools.map((tool) => tool.name);
}

async function localTools({ command, args }, env) {
  const client = new StdioMcpClient({ command, args, env, name: "tooldrawer-config-check" }).start();
  try {
    await client.initialize({ timeoutMs: 180_000 });
    return (await client.listTools()).map((tool) => tool.name);
  } finally {
    await client.close();
  }
}

async function toolsFor(entry, env) {
  if (entry.url) return remoteTools(entry.url);
  return localTools(entry, env);
}

// Each runner adds both servers, reads back what the client wrote and returns
// { [name]: { entry, tools, clientSays } }.
const RUNNERS = {
  async "claude-code"(home) {
    const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude") };
    const results = {};
    await addBoth("claude-code", { env, cwd: home });
    const list = await run("claude", ["mcp", "list"], { env, cwd: home });
    const written = JSON.parse(await readFile(path.join(home, ".claude", ".claude.json"), "utf8")).mcpServers;
    for (const name of [REMOTE_NAME, LOCAL_NAME]) {
      const line = list.out.split("\n").find((row) => row.startsWith(name + ":")) ?? "";
      results[name] = { entry: written[name], clientSays: line.trim(), tools: await toolsFor(written[name], env) };
    }
    return results;
  },
  async codex(home) {
    const env = { ...process.env, HOME: home, CODEX_HOME: path.join(home, ".codex") };
    await mkdir(env.CODEX_HOME, { recursive: true });
    const setup = await addBoth("codex", { env, cwd: home });
    const toml = await readFile(path.join(env.CODEX_HOME, "config.toml"), "utf8");
    for (const side of ["remote", "local"]) {
      if (!toml.includes(audited(setup[side].toml))) throw new Error(`config.toml does not contain the documented block:\n${setup[side].toml}\n---\n${toml}`);
    }
    const results = {};
    for (const name of [REMOTE_NAME, LOCAL_NAME]) {
      const got = await run("codex", ["mcp", "get", name, "--json"], { env, cwd: home });
      const parsed = JSON.parse(got.out.slice(got.out.indexOf("{")));
      const transport = parsed.transport ?? parsed;
      const entry = transport.url ? { url: transport.url } : { command: transport.command, args: transport.args };
      results[name] = { entry, clientSays: `enabled: ${parsed.enabled}`, tools: await toolsFor(entry, env) };
    }
    return results;
  },
  async "cursor-agent"(home) {
    const env = { ...process.env, HOME: home };
    const setup = clientSetup("cursor");
    await mkdir(path.join(home, ".cursor"), { recursive: true });
    const config = JSON.parse(audited(JSON.stringify({ mcpServers: { ...setup.remote.config.mcpServers, ...setup.local.config.mcpServers } })));
    await writeFile(path.join(home, ".cursor", "mcp.json"), JSON.stringify(config, null, 2));
    const results = {};
    for (const name of [REMOTE_NAME, LOCAL_NAME]) {
      // Approval is per server, the same as the prompt Cursor shows in the app.
      await run("cursor-agent", ["mcp", "enable", name], { env, cwd: home });
      const listed = await run("cursor-agent", ["mcp", "list-tools", name], { env, cwd: home });
      const tools = [...listed.out.matchAll(/^- (\w+) \(/gm)].map((match) => match[1]);
      results[name] = { entry: config.mcpServers[name], clientSays: listed.out.split("\n")[0].trim(), tools };
    }
    return results;
  },
  async gemini(home) {
    // Gemini connects to servers only in a trusted folder.
    const env = { ...process.env, HOME: home, GEMINI_CLI_TRUST_WORKSPACE: "true" };
    await addBoth("gemini", { env, cwd: home });
    const list = await run("gemini", ["mcp", "list"], { env, cwd: home });
    const written = JSON.parse(await readFile(path.join(home, ".gemini", "settings.json"), "utf8")).mcpServers;
    const results = {};
    for (const name of [REMOTE_NAME, LOCAL_NAME]) {
      const clientSays = (list.out.split("\n").find((row) => row.includes(name + ":")) ?? "").trim();
      if (!/\bConnected\b/.test(clientSays)) throw new Error(`gemini mcp list: ${clientSays || list.out}`);
      results[name] = { entry: written[name], clientSays, tools: await toolsFor(written[name], env) };
    }
    return results;
  },
  async openclaw(home) {
    const env = { ...process.env, HOME: home };
    await addBoth("openclaw", { env, cwd: home });
    const written = JSON.parse(await readFile(path.join(home, ".openclaw", "openclaw.json"), "utf8")).mcp.servers[LOCAL_NAME];
    const probe = await run("openclaw", ["mcp", "probe"], { env, cwd: home });
    if (probe.code !== 0) throw new Error(`openclaw mcp probe\n${probe.out}`);
    return { [LOCAL_NAME]: { entry: written, clientSays: (probe.out.split("\n").find((row) => row.includes(LOCAL_NAME)) ?? "").trim(), tools: await toolsFor(written, env) } };
  },
};
const BINARIES = { "claude-code": "claude", codex: "codex", "cursor-agent": "cursor-agent", gemini: "gemini", openclaw: "openclaw" };

const scratch = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-clients-"));
process.env.TOOLDRAWER_DIAGNOSTICS = "0";
process.env.npm_config_cache = path.join(scratch, "npm-cache");
process.env.npm_config_prefix = path.join(scratch, "npm-prefix"); // hides a global tooldrawer
await mkdir(path.join(process.env.npm_config_prefix, "lib"), { recursive: true });
const report = { checked: new Date().toISOString(), platform: `${process.platform}-${process.arch}`, hostedUrl: HOSTED_MCP_URL, clients: [] };
let failed = false;
try {
  // Also fills the npm cache the clients share, as the documented first line does.
  const published = await publishedPackage(scratch);
  report.published = published.version;
  const expected = { [REMOTE_NAME]: hostedCalls(), [LOCAL_NAME]: published.names };
  for (const [id, runner] of Object.entries(RUNNERS)) {
    const bin = BINARIES[id];
    const clientVersion = await version(bin);
    if (!clientVersion) {
      report.clients.push({ id, status: "not installed" });
      continue;
    }
    const home = path.join(scratch, id);
    await mkdir(home, { recursive: true });
    // Some clients pass servers a trimmed environment, so npx looks in HOME for its cache.
    await symlink(process.env.npm_config_cache, path.join(home, ".npm"));
    try {
      const servers = await runner(home);
      const problems = Object.entries(servers).flatMap(([name, server]) =>
        difference(server.tools, expected[name]).map((problem) => `${name}: ${problem}`));
      const status = problems.length ? "fail" : "pass";
      if (problems.length) failed = true;
      report.clients.push({ id, version: clientVersion, status, problems, servers: Object.fromEntries(Object.entries(servers).map(([name, value]) => [name, { entry: value.entry, clientSays: value.clientSays, toolCount: value.tools.length, tools: value.tools }])) });
    } catch (error) {
      failed = true;
      report.clients.push({ id, version: clientVersion, status: "fail", problems: [error.message] });
    }
  }
} finally {
  if (!options.keep) await rm(scratch, { recursive: true, force: true });
}

if (options.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`MCP client configs on ${report.platform}, ${report.checked}, tooldrawer ${report.published}`);
  for (const client of report.clients) {
    if (client.status === "not installed") {
      console.log(`- ${client.id}: not installed`);
      continue;
    }
    console.log(`- ${client.id} ${client.version}: ${client.status}`);
    for (const [name, server] of Object.entries(client.servers ?? {})) {
      console.log(`    ${name} ${JSON.stringify(server.entry)} → ${server.toolCount} tools · ${server.clientSays}`);
    }
    for (const problem of client.problems ?? []) console.log(`    ✗ ${problem}`);
  }
}
process.exit(failed ? 1 : 0);
