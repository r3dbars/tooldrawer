import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { HOSTED_MCP_URL } from "../src/connectors.js";

// Chat cards post diagnostics to /api/panel-events; the Worker accepts only these origins.
const origins = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8")
  .match(/^PANEL_ORIGINS = "([^"]+)"/m)[1].split(",");
const hash = createHash("sha256").update(HOSTED_MCP_URL).digest("hex").slice(0, 32);

test("panel origins cover Claude and both ChatGPT sandboxes for the hosted MCP URL", () => {
  assert.ok(origins.includes(`https://${hash}.claudemcpcontent.com`));
  assert.ok(origins.includes("https://tooldrawer-app.web-sandbox.oaiusercontent.com"));
  // A ChatGPT connector added by URL renders its card here, observed on a physical iPhone.
  assert.ok(origins.includes(`https://mcp-endpoint-${hash}.web-sandbox.oaiusercontent.com`));
  for (const origin of origins) assert.match(origin, /^https:\/\/[a-z0-9.-]+$/);
});
