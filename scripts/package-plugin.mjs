// Codex drops a server with provider-specific fields. Add those fields only
// inside the separate public review ZIP, never the installable default.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { readArgs } from "./args.mjs";

readArgs("package:plugin", `Usage: npm run package:plugin

Checks plugin/ and packs it into dist/: tooldrawer-plugin.zip, the same file as tooldrawer-portable.zip, and
tooldrawer-openai-review.zip. Uploads nothing.`);

const config = JSON.parse(readFileSync("plugin/mcp.json", "utf8"));
const server = config.mcpServers.tooldrawer;
assert.deepEqual(config.mcpServers, { tooldrawer: { type: "streamable-http", url: HOSTED_MCP_URL } });

// Limits from https://developers.openai.com/plugins/deploy/submission (checked 2026-12-18).
const plugin = JSON.parse(readFileSync("plugin/plugin.json", "utf8"));
const openai = plugin.extensions["com.openai"];
const ui = openai.interface;
assert.match(plugin.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
assert.ok(plugin.name.length <= 64);
for (const [key, max] of [["displayName", 30], ["shortDescription", 30], ["longDescription", 4000], ["developerName", 80]])
  assert.ok(ui[key]?.trim() && ui[key].length <= max, "interface." + key);
assert.ok(ui.category && ui.logo);
for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"])
  assert.equal(new URL(ui[key]).protocol, "https:", key);
assert.ok(ui.defaultPrompt.length <= 3 && ui.defaultPrompt.every(p => p.length <= 128));
const { positive, negative } = openai.review.test_cases;
assert.equal(positive.length, 5);
assert.equal(negative.length, 3);
for (const c of positive) for (const key of ["description", "prompt", "tools_triggered", "expected_behavior"]) assert.ok(c[key]?.trim(), key);
for (const c of negative) assert.ok(c.description.trim() && c.prompt.trim());
// The portal rejects these in the ZIP. They go in Review details.
assert.ok(!("test_credentials" in openai.review) && !("reviewer_instructions" in openai.review));
assert.ok(!("headers" in server));
if (!openai.review.demo_recording_url)
  console.warn("Review ZIP lacks review.demo_recording_url. Add a reviewer-accessible walkthrough before submitting.");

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
