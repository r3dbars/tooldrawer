import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { websiteApps } from "../src/website.js";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { copyText, idFromHash, moveIndex } from "../public/install/logic.js";
import { AGENT_COMMANDS, CHATGPT_PLUGINS_URL, CLAUDE_CONNECTORS_URL, FILE_PRIVACY, HOSTED_MCP_URL, SETUP } from "../src/connectors.js";

const PUBLIC = new URL("../public/", import.meta.url);
const read = (path) => readFileSync(new URL(path, PUBLIC), "utf8");
const html = read("install.html");
const js = read("install/install.js");
const logic = read("install/logic.js");
const css = read("install/install.css");

const decode = (text) =>
  text
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
const pre = (id) => {
  const match = html.match(new RegExp(`<pre id="${id}">([\\s\\S]*?)</pre>`));
  assert.ok(match, `missing <pre id="${id}">`);
  return copyText(decode(match[1]));
};

// Directories that link back to the site need this page to link to them.
const GLAMA_LISTING_URL = "https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer";
const MCP_REGISTRY_URL = "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.r3dbars%2Ftooldrawer/versions/latest";

// Published release these commands were run against on December 18, 2026.
const RELEASE = "0.6.0";
// `npx -y tooldrawer@0.6.0 list --json` on that date.
const PUBLISHED_TOOLS = [
  { mcpName: "speak", cliName: "speak" },
  { mcpName: "transcribe", cliName: "transcribe" },
  { mcpName: "cutout", cliName: "cutout" },
  { mcpName: "clean_audio", cliName: "clean-audio" },
  { mcpName: "upscale", cliName: "upscale" },
  { mcpName: "ocr", cliName: "ocr" },
  { mcpName: "redact", cliName: "redact" },
  { mcpName: "youtube_transcript", cliName: "youtube" },
  { mcpName: "convert_image", cliName: "convert-image" },
  { mcpName: "image_info", cliName: "image-info" },
];
const CLIENTS = ["claude-code", "claude-desktop", "codex", "gemini", "vscode", "cursor", "windsurf", "openclaw", "cli"];
const STDIO = { command: "npx", args: ["-y", "tooldrawer", "mcp"] };
const COMMANDS = {
  "cmd-claude-code": "claude mcp add --scope user tooldrawer-local -- npx -y tooldrawer mcp",
  "cmd-codex": "codex mcp add tooldrawer-local -- npx -y tooldrawer mcp",
  "cmd-gemini": "gemini mcp add -s user tooldrawer-local npx -y tooldrawer mcp",
  "cmd-openclaw": `openclaw mcp add tooldrawer-local --command npx --arg -y --arg tooldrawer --arg mcp --connect-timeout 60`,
  "cmd-cli": 'npx -y tooldrawer youtube --paste "0:00 The train arrives at nine." --format text',
  "cmd-stdio": "npx -y tooldrawer mcp",
};

test("install page is a complete, standalone document", () => {
  assert.match(html, /^<!doctype html>\n<html lang="en">/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /<title>[^<]{10,70}<\/title>/);
  assert.match(html, /<meta name="description" content="[^"]{50,200}">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/tooldrawer\.app\/install">/);
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, [...new Set(ids)], "ids are unique");
});

test("install page declares a strict CSP and keeps all code out of the markup", () => {
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  assert.ok(csp, "CSP meta tag");
  const directives = Object.fromEntries(csp.split(";").map((part) => part.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(directives["default-src"], ["'none'"]);
  for (const name of ["script-src", "style-src", "font-src", "img-src"]) assert.deepEqual(directives[name], ["'self'"], name);
  assert.deepEqual(directives["base-uri"], ["'none'"]);
  assert.deepEqual(directives["form-action"], ["'none'"]);
  assert.doesNotMatch(csp, /unsafe|data:|blob:|https?:/);

  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(attrs, /\ssrc="\/install\/[\w-]+\.js"/, "script loads from /install/");
    assert.equal(body.trim(), "", "no inline script");
  }
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html, /javascript:/i);
  for (const source of [js, logic]) {
    assert.doesNotMatch(source, /\beval\(|new Function|innerHTML|outerHTML|insertAdjacentHTML|document\.write|setAttribute\("style"|\.style\./);
  }
});

test("every asset is local and exists", () => {
  const refs = [...html.matchAll(/<(?:link|script|img)\b[^>]*?\s(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (ref.startsWith("https://tooldrawer.app/")) continue; // canonical
    assert.match(ref, /^\/[\w./-]+$/, `${ref} is a same-origin path`);
    assert.ok(existsSync(new URL(ref.slice(1), PUBLIC)), `${ref} exists in public/`);
  }
  assert.ok(refs.includes("/install/install.css") && refs.includes("/install/install.js"));
  for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]+)/g)) {
    assert.match(url, /^\/[\w./-]+$/, `${url} is same-origin`);
    assert.ok(existsSync(new URL(url.slice(1), PUBLIC)), `${url} exists in public/`);
  }
  assert.doesNotMatch(css, /@import/);
  for (const [, from] of js.matchAll(/from\s+"([^"]+)"/g)) {
    assert.match(from, /^\.\/[\w-]+\.js$/);
    assert.ok(existsSync(new URL("install/" + from.slice(2), PUBLIC)), `${from} exists`);
  }
  // Outbound links only, never resources: the listings (Glama, the MCP Registry, npm)
  // and the two chat apps' connector settings.
  const outbound = [GLAMA_LISTING_URL, MCP_REGISTRY_URL, "https://www.npmjs.com/package/tooldrawer", CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL];
  for (const [, href] of html.matchAll(/<a\b[^>]*\shref="(https?:[^"]+)"/g)) assert.ok(outbound.includes(decode(href)), href);
});

test("all nine clients have a tab and a panel, in order", () => {
  const tabs = [...html.matchAll(/role="tab" id="tab-([\w-]+)" aria-controls="([\w-]+)"/g)];
  assert.deepEqual(tabs.map((m) => m[1]), CLIENTS);
  assert.deepEqual(tabs.map((m) => m[2]), CLIENTS);
  assert.match(html, /<div class="tabs" role="tablist" aria-label="[^"]+" hidden>/, "tabs stay hidden until the script runs");
  const panels = [...html.matchAll(/<section class="panel" id="([\w-]+)" data-client="[^"]+" aria-labelledby="(h-[\w-]+)">/g)];
  assert.deepEqual(panels.map((m) => m[1]), CLIENTS);
  for (const [, id, heading] of panels) {
    assert.equal(heading, "h-" + id);
    assert.match(html, new RegExp(`<h3 id="${heading}">`));
  }
  for (const [, attrs] of html.matchAll(/<button\b([^>]*)>/g)) assert.match(attrs, /type="button"/);
  assert.match(html, /<p id="copy-status" class="sr-only" role="status" aria-live="polite"><\/p>/);
});

test("terminal commands match the verified setup", () => {
  for (const [id, command] of Object.entries(COMMANDS)) assert.equal(pre(id), command, id);
  assert.doesNotMatch(html, /tooldrawer@\d/, "commands follow the latest release");
});

test("editor config files register the same stdio server", () => {
  const vscode = JSON.parse(pre("cmd-vscode"));
  assert.deepEqual(Object.keys(vscode), ["mcpServers"]);
  assert.deepEqual(vscode.mcpServers["tooldrawer-local"], { type: "stdio", ...STDIO, tools: ["*"] });
  for (const id of ["cmd-cursor", "cmd-windsurf", "cmd-claude-desktop"]) {
    const config = JSON.parse(pre(id));
    assert.deepEqual(config, { mcpServers: { "tooldrawer-local": STDIO } }, id);
  }
  assert.match(html, /~\/\.copilot\/mcp-config\.json/);
  assert.match(html, /~\/\.cursor\/mcp\.json/);
  assert.match(html, /~\/\.config\/devin\/mcp_config\.json/);
});

test("first results use the homepage tools and say what to expect", () => {
  assert.ok(html.includes("[00:00] The train arrives at nine."));
  assert.match(pre("ask-speak"), /hello\.wav/);
  assert.match(html, /Image Upscaler<\/th><td><code>upscale<\/code>/);
});

test("all six homepage tools have CLI and stdio commands in the checkout", () => {
  const rows = [...html.matchAll(/<tr><th scope="row">([^<]+)<\/th>/g)];
  assert.deepEqual(rows.map(m => m[1]), Object.values(websiteApps));
  assert.deepEqual(LOCAL_TOOLS.slice(0, rows.length).map(t => t.title), Object.values(websiteApps));
  for (const id of Object.keys(websiteApps)) {
    const cli = id === "voice" ? "speak" : id;
    const local = LOCAL_TOOLS.find(t => t.cliName === cli);
    assert.equal(local?.mcpName, id === "youtube" ? "youtube_transcript" : cli.replaceAll("-", "_"));
  }
});

test("release and tool list match the published package", () => {
  assert.match(html, new RegExp(`tooldrawer ${RELEASE.replace(/\./g, "\\.")}`));
  const rows = [...html.replace(/<wbr>/g, "").matchAll(/<tr><th scope="row">[^<]+<\/th><td><code>([\w-]+)<\/code><\/td><td><code>([\w-]+)<\/code><\/td>/g)];
  assert.deepEqual(
    rows.map((m) => [m[1], m[2]]),
    PUBLISHED_TOOLS.filter(t => ["speak", "transcribe", "cutout", "clean-audio", "upscale", "youtube"].includes(t.cliName))
      .map((tool) => [tool.mcpName, tool.cliName])
  );
  // The checkout may hold tools newer than the release, never fewer or renamed ones.
  for (const tool of PUBLISHED_TOOLS) {
    const local = LOCAL_TOOLS.find((entry) => entry.mcpName === tool.mcpName);
    assert.ok(local, `${tool.mcpName} is still in the catalog`);
    assert.equal(local.cliName, tool.cliName);
  }
  assert.match(html, /ten local tools/i);
});

test("tab keys wrap and jump like a native tab list", () => {
  assert.equal(moveIndex("ArrowRight", 0, 8), 1);
  assert.equal(moveIndex("ArrowRight", 7, 8), 0);
  assert.equal(moveIndex("ArrowLeft", 0, 8), 7);
  assert.equal(moveIndex("ArrowDown", 3, 8), 4);
  assert.equal(moveIndex("ArrowUp", 3, 8), 2);
  assert.equal(moveIndex("Home", 5, 8), 0);
  assert.equal(moveIndex("End", 2, 8), 7);
  assert.equal(moveIndex("Enter", 2, 8), -1);
  assert.equal(moveIndex("ArrowRight", 0, 0), -1);
});

test("a hash or saved choice opens only a known client", () => {
  assert.equal(idFromHash("#codex", CLIENTS), "codex");
  assert.equal(idFromHash("cursor", CLIENTS), "cursor");
  assert.equal(idFromHash("#step-2", CLIENTS), null);
  assert.equal(idFromHash("", CLIENTS), null);
  assert.equal(idFromHash(null, CLIENTS), null);
  assert.equal(idFromHash("#__proto__", CLIENTS), null);
});

test("Copy places exactly the shown command on the clipboard", () => {
  assert.equal(copyText("npx -y tooldrawer mcp\n"), "npx -y tooldrawer mcp");
  assert.equal(copyText("\n{\r\n  \"a\": 1\r\n}\n  "), '{\n  "a": 1\n}');
  assert.equal(copyText('  "indented": true'), '  "indented": true');
});

test("Claude and ChatGPT visitors find their own next steps and the privacy rule", () => {
  // The jump sits in the intro, before any coding-agent setup.
  const jump = html.indexOf('href="#chat-apps"');
  assert.ok(jump > 0 && jump < html.indexOf('id="setup"'), "intro links to the chat-app section");
  const section = html.split('<section class="step" id="chat-apps"')[1]?.split("</section>")[0];
  assert.ok(section, "chat-app section");
  const text = decode(section).replace(/\s+/g, " ");
  assert.equal(pre("mcp-url"), HOSTED_MCP_URL);
  const hrefs = [...section.matchAll(/href="([^"]+)"/g)].map((m) => decode(m[1]));
  assert.deepEqual(hrefs, [CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL]);
  for (const name of ["Claude on desktop, web and iPhone", "ChatGPT on the web and iPhone"]) assert.match(text, new RegExp(name));
  // Each step matches the site's own setup copy, so the two never drift apart.
  assert.ok(text.includes(SETUP.claude.steps[1]), "Claude auth step");
  assert.ok(text.includes(SETUP.claude.steps[2]), "Claude chat step");
  assert.ok(text.includes(SETUP.claude.phone), "Claude phone note");
  assert.ok(text.includes(SETUP.chatgpt.steps[1]), "ChatGPT URL step");
  assert.ok(text.includes(SETUP.chatgpt.steps[2]), "ChatGPT chat step");
  assert.ok(text.includes(SETUP.chatgpt.phone), "ChatGPT phone note");
  assert.ok(text.includes(FILE_PRIVACY), "privacy rule");
});

test("the site's coding-agent commands are the ones verified here", () => {
  assert.deepEqual(
    AGENT_COMMANDS.map((c) => [c.id, c.cmd]),
    [["claude-code", COMMANDS["cmd-claude-code"]], ["codex", COMMANDS["cmd-codex"]], ["gemini", COMMANDS["cmd-gemini"]], ["stdio", COMMANDS["cmd-stdio"]]]
  );
  for (const host of ["claude", "chatgpt"]) {
    assert.equal(SETUP[host].steps.length, 3, host);
    assert.match(SETUP[host].phone, /^On a phone, /, host);
  }
});

test("the footer says where ToolDrawer is listed, after setup", () => {
  const foot = html.match(/<footer class="foot">([\s\S]*?)<\/footer>/)?.[1];
  assert.ok(foot, "footer");
  assert.match(decode(foot), /Listed on Glama, the MCP Registry and npm/);
  for (const url of [GLAMA_LISTING_URL, MCP_REGISTRY_URL]) assert.ok(foot.includes(`href="${url}"`), url);
  assert.ok(html.indexOf("Listed on") > html.indexOf('id="chat-apps"'), "below every setup step");
});
