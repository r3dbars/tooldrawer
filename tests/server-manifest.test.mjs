import test from "node:test";
import assert from "node:assert/strict";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { serverCard } from "../src/worker/server-card.js";
import { readJson } from "./helpers.mjs";

const server = readJson("server.json");

test("MCP Registry manifest identifies the current ToolDrawer release", () => {
  assert.equal(server.$schema, "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
  assert.equal(server.name, "io.github.r3dbars/tooldrawer");
  assert.equal(server.version, readJson("package.json").version);
  assert.ok(server.description.trim() && server.description.length <= 100);
  for (const word of ["voiceovers", "transcripts", "audio", "background", "upscaling", "captions", "video", "speakers", "music"])
    assert.ok(server.description.includes(word), word);
});

test("MCP Registry exposes the hosted connector and local npm stdio package without credentials", () => {
  assert.equal(server.websiteUrl, new URL(HOSTED_MCP_URL).origin);
  assert.equal(new URL(server.websiteUrl).search, "", "websiteUrl must stay unlabeled so tests/server-manifest.test.mjs pins the plain address");
  assert.deepEqual(server.remotes, [{ type: "streamable-http", url: HOSTED_MCP_URL }]);
  assert.deepEqual(server.packages, [
    {
      registryType: "npm",
      identifier: "tooldrawer",
      version: server.version,
      transport: { type: "stdio" },
      packageArguments: [{ type: "positional", value: "mcp" }],
    },
  ]);
  for (const pkg of server.packages) {
    assert.equal(pkg.environmentVariables, undefined);
  }
  assert.deepEqual(serverCard.remotes, [{ type: "streamable-http", url: HOSTED_MCP_URL }]);
  assert.deepEqual(serverCard.packages, server.packages);
  assert.ok(Array.isArray(server.icons) && server.icons.length >= 4);
  assert.deepEqual(serverCard.icons, server.icons);
});

test("the site, plugins, CLI and lockfiles advertise the same version", () => {
  for (const path of ["plugin/plugin.json", "packages/tooldrawer/package.json",
    "package-lock.json", "packages/tooldrawer/package-lock.json"]) {
    const pkg = readJson(path);
    assert.equal(pkg.version, server.version, path);
    if (pkg.lockfileVersion) assert.equal(pkg.packages[""].version, server.version, path);
  }
});
