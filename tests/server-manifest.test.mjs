import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HOSTED_MCP_URL } from "../src/connectors.js";

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const server = readJson("../server.json");

test("MCP Registry manifest identifies the current ToolDrawer release", () => {
  assert.equal(server.$schema, "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
  assert.equal(server.name, "io.github.r3dbars/tooldrawer");
  assert.equal(server.version, readJson("../package.json").version);
  assert.ok(server.description.trim() && server.description.length <= 100);
});

test("MCP Registry exposes only the hosted connector without credentials", () => {
  assert.equal(server.websiteUrl, new URL(HOSTED_MCP_URL).origin);
  assert.deepEqual(server.remotes, [{ type: "streamable-http", url: HOSTED_MCP_URL }]);
  assert.equal(server.packages, undefined);
});
