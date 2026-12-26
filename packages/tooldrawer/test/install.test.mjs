// `tooldrawer install` against scratch home folders. The clients and npx are
// stand-in scripts on PATH, so no real app or setting is ever touched.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { INSTALL_CLIENTS, install } from "../src/install.mjs";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { MAX_DIRECT_LOCAL_TOOLS } from "../src/mcp-discovery.mjs";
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
  // Like the real `gemini mcp add`: it writes a new file, puts it in place of the old one and always exits 0.
  const gemini = () => program("gemini", `dir="\${GEMINI_CLI_HOME:-$HOME}/.gemini"; file="$dir/settings.json"; tmp="$dir/.settings.tmp"
mkdir -p "$dir"; [ -e "$file" ] || echo '{"mcpServers": {}}' > "$file"
sed 's|"mcpServers": {}|"mcpServers": ${JSON.stringify({ [NAME]: ENTRY })}|' "$file" > "$tmp"
ls -l "$tmp" | cut -c1-10 > "${home}/gemini-mode"; mv -f "$tmp" "$file"; exit 0`);
  let extraEnv, cwd, umask;
  const run = (...args) => new Promise((resolve) => {
    // A strict umask must not strip permissions from an existing config.
    const child = execFile(process.execPath, [`--import=data:text/javascript,process.umask(${umask})`, BIN, "install", ...args], {
      cwd, timeout: 60_000, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...extraEnv },
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdin.end();
  });
  const json = async (...args) => {
    const { code, stdout } = await run(...args, "--json");
    const reply = JSON.parse(stdout);
    assert.equal(Boolean(reply.error?.message && reply.error.hint), !reply.ok, "a failed reply says what to do next");
    return { code, ...reply };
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
    umask = 0o077;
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
    for (const name of ["claude", "codex"]) await program(name);
    await gemini();
    const result = await json("--yes");
    assert.equal(result.code, 0);
    assert.deepEqual(result.clients.map((c) => [c.id, c.status]),
      [["claude-code", "added"], ["codex", "added"], ["gemini", "added"], ["cursor", "added"]]);
    const ran = await calls();
    for (const id of ["claude-code", "codex", "gemini"]) assert.ok(ran.includes(clientSetup(id).local.command), id);
    assert.deepEqual((await readJson(cursorFile)).mcpServers, { [NAME]: ENTRY });
    assert.deepEqual(result.check.tools, LOCAL_TOOLS.length > MAX_DIRECT_LOCAL_TOOLS
      ? ["run_batch", "find_tool", "run_tool"] : [...LOCAL_TOOLS.map((tool) => tool.mcpName), "run_batch"]);
    assert.match(result.next, /voiceover/);
  });

  it("plans native host guides, one shared ~/.agents guide and no desktop skill", async () => {
    await cursor();
    for (const name of ["claude", "codex", "gemini"]) await program(name);
    await mkdir(path.join(home, ".vscode"));
    const dry = await json("--dry-run");
    assert.deepEqual(dry.skills.map(s => s.ids), [
      ["claude-code"],
      ["codex"],
      ["codex", "gemini", "cursor", "vscode"],
      ["gemini"],
      ["cursor"],
    ]);
    for (const s of dry.skills) {
      assert.equal(s.status, "planned");
      await assert.rejects(lstat(s.file), { code: "ENOENT" });
    }
    assert.deepEqual((await json("claude-desktop", "--dry-run")).skills, []);
  });

  it("adds a missing skill to an existing setup and preserves personal edits", async () => {
    await cursor();
    assert.deepEqual((await json("cursor", "--yes", "--no-skill")).skills, []);
    const file = path.join(home, ".agents/skills/tooldrawer/SKILL.md");
    const native = path.join(home, ".cursor/skills/tooldrawer/SKILL.md");
    const skillAt = (skills, part) => skills.find((s) => s.file.includes(part));
    await assert.rejects(lstat(file), { code: "ENOENT" });
    const ask = await json("cursor");
    assert.equal(ask.code, 2);
    assert.ok(ask.error.details.skills.every((s) => s.action === "create"));
    const setup = await json("cursor", "--yes");
    assert.equal(setup.clients[0].status, "current");
    assert.equal(setup.skills.length, 2);
    assert.equal(skillAt(setup.skills, ".agents").status, "added");
    assert.equal(skillAt(setup.skills, ".cursor").status, "added");
    assert.equal(skillAt(setup.skills, ".agents").file, file);
    const guide = await read(file);
    assert.equal(await read(native), guide);
    assert.match(guide, /^---\nname: tooldrawer\n/);
    assert.ok(Buffer.byteLength(guide) < 1000, "keep the installed guide under 1 KB");
    // Agents choose skills from the front matter before seeing command examples.
    const description = guide.match(/^description: (.+)$/m)?.[1] ?? "";
    assert.match(description, /ums fillers and pauses/i);
    assert.match(description, /Do not use for.*voice cloning/i);
    assert.match(description, /transparent PNG cutouts/i);
    assert.match(guide, /Prefer MCP/);
    assert.match(guide, /--offline.*--json/);
    assert.match(guide, /reframe-video .* -o tall.mp4.*\n +tooldrawer add-captions tall.mp4/);
    const examples = [...guide.matchAll(/^    tooldrawer (\S+) /gm)].map(match => match[1]);
    const lookup = guide.match(/`tooldrawer (list --json --index)`/);
    let names;
    if (lookup) {
      const { stdout } = await promisify(execFile)(process.execPath, [BIN, ...lookup[1].split(" ")]);
      names = JSON.parse(stdout).tools.map(t => t.cliName);
      for (const command of examples) assert.ok(names.includes(command));
    } else {
      const groups = [...guide.matchAll(/^- \w+ — (.+)$/gm)].flatMap(match => match[1].split(" "));
      const others = guide.match(/^Other commands\n(.+)$/m)?.[1].split(" ") ?? [];
      names = [...examples, ...groups, ...others];
    }
    assert.deepEqual(names.sort(), LOCAL_TOOLS.map(t => t.cliName).sort());
    assert.equal(skillAt((await json("cursor", "--yes")).skills, ".agents").status, "current");
    const edited = guide.replace("Prefer MCP", "Personal wording");
    assert.notEqual(edited, guide, "the edit must change the guide");
    await writeFile(file, edited);
    const afterEdit = await json("cursor", "--yes");
    assert.equal(skillAt(afterEdit.skills, ".agents").status, "preserved");
    assert.equal(skillAt(afterEdit.skills, ".cursor").status, "current");
    assert.equal(await read(file), edited);
  });

  it("refreshes an unchanged installer guide with a backup and never replaces a link", async () => {
    await cursor();
    const file = path.join(home, ".agents/skills/tooldrawer/SKILL.md");
    await mkdir(path.dirname(file), { recursive: true });
    const old = "Previous guide\n";
    const before = old + "<!-- tooldrawer-install " + createHash("sha256").update(old).digest("hex") + " -->\n";
    await writeFile(file, before);
    const result = await json("cursor", "--yes");
    const updated = result.skills.find((s) => s.file === file);
    assert.equal(updated.action, "update");
    assert.equal(await read(updated.backup), before);
    assert.ok(!JSON.stringify(result).includes(old.trim()));
    await rm(file);
    await symlink(cursorFile, file);
    const linked = await json("cursor", "--yes");
    assert.equal(linked.skills.find((s) => s.file === file).status, "preserved");
    assert.ok((await lstat(file)).isSymbolicLink());
  });

  it("--dry-run shows the change and touches nothing", async () => {
    await cursor('{"mcpServers":{}}');
    await program("claude");
    const { code, stdout } = await run("--dry-run");
    assert.equal(code, 0);
    assert.ok(stdout.includes(clientSetup("claude-code").local.command));
    assert.ok(stdout.includes(cursorFile));
    assert.ok(stdout.includes(JSON.stringify(ENTRY)));
    const planned = (await json("--dry-run")).clients.map(({ status, action, command, entry, old }) => ({ status, action, command, entry, old }));
    assert.deepEqual(planned, [
      { status: "planned", action: "add", command: clientSetup("claude-code").local.command, entry: undefined, old: undefined },
      { status: "planned", action: "add", command: undefined, entry: ENTRY, old: undefined },
    ]);
    assert.deepEqual(await calls(), [], "no client and no npx ran");
    assert.equal(await read(cursorFile), '{"mcpServers":{}}');
    assert.deepEqual(await readdir(path.dirname(cursorFile)), ["mcp.json"]);
  });

  it("needs --yes outside a terminal", async () => {
    await cursor();
    const human = await run("cursor");
    assert.equal(human.code, 2);
    assert.match(human.stderr, /Nothing was changed\.\nHint: Pass --yes/);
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
    const cursorFiles = await readdir(path.dirname(cursorFile));
    assert.ok(cursorFiles.includes("skills"), "native Cursor skill folder");
    assert.equal(cursorFiles.filter((name) => name === "mcp.json" || name.startsWith("mcp.json.")).length, 2, "a repeat run makes no second backup");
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
    const { clients } = await json("--dry-run");
    for (const { id, action, entry, old: runs } of clients) assert.deepEqual([action, entry, runs], ["update", ENTRY, "npx -y tooldrawer@0.5.0 mcp"], id);
    assert.ok(!JSON.stringify(clients).includes("/audio"), "nor in JSON");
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
    assert.deepEqual((await readdir(home)).sort(), [".agents", "bin", "calls.log", "project"], "Gemini settings stay under GEMINI_CLI_HOME");
  });

  // Every client's settings file, with some other setting in it.
  const settings = () => {
    const desktop = clientSetup("claude-desktop").local.files[process.platform === "darwin" ? "macos" : "linux"];
    const other = '{"mine": 1, "mcpServers": {}}\n';
    return {
      "claude-code": [".claude.json", other], codex: [".codex/config.toml", "mine = 1\n"], gemini: [".gemini/settings.json", other],
      cursor: [".cursor/mcp.json", other], vscode: [".copilot/mcp-config.json", other], "claude-desktop": [desktop.replace("~/", ""), other],
    };
  };

  it("refuses a read-only settings file in every app, and still accepts one that is up to date", async () => {
    for (const name of ["claude", "codex", "gemini"]) await program(name);
    assert.deepEqual(Object.keys(settings()).sort(), [...INSTALL_CLIENTS].sort());
    for (const [id, [name, text]] of Object.entries(settings())) {
      const file = path.join(home, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
      await chmod(file, 0o444);
      const result = await json(id, "--yes");
      assert.equal(result.code, 1, id);
      assert.match(result.clients[0].message, /is read-only\. Nothing was changed\. Add this yourself: .*tooldrawer-local/s, id);
      assert.equal(await read(file), text, id);
      assert.equal((await lstat(file)).mode & 0o777, 0o444, id);
      assert.deepEqual((await readdir(path.dirname(file))).filter((item) => item.endsWith(".bak")), [], id);
    }
    assert.deepEqual(await calls(), [], "no client command ran");

    // An older entry is refused too. A current one needs no change.
    const old = { command: "npx", args: ["-y", "tooldrawer@0.5.0", "mcp"] };
    const write = async (entry) => {
      await chmod(cursorFile, 0o644);
      await writeFile(cursorFile, JSON.stringify({ mcpServers: { [NAME]: entry } }));
      await chmod(cursorFile, 0o444);
    };
    await write(old);
    assert.equal((await json("cursor", "--yes")).clients[0].status, "failed");
    assert.deepEqual((await readJson(cursorFile)).mcpServers[NAME], old);
    await write(ENTRY);
    const current = await json("cursor", "--yes");
    assert.equal(current.code, 0);
    assert.equal(current.clients[0].status, "current");
  });

  it("refuses a link to a missing file in every app", async () => {
    for (const name of ["claude", "codex", "gemini"]) await program(name);
    const target = path.join(home, "dotfiles/missing");
    for (const [id, [name]] of Object.entries(settings())) {
      const file = path.join(home, name);
      await mkdir(path.dirname(file), { recursive: true });
      await symlink(target, file);
      const result = await json(id, "--yes");
      assert.equal(result.code, 1, id);
      assert.match(result.clients[0].message, /link to a file that does not exist.*Nothing was changed\.$/, id);
      assert.equal(await readlink(file), target, id);
    }
    assert.deepEqual(await calls(), []);
    assert.ok(!(await readdir(home)).includes("dotfiles"));
  });

  it("keeps the file mode, comments and link of Gemini settings on a first add", async () => {
    umask = 0o022; // the usual one, which lets every account read a new file
    await gemini();
    const file = path.join(home, ".gemini/settings.json");
    await mkdir(path.dirname(file));
    const mode = async (name) => (await lstat(name)).mode & 0o777;
    const texts = ['{"mine": 1, "mcpServers": {}}', '{ // mine\n "mcpServers": {} }'];
    for (const bits of [0o600, 0o640, 0o644]) {
      for (const text of texts) {
        await writeFile(file, text);
        await chmod(file, bits);
        const result = await json("gemini", "--yes");
        assert.equal(result.clients[0].status, "added", text);
        assert.equal(await mode(file), bits, text);
        assert.match(await read(file), /mine[^]*tooldrawer-local/);
        assert.equal((await json("gemini", "--yes")).clients[0].status, "current");
      }
      assert.equal((await read(path.join(home, "gemini-mode"))).trim(), "-rw-------", "private while Gemini writes it");
    }
    assert.equal((await calls()).filter((call) => call.startsWith("gemini")).length, 3, "only a file with comments needs Gemini's command");

    const real = path.join(home, "dotfiles.json");
    await rm(file);
    await symlink(real, file);
    await writeFile(real, texts[0]);
    assert.equal((await json("gemini", "--yes")).clients[0].status, "added");
    assert.equal(await readlink(file), real);
    assert.deepEqual(await readJson(real), { mine: 1, mcpServers: { [NAME]: ENTRY } });
    // Gemini would replace this link and we cannot keep the comments, so the person adds it.
    await writeFile(real, texts[1]);
    assert.match((await json("gemini", "--yes")).clients[0].message, /not plain JSON\. Nothing was changed\. Add this yourself/);
    assert.equal(await readlink(file), real);
    assert.equal(await read(real), texts[1]);
  });

  it("leaves broken Gemini settings alone even if the client could replace the link", async () => {
    await gemini();
    const file = path.join(home, ".gemini/settings.json");
    const real = path.join(home, "shared-config.json");
    await mkdir(path.dirname(file));
    await symlink(real, file);
    const broken = '{ "other": 1, "mcpServers": {},';
    await writeFile(real, broken);
    const result = await json("gemini", "--yes");
    assert.equal(result.code, 1);
    assert.equal(await readlink(file), real);
    assert.equal(await read(real), broken);
    assert.deepEqual(await calls(), []);
  });

  it("creates private settings on a fresh Gemini install", async () => {
    umask = 0o022;
    await gemini();
    assert.equal((await json("gemini", "--yes")).clients[0].status, "added");
    const file = path.join(home, ".gemini/settings.json");
    assert.equal((await lstat(file)).mode & 0o777, 0o600);
  });

  it("does not believe Gemini when it saved nothing", async () => {
    await program("gemini", 'echo "MCP server added to user settings."');
    const result = await json("gemini", "--yes");
    assert.equal(result.code, 1);
    assert.equal(result.clients[0].status, "failed");
    assert.match(result.clients[0].message, /did not save tooldrawer-local/);
  });

  it("takes the names people use", async () => {
    for (const name of ["codex", "gemini"]) await program(name);
    const names = { "VS Code": "vscode", "codex cli": "codex", "Gemini CLI": "gemini", "Claude Desktop": "claude-desktop" };
    for (const [name, id] of Object.entries(names)) assert.equal((await json(name, "--dry-run")).clients?.[0].id, id, name);
    assert.equal((await json("VS", "Code", "--dry-run")).clients?.[0].id, "vscode", "without quotes");
    assert.equal((await json("constructor")).code, 2);
  });

  it("says when Cursor or Gemini may need approval, in text and JSON", async () => {
    await cursor("{}");
    await gemini();
    await program("codex");
    const notes = Object.fromEntries((await json("--yes")).clients.map((c) => [c.id, c.note]));
    assert.match(notes.cursor, /cursor-agent mcp enable tooldrawer-local/);
    assert.match(notes.gemini, /not trusted/);
    assert.equal(notes.codex, undefined);
    const { stdout } = await run("--yes"); // everything but Codex is current now, and may still wait for approval
    assert.ok(stdout.includes(notes.cursor) && stdout.includes(notes.gemini));
    assert.ok(!(await run("codex", "--yes")).stdout.includes("Cursor"));
    assert.equal((await json("cursor", "--dry-run")).clients[0].note, notes.cursor);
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
    assert.equal(failed.error.message, "Codex: config is locked");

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
    assert.match(result.error.message, /did not start: npm error 404/);
    assert.match(result.error.hint, /tooldrawer doctor/);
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
      await assert.rejects(lstat(no.result.skills[0].file), { code: "ENOENT" });
      assert.equal(await read(cursorFile), "{}");

      const closed = await answer("");
      assert.equal(closed.result.ok, true);
      assert.equal(closed.said.at(-1), "Nothing was changed.");
      assert.equal(await read(cursorFile), "{}");

      const raced = await answer("y", () => writeFileSync(cursorFile, '{"new": 1}'));
      assert.equal(raced.result.ok, false);
      assert.equal(raced.result.skills[0].status, "skipped");
      assert.match(raced.result.clients[0].message, /changed in the meantime/);
      assert.equal(await read(cursorFile), '{"new": 1}');
    } finally {
      process.env.HOME = saved;
    }
  });
});
