import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkServer } from "../scripts/agent-setup/smoke.mjs";
import { BATCH, LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import pkg from "../packages/tooldrawer/package.json" with { type: "json" };
import { PROTOCOL_VERSION } from "./local-package/stdio-client.mjs";

const script = fileURLToPath(new URL("../scripts/agent-setup/smoke.mjs", import.meta.url));
const names = [...LOCAL_TOOLS, BATCH].map(tool => tool.mcpName).sort();

test("checkout MCP completes an offline cutout from another directory and cleans up", t => {
  const cwd = mkdtempSync(join(tmpdir(), "td setup "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [script], {
    cwd, encoding: "utf8", timeout: 45_000,
    env: { ...process.env, HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd, TMP: cwd, TEMP: cwd },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.server.name, "tooldrawer");
  assert.equal(report.server.version, pkg.version);
  assert.equal(report.protocolVersion, PROTOCOL_VERSION);
  assert.deepEqual(report.tools, names);
  assert.deepEqual(report.cutout, { format: "png", width: 7, height: 7, pixelsChecked: 49 });
  assert.deepEqual(readdirSync(cwd), []);
});

test("setup stops before the first task on incompatible handshake, incomplete list or unsafe schema", async () => {
  const init = {
    protocolVersion: PROTOCOL_VERSION, serverInfo: { name: "tooldrawer", version: pkg.version },
    capabilities: { tools: {} },
  };
  const tools = names.map(name => ({ name, inputSchema: { properties: { offline: { type: "boolean" } } } }));
  const client = { initialize: async () => init, listTools: async () => tools };
  await assert.rejects(checkServer({ ...client, initialize: async () => ({ ...init, capabilities: {} }) }), /tools capability/);
  await assert.rejects(checkServer({ ...client, listTools: async () => tools.filter(tool => tool.name !== "cutout") }), /cutout/);
  await assert.rejects(checkServer(client), /solidBackground/);
});
