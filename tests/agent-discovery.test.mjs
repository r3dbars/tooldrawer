// Renders every agent discovery file from the Worker and checks it against the
// hosted catalog (src/worker/catalog.js), the local package catalog
// (packages/tooldrawer/src/catalog.mjs), the CLI's own argument parser,
// src/connectors.js and server.json:
//   /llms.txt, /llms-full.txt, /tools.json, /mcp/server-card,
//   /.well-known/ai-catalog.json and the agent skill with its index digest.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { HOSTED_MCP_URL, LOCAL_CLI_COMMANDS, LOCAL_CLI_EXAMPLES, LOCAL_MCP_COMMAND, LOCAL_NPX, LOCAL_PACKAGE } from "../src/connectors.js";
import { clientSetup } from "../src/client-setup.js";
import { localBatch } from "../src/worker/discovery.js";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { runCli } from "../packages/tooldrawer/src/cli.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const PUBLIC_DIR = path.join(ROOT, "public");
const ORIGIN = new URL(HOSTED_MCP_URL).origin;
const generated = existsSync(path.join(ROOT, "src/worker/html.generated.js"));
const readJson = (file) => JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
const server = readJson("server.json");
const LIVE = TOOLS_CATALOG.filter((tool) => tool.status === "live");

// Tool counts each surface promises. Changing the tool list is a product decision:
// update these together with docs/mcp-tools.md.
// A tool past the eleven direct calls is found with find_tool and opened with open_tool.
const COUNTS = { "/mcp": 13, "/mcp/claude": 3, local: LOCAL_TOOLS.length };
const DIRECT = ["read_aloud", "transcribe_audio", "cutout", "clean_audio", "upscale", "edit_video", "add_captions", "reframe_video",
  "find_moments", "identify_speakers", "remove_music"];

test("the signed-in review tables include every hosted media tool", async () => {
  const { directoryIds } = await import("../src/edition.js");
  const { getToolById } = await import("../src/worker/catalog.js");
  for (const [file, heading] of [["docs/directory-acceptance.md", "| Panel | Call |"], ["docs/connector-submission.md", "| App and expected call | Prompt |"]]) {
    const body = readFileSync(path.join(ROOT, file), "utf8");
    const table = body.split(/\n\s*\n/).find(block => block.includes(heading));
    assert.ok(table, file);
    for (const tool of LIVE) assert.ok(table.includes(tool.mcpToolName), file + " needs a test for " + tool.mcpToolName);
  }
  const claude = readFileSync(path.join(ROOT, "docs/connector-submission.md"), "utf8").split(/^### Claude$/m)[1]?.split(/^### ChatGPT$/m)[0] ?? "";
  const numbered = claude.split(/\n\s*\n/).find(block => block.includes("| # | Call | Prompt |"));
  assert.ok(numbered, "Claude packet needs a numbered review table");
  for (const id of directoryIds) {
    const name = getToolById(id).mcpToolName;
    assert.ok(numbered.includes(name), "Claude packet needs a test for " + name);
  }
});

const VIDEO_SKILL = "talking-head-video";
const skillPath = (name) => `/.well-known/agent-skills/${name}/SKILL.md`;
function namesCall(text, tool) {
  return text.includes("`" + tool.mcpToolName + "`");
}

const env = {
  ASSETS: {
    async fetch(input) {
      const url = new URL(input instanceof Request ? input.url : input);
      const full = path.resolve(PUBLIC_DIR, decodeURIComponent(url.pathname).replace(/^\/+/, ""));
      if (!full.startsWith(PUBLIC_DIR + path.sep) || !existsSync(full)) return new Response("Not Found", { status: 404 });
      return new Response(readFileSync(full), { status: 200 });
    },
  },
};
const ctx = { waitUntil() {}, passThroughOnException() {} };
let worker;
async function get(pathname) {
  worker ??= (await import("../src/worker/index.js")).default;
  const res = await worker.fetch(new Request(ORIGIN + pathname), env, ctx);
  assert.equal(res.status, 200, pathname);
  return res;
}
async function mcpToolList(endpoint) {
  worker ??= (await import("../src/worker/index.js")).default;
  const res = await worker.fetch(new Request(ORIGIN + endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }), env, ctx);
  assert.equal(res.status, 200, endpoint);
  return (await res.json()).result.tools;
}
const mcpTools = async (endpoint) => (await mcpToolList(endpoint)).map((tool) => tool.name);

// Every `npx -y tooldrawer …` or `tooldrawer …` command line in a text, as argv.
function cliCommands(text) {
  const found = [];
  for (const [, line] of text.matchAll(/(?:^|`|\n)\s*(?:npx (?:--offline )?-y (?:--ignore-scripts )?)?tooldrawer(?:@latest)? ((?:[^`\n])+)/g)) {
    const argv = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
    if (!argv.length || argv[0].startsWith("<") || argv[0] === "on" || argv[0] === "is") continue;
    found.push(argv);
  }
  return found;
}
// The CLI itself decides: strict flag parsing runs before --help, so an
// unknown command or flag exits 2 and a valid line exits 0 without running a tool.
async function cliAccepts(argv) {
  const sink = { text: "", write(chunk) { this.text += chunk; return true; } };
  const err = { text: "", write(chunk) { this.text += chunk; return true; } };
  const code = await runCli([...argv, "--help"], { stdout: sink, stderr: err });
  return { code, message: (err.text + sink.text).trim().split("\n")[0].slice(0, 300) };
}
async function cliJson(argv) {
  let text = "";
  assert.equal(await runCli([...argv, "--json"], { stdout: { write(chunk) { text += chunk; return true; } }, stderr: { write: () => true } }), 0, argv.join(" "));
  return JSON.parse(text);
}
async function assertCliCommands(source, text, { min = 1 } = {}) {
  const commands = cliCommands(text);
  assert.ok(commands.length >= min, `${source}: expected at least ${min} tooldrawer commands, found ${commands.length}`);
  for (const argv of commands) {
    const { code, message } = await cliAccepts(argv);
    assert.equal(code, 0, `${source}: \`tooldrawer ${argv.join(" ")}\` is not a valid CLI command (${message})`);
  }
  return commands;
}

test("MCP surfaces list the promised number of tools", { skip: !generated && "run npm run build:ui first" }, async () => {
  const full = await mcpTools("/mcp");
  const focused = await mcpTools("/mcp/claude");
  assert.equal(full.length, COUNTS["/mcp"], "/mcp tools/list");
  assert.equal(focused.length, COUNTS["/mcp/claude"], "/mcp/claude tools/list");
  for (const name of DIRECT) assert.ok(full.includes(name), `/mcp lists ${name}`);
  assert.deepEqual([...focused].sort(), ["find_tool", "open_tool", "transcribe_audio"]);
  const call = async (name, args) => (await (await worker.fetch(new Request(ORIGIN + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), env, ctx)).json()).result.structuredContent;
  for (const tool of LIVE.filter((tool) => !full.includes(tool.mcpToolName))) {
    const found = await call("find_tool", { query: tool.name });
    assert.equal(found.readyNow[0]?.id, tool.id, `find_tool finds ${tool.id}`);
    assert.equal((await call("open_tool", found.readyNow[0].openArgs)).tab, tool.id, `open_tool opens ${tool.id}`);
    assert.equal((await call(tool.mcpToolName, {})).tab, tool.id, `${tool.mcpToolName} still answers by name`);
  }
  for (const name of focused) assert.ok(full.includes(name), `/mcp/claude tool ${name} is also on /mcp`);
  assert.ok(COUNTS.local >= 11, "local package tools");
});

test("llms.txt names every live tool, its call and the install commands", { skip: !generated && "run npm run build:ui first" }, async () => {
  const text = await (await get("/llms.txt")).text();
  // A reader that treats bullets as link records must reach all eight guides.
  for (const line of text.split("\n").filter(line => line.startsWith("- "))) {
    assert.match(line, /^- \[.+?\]\(https?:\/\/[^)]+\)/);
  }
  assert.ok(text.includes(`MCP endpoint (Streamable HTTP): ${HOSTED_MCP_URL}`));
  for (const tool of LIVE) {
    assert.ok(text.includes(`${ORIGIN}${tool.path}.md`), `llms.txt links ${tool.path}.md`);
    assert.ok(namesCall(text, tool), `llms.txt names the call for ${tool.id}`);
  }
  assert.ok(text.includes(LOCAL_MCP_COMMAND), "llms.txt gives the local MCP command");
  await assertCliCommands("/llms.txt", text, { min: Object.keys(LOCAL_CLI_EXAMPLES).length });
});

// These are the first commands an agent reads. Without -o, a long recording comes back as text in its context.
test("every local command in the job table is valid and saves a file", { skip: !generated && "run npm run build:ui first" }, async () => {
  for (const page of ["/llms.txt", "/llms-full.txt"]) {
    const table = (await (await get(page)).text()).split("## Which tool to call\n\n")[1].split("\n\n")[0];
    const lines = [...table.matchAll(/^\| [^|]+ \| `[^`]+` \| `([^`]+)`/gm)].map((m) => "tooldrawer " + m[1]);
    assert.equal(lines.length, LOCAL_TOOLS.length, `${page} has a command for each local tool`);
    for (const argv of await assertCliCommands(page, lines.join("\n"))) assert.ok(argv.includes("-o"), `${page}: add -o to \`tooldrawer ${argv.join(" ")}\``);
  }
});

test("llms-full.txt has a section for every live tool and valid local commands", { skip: !generated && "run npm run build:ui first" }, async () => {
  const text = await (await get("/llms-full.txt")).text();
  for (const tool of LIVE) {
    assert.match(text, new RegExp(`^## ${tool.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\|`, "m"), `llms-full.txt section for ${tool.id}`);
    assert.ok(namesCall(text, tool), `llms-full.txt names the call for ${tool.id}`);
  }
  await assertCliCommands("/llms-full.txt", text);
});

test("tools.json describes every live tool and every localCli runs in the CLI", { skip: !generated && "run npm run build:ui first" }, async () => {
  const json = await (await get("/tools.json")).json();
  assert.equal(json.mcpUrl, HOSTED_MCP_URL);
  assert.deepEqual(json.localCli, { package: LOCAL_PACKAGE, mcpCommand: LOCAL_MCP_COMMAND, batch: localBatch });
  assert.deepEqual(json.tools.map((tool) => tool.id).sort(), LIVE.map((tool) => tool.id).sort());
  for (const entry of json.tools) {
    const tool = LIVE.find((item) => item.id === entry.id);
    assert.equal(entry.mcpToolName, tool.mcpToolName, entry.id);
    assert.equal(entry.webUrl, ORIGIN + tool.path, entry.id);
    assert.equal(entry.localCli, LOCAL_CLI_EXAMPLES[entry.id], `${entry.id} localCli comes from LOCAL_CLI_EXAMPLES`);
  }
  const withCli = json.tools.filter((tool) => tool.localCli);
  assert.equal(withCli.length, Object.keys(LOCAL_CLI_EXAMPLES).length, "every LOCAL_CLI_EXAMPLES entry is a live tool");
  for (const entry of withCli) await assertCliCommands(`tools.json ${entry.id}.localCli`, entry.localCli);
  // An older copy lacks these commands, so the catalog names the first version with each.
  assert.deepEqual(Object.fromEntries(withCli.filter((tool) => tool.cliMinVersion).map((tool) => [tool.id, tool.cliMinVersion])),
    { upscale: "0.6.0", "edit-video": "0.8.0", "reframe-video": "0.9.0", "add-captions": "0.10.0",
      "find-moments": "0.11.0", "identify-speakers": "0.11.0", "remove-music": "0.11.0" });
});

test("the local video command edits a file and the hosted call only opens the editor", { skip: !generated && "run npm run build:ui first" }, async () => {
  const local = LOCAL_TOOLS.find((tool) => tool.mcpName === "edit_video");
  assert.deepEqual(local.jsonSchema.input.required, ["inputPath"]);
  assert.ok(local.jsonSchema.output.oneOf[0].required.includes("path"), "the next step needs the saved path");
  const hosted = (await mcpToolList("/mcp")).find((tool) => tool.name === "edit_video");
  assert.deepEqual(Object.keys(hosted.inputSchema.properties ?? {}).filter((key) => /path|remove|shorten/i.test(key)), [], "/mcp");
  assert.equal((await mcpToolList("/mcp/claude")).find((tool) => tool.name === "edit_video"), undefined);
  for (const page of ["/llms.txt", "/llms-full.txt", ...["tooldrawer", VIDEO_SKILL].map(skillPath)]) {
    assert.ok((await (await get(page)).text()).includes(`${ORIGIN}/edit-video`), page + " links the editor");
  }
  for (const name of ["tooldrawer", VIDEO_SKILL]) {
    const text = await (await get(skillPath(name))).text();
    assert.ok(text.includes("schema edit-video"), name + " checks the installed version first");
    for (const need of [/Google Chrome/, /580 MB/, /30 minutes/, /ffmpeg/, /0\.12\.0 or later/, /analyzeOnly/]) assert.match(text, need, name);
  }
});

test("every page that offers the local video command says which version can cut chosen words", { skip: !generated && "run npm run build:ui first" }, async () => {
  const scope = "The local command cuts ums and long pauses. Cutting chosen words by number needs tooldrawer 0.12.0 or later. To pick words on screen, use the panel or the browser.";
  for (const page of ["/llms.txt", "/llms-full.txt", "/edit-video.md"]) {
    const text = await (await get(page)).text();
    assert.ok(text.includes(LOCAL_CLI_EXAMPLES["edit-video"]), page);
    assert.ok(text.includes(scope), page);
  }
  const index = await (await get("/llms.txt")).text();
  assert.match(index, /`edit-video [^`]+` \(0\.8\.0 or later; cutting chosen words needs 0\.12\.0\)/);
  assert.match(index, /`edit-video` needs tooldrawer 0\.8\.0 or later/);
  const entry = (await (await get("/tools.json")).json()).tools.find((tool) => tool.id === "edit-video");
  assert.ok(entry.localRecipe.check.includes(scope) && entry.howToOpen.includes(scope));
});

test("agents find batch and Reframe Video with their first version, and find captions from 0.10.0", { skip: !generated && "run npm run build:ui first" }, async () => {
  for (const page of ["/llms.txt", "/llms-full.txt"]) {
    const text = await (await get(page)).text();
    assert.match(text, /`reframe-video [^`]+` \(0\.9\.0 or later\)/, page);
    assert.match(text, /`reframe-video` needs tooldrawer 0\.9\.0 or later/, page);
    assert.match(text, /\| Add word-by-word captions to a video \| `add_captions` \| `add-captions [^`]+` \(0\.10\.0 or later\) \|/, page);
    for (const part of [localBatch.versionCheck, localBatch.cliCommand, JSON.stringify(localBatch.call), "It needs tooldrawer 0.9.0 or later", "`--full`", "`composition`"]) assert.ok(text.includes(part), `${page}: ${part}`);
  }
  // The example call fits the contract the CLI prints, and matches the command beside it.
  const { input } = await cliJson(["schema", "batch"]);
  const { name, arguments: args } = localBatch.call;
  assert.equal(name, "run_batch");
  for (const key of input.required) assert.ok(key in args, key);
  for (const key of Object.keys(args)) assert.ok(key in input.properties, key);
  const [argv] = await assertCliCommands("localBatch", localBatch.cliCommand);
  assert.deepEqual(argv[argv.indexOf("--steps") + 1].split(","), args.steps);
  assert.equal(argv[argv.indexOf("--format") + 1], args.format);
  // Everything the pages tell an agent to use in 0.9.0 exists in this package.
  assert.ok("composition" in await cliJson(["schema", "reframe-video"]));
  await assertCliCommands("--full", LOCAL_TOOLS.map((tool) => `tooldrawer ${tool.cliName} x --json --full`).join("\n"), { min: LOCAL_TOOLS.length });

  // Check the minimum versions for captions and batches.
  const skills = (await (await get("/.well-known/agent-skills/index.json")).json()).skills.map((skill) => skill.url);
  for (const page of ["/llms.txt", "/llms-full.txt", "/tools.json", "/add-captions.md", "/edit-video.md", "/reframe-video.md", "/install.md", ...skills]) {
    const text = await (await get(page)).text();
    if (page.endsWith("/tooldrawer/SKILL.md")) assert.match(text, /tooldrawer add-captions .*0\.10\.0/);
    if (/\brun_batch\b|tooldrawer batch|td batch/.test(text)) assert.match(text, /0\.9\.0/, `${page} names the first version with batch`);
  }
  assert.match((await (await get("/tools.json")).json()).tools.find((tool) => tool.id === "add-captions").cliCommand, /tooldrawer add-captions/);
});

// The skill's shell example runs as written, with stand-ins for npx and ffmpeg.
test("the video skill hands the path it got back to the next step", async () => {
  const [, script] = /```sh\n([\s\S]+?)```/.exec(readFileSync(path.join(PUBLIC_DIR, skillPath(VIDEO_SKILL)), "utf8"));
  const run = (vars, stubs = ["ffmpeg"]) => {
    const dir = mkdtempSync(path.join(tmpdir(), "video-skill-")), bin = path.join(dir, "bin"), log = path.join(dir, "calls");
    try {
      mkdirSync(bin);
      symlinkSync(process.execPath, path.join(bin, "node"));
      symlinkSync("/bin/mkdir", path.join(bin, "mkdir"));
      writeFileSync(path.join(bin, "npx"), `#!/bin/sh
for arg in "$@"; do printf '%s\\t' "$arg" >> "$CALLS"; done
printf '\\n' >> "$CALLS"
[ "$3" = schema ] && exit "\${NO_VIDEO:-0}"
[ "$3" = edit-video ] && printf '%s' '{"ok":true,"path":"/saved elsewhere/the edit.mp4"}'
exit 0
`, { mode: 0o755 });
      for (const name of stubs) writeFileSync(path.join(bin, name), "#!/bin/sh\n", { mode: 0o755 });
      const { status } = spawnSync("/bin/sh", ["-c", script], { cwd: dir, env: { PATH: bin, CALLS: log, ...vars } });
      const calls = readFileSync(log, "utf8").trimEnd().split("\n").map((line) => line.replace(/\t$/, "").split("\t").slice(2));
      return { status, calls, saved: existsSync(path.join(dir, "result")) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const plain = run({});
  assert.equal(plain.status, 0);
  assert.deepEqual(plain.calls.map(([command]) => command), ["schema", "edit-video"], "no subtitles unless asked");
  const chained = run({ SUBTITLES: "yes" });
  assert.equal(chained.status, 0);
  assert.deepEqual(chained.calls.map(([command]) => command), ["schema", "edit-video", "transcribe"]);
  assert.equal(chained.calls[2][1], "/saved elsewhere/the edit.mp4", "the returned path, spaces and all");
  for (const argv of chained.calls) {
    const { code, message } = await cliAccepts(argv);
    assert.equal(code, 0, `tooldrawer ${argv.join(" ")}: ${message}`);
  }
  // Both stop before the long edit starts.
  assert.deepEqual(run({ NO_VIDEO: "2" }), { status: 4, calls: [["schema", "edit-video"]], saved: false });
  assert.deepEqual(run({ SUBTITLES: "yes" }, []), { status: 4, calls: [["schema", "edit-video"]], saved: false });
});

test("copyable terminal examples start with a runnable command", async () => {
  const direct = LOCAL_CLI_COMMANDS.find(row => row.id === "cli");
  assert.equal(direct.cmd, LOCAL_NPX + " list --json");
  await assertCliCommands("Direct CLI", direct.cmd);
  for (const file of ["docs/agent-cli.md", "public/.well-known/agent-skills/tooldrawer/SKILL.md"]) {
    assert.doesNotMatch(readFileSync(path.join(ROOT, file), "utf8"), /tooldrawer(?:@latest)? <(?:tool|command)> --json/);
  }
});

test("every LOCAL_CLI_EXAMPLES command is accepted by the CLI", async () => {
  for (const [id, command] of Object.entries(LOCAL_CLI_EXAMPLES)) {
    assert.ok(command.startsWith(LOCAL_NPX + " ") || command.startsWith("npx -y tooldrawer "), id);
    const [argv] = await assertCliCommands(`LOCAL_CLI_EXAMPLES.${id}`, command);
    const local = LOCAL_TOOLS.find((tool) => tool.cliName === argv[0]);
    const page = ORIGIN + LIVE.find((tool) => tool.id === id).path;
    assert.equal(local.mcpEmptyInput.webUrl, page, `${local.mcpName}: its mcpEmptyInput in the package's catalog has to name ${page}`);
  }
});

test("server card and AI catalog match server.json", { skip: !generated && "run npm run build:ui first" }, async () => {
  const card = await (await get("/mcp/server-card")).json();
  assert.equal(card.name, server.name);
  assert.equal(card.version, server.version);
  assert.equal(card.version, readJson("packages/tooldrawer/package.json").version);
  assert.deepEqual(card.remotes, [{ type: "streamable-http", url: HOSTED_MCP_URL }]);
  assert.deepEqual(card.packages, server.packages);
  assert.equal(card.packages[0].identifier, LOCAL_PACKAGE);
  const catalog = await (await get("/.well-known/ai-catalog.json")).json();
  assert.equal(catalog.entries.length, 1);
  assert.equal(catalog.entries[0].url, `${HOSTED_MCP_URL}/server-card`);
  assert.equal(catalog.entries[0].type, "application/mcp-server-card+json");
});

// Before 0.9.0 there is no batch, so each folder script goes file by file.
test("the folder scripts run without batch, and a folder without files is no success", () => {
  for (const [skill, folder, files, first] of [
    ["audio-cleanup", "recordings", ["a b.wav", "c.m4a"], ["clean-audio", "recordings/a b.wav", "-o", "cleaned/a b.wav.wav"]],
    ["free-text-to-speech", "scripts", ["01-intro.txt", "02-end.txt"], ["speak", "--text-file", "scripts/01-intro.txt", "-v", "Heart", "-o", "narration/01-intro.txt.wav"]],
    ["meeting-transcription", "meetings", ["a b.wav", "c.m4a"], ["transcribe", "meetings/a b.wav", "--format", "srt", "-o", "transcripts/a b.wav.srt"]],
  ]) {
    const [, script] = /```sh\n(set -eu[\s\S]+?)```/.exec(readFileSync(path.join(PUBLIC_DIR, skillPath(skill)), "utf8"));
    const dir = mkdtempSync(path.join(tmpdir(), "folder-skill-")), log = path.join(dir, "calls");
    try {
      mkdirSync(path.join(dir, "bin"));
      writeFileSync(path.join(dir, "bin/tooldrawer"), `#!/bin/sh
[ "$1" = help ] && exit 1
for arg in "$@"; do printf '%s\\t' "$arg" >> "$CALLS"; done
printf '\\n' >> "$CALLS"
exit "\${BROKEN:-0}"
`, { mode: 0o755 });
      const run = (vars) => spawnSync("/bin/sh", ["-c", script], { cwd: dir, encoding: "utf8", env: { PATH: path.join(dir, "bin") + ":/usr/bin:/bin", CALLS: log, ...vars } });
      const nothing = () => { const { status, stderr } = run(); assert.deepEqual([status, stderr], [1, `No ${skill === "free-text-to-speech" ? ".txt files" : "files"} in ${folder}\n`], skill); };
      nothing();
      mkdirSync(path.join(dir, folder));
      nothing();
      for (const file of files) writeFileSync(path.join(dir, folder, file), "x");
      assert.equal(run().status, 0, skill);
      const calls = readFileSync(log, "utf8").trimEnd().split("\n").map((line) => line.replace(/\t$/, "").split("\t"));
      assert.deepEqual([calls.length, calls[0]], [2, first]);
      const broken = run({ BROKEN: "7" });
      assert.deepEqual([broken.status, broken.stderr], [1, files.map((file) => `Failed: ${folder}/${file}\n`).join("")], skill);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("installers can read every skill description as one plain YAML value", () => {
  const base = path.join(ROOT, "public/.well-known/agent-skills");
  for (const { name, description } of JSON.parse(readFileSync(path.join(base, "index.json"), "utf8")).skills) {
    const text = readFileSync(path.join(base, name, "SKILL.md"), "utf8");
    const line = /^---\nname: [^\n]+\ndescription: ([^\n]+)\n---\n/.exec(text)?.[1];
    assert.equal(line, description, name);
    // The generator reads a single unquoted line. YAML parsers treat these
    // as a nested mapping or comment and skip the skill or truncate its description.
    assert.doesNotMatch(line, /:(?:\s|$)|(?:^|\s)#/, name);
  }
});

test("agent skill: digest, description, every tool and call, valid commands", { skip: !generated && "run npm run build:ui first" }, async () => {
  const index = await (await get("/.well-known/agent-skills/index.json")).json();
  assert.equal(index.skills.length, 9);
  const [entry] = index.skills;
  const skill = await (await get(entry.url)).text();
  assert.equal(entry.digest, "sha256:" + createHash("sha256").update(skill).digest("hex"), "index.json digest matches SKILL.md");
  const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill);
  assert.ok(front, "SKILL.md starts with name and description front matter");
  assert.equal(front[1], entry.name);
  assert.equal(front[2], entry.description, "index.json description matches SKILL.md");
  assert.ok(front[2].length <= 1024, "description fits the 1,024-character limit");

  // When to reach for it, and when not to.
  assert.match(skill, /^## When to reach for ToolDrawer$/m);
  assert.match(skill, /Do \*\*not\*\* reach for it/);
  for (const job of ["Speech", "Transcription", "Image cutout", "Upscaling", "Noise cleanup", "Video edit"]) {
    assert.match(skill, new RegExp(`\\*\\*${job}:\\*\\*`), `skill names the ${job} job`);
  }

  // Every hosted tool and call.
  for (const tool of LIVE) {
    assert.ok(skill.includes("`" + tool.id + "`"), `skill table has ${tool.id}`);
    assert.ok(namesCall(skill, tool), `skill names the call for ${tool.id}`);
  }
  // Every local command, each accepted by the CLI.
  const commands = await assertCliCommands("SKILL.md", skill, { min: LOCAL_TOOLS.length });
  for (const tool of LOCAL_TOOLS) {
    assert.ok(commands.some((argv) => argv[0] === tool.cliName), `skill runs \`tooldrawer ${tool.cliName}\``);
  }
  // Install commands come from src/client-setup.js.
  assert.ok(skill.includes("`" + LOCAL_MCP_COMMAND + "`"), "skill gives the local MCP command");
  for (const id of ["claude-code", "codex"]) {
    assert.ok(skill.includes(clientSetup(id).local.command), `skill uses the ${id} command from src/client-setup.js`);
  }
  for (const [, command] of skill.matchAll(/`((?:claude|codex|gemini) mcp add [^`]+)`/g)) {
    const known = ["claude-code", "codex", "gemini"].flatMap((id) => [clientSetup(id).local.command, clientSetup(id).remote.command]);
    assert.ok(known.includes(command), `skill command matches src/client-setup.js: ${command}`);
  }
  assert.doesNotMatch(skill, /tooldrawer@\d/, "skill follows the latest release");
});

test("the local recipes match stdio schemas and link the output checks from each guide", { skip: !generated && "run npm run build:ui first" }, async () => {
  const json = await (await get("/tools.json")).json();
  const index = await (await get("/llms.txt")).text();
  const full = await (await get("/llms-full.txt")).text();
  assert.ok(index.includes(`[Local stdio calls and output checks](${ORIGIN}/tools.json)`));
  for (const page of [index, full]) {
    assert.ok(page.includes(LOCAL_NPX + " list --json"));
    assert.ok(page.includes(LOCAL_NPX + " schema transcribe"));
    assert.ok(page.includes("structuredContent.path"));
    assert.doesNotMatch(page, /tooldrawer(?:@latest)? (?:schema )?<command>/);
  }
  const expected = Object.fromEntries(LOCAL_TOOLS.map(tool => [tool.id === "speak" ? "voice" : tool.id, tool.mcpName])
    .filter(([id]) => LOCAL_CLI_EXAMPLES[id]));
  const recipes = json.tools.filter(entry => entry.localRecipe);
  assert.deepEqual(Object.fromEntries(recipes.map(entry => [entry.id, entry.localRecipe.call.name])), expected);
  for (const { id, guideUrl, localRecipe, cliCommand } of recipes) {
    const { call, check } = localRecipe;
    const tool = LOCAL_TOOLS.find(t => t.mcpName === call.name);
    const [argv] = cliCommands(cliCommand);
    assert.equal(argv[0], tool.cliName);
    const schema = tool.jsonSchema.input;
    const args = call.arguments;
    assert.ok(args.outputPath && args.outputPath !== args.inputPath);
    assert.ok(argv.includes("-o") && argv[argv.indexOf("-o") + 1] === args.outputPath, id + " saves the same file via CLI and stdio");
    if (id === "upscale") {
      assert.equal(args.width, undefined);
      // The published command line stops at a lower scale than this checkout, so the check names neither.
      assert.match(check, /this version’s upscale limit/);
      assert.doesNotMatch(check, /\d×/);
    }
    if (id === "transcribe") {
      assert.equal(args.format, "text");
      assert.match(args.outputPath, /\.txt$/);
      assert.ok(argv.includes("--format") && argv[argv.indexOf("--format") + 1] === args.format);
    }
    assert.ok(id === "voice" ? args.text : args.inputPath);
    assert.equal(args.overwrite, undefined);
    for (const key of schema.required ?? []) assert.ok(key in args, id + " requires " + key);
    for (const [key, value] of Object.entries(args)) {
      const field = schema.properties[key];
      assert.equal(typeof value, field?.type, id + "." + key);
      if (field.enum) assert.ok(field.enum.includes(value));
    }
    const guide = await (await get(new URL(guideUrl).pathname)).text();
    for (const text of [guide, full]) {
      assert.ok(text.includes(JSON.stringify(call)), id);
      assert.ok(text.includes(check), id);
      assert.ok(text.includes(cliCommand), id);
    }
  }
});

for (const endpoint of ["/mcp", "/mcp/claude"]) {
  test(endpoint + " exposes verified skill resources independently of the UI panel", { skip: !generated && "run npm run build:ui first" }, async () => {
    const index = await (await get("/.well-known/agent-skills/index.json")).json();
    async function rpc(method, params = {}) {
      const res = await worker.fetch(new Request(ORIGIN + endpoint, {
        method: "POST",
        headers: {"content-type":"application/json", accept:"application/json, text/event-stream"},
        body: JSON.stringify({jsonrpc:"2.0", id:42, method, params}),
      }), env, ctx);
      return res.json();
    }
    const init = await rpc("initialize", {protocolVersion:"2025-11-25"});
    assert.deepEqual(init.result.capabilities.extensions["io.modelcontextprotocol/skills"], {});
    const {result} = await rpc("skills/list");
    assert.equal(result.resultType, "complete");
    assert.deepEqual(result.skills.map(s => s.frontmatter.name), index.skills.map(s => s.name));
    for (const entry of index.skills) {
      const uri = "skill://tooldrawer/" + entry.name + "/SKILL.md";
      const text = await (await get(entry.url)).text();
      const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
      assert.equal(entry.digest, digest);
      const {skill} = (await rpc("skills/get", {uri})).result;
      assert.deepEqual(skill, result.skills.find(s => s.uri === uri));
      assert.deepEqual(skill.frontmatter, {name:entry.name, description:entry.description});
      assert.ok(text.startsWith("---\nname: " + entry.name + "\ndescription: " + entry.description + "\n---\n"));
      assert.deepEqual(skill.resources, [{uri, digest, size:Buffer.byteLength(text)}]);
      assert.deepEqual((await rpc("resources/read",{uri})).result.contents, [{uri,mimeType:"text/markdown",text}]);
    }
    for (const uri of ["skill://tooldrawer/unknown/SKILL.md","skill://tooldrawer/../SKILL.md","file:///example",null]) {
      for (const method of ["skills/get","resources/read"]) assert.equal((await rpc(method,{uri})).error.code,-32602);
    }
  });
}

test("model directory contains unique, pinned metadata for the measured exports", () => {
  const rows = readJson("public/local-models.json");
  const manifest = readJson("src/tools/model-files.json");
  assert.ok(rows.length >= 200);
  assert.equal(new Set(rows.map(r => r.name)).size, rows.length);
  for (const row of rows) {
    assert.match(row.name, /^[A-Za-z0-9_.-]+$/);
    assert.match(row.revision, /^[a-f0-9]{40}$/);
    assert.match(row.file, /^onnx\/[^/]+\.onnx$/);
    assert.ok(Number.isSafeInteger(row.bytes) && row.bytes > 0);
    assert.ok(row.license && row.task);
    assert.equal(typeof row.transformers, "boolean");
  }
  for (const id of ["Kokoro-82M-v1.0-ONNX","moonshine-tiny-ONNX","ormbg-ONNX"]) {
    assert.equal(rows.find(row => row.name === id)?.revision, manifest[id].revision);
  }
});
