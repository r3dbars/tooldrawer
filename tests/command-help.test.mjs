// --help is the first thing an agent types at a new command, so it must be free on every one. Each
// `node <file>` entry in package.json runs with --help while Node refuses writes and child processes
// and a preload refuses the network. An attempt fails the test, also when the command hides the
// error, whatever its exit code.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { scripts } = JSON.parse(readFileSync(root + "package.json", "utf8"));
const fileOf = name => scripts[name].match(/^node ((?:scripts|tests)\/\S+\.mjs)$/)?.[1];

const PRELOAD = "data:text/javascript," + encodeURIComponent(`
import cp from "node:child_process";
import net from "node:net";
import { subscribe } from "node:diagnostics_channel";
import { syncBuiltinESMExports } from "node:module";
const tried = what => console.error("TRIED " + what);
for (const kind of ["fs", "child", "worker"]) subscribe("node:permission-model:" + kind, m => tried(m.permission + " " + m.resource));
net.Socket.prototype.connect = () => { tried("the network"); throw Error("refused"); };
// Many commands read the commit while they load. That is free, so it must not end them early.
const { execFileSync } = cp;
cp.execFileSync = (file, args, ...rest) => file === "git" && args[0] === "rev-parse" ? "" : execFileSync(file, args, ...rest);
syncBuiltinESMExports();
`);

// How node <args> ended and what it tried to do.
const run = (args, env) => new Promise(done => execFile(process.execPath,
  ["--permission", "--allow-fs-read=*", "--allow-addons", "--import", PRELOAD, ...args],
  { cwd: root, env: { ...process.env, ...env }, timeout: 60000 },
  (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr: stderr.trim(),
    tried: error?.killed ? ["more than a minute"] : stderr.match(/(?<=^TRIED ).*/gm) ?? [] })));

// Six at a time.
async function each(list, check) {
  const queue = [...list];
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await check(queue.shift()); }));
}

test("--help on every command writes nothing, starts nothing and calls nobody", async () => {
  const hides = `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
    try { writeFileSync("x", "") } catch {} try { spawn("git", ["push"]) } catch {} await fetch("https://example.com/").catch(() => {});`;
  assert.deepEqual((await run(["--input-type=module", "-e", hides])).tried, ["FileSystemWrite x", "ChildProcess git", "the network"], "hidden errors are seen");

  // qa hands its flags to Playwright, which prints its own help.
  const names = Object.keys(scripts).filter(name => fileOf(name) && name !== "qa"), work = {};
  assert.ok(names.length > 50);
  await each(names, async name => {
    const { tried } = await run([fileOf(name), "--help"]);
    if (tried.length) work[name] = tried;
  });
  assert.deepEqual(work, {}, "Read the flags with scripts/args.mjs before any work.");
});

// Typed bare, these start agents, browsers, builds or large downloads, or say what they would start.
const REAL_WORK = ["agents:isolation", "agents:trial", "build:video-cli", "check", "faults", "loop:auto", "models",
  "package:plugin", "proof", "qa:required", "qa:voice", "qa:voice:loop", "score:candidate"];

test("commands that start real work print their usage and refuse a typo or a stray word", () => each(REAL_WORK, async name => {
  const help = await run([fileOf(name), "--help"]);
  assert.deepEqual([help.code, help.stdout.split("\n")[0].startsWith("Usage: npm run " + name)], [0, true], name);
  for (const [arg, reason] of [["--quik", /Unknown option '--quik'$/], ["quick", /Unexpected argument 'quick'[^\n]*$/]]) {
    const { code, stdout, stderr, tried } = await run([fileOf(name), arg]);
    assert.deepEqual([code, stdout, tried], [2, "", []], name + " " + arg);
    assert.match(stderr, reason);
  }
}));

// An unset shell variable arrives as an empty value. Read as no flag, --only "" would run everything.
test("an empty value, or 5m where seconds belong, is refused before any work", () => each([
  ["agents:trial", "--setups", "claude-local", "--only", ""], ["agents:trial", "--setups", "claude-local", "--sample", ""],
  ["loop:auto", "--run", "--agent-cmd", ""], ["faults", "--only", ""],
  ["agents:trial", "--setups", "claude-local", "--timeout", "5m"], ["agents:isolation", "--setups", "claude-local", "--timeout", "5m"]], async ([name, ...args]) => {
  const { code, stderr, tried } = await run([fileOf(name), ...args]), [flag, value] = args.slice(-2);
  assert.deepEqual([code, tried, stderr.split("\n").at(-1)],
    [2, [], flag + (value ? " must be a whole number above 0." : " is empty. Give it a value or leave it out.")], name);
}));

// Guides start these files directly. Read as the name of a run, --help would start up to 120 agent sessions.
test("--help where a run name belongs starts no agent", () => each([["installed-100", "--help"], ["organic", "codex", "--help"],
  ["spontaneous", "remote", "--help", "http://127.0.0.1:8787/mcp"]], async ([file, ...args]) => {
  const { code, stderr, tried } = await run([`scripts/agent-trials/${file}.mjs`, ...args]);
  assert.deepEqual([code, tried], [1, []], file);
  assert.match(stderr, /Error: Usage: /);
}));

test("a flag that npm kept for itself is named, but only for the command npm started", async () => {
  for (const [name, args, env, flag] of [["models", [], { npm_config_verify: "true" }, "verify"],
    ["loop:auto", ["--run"], { npm_config_max_budget_usd: "1" }, "max-budget-usd"],
    ["loop:auto", ["--run"], { npm_config_pr: "" }, "no-pr"], ["proof", [], { npm_config_list: "true" }, "list"],
    ["score:candidate", [], { npm_config_dry_run: "true" }, "dry-run"], ["loop:fix", ["some-finding"], { npm_config_pr: "" }, "no-pr"],
    ["loop:audit-traffic", [], { npm_config_dry_run: "true" }, "dry-run"], ["qa:fleet", [], { npm_config_dry_run: "true" }, "dry-run"]]) {
    const { code, stderr, tried } = await run([fileOf(name), ...args], { npm_lifecycle_event: name, ...env });
    assert.deepEqual([code, tried, stderr.split("\n").at(-1)],
      [2, [], `npm kept --${flag} for itself. Put -- before it: npm run ${name} -- --${flag}`]);
  }
  for (const env of [{ npm_lifecycle_event: "release", npm_config_verify: "true" }, { npm_lifecycle_event: "models", npm_config_cache: "/npm" }])
    assert.equal((await run([fileOf("models"), "--help"], env)).code, 0);
});

test("isMain() knows the file that was started through a symlink and on an older Node, and not one that was imported", t => {
  const dir = mkdtempSync(join(tmpdir(), "td-main-"));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, "real.mjs"), `import { isMain } from ${JSON.stringify(new URL("../scripts/args.mjs", import.meta.url).href)};
    console.log(isMain(import.meta), isMain({ url: import.meta.url }));`);
  writeFileSync(join(dir, "other.mjs"), 'import "./real.mjs";');
  symlinkSync("real.mjs", join(dir, "link.mjs"));
  const says = file => execFileSync(process.execPath, [join(dir, file)], { encoding: "utf8" }).trim();
  assert.deepEqual(["real.mjs", "link.mjs", "other.mjs"].map(says), ["true true", "true true", "false false"]);
});
