// Every MCP client setup people can copy comes from CLIENT_SETUP in
// src/client-setup.js. This test checks the catalog itself, decodes every
// one-click link back to its config, and checks every install command, JSON
// config and link in the READMEs, llms-install.md, docs and the /install page
// against the catalog.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { AGENT_COMMANDS, HOSTED_MCP_URL, LOCAL_CLI_EXAMPLES, LOCAL_MCP_COMMAND, LOCAL_NAME, LOCAL_PREFETCH, LOCAL_STDIO, REMOTE_NAME } from "../src/connectors.js";
import { CLIENT_SETUP, CLIENTS_CHECKED, INSTALL_LINKS, clientSetup } from "../src/client-setup.js";
import { CLIENTS_RUN, SETUP_PROMPT } from "../src/setup-prompt.js";
import { SHARED_FILES } from "../scripts/sync-cli-shared.mjs";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { runCli } from "../packages/tooldrawer/src/cli.mjs";
import { CODES } from "../packages/tooldrawer/src/core/errors.mjs";
import { BATCH_NOTE, INSTALL_TOOLS, NOT_ON_NPM, VIDEO_NOTE, installMarkdown } from "../src/worker/install-md.js";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const VERSION = JSON.parse(read("packages/tooldrawer/package.json")).version;
const REQUIRED = ["claude-code", "claude-desktop", "cursor", "vscode", "windsurf", "goose", "lmstudio", "cline", "zed", "codex", "chatgpt"];
const DOCS = ["README.md", "packages/tooldrawer/README.md", "llms-install.md", "docs/agent-cli.md", "docs/listings/install-links.md", "public/install.html"];
const STDIO = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };
const sides = (client) => ["remote", "local"].filter((side) => client[side]).map((side) => [side, client[side]]);
const decodeHtml = (text) => text.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const fromBase64 = (value) => JSON.parse(Buffer.from(value, "base64").toString("utf8"));

// A server entry is right when it reaches the right place: the hosted URL, or the published package over stdio.
function assertServer(name, entry, where) {
  if (name === REMOTE_NAME) {
    assert.equal(entry.url ?? entry.uri ?? entry.serverUrl, HOSTED_MCP_URL, `${where}: ${name} points at the hosted URL`);
    assert.equal(entry.command, undefined, `${where}: ${name} is remote`);
  } else {
    assert.equal(name, LOCAL_NAME, `${where}: server is named ${REMOTE_NAME} or ${LOCAL_NAME}, not ${name}`);
    assert.equal(entry.command, STDIO.command, `${where}: ${name} command`);
    assert.deepEqual(entry.args, STDIO.args, `${where}: ${name} args`);
  }
}

// Every server entry the catalog publishes for a name, for matching config blocks in docs.
const catalogEntries = new Map([[REMOTE_NAME, []], [LOCAL_NAME, []]]);
for (const client of CLIENT_SETUP) {
  for (const [, entry] of sides(client)) {
    for (const servers of Object.values(entry.config ?? {})) {
      for (const [name, server] of Object.entries(servers)) catalogEntries.get(name).push(JSON.stringify(server));
    }
  }
}
const catalogCommands = new Set(CLIENT_SETUP.flatMap((client) => sides(client).map(([, entry]) => entry.command).filter(Boolean)));
const catalogLinks = new Set(CLIENT_SETUP.flatMap((client) => sides(client).flatMap(([, entry]) => Object.values(entry.links ?? {}))));

test("the catalog covers every client, cites official docs and says how each entry was checked", () => {
  const ids = CLIENT_SETUP.map((client) => client.id);
  assert.deepEqual([...new Set(ids)], ids, "client ids are unique");
  for (const id of REQUIRED) assert.ok(ids.includes(id), `CLIENT_SETUP has ${id}`);
  for (const date of [CLIENTS_CHECKED, CLIENTS_RUN]) assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  for (const client of CLIENT_SETUP) {
    if (REQUIRED.includes(client.id)) assert.ok(client.docs.length > 0, `${client.id} cites official docs`);
    for (const url of client.docs) assert.match(url, /^https:\/\//, `${client.id} docs URL`);
    assert.ok(client.remote || client.local, `${client.id} offers a server`);
    if (!client.remote || !client.local) assert.ok(client.unsupported, `${client.id} says why a server is not offered`);
    for (const [side, entry] of sides(client)) {
      assert.ok(["run", "docs"].includes(entry.verified), `${client.id}.${side}.verified`);
      assert.ok(entry.command || entry.config || entry.steps || entry.links || entry.yaml, `${client.id}.${side} gives something to copy`);
    }
  }
  // The clients whose CLIs ran here stay marked as run.
  for (const id of ["claude-code", "cursor", "codex", "gemini", "openclaw"]) for (const [side, entry] of sides(clientSetup(id))) assert.equal(entry.verified, "run", `${id}.${side}`);
  assert.equal(clientSetup("chatgpt").local, null, "ChatGPT has no local servers");
});

test("OpenClaw gives long recordings more time than server startup", () => {
  const command = clientSetup("openclaw").local.command;
  assert.match(command, / --connect-timeout 60\b/);
  assert.match(command, / --timeout 1800\b/);
});

test("every config, command and file snippet reaches the right server", () => {
  for (const client of CLIENT_SETUP) {
    for (const [side, entry] of sides(client)) {
      const where = `${client.id}.${side}`;
      const name = side === "remote" ? REMOTE_NAME : LOCAL_NAME;
      if (entry.config) {
        const [key, ...others] = Object.keys(entry.config);
        assert.equal(others.length, 0, `${where}: one top-level key`);
        assert.ok(["mcpServers", "servers", "context_servers"].includes(key), `${where}: top-level key ${key}`);
        assert.deepEqual(Object.keys(entry.config[key]), [name], `${where}: server name`);
        assertServer(name, entry.config[key][name], where);
        assert.doesNotThrow(() => JSON.parse(JSON.stringify(entry.config)));
      }
      if (entry.command) {
        assert.match(entry.command, new RegExp(`\\s${name}(\\s|$)`), `${where}: command names ${name}`);
        if (side === "remote") assert.ok(entry.command.endsWith(" " + HOSTED_MCP_URL), `${where}: command ends with the hosted URL`);
        else if (client.id !== "openclaw") assert.ok(entry.command.endsWith(" " + LOCAL_MCP_COMMAND), `${where}: command runs ${LOCAL_MCP_COMMAND}`);
      }
      if (entry.toml) {
        assert.ok(entry.toml.startsWith(`[mcp_servers.${name}]\n`), `${where}: toml table`);
        assert.ok(side === "remote" ? entry.toml.includes(`url = "${HOSTED_MCP_URL}"`) : entry.toml.includes(`args = [${STDIO.args.map((arg) => JSON.stringify(arg)).join(", ")}]`), `${where}: toml body`);
      }
      if (entry.yaml) {
        assert.ok(entry.yaml.startsWith(`extensions:\n  ${name}:\n`), `${where}: yaml key`);
        assert.ok(side === "remote" ? entry.yaml.includes(`uri: ${HOSTED_MCP_URL}`) : entry.yaml.includes(`cmd: npx\n    args: [${STDIO.args.join(", ")}]`), `${where}: yaml body`);
      }
      if (entry.steps) assert.ok(entry.steps.length > 20, `${where}: steps`);
    }
  }
  // OpenClaw passes each argument with --arg.
  assert.ok(clientSetup("openclaw").local.command.includes("--command npx" + STDIO.args.map((arg) => " --arg " + arg).join("")));
});

test("the local server starts the current release, offline too, and never runs install scripts", () => {
  // The bare name lets an old global copy answer, npm's retries outlast every client's wait, and
  // onnxruntime-node's install script downloads unused GPU files on Linux x64.
  assert.deepEqual(STDIO.args, ["-y", "--ignore-scripts", "--fetch-retries=0", "tooldrawer@latest", "mcp"]);
  // npx caches by the text of the package name, so the first download must use the same text. It keeps npm's retries.
  assert.equal(LOCAL_PREFETCH, "npx -y --ignore-scripts tooldrawer@latest --version");
  for (const file of ["packages/tooldrawer/README.md", "llms-install.md", "docs/agent-cli.md", "docs/listings/install-links.md", "public/install.html"]) {
    const text = read(file);
    assert.ok(text.includes(LOCAL_PREFETCH), `${file} gives the first download`);
    assert.ok(text.indexOf(LOCAL_PREFETCH) < text.search(/<pre id="cmd-|claude mcp add --scope/), `${file}: the download comes before the first client`);
  }
});

// Website setup instructions can change independently of the installed CLI.
test("setup text can change after an npm publish without changing the package", () => {
  assert.ok(!SHARED_FILES.some(([source]) => source === "src/setup-prompt.js"));
  const catalog = read("src/client-setup.js");
  for (const name of ["SETUP_PROMPT", "FIRST_DOWNLOAD", "CLIENTS_RUN"]) assert.doesNotMatch(catalog, new RegExp(`const ${name}\\b`), name);
});

test("setup copy names only tools that exist", () => {
  const goose = sides(clientSetup("goose")).map(([, entry]) => new URL(entry.links.app).searchParams.get("description"));
  for (const text of [...goose, SETUP_PROMPT, read("public/install.html"), read("Dockerfile"), read("src/brand.js"), read("docs/listings/README.md")]) {
    assert.doesNotMatch(text, /redact|\bocr\b|spreadsheet|ten (?:media|tools)|audio enhancer/i);
  }
});

test("every one-click link decodes to the same server config", () => {
  let checked = 0;
  for (const client of CLIENT_SETUP) {
    for (const [side, entry] of sides(client)) {
      const name = side === "remote" ? REMOTE_NAME : LOCAL_NAME;
      for (const [kind, link] of Object.entries(entry.links ?? {})) {
        const where = `${client.id}.${side}.links.${kind}`;
        const url = new URL(link);
        let decoded;
        if (/^(https:\/\/cursor\.com\/install-mcp|cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install|lmstudio:\/\/add_mcp)/.test(link)) {
          assert.equal(url.searchParams.get("name"), name, `${where} name`);
          decoded = fromBase64(url.searchParams.get("config"));
          assert.equal(encodeURIComponent(url.searchParams.get("config")), link.split("config=")[1], `${where}: config is URL-encoded`);
        } else if (link.startsWith("https://vscode.dev/redirect?url=")) {
          const inner = url.searchParams.get("url");
          assert.match(inner, kind === "insiders" ? /^vscode-insiders:mcp\/install\?/ : /^vscode:mcp\/install\?/, where);
          decoded = JSON.parse(decodeURIComponent(inner.split("install?")[1]));
          assert.equal(decoded.name, name, `${where} name`);
          delete decoded.name;
          const file = entry.config.mcpServers[name];
          assert.deepEqual(decoded, Object.fromEntries(Object.entries(file).filter(([key]) => key !== "tools")), `${where} matches the config file entry`);
        } else if (link.startsWith("goose://extension?")) {
          assert.equal(url.searchParams.get("id"), name, `${where} id`);
          assert.equal(url.searchParams.get("timeout"), "300", `${where} timeout`);
          decoded = side === "remote"
            ? { url: url.searchParams.get("url"), type: url.searchParams.get("type") }
            : { command: url.searchParams.get("cmd"), args: url.searchParams.getAll("arg") };
          if (side === "remote") assert.equal(decoded.type, "streamable_http", where);
          for (const [, value] of link.slice("goose://extension?".length).split("&").map((pair) => pair.split("="))) {
            assert.doesNotMatch(value, /[ :/@,]/, `${where}: every value is URL-encoded`);
          }
        } else {
          assert.fail(`${where}: unknown link type ${link}`);
        }
        assertServer(name, decoded, where);
        if (entry.config && !link.startsWith("https://vscode.dev")) {
          assert.deepEqual(decoded, Object.values(entry.config)[0][name], `${where} matches the config file entry`);
        }
        checked++;
      }
    }
  }
  assert.ok(checked >= 10, `checked ${checked} links`);
  // The builders round-trip arbitrary configs too.
  const sample = { url: "https://example.com/mcp" };
  assert.deepEqual(fromBase64(new URL(INSTALL_LINKS.cursor("x", sample)).searchParams.get("config")), sample);
});

test("README, package README, llms-install.md, docs and /install match the catalog", () => {
  for (const file of DOCS) {
    const raw = read(file);
    const text = file.endsWith(".html") ? decodeHtml(raw) : raw;

    // Install commands.
    for (const [line] of text.matchAll(/(?:claude|codex|gemini|openclaw|cline) mcp add [^\n`<]+/g)) {
      assert.ok(catalogCommands.has(line.trim()), `${file}: \`${line.trim()}\` is not a command in src/client-setup.js`);
    }

    // JSON config blocks: any block that names a ToolDrawer server must match a catalog entry.
    const blocks = file.endsWith(".html")
      ? [...raw.matchAll(/<pre id="[\w-]+"><code>([\s\S]*?)<\/code><\/pre>/g)].map((m) => decodeHtml(m[1]))
      : [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
    for (const block of blocks) {
      if (!/"tooldrawer(-local)?"/.test(block) || !block.trim().startsWith("{")) continue;
      const json = JSON.parse(block);
      const [key] = Object.keys(json);
      assert.ok(["mcpServers", "servers", "context_servers"].includes(key), `${file}: JSON block top-level key ${key}`);
      for (const [name, entry] of Object.entries(json[key])) {
        assert.ok(catalogEntries.get(name)?.includes(JSON.stringify(entry)), `${file}: ${name} entry ${JSON.stringify(entry)} is not in src/client-setup.js`);
      }
    }

    // One-click links.
    for (const [link] of text.matchAll(/(?:https:\/\/cursor\.com\/install-mcp|cursor:\/\/anysphere\.cursor-deeplink|https:\/\/vscode\.dev\/redirect|lmstudio:\/\/add_mcp|goose:\/\/extension)[^\s)`"'<]*/g)) {
      assert.ok(catalogLinks.has(link), `${file}: link ${link.slice(0, 80)}… is not in src/client-setup.js`);
    }

    // Hosted URL and package name.
    for (const [url] of text.matchAll(/https:\/\/tooldrawer\.app\/mcp\S*/g)) {
      assert.match(url, /^https:\/\/tooldrawer\.app\/mcp(?:\/server-card|\/claude)?(?:[`.,)\s"]|$)/, `${file}: hosted URL ${url}`);
    }
    assert.doesNotMatch(text, /npx (?:-y )?(?!tooldrawer\b)@?[\w./-]*tooldrawer/, `${file}: npx runs the tooldrawer package`);

    // No stale versions: a pinned install or a stated release must be the current one.
    assert.doesNotMatch(text, /tooldrawer@\d/, `${file}: no pinned tooldrawer@version`);
    for (const [, version] of text.matchAll(/(?:tooldrawer|ToolDrawer|public at|The) (\d+\.\d+\.\d+)(?! or later)\b/g)) {
      assert.equal(version, VERSION, `${file}: says ${version}, package is ${VERSION}`);
    }
    // Local tool count.
    const words = { 5: "five", 6: "six", 7: "seven", 8: "eight", 10: "ten", 11: "eleven", 12: "twelve", 13: "thirteen", 14: "fourteen" };
    for (const [, count] of text.matchAll(/\b(\w+) (?:tools on local files|local tools)\b/gi)) {
      assert.ok([String(LOCAL_TOOLS.length), words[LOCAL_TOOLS.length], words[LOCAL_TOOLS.length][0].toUpperCase() + words[LOCAL_TOOLS.length].slice(1)].includes(count), `${file}: "${count} tools on local files", package has ${LOCAL_TOOLS.length}`);
    }
  }
});

test("setup offers the commands npm has and none it lacks", async () => {
  // These calls are present in both npm 0.11.0 and 0.11.1.
  for (const id of ["find-moments", "identify-speakers", "remove-music"]) {
    assert.equal(INSTALL_TOOLS.find(tool => tool.path === "/" + id).local, id.replaceAll("-", "_"));
    assert.ok(LOCAL_CLI_EXAMPLES[id]?.startsWith(LOCAL_PREFETCH.replace("--version", id + " ")));
  }
  for (const { id, cliName } of LOCAL_TOOLS) {
    const page = id === "speak" ? "voice" : id;
    assert.equal(NOT_ON_NPM.includes(page), !Object.hasOwn(LOCAL_CLI_EXAMPLES, page), `${cliName} is offered through npx or listed in NOT_ON_NPM, never both`);
  }
  const local = (id) => INSTALL_TOOLS.find((tool) => tool.path === "/" + id).local;
  assert.equal(local("edit-video"), "edit_video");
  assert.equal(local("reframe-video"), "reframe_video");
  assert.equal(local("add-captions"), "add_captions");
  const guides = [...DOCS, "docs/edit-video.md", "docs/reframe-video.md", "docs/mcp-tools.md", "docs/agent-skills.md", "docs/app-design.md", "docs/architecture.md"];
  for (const id of NOT_ON_NPM) {
    assert.ok(LOCAL_TOOLS.some((tool) => tool.id === id), `${id} is in this checkout`);
    assert.equal(local(id), null, id);
  }
  for (const file of guides) {
    const text = read(file);
    for (const line of text.split("\n").filter((line) => /edit[-_]video|Remove Fillers/.test(line))) {
      assert.doesNotMatch(line, /(?:n[’']t|not) (?:on|in) (?:the )?(?:published )?npm(?: package)? yet/, `${file}: npm has edit-video`);
    }
    assert.doesNotMatch(text, /(?:reframe|batch)[^\n]*(?:source checkout only|not (?:on|in) (?:the )?(?:published )?npm)/i, `${file}: 0.9.0 has both`);
    if (/npx [^\n`]*tooldrawer(?:@latest)? (?:batch|reframe-video)|`run_batch`/.test(text)) assert.match(text, /0\.9\.0 or later/, `${file}: names the first version`);
    for (const id of NOT_ON_NPM) {
      assert.doesNotMatch(text, new RegExp(`npx [^\\n\`]*tooldrawer(?:@latest)? (?:cache prepare )?${id}`), `${file}: npx can't run ${id}`);
    }
  }
  const page = installMarkdown("https://tooldrawer.app");
  assert.ok(page.includes(VIDEO_NOTE) && read("public/install.html").includes(VIDEO_NOTE));
  assert.ok(page.includes(BATCH_NOTE) && decodeHtml(read("public/install.html")).includes(BATCH_NOTE.replaceAll("`", "")));
  const help = BATCH_NOTE.match(/`npx -y --ignore-scripts tooldrawer@latest ([^`]+)`/)?.[1];
  assert.equal(help, "batch --help");
  let usage = "";
  assert.equal(await runCli(help.split(" "), { stdout: { write: text => { usage += text; } } }), 0);
  assert.match(usage, /--steps/);
  assert.match(VIDEO_NOTE, /Reframe Video needs the same setup\. Its local command needs version 0\.9\.0 or later/);
  // Check capabilities by name. A newer server can list extra tools.
  const published = new Set([...INSTALL_TOOLS.map(tool => tool.local), "run_batch"]);
  for (const call of ["speak", "transcribe", "add_captions", "reframe_video", "run_batch"]) {
    assert.ok(published.has(call), call);
    assert.ok(SETUP_PROMPT.includes(call), call);
  }
  assert.match(SETUP_PROMPT, /0\.10\.0 or later/);
  const install = read("llms-install.md");
  for (const name of [...LOCAL_TOOLS.filter(t => !NOT_ON_NPM.includes(t.id)).map((tool) => tool.mcpName), "run_batch"]) assert.ok(install.includes("`" + name + "`"), `llms-install.md: ${name}`);
  assert.match(VIDEO_NOTE, /Cutting chosen words by number needs a newer command-line version that isn’t published yet\. To pick words on screen, open it in chat or on the website/);
  // It ships inside the package and can be read beside an older copy, so it says how to check.
  const shipped = (title) => read("packages/tooldrawer/README.md").split(`## ${title}\n`)[1].split("\n## ")[0];
  for (const [title, command] of [["Clean up a video", "list"], ["Make a wide video vertical", "list"], ["Run the same steps on many files", "batch --help"]]) {
    const check = shipped(title).indexOf("npx -y tooldrawer " + command);
    assert.ok(check > 0 && check < shipped(title).indexOf("```sh"), title + ": check the release before the command");
  }
  assert.match(shipped("Clean up a video"), /your release doesn't include it/);
});

test("the Remove Fillers & Pauses guide runs from npm or a checkout, then hands the MP4 to transcribe", async () => {
  const guide = read("docs/agent-cli.md").split("### 6. Remove Fillers & Pauses")[1].split("\n## ")[0];
  const setup = ["npm ci\n", "npm ci --prefix packages/tooldrawer\n", "npm run build:video-cli\n"].map((line) => guide.indexOf(line));
  assert.ok(setup.every((at, i) => at > (setup[i - 1] ?? 0)), "the setup lines come in order");

  // Every command parses. --help stops it before any work.
  const commands = [...guide.matchAll(/^(?:node packages\/tooldrawer\/bin\/tooldrawer\.mjs|npx -y tooldrawer) (.+)$/gm)].map((m) => m[1].split(" "));
  const sink = { write: () => true };
  for (const argv of commands) assert.equal(await runCli([...argv, "--help"], { stdout: sink, stderr: sink }), 0, argv.join(" "));
  const [edit, transcribe] = ["edit-video", "transcribe"].map((name) => commands.find(([command]) => command === name));
  assert.equal(transcribe[1], edit[edit.indexOf("-o") + 1], "transcribe reads the edited file");
  assert.match(transcribe[transcribe.indexOf("-o") + 1], /\.srt$/);

  const [result, calls] = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  const schema = Object.fromEntries(LOCAL_TOOLS.map((tool) => [tool.mcpName, tool.jsonSchema]));
  // The guide shows a saved edit. A list of numbered words is the other result.
  const { output } = schema.edit_video, check = new AjvJsonSchemaValidator().getValidator(output);
  assert.ok(check(result).valid, check(result).errorMessage);
  assert.equal(check({ ...result, analyzedOnly: true }).valid, false);
  assert.deepEqual(Object.keys(result).filter((key) => key !== "ok" && !Object.hasOwn(output.properties, key)), []);
  for (const { name, arguments: args } of calls) for (const key of Object.keys(args)) assert.ok(key in schema[name].input.properties, `${name}.${key}`);
  assert.equal(calls[1].arguments.inputPath, calls[0].arguments.outputPath);
  for (const key of Object.keys(schema.edit_video.input.properties)) assert.ok(guide.includes("`" + key), `${key} is explained`);
});

test("the Reframe Video guide matches the command, and reframes the edited video last", async () => {
  const guide = read("docs/agent-cli.md").split("### 7. Reframe Video")[1].split("\n## ")[0];
  const commands = [...guide.matchAll(/^npx -y tooldrawer (.+)$/gm)].map((m) => m[1].split(" "));
  const sink = { write: () => true };
  for (const argv of commands) assert.equal(await runCli([...argv, "--help"], { stdout: sink, stderr: sink }), 0, argv.join(" "));
  const edit = commands.find(([command]) => command === "edit-video"), last = commands.at(-1);
  assert.deepEqual([last[0], last[1]], ["reframe-video", edit[edit.indexOf("-o") + 1]], "it reads the edited file");

  const { input, output } = LOCAL_TOOLS.find((tool) => tool.id === "reframe-video").jsonSchema;
  const result = JSON.parse(guide.match(/```json\n([\s\S]*?)```/)[1]);
  // The guide shows a full export. A short receipt and an inspection have
  // different required fields, and none of them includes every optional field.
  const check = new AjvJsonSchemaValidator().getValidator(output);
  const verdict = check(result);
  assert.ok(verdict.valid, verdict.errorMessage);
  assert.ok(result.scenes?.length && result.path && result.outputPath === result.path);
  assert.deepEqual(Object.keys(result).filter(key => key !== "ok" && !Object.hasOwn(output.properties, key)), []);
  assert.equal(check({ ...result, scenes: undefined }).valid, false);
  assert.equal(check({ ...result, analyzedOnly: true }).valid, false);
  assert.ok(output.properties.layout.enum.includes(result.layout));
  for (const key of Object.keys(input.properties)) assert.ok(guide.includes("`" + key), `${key} is explained`);
  for (const mode of input.properties.mode.enum) assert.ok(guide.includes(`\`--mode ${mode}\``) && guide.includes(`\`mode: "${mode}"\``), mode);
});

test("the guide lists every error code the package can give, with its exit code", () => {
  const src = "packages/tooldrawer/src/";
  for (const file of readdirSync(new URL("../" + src, import.meta.url), { recursive: true })) {
    // The browser's own codes never leave the tool that runs it.
    if (!file.endsWith(".mjs") || file.startsWith("video-runtime")) continue;
    for (const [, code] of read(src + file).matchAll(/\bcode: "([a-z_]+)"/g)) {
      assert.ok(Object.hasOwn(CODES, code), `${file} uses "${code}", so add it to CODES in core/errors.mjs`);
    }
  }
  const rows = Object.fromEntries([...read("docs/agent-cli.md").matchAll(/^\| `([a-z_]+)` \| `([0-9])` \| \S/gm)]
    .map(([, code, exit]) => [code, Number(exit)]));
  for (const code of Object.keys({ ...CODES, ...rows })) {
    assert.equal(rows[code], CODES[code], `${code} exits with ${CODES[code]} in core/errors.mjs, and with ${rows[code]} in the table in docs/agent-cli.md`);
  }
});

test("the generated client section of install-links.md is up to date", () => {
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/render-install-links.mjs", import.meta.url)), "--check"], { stdio: "pipe" });
});

test("the README pairs each featured web tool with its listed call and guide", async () => {
  const { TOOLS_CATALOG } = await import("../src/worker/catalog.js");
  const { websiteApps } = await import("../src/website.js");
  const { searchPagesFor } = await import("../src/search-paths.js");
  const readme = read("README.md");
  const origin = new URL(HOSTED_MCP_URL).origin;
  const hosted = TOOLS_CATALOG.filter(t => t.status === "live");
  const calls = new Set(hosted.map(t => t.mcpToolName));
  assert.ok(readme.includes(`${hosted.length} panels available through ${calls.size} tool calls`));
  for (const tool of hosted.filter(t => Object.hasOwn(websiteApps, t.id))) {
    const row = readme.split("\n").find(line => line.startsWith("| [") && line.includes(`](${origin}${tool.path})`));
    assert.ok(row, `missing browser link for ${tool.id}`);
    assert.ok(row.split("|")[2].includes("`" + tool.mcpToolName + "`"), `wrong MCP call for ${tool.id}`);
    for (const [path] of searchPagesFor(tool.id)) {
      assert.ok(readme.includes(`](${origin}${path})`), `missing guide link for ${path}`);
    }
  }
});

test("/docs asks for the first download before any local client command", async () => {
  const { renderDocsPage } = await import("../src/worker/pages.js");
  const page = decodeHtml(renderDocsPage(new URL(HOSTED_MCP_URL).origin));
  const prefetch = page.indexOf(LOCAL_PREFETCH);
  assert.ok(prefetch > 0, "prefetch line");
  for (const { name, cmd } of AGENT_COMMANDS) assert.ok(page.indexOf(cmd) > prefetch, `${name} comes after it`);
});

test("/privacy names every host the npm package contacts", () => {
  const pages = read("src/worker/pages.js");
  const paragraph = pages.split("\n").find((line) => line.includes("<code>tooldrawer</code> npm package runs tools on your computer"));
  assert.ok(paragraph, "npm package paragraph");
  assert.ok(paragraph.includes("<code>files.pythonhosted.org</code>"));
  const hosts = new Set([
    "core/assets.mjs",
    "core/doctor.mjs",
    "core/diagnostics.mjs",
    "core/origin-assets.mjs",
    "shared/delivery-policy.js",
  ].flatMap((file) =>
    [...read(`packages/tooldrawer/src/${file}`).matchAll(/https:\/\/([a-z0-9.-]+\.[a-z]+)/g)].map((m) => m[1])));
  hosts.delete("tooldrawer.app"); // "this site"
  hosts.delete("cdn.jsdelivr.net"); // browser-only npm runtime pins in shared delivery-policy.js; CLI bundles RNNoise
  assert.ok(hosts.size >= 3, [...hosts].join(", "));
  for (const host of hosts) assert.ok(paragraph.includes(`<code>${host}</code>`), host);
});
