// `tooldrawer install --config`, which edits one settings file by path.
import assert from "node:assert/strict";
import { chmodSync, renameSync, writeFileSync } from "node:fs";
import { chmod, lstat, readdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { install } from "../src/install.mjs";
import {
  BIN, NAME, read, readJson, home, cursorFile, program, calls, run, json, cursor, useSandbox,
} from "./install-sandbox.mjs";

describe("tooldrawer install --config", { skip: process.platform === "win32" && "uses shell scripts as stand-in clients" }, () => {
  useSandbox();

  it("--config previews one local launch and requires consent without scanning apps or installing skills", async () => {
    const file = path.join(home, "scratch settings.json");
    const launch = { command: process.execPath, args: [BIN, "mcp"] };
    await program("claude", "exit 1");
    await program("npx", "exit 1");
    await cursor("untouched");
    const args = ["Claude Code", "--config", file];
    const preview = await json(...args, "--dry-run", "--yes");
    assert.equal(preview.code, 0);
    assert.equal(preview.dryRun, true);
    assert.equal(preview.clients.length, 1);
    assert.equal(preview.clients[0].file, file);
    assert.equal(preview.clients[0].action, "create");
    assert.equal(preview.clients[0].willBackUp, false);
    assert.deepEqual(preview.clients[0].entry, launch);
    assert.deepEqual(preview.skills, []);
    assert.equal(preview.check, undefined);
    assert.equal((await json(...args)).code, 2);
    await assert.rejects(lstat(file), { code: "ENOENT" });
    const result = await json(...args, "--yes");
    assert.equal(result.code, 0);
    assert.deepEqual(result.skills, []);
    assert.equal(result.clients[0].backup, undefined);
    assert.deepEqual(await readJson(file), { mcpServers: { [NAME]: launch } });
    assert.equal((await lstat(file)).mode & 0o777, 0o600);
    assert.equal(result.check.ok, true);
    assert.ok(result.check.tools.includes("run_batch"));
    assert.deepEqual(await calls(), [], "no app command or npx");
    assert.equal(await read(cursorFile), "untouched");
    assert.deepEqual((await readdir(home)).sort(), [".cursor", "bin", "scratch settings.json"]);
  });

  it("--config bounds both startup and listing and never writes after a failed check", async t => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const start = t.mock.method(Client.prototype, "connect");
    const list = t.mock.method(Client.prototype, "listTools", async () => ({ tools: [{ name: "other" }] }));
    const file = path.join(home, "settings.json");
    await writeFile(file, "{}");
    const result = await install({ client: "cursor", configFile: file, yes: true });
    assert.equal(result.ok, false);
    assert.equal(result.check.ok, false);
    assert.match(result.error.message, /expected ToolDrawer server and tools.*Nothing was changed/);
    assert.equal(await read(file), "{}");
    assert.deepEqual((await readdir(home)).sort(), ["bin", "settings.json"]);
    assert.equal(result.clients[0].status, "failed");
    const budget = start.mock.calls[0].arguments[1].signal;
    assert.ok(budget instanceof AbortSignal);
    assert.equal(list.mock.calls[0].arguments[1].signal, budget);
  });

  it("--config uses the selected JSON layout, preserves approvals and never runs the previous entry", async () => {
    await program("previous", "exit 1");
    for (const id of ["cursor", "claude-desktop", "gemini", "vscode", "windsurf", "lmstudio", "cline", "zed"]) {
      const key = id === "zed" ? "context_servers" : "mcpServers";
      const file = path.join(home, id + ".json");
      const mine = { env: { COLOR: "fixture-value" }, ...(id === "vscode" ? { type: "stdio", tools: [] } : {}) };
      const other = { command: "another" };
      const original = { theme: "dark", [key]: { other, [NAME]: { command: "previous", ...mine } } };
      const before = "\uFEFF" + JSON.stringify(original, null, 4).replaceAll("\n", "\r\n") + "\r\n";
      await writeFile(file, before);
      const args = [id, "--config", path.basename(file)];
      const preview = await json(...args, "--dry-run");
      assert.equal(preview.clients[0].action, "update", id);
      assert.equal(preview.clients[0].section, key);
      assert.equal(preview.clients[0].willBackUp, true);
      assert.equal(await read(file), before);
      assert.doesNotMatch(JSON.stringify(preview), /fixture-value|previous/);
      if (id === "vscode") assert.deepEqual(preview.clients[0].entry.tools, []);
      const result = await json(...args, "--yes");
      assert.equal(result.code, 0, id);
      assert.doesNotMatch(result.clients[0].note ?? "", /cursor-agent mcp enable/);
      assert.equal(await read(result.clients[0].backup), before);
      const after = await read(file);
      assert.ok(after.startsWith("\uFEFF{\r\n    "));
      assert.deepEqual(JSON.parse(after.slice(1)), { theme: "dark", [key]: {
        other, [NAME]: { ...mine, command: process.execPath, args: [BIN, "mcp"] },
      } });
      const again = await json(...args, "--yes");
      assert.equal(again.clients[0].status, "current");
      assert.equal(again.clients[0].backup, undefined);
      assert.equal(await read(file), after);
    }
    assert.deepEqual(await calls(), []);
    assert.equal((await readdir(home)).filter(name => name.endsWith(".bak")).length, 8);
  });

  it("--config sets up Codex locally, retaining TOML comments, tool limits and environment", async () => {
    await program("codex", "exit 1");
    await program("npx", "exit 1");
    const settings = path.join(home, "profile.toml");
    const args = ["Codex CLI", "--config", settings];
    const launch = `[mcp_servers.${NAME}]\r\ncommand = ${JSON.stringify(process.execPath)}\r\nargs = [${JSON.stringify(BIN)}, "mcp"]`;
    const original = '# keep\r\nmodel = "example"\r\n[mcp_servers.other]\r\ncommand = "demo"\r\n' +
      String.raw`args = ["\\/tmp", "\uE000", '\uD834\uDD1E', "𝄞"]` + "\r\n";
    const result = await json(...args, "--yes");
    assert.equal(result.code, 0);
    assert.equal(result.clients[0].section, "mcp_servers");
    assert.equal(await read(settings), launch.replaceAll("\r\n", "\n") + "\n");
    assert.deepEqual(result.skills, []);
    assert.ok(result.check.tools.includes("run_batch"));

    await writeFile(settings, original);
    const plan = await run(...args, "--dry-run");
    assert.match(plan.stdout, /\[mcp_servers\.tooldrawer-local\]/);
    assert.equal(await read(settings), original);
    const added = await json(...args, "--yes");
    assert.equal(await read(added.clients[0].backup), original);
    assert.equal(await read(settings), original + "\r\n" + launch + "\r\n");

    const mine = ` # keep\r\nenabled = true\r\nenabled_tools = ["cutout"]\r\n[mcp_servers.${NAME}.env]\r\nCOLOR = "private-color"\r\n`;
    const old = original + `[mcp_servers.${NAME}]\r\ncommand = "previous"\r\nargs = ["hidden-value"]` + mine;
    await writeFile(settings, old);
    const update = await json(...args, "--yes");
    assert.doesNotMatch(JSON.stringify(update), /private-color|hidden-value/);
    assert.equal(await read(update.clients[0].backup), old);
    assert.equal(await read(settings), original + launch + mine);
    assert.equal((await json(...args, "--yes")).clients[0].status, "current");
    assert.deepEqual(await calls(), []);
    assert.equal((await readdir(home)).filter(name => name.endsWith(".bak")).length, 2);
  });

  it("--config leaves unsupported or ambiguous Codex settings alone", async () => {
    const file = path.join(home, "settings.toml");
    const header = `[mcp_servers.${NAME}]\n`;
    for (const text of [
      'invalid = "bad\\q"', "model = 1\n[model.group]\nsize = 2", "not valid TOML", "mcp_servers = {}", "model = [", 'story = """\n' + header + 'command = "example"\n"""',
      header + 'url = "https://example.invalid"', header + 'command = "example"\nenabled = false',
      header + 'command = "one"\ncommand = "two"', header + header + 'command = "example"',
      header + 'command = "example"\n[mcp_servers.tooldrawer-local.http_headers]\nAccept = "text/plain"',
      header + 'command = "example"\nargs = [1]', header + 'command = "example"\nargs = ["unfinished"',
    ]) {
      await writeFile(file, text);
      const result = await json("codex", "--config", file, "--yes");
      assert.equal(result.ok, false, text);
      assert.equal(await read(file), text);
      assert.deepEqual((await readdir(home)).sort(), ["bin", "settings.toml"]);
    }
    assert.deepEqual(await calls(), []);
  });

  it("--config never adds a second Codex entry or edits an obscured permission", async () => {
    const file = path.join(home, "settings.toml");
    const header = `[mcp_servers.${NAME}]\ncommand = "old"\n`;
    for (const text of [
      "\uFEFF" + header + "enabled = false", "\u00a0" + header,
      header + "\uFEFFenabled = false", header + "\u00a0enabled = false", header + "enabled\u00a0= false",
      header + 'headers = ["example"]', "[other.nested.inner]\ntest = 1\n[other]\nnested = 2",
      'title = "\\uDEAD"', "theme = 'test\x00data'",
      String.raw`title = "\/tmp"`, String.raw`tags = ["\uD834\uDD1E"]`,
    ]) {
      await writeFile(file, text);
      for (const flag of ["--dry-run", "--yes"]) {
        const result = await json("codex", "--config", file, flag);
        assert.equal(result.ok, false, JSON.stringify(text));
        assert.equal(await read(file), text);
        assert.deepEqual((await readdir(home)).sort(), ["bin", "settings.toml"]);
      }
    }
    assert.deepEqual(await calls(), []);
  });

  it("--config rejects ambiguous targets, wrong layouts, links and read-only files before writing", async () => {
    const file = path.join(home, "scratch.json"), link = path.join(home, "link.json");
    await cursor("{}");
    await symlink(file, link);
    for (const args of [
      ["--config", file], ["  ", "--config", file], ["chatgpt", "--config", file], ["cursor", "--config", ""],
      ["cursor", "--config", file, "--config", link], ["cursor", "--config", "settings.yaml"],
      ["cursor", "--config", link], ["cursor", "--config", "missing/file.json"],
    ]) assert.equal((await json(...args, "--yes")).ok, false, JSON.stringify(args));
    await assert.rejects(lstat(file), { code: "ENOENT" });
    for (const before of [
      "[]", '{"servers":{}}', '{"context_servers":{}}', '{"mcpServers":{', '{"mcpServers":null}', '{/*comment*/}',
      '{"mcpServers":{"other":{}},"mcpServers":{}}', '{"nested":{"id":9007199254740993}}',
    ]) {
      await writeFile(file, before);
      assert.equal((await json("cursor", "--config", file, "--yes")).ok, false, before);
      assert.equal(await read(file), before);
    }
    await writeFile(file, "{}");
    assert.equal((await json("cursor", "--config", link, "--yes")).ok, false);
    await chmod(file, 0o444);
    assert.equal((await json("cursor", "--config", file, "--yes")).ok, false);
    assert.equal(await read(file), "{}");
    assert.equal(await read(cursorFile), "{}");
    assert.deepEqual((await readdir(home)).sort(), [".cursor", "bin", "link.json", "scratch.json"]);
    assert.deepEqual(await calls(), []);
  });

  it("--config refuses to round a setting and accepts exact decimal and exponent values", async () => {
    const file = path.join(home, "numbers.json");
    const args = ["cursor", "--config", file];
    for (const literal of ["0.12345678901234567890", "1e-400", "9.9999999999999999", "1e400", "-0"]) {
      const before = '{"options":[{"amount":' + literal + '}]}';
      await writeFile(file, before);
      for (const flag of ["--dry-run", "--yes"]) {
        const result = await json(...args, flag);
        assert.equal(result.ok, false, literal);
        assert.match(result.clients[0].message, /cannot be saved exactly/);
        assert.equal(await read(file), before);
        assert.deepEqual((await readdir(home)).sort(), ["bin", "numbers.json"]);
      }
    }
    const before = '{"amounts":[0,0.000,1.0,0.01,1.234e-6,-2E+3,5.0e-7],"label":"id: 1e-400"}';
    await writeFile(file, before);
    const result = await json(...args, "--yes");
    assert.equal(result.ok, true);
    assert.equal(await read(result.clients[0].backup), before);
    const { mcpServers, ...kept } = await readJson(file);
    assert.deepEqual(kept, JSON.parse(before));
  });

  it("--config keeps a file that changed after the preview and makes no backup of the wrong version", async () => {
    const file = path.join(home, "settings.json");
    const updated = '{"mode":"newer"}';
    await writeFile(file, "{}");
    const stdin = new PassThrough();
    stdin.end("yes\n");
    const result = await install({
      client: "cursor", configFile: file, terminal: { stdin, stdout: new PassThrough() },
      say: text => { if (text.includes("add to")) writeFileSync(file, updated); },
    });
    assert.equal(result.ok, false);
    assert.match(result.clients[0].message, /changed in the meantime/);
    assert.equal(await read(file), updated);
    assert.deepEqual((await readdir(home)).sort(), ["bin", "settings.json"]);
  });

  it("--config rechecks target identity and permissions even when the text is unchanged", async () => {
    const file = path.join(home, "settings.json");
    const replacement = path.join(home, "new.json");
    for (const change of [() => chmodSync(file, 0o600), () => renameSync(replacement, file)]) {
      await writeFile(file, "{}");
      await chmod(file, 0o640);
      await writeFile(replacement, "{}");
      await chmod(replacement, 0o640);
      const stdin = new PassThrough();
      stdin.end("yes\n");
      const result = await install({
        client: "cursor", configFile: file, terminal: { stdin, stdout: new PassThrough() },
        say: text => { if (text.includes("add to")) change(); },
      });
      assert.equal(result.ok, false);
      assert.match(result.clients[0].message, /changed in the meantime/);
      assert.equal(await read(file), "{}");
      assert.ok(!(await readdir(home)).some(name => name.endsWith(".bak")));
    }
  });
});
