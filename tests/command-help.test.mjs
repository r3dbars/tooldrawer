// --help is the first thing an agent types at a new script, so it must be free on every one and say
// how to run it. Each script runs with --help while Node refuses writes and child processes and a
// preload refuses the network. An attempt fails the test, also when the script hides the error,
// whatever its exit code.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { scripts } = JSON.parse(readFileSync(root + "package.json", "utf8"));
const fileOf = name => scripts[name].match(/^node ((?:scripts|tests)\/\S+\.mjs)$/)?.[1];

// Every script: it asks isMain(), or it exports nothing. These are parts, started or loaded by another one.
const PARTS = ["scripts/faults/cli.mjs", "scripts/faults/page.mjs", "scripts/fleet/worker.mjs", "scripts/proof/child.mjs",
  "scripts/qa/capture-local-events.mjs", "scripts/test-end.mjs", "tests/fixtures/loop/memorizing-agent.mjs",
  "tests/local-package/no-network.mjs"];
const FILES = execFileSync("git", ["ls-files", "scripts", "tests"], { cwd: root, encoding: "utf8" }).split("\n").filter(file => {
  if (!file.endsWith(".mjs") || /\.(?:test|spec|config)\.mjs$/.test(file) || PARTS.includes(file) || !existsSync(root + file)) return false;
  const text = readFileSync(root + file, "utf8");
  return /^if \(isMain\(import\.meta\)\)/m.test(text) || !/^export /m.test(text);
});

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

test("--help on every script says how to run it, writes nothing, starts nothing and calls nobody", async () => {
  const hides = `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
    try { writeFileSync("x", "") } catch {} try { spawn("git", ["push"]) } catch {} await fetch("https://example.com/").catch(() => {});`;
  assert.deepEqual((await run(["--input-type=module", "-e", hides])).tried, ["FileSystemWrite x", "ChildProcess git", "the network"], "hidden errors are seen");

  const bad = {};
  assert.ok(FILES.length > 120);
  await each(FILES, async file => {
    const { tried, stdout, stderr } = await run([file, "--help"]);
    if (tried.length) bad[file] = tried;
    else if (/^Node\.js v/m.test(stderr) || !/npm run |node \S+\.mjs/.test(stdout + stderr)) bad[file] = "no usage: " + stderr.split("\n").at(-1);
  });
  assert.deepEqual(bad, {}, "Read the flags with scripts/args.mjs before any work.");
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

// Read as the name of a run, a mistyped flag would start up to 120 agent sessions.
test("a flag where a run name belongs starts no agent", () => each([["installed-100", "--halp"], ["organic", "codex", "--halp"],
  ["spontaneous", "remote", "--halp", "http://127.0.0.1:8787/mcp"]], async ([file, ...args]) => {
  const { code, stderr, tried } = await run([`scripts/agent-trials/${file}.mjs`, ...args]);
  assert.deepEqual([code, tried, stderr.split("\n").at(-1).startsWith("Name ")], [2, [], true], file);
}));

// `npm run x --dry-run` without -- starts x without the flag, so the dry run would be a real one.
test("every command refuses a flag that npm kept for itself", async () => {
  const kept = (flag, name, args = [], env = { ["npm_config_" + flag.replace(/^no-/, "").replaceAll("-", "_")]: "true" }) =>
    run([fileOf(name), ...args], { npm_lifecycle_event: name, ...env });
  const guarded = [];
  // The voice loop takes no flag. Its usage names those of qa:voice, as two others name --cache of models.
  await each(Object.keys(scripts).filter(name => fileOf(name) && name !== "qa:voice:loop"), async name => {
    const help = await run([fileOf(name), "--help"]);
    assert.equal(help.code, 0, name + " --help");
    const flag = help.stdout.match(/(?<=--)[a-z][a-z-]*/g)?.find(word => !["silent", "cache"].includes(word));
    if (!flag) return;
    guarded.push(name);
    const { code, stderr, tried } = await kept(flag, name);
    assert.deepEqual([code, tried, stderr.split("\n").at(-1)],
      [2, [], `npm kept --${flag} for itself. Put -- before it: npm run ${name} -- --${flag}`], name);
  });
  assert.ok(guarded.length > 45, guarded.length + " commands take a flag");

  // --no-pr turns npm's own setting off, and a flag may follow one that did arrive.
  assert.match((await kept("no-pr", "loop:auto", ["--run"], { npm_config_pr: "" })).stderr, /npm kept --no-pr for itself/);
  // Only the command npm started looks, and npm's own two folders are no flags.
  for (const env of [{ npm_lifecycle_event: "release", npm_config_verify: "true" }, { npm_config_cache: "/npm", npm_config_prefix: "/npm" }])
    assert.equal((await kept("", "models", ["--help"], env)).code, 0);
});

test("a command that starts another one leaves that one's --help alone", () => {
  const { status, stdout } = spawnSync(process.execPath, [fileOf("loop:slot"), "run", "--owner", "test", "--", process.execPath, "-p", "process.argv.length", "--help"],
    { cwd: root, encoding: "utf8", env: { ...process.env, TOOLDRAWER_LOOP_HOME: mkdtempSync(join(tmpdir(), "td-slot-")) } });
  assert.deepEqual([status, stdout.startsWith("Usage: npm run loop:slot")], [0, false]);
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
