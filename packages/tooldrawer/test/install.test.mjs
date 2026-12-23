// `tooldrawer install` against scratch home folders. The clients and npx are
// stand-in scripts on PATH, so no real app or setting is ever touched.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { INSTALL_CLIENTS, install } from "../src/install.mjs";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { LOCAL_MCP_COMMAND, LOCAL_STDIO } from "../src/shared/connectors.js";
import { clientSetup } from "../src/shared/client-setup.js";

const BIN = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const NAME = "tooldrawer-local";
const ENTRY = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };
const read = (file) => readFile(file, "utf8");
const readJson = async (file) => JSON.parse(await read(file));

describe("tooldrawer install", { skip: process.platform === "win32" && "uses shell scripts as stand-in clients" }, () => {
  let home, bin, cursorFile;

  // A stand-in program that writes down how it was called.
  async function program(name, body = "") {
    const file = path.join(bin, name);
    await writeFile(file, `#!/bin/sh\necho "${name} $*" >> "${home}/calls.log"\n${body}\n`);
    await chmod(file, 0o755);
  }
  const calls = async () => (await read(path.join(home, "calls.log")).catch(() => "")).trim().split("\n").filter(Boolean);
  let extraEnv, cwd;
  const run = (...args) => new Promise((resolve) => {
    // A strict umask must not strip permissions from an existing config.
    const child = execFile(process.execPath, ["--import=data:text/javascript,process.umask(0o077)", BIN, "install", ...args], {
      cwd, timeout: 60_000, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...extraEnv },
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdin.end();
  });
  const json = async (...args) => {
    const { code, stdout } = await run(...args, "--json");
    return { code, ...JSON.parse(stdout) };
  };
  const cursor = async (text) => {
    await mkdir(path.dirname(cursorFile), { recursive: true });
    if (text !== undefined) await writeFile(cursorFile, text);
  };

  beforeEach(async () => {
    home = await realpath(await mkdtemp(path.join(os.tmpdir(), "td-install-")));
    bin = path.join(home, "bin");
    extraEnv = {};
    cwd = home;
    await mkdir(bin);
    cursorFile = path.join(home, ".cursor", "mcp.json");
    // The clients' npx command -> this checkout.
    await program("npx", `shift ${LOCAL_STDIO.args.indexOf("mcp")}\nexec "${process.execPath}" "${BIN}" "$@"`);
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it("takes every client's setup from the shared catalog", () => {
    for (const id of INSTALL_CLIENTS) assert.ok(clientSetup(id).local, id);
  });

  it("finds installed apps, sets up each one and checks the server", async () => {
    await cursor();
    for (const name of ["claude", "codex", "gemini"]) await program(name);
    const result = await json("--yes");
    assert.equal(result.code, 0);
    assert.deepEqual(result.clients.map((c) => [c.id, c.status]),
      [["claude-code", "added"], ["codex", "added"], ["gemini", "added"], ["cursor", "added"]]);
    const ran = await calls();
    for (const id of ["claude-code", "codex", "gemini"]) assert.ok(ran.includes(clientSetup(id).local.command), id);
    assert.deepEqual((await readJson(cursorFile)).mcpServers, { [NAME]: ENTRY });
    assert.deepEqual(result.check.tools, [...LOCAL_TOOLS.map((tool) => tool.mcpName), "run_batch"]);
    assert.match(result.next, /voiceover/);
  });

  it("--dry-run shows the change and touches nothing", async () => {
    await cursor('{"mcpServers":{}}');
    await program("claude");
    const { code, stdout } = await run("--dry-run");
    assert.equal(code, 0);
    assert.ok(stdout.includes(clientSetup("claude-code").local.command));
    assert.ok(stdout.includes(cursorFile));
    assert.ok(stdout.includes(JSON.stringify(ENTRY)));
    assert.deepEqual(await calls(), [], "no client and no npx ran");
    assert.equal(await read(cursorFile), '{"mcpServers":{}}');
    assert.deepEqual(await readdir(path.dirname(cursorFile)), ["mcp.json"]);
  });

  it("needs --yes outside a terminal", async () => {
    await cursor();
    const human = await run("cursor");
    assert.equal(human.code, 2);
    assert.match(human.stderr, /Nothing was changed\. Pass --yes/);
    const machine = await json("cursor");
    assert.equal(machine.code, 2);
    assert.equal(machine.error.details.clients[0].status, "planned");
    assert.deepEqual(await readdir(path.dirname(cursorFile)), []);
  });

  it("keeps other servers, unknown keys, indentation and file mode, and saves a backup", async () => {
    const before = JSON.stringify({ theme: "dark", mcpServers: { other: { command: "foo", env: { A: "b" } } }, last: [1, null] }, null, 4) + "\n";
    await cursor(before);
    await chmod(cursorFile, 0o640);
    const result = await json("cursor", "--yes");
    const after = await read(cursorFile);
    assert.deepEqual(JSON.parse(after), { theme: "dark", mcpServers: { other: { command: "foo", env: { A: "b" } }, [NAME]: ENTRY }, last: [1, null] });
    assert.match(after, /^ {4}"theme"/m);
    assert.equal((await lstat(cursorFile)).mode & 0o777, 0o640);
    assert.equal(await read(result.clients[0].backup), before);

    const again = await json("cursor", "--yes");
    assert.equal(again.code, 0);
    assert.equal(again.clients[0].status, "current");
    assert.equal(await read(cursorFile), after);
    assert.equal((await readdir(path.dirname(cursorFile))).length, 2, "a repeat run makes no second backup");
  });

  it("updates an older ToolDrawer entry and keeps what the person added to it", async () => {
    await cursor(JSON.stringify({ mcpServers: { [NAME]: { command: "node", args: ["old.mjs"], env: { TD_SPEECH_DIR: "/audio" } } } }));
    await json("cursor", "--yes");
    assert.deepEqual((await readJson(cursorFile)).mcpServers[NAME], { ...ENTRY, env: { TD_SPEECH_DIR: "/audio" } });
  });

  it("writes through a linked settings file", async () => {
    const real = path.join(home, "dotfiles.json");
    await writeFile(real, "{}");
    await cursor();
    await symlink(real, cursorFile);
    await json("cursor", "--yes");
    assert.ok((await lstat(cursorFile)).isSymbolicLink());
    assert.ok((await readJson(real)).mcpServers[NAME]);
  });

  it("refuses a file it cannot read as plain JSON and says what to add", async () => {
    for (const text of ['{\n  // mine\n  "mcpServers": {}\n}', "[]", '{"mcpServers": []}']) {
      await cursor(text);
      const { code, stdout } = await run("cursor", "--yes");
      assert.equal(code, 1, text);
      assert.match(stdout, /Nothing was changed\. Add this yourself/);
      assert.ok(stdout.includes(JSON.stringify(ENTRY)));
      assert.equal(await read(cursorFile), text);
      assert.deepEqual(await readdir(path.dirname(cursorFile)), ["mcp.json"]);
    }
    assert.deepEqual(await calls(), [], "nothing was set up, so the server is not started");
  });

  // Claude Code, Codex and Gemini CLI keep their servers in these files.
  async function saved({ claude, codex, gemini }) {
    for (const name of ["claude", "codex", "gemini"]) await program(name);
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(home, ".gemini"), { recursive: true });
    const files = [path.join(home, ".claude.json"), path.join(home, ".codex/config.toml"), path.join(home, ".gemini/settings.json")];
    await Promise.all([claude, codex, gemini].map((text, i) => writeFile(files[i], text)));
    return files;
  }
  const ARGS = ENTRY.args.map((arg) => JSON.stringify(arg)).join(", ");

  it("leaves an up-to-date server the client already has", async () => {
    const env = { TD_SPEECH_DIR: "/audio" };
    const texts = {
      claude: JSON.stringify({ mcpServers: { [NAME]: { type: "stdio", ...ENTRY, env } } }),
      codex: `[mcp_servers.${NAME}]\ncommand = 'npx' # mine\nargs = [\n  ${ARGS},\n]\n`,
      gemini: `{ // mine\n "mcpServers": { "${NAME}": ${JSON.stringify({ ...ENTRY, env })} } }`,
    };
    const files = await saved(texts);
    const result = await json("--yes");
    assert.deepEqual(result.clients.map((c) => c.status), ["current", "current", "current"]);
    assert.deepEqual(await calls(), [LOCAL_MCP_COMMAND], "only the check ran");
    assert.deepEqual(await Promise.all(files.map(read)), Object.values(texts));
  });

  it("updates an older server in place and keeps env and every other setting", async () => {
    const old = { command: "npx", args: ["-y", "tooldrawer@0.5.0", "mcp"], env: { TD_SPEECH_DIR: "/audio" } };
    const toml = (command, args) => `# mine\nmodel = "x"\n\n[mcp_servers.${NAME}]\ncommand = ${command} # keep\nargs = ${args}\nstartup_timeout_sec = 90\n\n` +
      `[mcp_servers.${NAME}.env]\nTD_SPEECH_DIR = "/audio"\n\n[mcp_servers.other]\ncommand = "node"\nargs = ["o.mjs"]\n`;
    const files = await saved({
      claude: JSON.stringify({ userID: "u", mcpServers: { [NAME]: { type: "stdio", ...old }, other: { command: "node" } } }),
      codex: toml('"npx"', '[\n  "-y",\n  "tooldrawer@0.5.0", "mcp",\n]'),
      gemini: JSON.stringify({ theme: "dark", mcpServers: { [NAME]: { ...old, trust: true } } }),
    });
    const before = await Promise.all(files.map(read));
    const plan = await run("--dry-run");
    assert.equal(plan.stdout.match(/It now runs: npx -y/g).length, 3);
    assert.ok(!plan.stdout.includes("/audio"), "env values are not printed");
    assert.deepEqual(await Promise.all(files.map(read)), before);

    const result = await json("--yes");
    assert.deepEqual(result.clients.map((c) => c.status), ["added", "added", "added"]);
    const claude = await readJson(files[0]);
    assert.deepEqual(claude, { userID: "u", mcpServers: { [NAME]: { type: "stdio", ...ENTRY, env: old.env }, other: { command: "node" } } });
    assert.equal(await read(files[1]), toml('"npx"', `[${ARGS}]`));
    assert.deepEqual((await readJson(files[2])).mcpServers[NAME], { ...ENTRY, env: old.env, trust: true });
    for (const [i, { backup }] of result.clients.entries()) assert.equal(await read(backup), before[i]);
    assert.deepEqual(await calls(), [LOCAL_MCP_COMMAND], "no client command dropped the env");
    assert.deepEqual((await json("--yes")).clients.map((c) => c.status), ["current", "current", "current"]);
  });

  // VS Code and Copilot CLI share this file. `tools` limits what they may use.
  const COPILOT = clientSetup("vscode").local.config.mcpServers[NAME];
  async function copilot(entry, dir = path.join(home, ".copilot")) {
    const file = path.join(dir, "mcp-config.json");
    await mkdir(dir, { recursive: true });
    await writeFile(file, typeof entry === "string" ? entry : JSON.stringify({ mcpServers: { [NAME]: entry } }));
    return file;
  }

  it("leaves the VS Code tool list a person chose, even an empty one", async () => {
    for (const tools of [["speak"], [], ["*"]]) {
      const file = await copilot({ ...COPILOT, tools });
      const before = await read(file);
      const result = await json("vscode", "--yes");
      assert.equal(result.clients[0].status, "current", JSON.stringify(tools));
      assert.equal(await read(file), before);
      assert.deepEqual(await readdir(path.dirname(file)), ["mcp-config.json"], "no backup without a change");
    }
  });

  it("keeps a narrowed VS Code tool list when it updates the command, and says so first", async () => {
    const old = { type: "stdio", command: "npx", args: ["-y", "tooldrawer@0.5.0", "mcp"], tools: ["speak"], env: { TD_SPEECH_DIR: "/audio" }, timeout: 5 };
    const file = await copilot(old);
    const before = await read(file);
    const plan = await run("vscode", "--dry-run");
    assert.ok(plan.stdout.includes('"tools":["speak"]'), "the plan shows the list it will save");
    assert.ok(!plan.stdout.includes('"*"'));
    assert.ok(!plan.stdout.includes("/audio"), "env values are not printed");
    const result = await json("vscode", "--yes");
    assert.deepEqual((await readJson(file)).mcpServers[NAME], { ...old, ...ENTRY });
    assert.equal(await read(result.clients[0].backup), before);
    assert.equal((await json("vscode", "--yes")).clients[0].status, "current");
  });

  it("does not widen VS Code access when it has to refuse", async () => {
    // Comments: the entry to paste keeps the person's list and leaves out env.
    const commented = `{ // mine\n "mcpServers": { "${NAME}": { "command": "node", "tools": ["speak"], "env": { "A": "secret" } } } }`;
    let file = await copilot(commented);
    let refused = await run("vscode", "--yes");
    assert.equal(refused.code, 1);
    assert.ok(refused.stdout.includes('"tools":["speak"]'));
    assert.ok(!refused.stdout.includes('"*"') && !refused.stdout.includes("secret"));
    assert.equal(await read(file), commented);

    // Unreadable even without comments: say to keep the list, since we cannot see it.
    const broken = `{ "mcpServers": { "${NAME}": { "command": "node", "tools": ["speak"], } } }`;
    file = await copilot(broken);
    refused = await run("vscode", "--yes");
    assert.equal(refused.code, 1);
    assert.match(refused.stdout, /If you already have a "tools" list there, keep yours\./);
    assert.ok(!refused.stdout.includes('"*"'));
    assert.equal(await read(file), broken);

    // Not a list of names: we cannot tell what was meant. Copilot CLI skips an entry with a plain string.
    for (const tools of ["speak", null, [1]]) {
      file = await copilot({ ...COPILOT, tools });
      const before = await read(file);
      refused = await run("vscode", "--yes");
      assert.equal(refused.code, 1);
      assert.match(refused.stdout, /is not a list of names\. Nothing was changed/);
      assert.ok(!refused.stdout.includes('"*"'));
      assert.equal(await read(file), before);
    }
  });

  it("uses COPILOT_HOME in place of ~/.copilot", async () => {
    const other = await copilot({ command: "node", args: ["old.mjs"] });
    const untouched = await read(other);
    extraEnv.COPILOT_HOME = path.join(home, "custom copilot");
    const file = path.join(extraEnv.COPILOT_HOME, "mcp-config.json");
    assert.ok((await run("vscode", "--dry-run")).stdout.includes(file), "the plan names the real file");
    assert.equal((await json("vscode", "--yes")).clients[0].status, "added");
    assert.deepEqual((await readJson(file)).mcpServers, { [NAME]: COPILOT });
    assert.equal((await json("vscode", "--yes")).clients[0].status, "current");
    assert.equal(await read(other), untouched);

    await copilot({ command: "node", args: ["old.mjs"], tools: ["speak"] }, extraEnv.COPILOT_HOME);
    const before = await read(file);
    const { backup } = (await json("vscode", "--yes")).clients[0];
    assert.deepEqual((await readJson(file)).mcpServers[NAME].tools, ["speak"]);
    assert.equal(path.dirname(backup), extraEnv.COPILOT_HOME);
    assert.equal(await read(backup), before);

    extraEnv.COPILOT_HOME = ""; // an empty value counts as unset
    assert.equal((await json("vscode", "--dry-run")).clients[0].file, other);
  });

  it("uses GEMINI_CLI_HOME, and keeps env, trust and tool limits there", async () => {
    // Like the real `gemini mcp add`: it replaces the whole entry in its own settings file.
    await program("gemini", `mkdir -p "\${GEMINI_CLI_HOME:-$HOME}/.gemini"\necho '${JSON.stringify({ mcpServers: { [NAME]: ENTRY } })}' > "\${GEMINI_CLI_HOME:-$HOME}/.gemini/settings.json"`);
    const added = async () => (await calls()).filter((call) => call.startsWith("gemini")).length;
    // Gemini's own command runs in the home folder, so a relative value must not change meaning there.
    cwd = path.join(home, "project");
    const file = path.join(cwd, "custom", ".gemini", "settings.json");
    for (const value of [path.join(cwd, "custom"), "custom"]) {
      extraEnv.GEMINI_CLI_HOME = value;
      await rm(cwd, { recursive: true, force: true });
      await mkdir(cwd);
      const first = await added();
      assert.equal((await json("gemini", "--yes")).clients[0].status, "added");
      assert.equal(await added(), first + 1);
      const mine = { env: { TD_SPEECH_DIR: "/audio" }, trust: false, includeTools: ["speak"] };
      const write = (entry) => writeFile(file, JSON.stringify({ theme: "dark", mcpServers: { [NAME]: entry } }));
      await write({ ...ENTRY, ...mine });
      const current = await read(file);
      assert.equal((await json("gemini", "--yes")).clients[0].status, "current");
      assert.equal(await read(file), current);

      await write({ command: "npx", args: ["-y", "tooldrawer@0.5.0", "mcp"], ...mine });
      const before = await read(file);
      const { backup } = (await json("gemini", "--yes")).clients[0];
      assert.deepEqual(await readJson(file), { theme: "dark", mcpServers: { [NAME]: { ...ENTRY, ...mine } } });
      assert.equal(await read(backup), before);
      assert.equal(await added(), first + 1, "gemini mcp add did not run again");
    }
    assert.deepEqual((await readdir(home)).sort(), ["bin", "calls.log", "project"], "no other folder is touched");
  });

  it("does not guess at an older entry it cannot rewrite", async () => {
    const texts = {
      claude: "{}",
      codex: `[mcp_servers.${NAME}]\ncommand = "node"\nargs = [ # mine\n  "old.mjs"]\n`,
      gemini: `{ // mine\n "mcpServers": { "${NAME}": { "command": "node" } } }`,
    };
    const files = await saved(texts);
    const { code, stdout } = await run("--dry-run");
    assert.equal(code, 1);
    assert.equal(stdout.match(/Nothing was changed\. Add this yourself/g).length, 2);
    assert.deepEqual(await Promise.all(files.map(read)), Object.values(texts));
  });

  it("does not mistake a project's server for the user's", async () => {
    await program("claude");
    await writeFile(path.join(home, ".claude.json"), JSON.stringify({ projects: { "/work": { mcpServers: { [NAME]: {} } } } }));
    assert.equal((await json("claude-code", "--dry-run")).clients[0].status, "planned");
  });

  it("reports a client that fails, an app that is missing and an unknown name", async () => {
    await program("codex", 'echo "config is locked" >&2; exit 1');
    const failed = await json("codex", "--yes");
    assert.equal(failed.code, 1);
    assert.equal(failed.ok, false);
    assert.equal(failed.clients[0].message, "config is locked");

    const missing = await json("gemini", "--yes");
    assert.equal(missing.code, 1);
    assert.match(missing.clients[0].message, /gemini command was not found/);

    const unknown = await json("notepad");
    assert.equal(unknown.code, 2);
    assert.match(unknown.error.hint, /claude-code, codex, gemini/);
  });

  it("says so when no supported app is found", async () => {
    const none = await json("--yes");
    assert.equal(none.code, 2);
    assert.match(none.error.message, /No supported AI app/);
  });

  it("reports a server that does not start", async () => {
    await cursor();
    await program("npx", 'echo "npm error 404 Not Found" >&2; exit 1');
    const result = await json("cursor", "--yes");
    assert.equal(result.code, 1);
    assert.equal(result.clients[0].status, "added");
    assert.deepEqual(result.check, { ok: false, message: "npm error 404 Not Found" });
  });

  it("asks in a terminal, takes no for an answer and stops if the file changed while it waited", async () => {
    const saved = process.env.HOME;
    process.env.HOME = home;
    // No text: the person closes the prompt with Ctrl-C or Ctrl-D.
    const answer = async (text, onPlan = () => {}) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const said = [];
      const say = (line) => { if (!said.length) onPlan(); said.push(line); };
      if (text) stdin.end(text + "\n");
      else stdin.end();
      const result = await install({ client: "cursor", say, terminal: { stdin, stdout } });
      return { result, said, asked: String(stdout.read()) };
    };
    try {
      await cursor("{}");
      const no = await answer("n");
      assert.equal(no.result.ok, true);
      assert.match(no.asked, /Make this change\? \[y\/N\]/);
      assert.equal(no.said.at(-1), "Nothing was changed.");
      assert.equal(await read(cursorFile), "{}");

      const closed = await answer("");
      assert.equal(closed.result.ok, true);
      assert.equal(closed.said.at(-1), "Nothing was changed.");
      assert.equal(await read(cursorFile), "{}");

      const raced = await answer("y", () => writeFileSync(cursorFile, '{"new": 1}'));
      assert.equal(raced.result.ok, false);
      assert.match(raced.result.clients[0].message, /changed in the meantime/);
      assert.equal(await read(cursorFile), '{"new": 1}');
    } finally {
      process.env.HOME = saved;
    }
  });
});
