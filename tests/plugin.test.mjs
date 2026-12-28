import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

test("the directory description and release notes name every hosted tool", async () => {
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  const { release_notes } = plugin.extensions["com.openai"].publication;
  const titles = TOOL_REGISTRY.map(tool => tool.title);
  for (const [field, copy] of Object.entries({ release_notes, longDescription: ui.longDescription })) {
    assert.deepEqual(titles.filter(title => !copy.includes(title)), [], `Missing tools in ${field}`);
  }
  assert.match(release_notes, new RegExp(`\\b${titles.length} on-device tools\\b`));
});

test("submission cases match live tool names and the ToolDrawer support route", async () => {
  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  const { review } = plugin.extensions["com.openai"];
  assert.equal(ui.supportURL, plugin.homepage + "/support");
  const { positive, negative } = review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  for (const prompt of ui.defaultPrompt) assert.ok(positive.some(example => example.prompt === prompt));
  for (const example of [...positive, ...negative]) {
    assert.ok(example.description.trim() && example.prompt.trim());
  }
  for (const example of positive) {
    const tool = TOOL_REGISTRY.find(t => t.mcpToolName === example.tools_triggered);
    assert.ok(example.expected_behavior.includes(`${tool.title} opens inline`), `a reviewer looks for "${tool.title}"`);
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
  const { DIRECTORY_LISTINGS, SETUP, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, listed } = await import("../src/connectors.js");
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
});

test("the Claude screenshot set covers exactly the tools the directory build opens", async () => {
  const { directoryIds } = await import("../src/edition.js");
  const { shotTool } = await import("../scripts/claude-review-shots.mjs");
  const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  const prompts = [...read("plugin/claude-review/prompts.md").matchAll(/^- ([a-z-]+)\.png — .+$/gm)].map(m => m[1]);
  assert.deepEqual([...new Set(prompts.map(id => shotTool(id)))].sort(), [...directoryIds].sort());
  const steps = read("scripts/capture-claude-review.mjs").match(/const STEPS = \{([\s\S]*?)\n\};/)[1];
  for (const id of prompts) assert.match(steps, new RegExp(`^  (?:async )?"?${id}"?[(:]`, "m"), id + " has a capture step");
});

test("the review capture rejects a clipped transcript typed into a visible editor", async () => {
  const { clippedReviewContent } = await import("../scripts/claude-review-shots.mjs");
  const editor = { tagName: "TEXTAREA", id: "tx-editor", classList: [], textContent: "", value: "A short note.",
    checkVisibility: () => true, clientHeight: 176, scrollHeight: 236 };
  const panel = { ownerDocument: { defaultView: { getComputedStyle: () => ({ overflowY: "auto" }) } },
    checkVisibility: () => true, clientHeight: 400, scrollHeight: 400, querySelectorAll: () => [editor] };
  assert.deepEqual(clippedReviewContent(panel), ["textarea#tx-editor 176/236"]);
  editor.checkVisibility = () => false;
  assert.deepEqual(clippedReviewContent(panel), []);
  editor.checkVisibility = () => true;
  editor.scrollHeight = editor.clientHeight;
  assert.deepEqual(clippedReviewContent(panel), []);
  Object.assign(editor, { tagName: "DIV", id: "tx-output", classList: ["result"], textContent: "A short note.", scrollHeight: 236 });
  assert.deepEqual(clippedReviewContent(panel), ["div#tx-output.result 176/236"]);
});

test("the Claude review ZIP holds 3 to 5 chosen screenshots and only their prompts", t => {
  const script = fileURLToPath(new URL("../scripts/package-claude-review.mjs", import.meta.url));
  const source = read("plugin/claude-review/prompts.md");
  const all = [...source.matchAll(/^- ([a-z-]+)\.png — .+$/gm)].map(m => m[1]);
  const cwd = mkdtempSync(join(tmpdir(), "claude-review-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  cpSync(new URL("../plugin", import.meta.url), join(cwd, "plugin"), { recursive: true });
  mkdirSync(join(cwd, "dist/claude-review"), { recursive: true });
  // Placeholder PNG headers, 1360 px wide. No real capture is needed to test packaging.
  const png = Buffer.alloc(24);
  png.write("89504e470d0a1a0a0000000d49484452", "hex");
  png.writeUInt32BE(1360, 16);
  png.writeUInt32BE(900, 20);
  for (const id of all) writeFileSync(join(cwd, "dist/claude-review", id + ".png"), png);

  const pack = (...ids) => execFileSync(process.execPath, [script, ...ids], { cwd, stdio: "pipe" });
  const zip = join(cwd, "dist/tooldrawer-claude-review.zip");
  const check = ids => {
    const files = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
    assert.deepEqual(files.sort(), [...ids.map(id => id + ".png"), "prompts.md", "tooldrawer.png"].sort());
    const packed = execFileSync("unzip", ["-p", zip, "prompts.md"], { encoding: "utf8" });
    const expected = source.split("\n").filter(line => !/^- [a-z-]+\.png/.test(line) || ids.some(id => line.startsWith(`- ${id}.png`)));
    assert.equal(packed, expected.join("\n"));
  };

  pack();
  check(["transcribe-start", "transcribe", "transcribe-edit"]);

  const fails = (ids, message) => assert.throws(() => pack(...ids), e => message.test(String(e.stderr)));
  fails(["transcribe", "transcribe-edit"], /3 to 5 screenshots/);
  fails(["voice", "cutout", "upscale"], /not in prompts\.md/);
  fails(["transcribe", "transcribe", "transcribe-edit"], /Name each tool once/);
  fails(["transcribe-start", "transcribe", "missing"], /missing is not in prompts\.md/);
  assert.equal(readFileSync(join(cwd, "plugin/claude-review/prompts.md"), "utf8"), source);
});
