import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HOSTED_MCP_URL } from "../src/connectors.js";

function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

const app = readJson("../package.json");
const plugin = readJson("../plugin/plugin.json");
const { mcpServers } = readJson("../plugin/mcp.json");
const ui = plugin.extensions["com.openai"].interface;

test("plugin identity and website match the app", () => {
  assert.equal(plugin.name, app.name);
  assert.equal(plugin.version, app.version);
  assert.equal(plugin.homepage, new URL(HOSTED_MCP_URL).origin);
  assert.equal(ui.websiteURL, plugin.homepage);
});

test("plugin exposes only the hosted MCP server without authentication", () => {
  assert.deepEqual(mcpServers, {
    [app.name]: {
      type: "streamable-http",
      url: HOSTED_MCP_URL,
      extensions: { "com.openai": { auth: { type: "none" } } },
    },
  });
});

test("logo and composer icon reference the PNG included by the packager", () => {
  const asset = "./assets/tooldrawer.png";
  assert.equal(ui.logo, asset);
  assert.equal(ui.composerIcon, asset);
  const png = readFileSync(new URL("../plugin/" + asset, import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});
