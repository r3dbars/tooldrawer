import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { websiteApps } from "../src/website.js";
import { runCli } from "../packages/tooldrawer/src/cli.mjs";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { encodeWav } from "../packages/tooldrawer/src/shared/encode-wav.js";
import { copyText, idFromHash, moveIndex } from "../public/install/logic.js";
import { CLIENT_SETUP, clientSetup } from "../src/client-setup.js";
import { FIRST_DOWNLOAD, SETUP_PROMPT } from "../src/setup-prompt.js";
import { shareImageAlt } from "../src/brand.js";
import { INSTALL_LEDE, INSTALL_TOOLS, NOT_ON_NPM, installMarkdown } from "../src/worker/install-md.js";
import worker from "../src/worker/index.js";
import { AGENT_COMMANDS, CHATGPT_PLUGINS_URL, CLAUDE_CONNECTORS_URL, FILE_PRIVACY, HOSTED_MCP_URL, LOCAL_MCP_COMMAND, LOCAL_NPX, LOCAL_PREFETCH, LOCAL_STDIO, SETUP, firstRun } from "../src/connectors.js";
import { read, readJson } from "./helpers.mjs";

const PUBLIC = new URL("../public/", import.meta.url);
const html = read("public/install.html");
const js = read("public/install/install.js");
const logic = read("public/install/logic.js");
const css = read("public/install/install.css");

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

const ROUTES = ["chatgpt", "claude", "agents"];
const CLIENTS = ["any", "claude-code", "codex", "cursor", "vscode", "gemini", "claude-desktop", "windsurf", "openclaw", "stdio", "terminal"];
const STDIO = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };
// One copy runs both lines: the download, then the client's own add command.
const cli = (id) => LOCAL_PREFETCH + "\n" + clientSetup(id).local.command;
const COMMANDS = {
  "cmd-claude-code": cli("claude-code"),
  "cmd-codex": cli("codex"),
  "cmd-gemini": cli("gemini"),
  "cmd-openclaw": cli("openclaw"),
  "cmd-stdio": LOCAL_MCP_COMMAND,
  "prefetch-claude-desktop": LOCAL_PREFETCH,
  "prefetch-windsurf": LOCAL_PREFETCH,
  "setup-prompt": SETUP_PROMPT,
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
  const refs = [...html.matchAll(/<(?:link|script|img)\b[^>]*?\s(?:href|src)="([^"]+)"/g)].map((m) => m[1].replace(/\?v=\d+$/, ""));
  for (const ref of refs) {
    if (ref.startsWith("https://tooldrawer.app/")) continue; // canonical
    if (ref === "/install.md") continue; // written by the Worker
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
  // the two chat apps' connector settings, the one-click editor buttons and the code link in the header.
  const outbound = [readJson("server.json").repository.url, GLAMA_LISTING_URL, MCP_REGISTRY_URL, "https://www.npmjs.com/package/tooldrawer", CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL,
    clientSetup("cursor").local.links.web, clientSetup("vscode").local.links.web];
  for (const [, href] of html.matchAll(/<a\b[^>]*\shref="(https?:[^"]+)"/g)) assert.ok(outbound.includes(decode(href)), href);
});

test("three setup tabs and an agent picker lead to matching instructions", () => {
  const tabs = [...html.matchAll(/role="tab" id="tab-([\w-]+)" aria-controls="([\w-]+)"/g)];
  assert.deepEqual(tabs.map((m) => m[1]), ROUTES);
  assert.deepEqual(tabs.map((m) => m[2]), ROUTES);
  assert.match(html, /<div class="tabs" role="tablist" aria-label="[^"]+" hidden>/, "tabs stay hidden until the script runs");
  for (const id of ROUTES) assert.ok(html.includes('<section id="' + id + '"'));
  assert.deepEqual([...html.matchAll(/<option value="([\w-]+)"/g)].map(m => m[1]), CLIENTS);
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
  const { note } = clientSetup("claude-code").local;
  assert.ok(decode(html).includes(note));
  assert.ok(installMarkdown("https://example.com").includes(note));
  assert.ok(read("docs/agent-cli.md").replaceAll("`", "").includes(note));
});

function isolatedCli(t) {
  const home = mkdtempSync(join(tmpdir(), "install guide "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = fileURLToPath(new URL("../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
  const cache = join(home, "empty");
  const env = { ...process.env, HOME: home, USERPROFILE: home, TOOLDRAWER_CACHE_DIR: cache, QA_MODEL_DIR: cache,
    npm_command: "", npm_lifecycle_event: "" };
  const run = (args, launch = {}) => spawnSync(process.execPath, [bin, ...args],
    { cwd: home, env: { ...env, ...launch }, encoding: "utf8" });
  return { home, run };
}

test("the CLI guide previews the selected client's files separately from applying setup", t => {
  const { home, run } = isolatedCli(t);
  const prefix = LOCAL_NPX + " install cursor ";
  const blocks = [...read("docs/agent-cli.md").matchAll(/^```sh\n([\s\S]*?)\n```/gm)]
    .map(match => match[1]).filter(command => command.startsWith(prefix));
  assert.deepEqual(blocks, [prefix + "--dry-run --json", prefix + "--yes --json"]);
  const result = run(blocks[0].slice(LOCAL_NPX.length + 1).split(" "));
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const plan = JSON.parse(result.stdout);
  assert.ok(plan.ok && plan.dryRun);
  assert.deepEqual(plan.clients.map(client => client.id), ["cursor"]);
  assert.deepEqual(plan.skills.map(skill => skill.file).sort(),
    [".agents", ".cursor"].map(dir => join(home, dir, "skills", "tooldrawer", "SKILL.md")));
  for (const { file } of [...plan.clients, ...plan.skills]) assert.ok(!existsSync(file));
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

test("the two copyable commands pass the same recording to the subtitle tool", async () => {
  const markdown = installMarkdown("https://tooldrawer.app");
  const prompt = pre("ask-speak");
  assert.ok(markdown.includes(prompt));
  const sentence = "The red kite sailed over the dunes.";
  const sink = { write: () => true };
  for (const [id, args] of [
    ["cmd-cli", ["speak", sentence, "-o", "kite.wav"]],
    ["cmd-subtitles", ["transcribe", "kite.wav", "--format", "srt", "-o", "kite.srt"]],
  ]) {
    const command = pre(id);
    const expected = args.map(arg => arg.includes(" ") ? JSON.stringify(arg) : arg).join(" ");
    assert.equal(command, LOCAL_NPX + " " + expected);
    for (const guide of [markdown, read("README.md"), read("llms-install.md"), read("docs/agent-cli.md"), read("packages/tooldrawer/README.md")]) {
      assert.ok(guide.includes(command), id);
    }
    assert.equal(await runCli([...args, "--help"], { stdout: sink, stderr: sink }), 0, id);
    assert.ok(prompt.includes(args.at(-1)));
  }
  assert.ok(prompt.includes(sentence));
  assert.match(html, /Play <code>kite\.wav/);
});

test("offline setup prepares both tools and a missing second model leaves the WAV intact", async t => {
  const { home: cwd, run } = isolatedCli(t);
  const prepare = pre("cmd-prepare").split("\n");
  assert.equal(prepare.length, 2);
  assert.equal(pre("cmd-retry"), pre("cmd-subtitles").replace("npx ", "npx --offline ") + " --offline");
  assert.ok(installMarkdown("https://example.com").includes(pre("cmd-retry")));
  for (const guide of [installMarkdown("https://example.com"), read("docs/agent-cli.md"), read("llms-install.md"), read("packages/tooldrawer/README.md")]) {
    for (const command of prepare) assert.ok(guide.includes(command), command);
  }
  const prefix = LOCAL_NPX + " ";
  function miss(command, launch = {}) {
    assert.ok(command.startsWith(prefix), command);
    const args = [...command.slice(prefix.length).matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
    const result = run([...args, "--offline", "--json"], launch);
    assert.equal(result.status, 3, result.stderr + result.stdout);
    const { ok, error } = JSON.parse(result.stdout);
    assert.equal(ok, false);
    assert.equal(error.code, "network_error");
    return error.hint;
  }
  const wav = Buffer.from(await encodeWav([new Int16Array(24000).fill(500)], 24000).arrayBuffer());
  for (const [index, id] of ["cmd-cli", "cmd-subtitles"].entries()) {
    const hint = miss(pre(id));
    assert.ok(hint.includes("tooldrawer " + prepare[index].slice(prefix.length)), hint);
    assert.equal(miss(prepare[index]), hint);
    const npx = { npm_command: "exec", npm_lifecycle_event: "npx" };
    const recovery = miss(pre(id), npx);
    assert.ok(recovery.includes("`" + prepare[index] + "`"), recovery);
    assert.equal(miss(prepare[index], npx), recovery);
    if (!index) {
      assert.ok(!existsSync(join(cwd, "kite.wav")));
      writeFileSync(join(cwd, "kite.wav"), wav);
    }
  }
  assert.ok(!existsSync(join(cwd, "kite.srt")));
  assert.deepEqual(readFileSync(join(cwd, "kite.wav")), wav);
});

test("copying an offline tool command also keeps the npm launcher offline", () => {
  const prefix = LOCAL_NPX.replace("npx ", "npx --offline ");
  const guides = [read("packages/tooldrawer/README.md"), read("docs/agent-cli.md"), installMarkdown("https://example.com")];
  for (const guide of guides) {
    const commands = guide.match(/^npx .*\btooldrawer\S* .*--offline\b.*$/gm) ?? [];
    assert.ok(commands.length);
    for (const command of commands) assert.ok(command.startsWith(prefix + " "), command);
  }
});

test("the workflow links resolve to indexed agent skills in both install formats", () => {
  const site = "https://example.com";
  const markdown = installMarkdown(site);
  const { skills } = readJson("public/.well-known/agent-skills/index.json");
  for (const name of ["free-text-to-speech", "subtitle-generator"]) {
    const { url } = skills.find(skill => skill.name === name);
    assert.ok(html.includes(`href="${url}"`));
    assert.ok(markdown.includes(`](${site}${url})`));
    assert.ok(read("public" + url).includes("name: " + name));
  }
});

test("the local call names match the CLI commands", () => {
  assert.doesNotMatch(html, /youtube/i);
  for (const id of Object.keys(websiteApps)) {
    const cli = id === "voice" ? "speak" : id;
    assert.equal(LOCAL_TOOLS.find(t => t.cliName === cli)?.mcpName, cli.replaceAll("-", "_"));
  }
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

test("a hash opens only a known client", () => {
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
  assert.equal(pre("mcp-url"), HOSTED_MCP_URL);
  assert.equal(pre("claude-url"), HOSTED_MCP_URL);
  for (const host of ["claude", "chatgpt"]) {
    const section = html.split('<section id="' + host + '"')[1].split("</section>")[0];
    assert.ok(decode(section.match(/href="([^"]+)"/)[1]) === SETUP[host].href);
    const text = decode(section).replace(/\s+/g, " ");
    for (const step of SETUP[host].steps.slice(1)) assert.ok(text.includes(step), step);
  }
  const markdown = installMarkdown("https://example.com");
  for (const part of [FILE_PRIVACY, firstRun("claude"), SETUP.claude.limits, SETUP.chatgpt.limits]) {
    assert.ok(decode(html).includes(part), part);
    assert.ok(markdown.includes(part), part);
  }
  assert.ok(html.includes('href="/transcribe"'));
  assert.ok(markdown.includes("[open Speech to Text in the browser](https://example.com/transcribe)"));
});

test("the chat setup check routes to Speech to Text without sending a recording", async () => {
  const res = await worker.fetch(new Request("https://example.com/mcp?td_probe=audit", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "transcribe_audio", arguments: {} } }),
  }), {});
  assert.equal(res.status, 200);
  const { result } = await res.json();
  assert.equal(result.structuredContent.tab, "transcribe");
  assert.equal(new URL(result.structuredContent.webUrl).pathname, "/transcribe");
});

test("the site's coding-agent commands are the ones verified here", () => {
  assert.deepEqual(
    AGENT_COMMANDS.map((c) => [c.id, c.cmd]),
    [...["claude-code", "codex", "gemini"].map((id) => [id, clientSetup(id).local.command]), ["stdio", COMMANDS["cmd-stdio"]]]
  );
  for (const host of ["claude", "chatgpt"]) {
    assert.equal(SETUP[host].steps.length, 3, host);
    assert.match(SETUP[host].phone, /^On a phone, /, host);
  }
});

test("the last fold-out says where ToolDrawer is listed, after setup", () => {
  const foot = html.match(/<details id="listed">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(foot, "project links");
  assert.match(decode(foot), /Listed on Glama, the MCP Registry and npm/);
  for (const url of [GLAMA_LISTING_URL, MCP_REGISTRY_URL]) assert.ok(foot.includes(`href="${url}"`), url);
  assert.ok(html.indexOf("Listed on") > html.indexOf('id="terminal"'), "below every setup step");
});

test("the page says what ToolDrawer is to search engines and link previews", () => {
  assert.match(html, /<title>Free MCP server for text to speech and transcription \| ToolDrawer<\/title>/);
  const jobs = {
    voice: "text to speech", transcribe: "transcription", "clean-audio": "audio cleanup", cutout: "background removal", upscale: "image upscaling",
    "add-captions": "captions", "edit-video": "video editing", "reframe-video": "video reframing",
    "find-moments": "scene search", "identify-speakers": "speaker labels", "remove-music": "music removal",
  };
  assert.deepEqual(Object.keys(jobs).sort(), Object.keys(websiteApps).sort());
  for (const [id, job] of Object.entries(jobs)) assert.ok(INSTALL_LEDE.includes(job), `the opening line leaves out ${id}`);
  // The page's table names every job, so its opening line keeps only the promise.
  const opening = html.match(/<p class="lede">([^<]+)<\/p>/)?.[1];
  assert.match(opening, /^Free on your device\. No ToolDrawer account/);
  assert.ok(INSTALL_LEDE.endsWith(" " + opening), "public/install.html and INSTALL_LEDE make the same promise");
  for (const id of Object.keys(jobs)) assert.ok(html.includes(`<th scope="row"><a href="/${id}">`), `the table leaves out ${id}`);
  const lede = html.indexOf('<p class="lede">');
  assert.ok(lede < html.indexOf('role="tablist"'), "the answer comes before the setup");
  const meta = (key) => decode(html.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]+)">`))?.[1] ?? "");
  assert.equal(meta("og:url"), "https://tooldrawer.app/install");
  assert.equal(meta("og:type"), "website");
  assert.ok(html.includes(`<title>${meta("og:title")} | ToolDrawer</title>`));
  assert.equal(meta("og:description"), meta("description"));
  assert.equal(meta("og:image:alt"), shareImageAlt);
});

test("the tool table matches both servers' catalogs", () => {
  const rows = [...html.matchAll(/<tr><th scope="row"><a href="([^"]+)">([^<]+)<\/a> <span>([^<]+)<\/span><\/th><td><code>(\w+)<\/code><\/td><td>(?:<code>(\w+)<\/code>|No local command)<\/td>/g)]
    .map(([, path, name, result, hosted, local = null]) => ({ name, path, result, hosted, local }));
  assert.deepEqual(rows, INSTALL_TOOLS);
  assert.deepEqual(rows.map((row) => row.path.slice(1)).sort(), Object.keys(websiteApps).sort());
  // Development-only tools run in chat, on the website, and in source CLI builds until npm publish.
  assert.deepEqual(rows.filter((row) => !row.local).map((row) => row.path), NOT_ON_NPM.map((id) => "/" + id));
  assert.deepEqual(rows.flatMap((row) => row.local ?? []).sort(), LOCAL_TOOLS.filter(t => !NOT_ON_NPM.includes(t.id)).map((tool) => tool.mcpName).sort());
});

test("Cursor and VS Code get one button, and every local setup warns about the first download", () => {
  for (const id of ["cursor", "vscode"]) {
    const section = html.split(`<section class="panel" id="${id}"`)[1].split("</section>")[0];
    assert.equal(decode(section.match(/<a class="primary key" href="([^"]+)"/)[1]), clientSetup(id).local.links.web);
  }
  for (const id of CLIENTS) {
    const section = html.split(`<section class="panel" id="${id}"`)[1].split("</section>")[0];
    assert.ok(section.includes(FIRST_DOWNLOAD), id);
  }
  assert.ok(SETUP_PROMPT.includes(FIRST_DOWNLOAD));
});

test("when its file cannot be read, /install says where the same steps are and the fault is reported once", async () => {
  for (const fetch of [async () => new Response(null, { status: 500 }), async () => { throw new Error("synthetic storage failure"); }]) {
    const points = [];
    const env = { ASSETS: { fetch }, MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (point) => points.push(point) } };
    const res = await worker.fetch(new Request("https://tooldrawer.app/install"), env, { waitUntil() {} });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(await res.text(), / https:\/\/tooldrawer\.app\/install\.md$/);
    assert.equal(points.filter((point) => point.blobs[0] === "server_error").length, 1);
  }
});

test("/install.md gives agents the same setup, and /install serves it when Markdown is asked for", async () => {
  const text = installMarkdown("https://tooldrawer.app");
  for (const part of [INSTALL_LEDE, SETUP_PROMPT, LOCAL_MCP_COMMAND, HOSTED_MCP_URL, ...SETUP.chatgpt.steps, ...SETUP.claude.steps]) assert.ok(text.includes(part), part.slice(0, 60));
  for (const { name, local } of CLIENT_SETUP) if (local) {
    assert.ok(text.includes(`### ${name}\n`), name);
    assert.ok(text.includes(local.command ?? (local.config ? JSON.stringify(local.config, null, 2) : local.yaml)), name);
  }
  assert.doesNotMatch(text, /undefined|\[object/);
  assert.match(text, /merge the entry in and keep the rest/, "an agent must not overwrite other servers");
  const env = { ASSETS: { fetch: async () => new Response(html) } };
  const get = (path, accept) => worker.fetch(new Request("https://tooldrawer.app" + path, { headers: accept ? { accept } : {} }), env);
  for (const [path, accept] of [["/install.md"], ["/install", "text/markdown"]]) {
    const response = await get(path, accept);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /^text\/markdown/);
    assert.equal(await response.text(), text);
  }
  const page = await get("/install", "text/html");
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.equal(page.headers.get("vary"), "Accept");
  assert.match(page.headers.get("link"), /<\/install\.md>; rel="alternate"/);
  assert.equal(page.headers.get("x-robots-tag"), null);
});
