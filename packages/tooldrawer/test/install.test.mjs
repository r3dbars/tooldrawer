// `tooldrawer install` in the scratch home folders of install-sandbox.mjs.
// install-config.test.mjs covers --config.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, link, lstat, mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { INSTALL_CLIENTS, install } from "../src/install.mjs";
import { applySkill, renderSkill } from "../src/install-skill.mjs";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { MAX_DIRECT_LOCAL_TOOLS } from "../src/mcp-discovery.mjs";
import { LOCAL_MCP_COMMAND, LOCAL_PREFETCH, LOCAL_STDIO } from "../src/shared/connectors.js";
import { clientSetup } from "../src/shared/client-setup.js";
import {
  BIN, NAME, ENTRY, read, readJson, previous, managed, home, cursorFile, program, calls, gemini, extraEnv, cwd, sandbox, run, json, cursor, useSandbox,
} from "./install-sandbox.mjs";

describe("tooldrawer install", { skip: process.platform === "win32" && "uses shell scripts as stand-in clients" }, () => {
  useSandbox();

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
      const others = guide.match(/^Other\n(.+)$/m)?.[1].split(" ") ?? [];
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
    const before = managed;
    await writeFile(file, before);
    const result = await json("cursor", "--yes");
    const updated = result.skills.find((s) => s.file === file);
    assert.equal(updated.action, "update");
    assert.equal(await read(updated.backup), before);
    assert.ok(!JSON.stringify(result).includes(previous.trim()));
    await rm(file);
    await symlink(cursorFile, file);
    const linked = await json("cursor", "--yes");
    assert.equal(linked.skills.find((s) => s.file === file).status, "preserved");
    assert.ok((await lstat(file)).isSymbolicLink());
  });

  it("--refresh-skill previews and refreshes only an unchanged guide, without touching MCP settings or starting a client", async () => {
    const settings = "This is deliberately not JSON.\n";
    await cursor(settings);
    const native = path.join(home, ".cursor/skills/tooldrawer/SKILL.md");
    const shared = path.join(home, ".agents/skills/tooldrawer/SKILL.md");
    await mkdir(path.dirname(native), { recursive: true });
    await writeFile(native, managed);
    const refresh = (...args) => json("cursor", "--refresh-skill", ...args);
    const dry = await refresh("--dry-run");
    assert.equal(dry.code, 0);
    assert.deepEqual(dry.clients, []);
    assert.deepEqual(dry.skills.map(s => [s.file, s.status, s.action]), [
      [native, "planned", "update"], [shared, "missing", undefined],
    ]);
    assert.equal((await refresh()).code, 2, "non-interactive updates need --yes");
    assert.equal((await refresh("--yes", "--no-skill")).code, 2);
    assert.equal(await read(native), managed);
    assert.deepEqual(await readdir(path.dirname(native)), ["SKILL.md"]);
    const result = await refresh("--yes");
    assert.equal(result.code, 0);
    assert.equal(result.check, undefined);
    assert.equal(result.skills[0].status, "updated");
    assert.equal(await read(result.skills[0].backup), managed);
    assert.equal(await read(native), renderSkill());
    assert.doesNotMatch(JSON.stringify([dry, result]), /Previous guide|deliberately/);
    assert.equal((await refresh("--yes")).skills[0].status, "current");
    assert.equal((await readdir(path.dirname(native))).length, 2, "no second backup");
    await assert.rejects(lstat(path.join(home, ".agents")), { code: "ENOENT" });
    assert.equal(await read(cursorFile), settings);
    assert.deepEqual(await calls(), []);
  });

  it("--refresh-skill shares one update across clients and keeps edited, unmarked, read-only and linked files", async () => {
    const skill = root => path.join(home, root, "skills/tooldrawer/SKILL.md");
    const edited = managed.replace("Previous", "My own");
    const files = [[".agents", managed], [".codex", edited], [".gemini", "My notes\n"], [".cursor", managed]];
    for (const [root, text] of files) {
      await mkdir(path.dirname(skill(root)), { recursive: true });
      await writeFile(skill(root), text);
    }
    await chmod(skill(".cursor"), 0o444);
    await mkdir(path.dirname(skill(".claude")), { recursive: true });
    const other = path.join(home, "other.md");
    await writeFile(other, managed);
    await link(other, skill(".claude"));
    const result = await json("--refresh-skill", "--yes");
    assert.equal(result.code, 0);
    const updates = result.skills.filter(s => s.status === "updated");
    assert.deepEqual(updates.map(s => s.file), [skill(".agents")]);
    assert.deepEqual(updates[0].ids, ["codex", "gemini", "cursor", "vscode"]);
    assert.equal(await read(skill(".agents")), renderSkill());
    assert.equal(result.skills.filter(s => s.status === "preserved").length, 4);
    for (const [root, text] of [...files.slice(1), [".claude", managed]]) {
      assert.equal(await read(skill(root)), text);
      assert.deepEqual(await readdir(path.dirname(skill(root))), ["SKILL.md"]);
    }
    assert.equal((await lstat(other)).nlink, 2);
    assert.deepEqual(await calls(), []);
    assert.doesNotMatch(JSON.stringify(result), /My own|My notes|Previous guide/);
  });

  it("never applies a preserved plan or an update edited during confirmation", async () => {
    const file = path.join(home, ".cursor/skills/tooldrawer/SKILL.md");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "My own guide\n");
    await assert.rejects(applySkill({ file, status: "preserved" }));
    assert.equal(await read(file), "My own guide\n");
    await writeFile(file, managed);
    const saved = process.env.HOME;
    try {
      process.env.HOME = home;
      const stdin = new PassThrough(), stdout = new PassThrough();
      stdin.end("yes\n");
      const result = await install({
        client: "cursor", refreshSkill: true, terminal: { stdin, stdout },
        say: line => { if (line.includes(file)) writeFileSync(file, managed + "My new notes\n"); },
      });
      assert.equal(result.ok, false);
      assert.match(result.skills[0].message, /changed/);
      assert.equal(await read(file), managed + "My new notes\n");
      assert.deepEqual(await readdir(path.dirname(file)), ["SKILL.md"]);
    } finally {
      process.env.HOME = saved;
    }
  });

  it("rechecks ownership and never overwrites a backup when applying an update", async t => {
    const file = path.join(home, ".cursor/skills/tooldrawer/SKILL.md");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, managed);
    const plan = { file, status: "planned", action: "update", before: managed };
    const uid = (await lstat(file)).uid;
    const owner = t.mock.method(process, "getuid", () => uid + 1);
    await assert.rejects(applySkill(plan), /changed/);
    assert.deepEqual(await readdir(path.dirname(file)), ["SKILL.md"]);
    owner.mock.restore();
    t.mock.method(Date, "now", () => 1234);
    const backup = file + ".1234.bak";
    await writeFile(backup, "Keep this backup");
    await assert.rejects(applySkill(plan), /exist/i);
    assert.equal(await read(backup), "Keep this backup");
    assert.equal(await read(file), managed);
  });

  it("preserves invalid UTF-8 even if its replacement characters match the installer checksum", async () => {
    const file = path.join(home, ".cursor/skills/tooldrawer/SKILL.md");
    await mkdir(path.dirname(file), { recursive: true });
    const bytes = Buffer.from([0xff, 0x0a]);
    const checksum = createHash("sha256").update(bytes.toString("utf8")).digest("hex");
    const broken = Buffer.concat([bytes, Buffer.from("<!-- tooldrawer-install " + checksum + " -->\n")]);
    await writeFile(file, broken);
    const result = await json("cursor", "--refresh-skill", "--yes");
    assert.equal(result.skills[0].status, "preserved");
    assert.deepEqual(await readFile(file), broken);
    assert.deepEqual(await readdir(path.dirname(file)), ["SKILL.md"]);
  });

  it("keeps explicit profiles separate from guide refresh in both preview and apply", async () => {
    const file = path.join(home, "profile.json");
    const guide = path.join(home, ".agents/skills/tooldrawer/SKILL.md");
    const settings = JSON.stringify({ mcpServers: { [NAME]: { command: "old", tools: [] } } });
    await mkdir(path.dirname(guide), { recursive: true });
    await writeFile(guide, managed);
    await writeFile(file, settings);
    for (const flag of ["--dry-run", "--yes"]) {
      const mixed = await json("vscode", "--refresh-skill", "--config", file, flag);
      assert.equal(mixed.code, 2);
      assert.match(mixed.error.message, /--config.*--refresh-skill/);
      assert.equal(await read(file), settings);
      assert.equal(await read(guide), managed);
      assert.deepEqual((await readdir(home)).sort(), [".agents", "bin", "profile.json"]);
      assert.deepEqual(await readdir(path.dirname(guide)), ["SKILL.md"]);
    }
    const applied = await json("vscode", "--config", file, "--yes");
    assert.equal(applied.code, 0);
    assert.equal(await read(applied.clients[0].backup), settings);
    assert.deepEqual(applied.skills, []);
    assert.equal(applied.launch.command, process.execPath);
    assert.ok(applied.check.tools.includes("run_batch"));
    assert.equal(await read(guide), managed);
    const saved = await read(file);
    assert.deepEqual(JSON.parse(saved).mcpServers[NAME].tools, []);
    const refreshed = await json("vscode", "--refresh-skill", "--yes");
    assert.equal(refreshed.code, 0);
    assert.deepEqual(refreshed.clients, []);
    assert.equal(refreshed.refreshSkill, true);
    for (const key of ["server", "launch", "command", "check"]) assert.ok(!(key in refreshed), key);
    assert.equal(await read(refreshed.skills[0].backup), managed);
    assert.equal(await read(guide), renderSkill());
    assert.equal(await read(file), saved);
    assert.deepEqual(await calls(), []);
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
    assert.equal((await lstat(result.clients[0].backup)).mode & 0o777, 0o600);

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

  it("keeps custom commands and argument values out of previews and consent errors", async () => {
    const custom = { command: "/private/demo-client", args: ["--token", "fictional-credential"], env: { X: "private-setting" } };
    await cursor(JSON.stringify({ mcpServers: { [NAME]: custom } }));
    for (const options of [["--dry-run"], ["--dry-run", "--json"], ["--json"], ["--yes", "--json"]]) {
      const response = await run("cursor", "--no-skill", ...options);
      assert.doesNotMatch(response.stdout + response.stderr, /demo-client|fictional-credential|private-setting/);
      assert.match(response.stdout, /custom command/i);
    }
    assert.deepEqual((await readJson(cursorFile)).mcpServers[NAME], { ...ENTRY, env: custom.env });
    assert.deepEqual(await calls(), [LOCAL_MCP_COMMAND]);
  });

  it("leaves disabled, non-stdio and malformed settings untouched", async () => {
    for (const old of [
      { ...ENTRY, disabled: true }, { ...ENTRY, enabled: false }, { ...ENTRY, url: "https://example.invalid/mcp" },
      { ...ENTRY, type: "http" }, { ...ENTRY, transport: "sse" }, { serverUrl: "https://example.invalid/mcp" },
      { command: "node", args: [null] }, null, [], "blocked", {},
    ]) {
      const before = JSON.stringify({ mcpServers: { [NAME]: old } });
      await cursor(before);
      const result = await json("cursor", "--yes");
      assert.equal(result.clients[0].status, "failed", before);
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify(result), /example\.invalid/);
      assert.equal(await read(cursorFile), before);
    }
    await cursor('{"mcpServers":null}');
    assert.equal((await json("cursor", "--yes")).ok, false);
    assert.deepEqual(await readdir(path.dirname(cursorFile)), ["mcp.json"]);
    assert.deepEqual(await calls(), []);
  });

  it("refuses disabled or mixed Codex servers instead of reporting them as ready", async () => {
    const section = `[mcp_servers.${NAME}]\ncommand = "npx"\nargs = [${ARGS}]\n`;
    for (const extra of ["enabled = false", 'url = "https://example.invalid/mcp"', section]) {
      const text = section + extra;
      const [, file] = await saved({ claude: "{}", codex: text, gemini: "{}" });
      const result = await json("codex", "--yes");
      assert.equal(result.clients[0].status, "failed");
      assert.equal(await read(file), text);
    }
    assert.deepEqual(await calls(), []);
  });

  it("backs up existing settings privately before native client commands, even if one fails", async () => {
    const original = { claude: '{"theme":"dark"}', codex: 'model = "demo"\n', gemini: '{ // keep\n "mcpServers": {} }' };
    const files = await saved(original);
    await gemini();
    await program("codex", 'echo "settings locked" >&2; exit 1');
    for (const file of files) await chmod(file, 0o644);
    const preview = await run("--dry-run", "--no-skill");
    assert.equal(preview.stdout.match(/backup/gi)?.length, 3);
    assert.deepEqual(await calls(), []);
    const result = await json("--yes", "--no-skill");
    assert.deepEqual(result.clients.map(c => c.status), ["added", "failed", "added"]);
    for (const [index, { backup }] of result.clients.entries()) {
      assert.equal(await read(backup), Object.values(original)[index]);
      assert.equal((await lstat(backup)).mode & 0o777, 0o600);
    }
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
    sandbox({ cwd: path.join(home, "project") });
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
    sandbox({ umask: 0o022 }); // the usual one, which lets every account read a new file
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
    sandbox({ umask: 0o022 });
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

  it("explains client approval and folder trust in text and JSON", async () => {
    await cursor("{}");
    await gemini();
    await program("claude");
    await program("codex");
    const notes = Object.fromEntries((await json("--yes")).clients.map((c) => [c.id, c.note]));
    assert.match(notes["claude-code"], /Not checked.*claude mcp list.*already trust/);
    assert.match(notes.cursor, /cursor-agent mcp enable tooldrawer-local/);
    assert.match(notes.gemini, /not trusted/);
    assert.equal(notes.codex, undefined);
    const { stdout } = await run("--yes");
    assert.ok(stdout.includes(notes["claude-code"]));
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
    await program("codex", 'echo "canary config is locked" >&2; exit 1');
    const failed = await json("codex", "--yes");
    assert.equal(failed.code, 1);
    assert.equal(failed.ok, false);
    assert.match(failed.clients[0].message, /setup command failed/);
    assert.equal(failed.error.message, "Codex: " + failed.clients[0].message);
    assert.doesNotMatch(JSON.stringify(failed), /canary/);
    await program("codex", 'echo "canary transcript"; exit 1');
    const terminal = await run("codex", "--yes");
    assert.equal(terminal.code, 1);
    assert.doesNotMatch(terminal.stdout + terminal.stderr, /canary/);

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
    await program("npx", 'echo "npm error 404 for /canary/config" >&2; exit 1');
    const result = await json("cursor", "--yes");
    assert.equal(result.code, 1);
    assert.equal(result.clients[0].status, "added");
    assert.deepEqual(result.check, { ok: false, message: "The server did not return its list of tools." });
    assert.match(result.error.message, /did not start/);
    assert.doesNotMatch(JSON.stringify(result), /canary/);
    assert.match(result.error.hint, /tooldrawer doctor/);
  });

  it("keeps the npx server check offline and retries a cache miss without rewriting setup", async () => {
    await cursor();
    const cache = path.join(home, "npm cache");
    sandbox({ extraEnv: { npm_config_offline: "true", npm_config_cache: cache, npm_config_userconfig: "ignored", UNRELATED: "ignored" } });
    await program("npx", `printf '%s\\n' "$npm_config_offline" "$npm_config_cache" "$npm_config_userconfig" "$UNRELATED" > "${home}/check-env"
echo "warning about /canary/config" >&2
echo "npm error code ENOTCACHED for canary" >&2
exit 1`);
    const result = await json("cursor", "--yes");
    assert.equal(result.code, 1);
    assert.deepEqual((await read(path.join(home, "check-env"))).split("\n"), ["true", cache, "", "", ""]);
    assert.equal(result.clients[0].status, "added");
    assert.ok(result.error.hint.includes(LOCAL_PREFETCH));
    assert.equal(result.check.message, "npm reported ENOTCACHED.");
    assert.doesNotMatch(JSON.stringify(result), /canary/);
    const terminal = await run("cursor", "--yes");
    assert.equal(terminal.code, 1);
    assert.ok(terminal.stdout.includes(LOCAL_PREFETCH));
    assert.doesNotMatch(terminal.stdout + terminal.stderr, /canary/);
    assert.match(result.error.hint, /same npm cache/);
    assert.deepEqual((await readJson(cursorFile)).mcpServers, { [NAME]: ENTRY });
    const before = await read(cursorFile);
    await program("npx", `shift ${LOCAL_STDIO.args.indexOf("mcp")}\nexec "${process.execPath}" "${BIN}" "$@"`);
    const retry = await json("cursor", "--yes");
    assert.ok(retry.ok && retry.check.ok);
    assert.equal(retry.clients[0].status, "current");
    assert.equal(await read(cursorFile), before);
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
