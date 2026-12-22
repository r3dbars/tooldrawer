import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { read, readJson } from "./helpers.mjs";

const app = readJson("package.json");
const plugin = readJson("plugin/plugin.json");
const { mcpServers } = readJson("plugin/mcp.json");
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

test("plugin starters and CLI examples match the submission and setup guides", async () => {
  const { CLI_COMMANDS, firstRun } = await import("../src/connectors.js");
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  const submission = read("docs/connector-submission.md");
  const readme = read("README.md");
  assert.ok(ui.shortDescription.trim() && ui.shortDescription.length <= 30);
  assert.ok(submission.includes(ui.shortDescription));
  assert.equal(ui.defaultPrompt.length, 3);
  for (const [i, tool] of ["Text to Speech", "Background Remover", "Clean Up Audio"].entries())
    assert.ok(submission.split("\n").some(row => row.startsWith("| " + tool + " ·") && row.includes(ui.defaultPrompt[i])), tool);
  for (const { cmd } of CLI_COMMANDS) assert.ok(readme.includes(cmd), cmd);
  for (const host of ["claude", "chatgpt"]) for (const tool of TOOL_REGISTRY) {
    const start = firstRun(host, tool);
    assert.ok(start.toLowerCase().includes(tool.label.toLowerCase()), tool.id);
    assert.equal(start.includes("voice memo"), tool.id === "transcribe");
  }
});

test("submission cases match live tool names and the ToolDrawer support route", async () => {
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  const { review, publication } = plugin.extensions["com.openai"];
  assert.equal(ui.supportURL, plugin.homepage + "/support");
  assert.ok(publication.release_notes.trim());
  const { positive, negative } = review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  for (const prompt of ui.defaultPrompt) assert.ok(positive.some(example => example.prompt === prompt));
  for (const example of [...positive, ...negative]) {
    assert.ok(example.description.trim() && example.prompt.trim());
  }
  for (const example of positive) {
    assert.ok(TOOL_REGISTRY.some(t => t.mcpToolName === example.tools_triggered));
    assert.ok(example.expected_behavior.trim());
  }
});

test("review cases need no account and state the expected outcome", () => {
  const { positive, negative } = plugin.extensions["com.openai"].review.test_cases;
  assert.ok(ui.developerName.trim());
  // Reviewers get no credentials: every positive case uses a built-in sample or chat text.
  for (const example of positive) assert.match(example.expected_behavior, /^No sign-in or account\./);
  for (const example of negative) assert.match(example.description, /Expected: /);
});

test("private install ZIP stays loadable in Codex and public review declares no auth", () => {
  execFileSync(process.execPath, ["scripts/package-plugin.mjs"]);
  for (const target of ["plugin", "portable", "openai-review"]) {
    const zip = "dist/tooldrawer-" + target + ".zip";
    const read = name => JSON.parse(execFileSync("unzip", ["-p", zip, name]));
    const server = { type: "streamable-http", url: HOSTED_MCP_URL };
    if (target === "openai-review") server.extensions = { "com.openai": { auth: { type: "none" } } };
    assert.deepEqual(read("plugin.json"), plugin);
    assert.deepEqual(read("mcp.json"), {
      $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
      mcpServers: { tooldrawer: server },
    });
  }
});

test("Add buttons use the custom setup until a directory listing URL is set", async () => {
  const { DIRECTORY_LISTINGS, SETUP, INVITES, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, listed } = await import("../src/connectors.js");
  const pattern = { claude: /^https:\/\/claude\.ai\/directory\/connectors\/[a-z0-9-]+$/, chatgpt: /^https:\/\/chatgpt\.com\/\S+$/ };
  for (const host of ["claude", "chatgpt"]) {
    const url = DIRECTORY_LISTINGS[host];
    if (url) assert.match(url, pattern[host]);
    const setup = SETUP[host];
    assert.equal(setup.href, url || { claude: CLAUDE_CONNECTORS_URL, chatgpt: CHATGPT_PLUGINS_URL }[host]);
    assert.equal(listed(host), Boolean(url));
    assert.ok(setup.steps.length >= 2 && setup.steps.every(Boolean), host);
    assert.ok(setup.action && setup.phone && setup.limits, host);
    assert.ok(setup.steps.at(-1).includes("ToolDrawer"), host);
  }
  assert.equal(INVITES.claude, SETUP.claude.href);
  if (DIRECTORY_LISTINGS.chatgpt) assert.equal(INVITES.chatgpt, DIRECTORY_LISTINGS.chatgpt);
});

test("the Claude screenshot set covers exactly the tools the directory build opens", async () => {
  const { directoryIds } = await import("../src/edition.js");
  const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  const prompts = [...read("plugin/claude-review/prompts.md").matchAll(/^- ([a-z-]+)\.png — .+$/gm)].map(m => m[1]);
  assert.deepEqual(prompts.toSorted(), [...directoryIds].sort());
  const steps = read("scripts/capture-claude-review.mjs").match(/const STEPS = \{([\s\S]*?)\n\};/)[1];
  for (const id of prompts) assert.match(steps, new RegExp(`^  (?:async )?"?${id}"?[(:]`, "m"), id + " has a capture step");
});
