// Only use local receivers, even when deliberately removing containment.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const launcher = "scripts/qa/local-only.mjs";
const canExec = process.platform === "darwin" && typeof process.execve === "function";
const mac = { skip: canExec && existsSync("/usr/bin/sandbox-exec") ? false : "needs macOS sandbox-exec and Node with process.execve" };
const command = ["--", process.execPath, "-e", 'console.log("COMMAND RAN")'];

async function run(args, { setup, file = launcher, env } = {}) {
  const before = setup ? ["--import", "data:text/javascript," + encodeURIComponent(setup)] : [];
  const options = { timeout: 15000, env: { ...process.env, ...env } };
  delete options.env.NODE_TEST_CONTEXT;
  try {
    return { code: 0, ...await promisify(execFile)(process.execPath, [...before, file, ...args], options) };
  } catch (error) {
    if (error.killed || typeof error.code !== "number") throw error;
    return error;
  }
}

function stopped(result, reason) {
  assert.notEqual(result.code, 0);
  assert.doesNotMatch(result.stdout, /COMMAND RAN/);
  assert.doesNotMatch(result.stderr, /Starting QA/);
  assert.match(result.stderr, reason);
}

test("help, bad ports and malformed commands never start QA", async () => {
  const help = await run(["--help", ...command]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node scripts\/qa\/local-only/);
  assert.doesNotMatch(help.stdout, /COMMAND RAN/);
  for (const bad of ["0", "80", "65536", "*", "59100)", "59100.0"])
    stopped(await run(["--port", bad, ...command]), /Expected a TCP port/);
  for (const args of [[], ["--"], ["--ports", "59100", ...command], ["--", "KEY=value", ...command.slice(1)]])
    stopped(await run(args), /Expected -- and a command/);
});

test("unsupported platforms and missing sandbox-exec fail closed", async () => {
  stopped(await run(command, { setup: 'Object.defineProperty(process, "platform", {value:"linux"});' }), /Requires macOS/);
  if (canExec)
    stopped(await run(command, { setup: replaceSandbox('return spawn("/missing/sandbox-exec", args, options);') }), /ENOENT/);
});

test("missing process.execve stops the command before sandbox launch", async () => {
  const setup = `
    Object.defineProperty(process, "platform", { value: "darwin" });
    Object.defineProperty(process, "execve", { value: undefined });
  `;
  stopped(await run(command, { setup }), /Requires macOS sandbox-exec and Node with process\.execve/);
});

// Inject faults into the launcher process only. The real launcher has no
// environment switch or command option for replacing the sandbox or profile.
function replaceSandbox(change) {
  return `
    import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const { spawn } = cp;
    cp.spawn = (file, args, options) => {
      ${change}
      return spawn(file, args, options);
    };
    syncBuiltinESMExports();
  `;
}

test("a permissive profile or UDP exemption fails before the command", mac, async () => {
  for (const [policy, reason] of [
    ["(version 1)(allow default)", /TCP containment failed/],
    ['(version 1)(allow default)(deny network-outbound (remote tcp "*:*"))', /UDP containment failed/],
  ]) {
    stopped(await run(command, { setup: replaceSandbox(`args[1] = ${JSON.stringify(policy)};`) }), reason);
  }
});

test("an absent or empty Node preload stops QA even with a working sandbox", mac, async t => {
  const dir = mkdtempSync(join(tmpdir(), "local only "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "qa"));
  const file = join(dir, "qa/local-only.mjs");
  copyFileSync(launcher, file);
  copyFileSync("scripts/args.mjs", join(dir, "args.mjs"));
  stopped(await run(command, { file }), /Node preload check failed/);
  writeFileSync(join(dir, "qa/local-only-preload.mjs"), "");
  stopped(await run(command, { file }), /Node preload check failed/);
});

async function receiver(t, redirect) {
  const received = [];
  const server = createServer((req, res) => {
    received.push(req.method);
    if (req.url === "/redirect") res.writeHead(307, { location: "http://127.0.0.1:" + redirect });
    res.end("accepted");
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { port: String(server.address().port), received };
}

test("only named receivers get requests, including from a descendant without Node hooks", mac, async t => {
  const denied = await receiver(t), allowed = await receiver(t, denied.port), other = await receiver(t);
  const result = await run(["--port", allowed.port, "--port", other.port, "--", process.execPath, "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { spawnSync } from "node:child_process";
    import net from "node:net";
    import dns from "node:dns";
    assert.equal(process.env.QA_PORT, "${allowed.port}");
    assert.equal(process.env.HTTPS_PROXY, undefined);
    assert.equal(process.env.http_proxy, undefined);
    const blocked = { code: "LOCAL_ONLY" };
    const target = "http://127.0.0.1:${denied.port}/";
    await assert.rejects(fetch(new Request(target, { method: "POST" })), blocked);
    await assert.rejects(fetch("http://127.0.0.1:${allowed.port}/redirect", { method: "POST" }),
      error => error.cause?.code === "LOCAL_ONLY" || error.cause?.code === "EPERM");
    assert.throws(() => net.connect(${denied.port}, "127.0.0.1"), blocked);
    assert.throws(() => dns.lookup("127.0.0.2", () => {}), blocked);
    assert.throws(() => net.createServer().listen(${allowed.port}, "0.0.0.0"), blocked);
    assert.equal(await (await fetch("http://localhost:${allowed.port}/")).text(), "accepted");
    assert.equal(await (await fetch("http://127.0.0.1:${other.port}/")).text(), "accepted");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", \`
      import assert from "node:assert/strict";
      assert.equal(await (await fetch("http://127.0.0.1:${allowed.port}/")).text(), "accepted");
      await assert.rejects(fetch("http://127.0.0.1:${denied.port}/"), error => error.cause?.code === "EPERM");
    \`], { env: {}, encoding: "utf8", timeout: 5000 });
    assert.equal(child.status, 0, child.stderr);
  `], { env: { HTTPS_PROXY: "http://127.0.0.1:" + denied.port, http_proxy: "http://127.0.0.1:" + denied.port } });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(allowed.received, ["POST", "GET", "GET"]);
  assert.deepEqual(other.received, ["GET"]);
  assert.deepEqual(denied.received, []);
});

test("QA_PORT alone grants nothing and a command's exit code survives", mac, async t => {
  const denied = await receiver(t);
  const result = await run(["--", process.execPath, "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    await assert.rejects(fetch("http://127.0.0.1:" + process.env.QA_PORT), { code: "LOCAL_ONLY" });
    process.exitCode = 37;
  `], { env: { QA_PORT: denied.port } });
  assert.equal(result.code, 37, result.stderr);
  assert.deepEqual(denied.received, []);
});

test("offline search and speech still produce real MCP events in the in-memory sinks", mac, async () => {
  const result = await run(["--", process.execPath, "--test", "--test-reporter=tap", "tests/voice-mcp-path.test.mjs"]);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /# pass [1-9]/);
  assert.match(result.stdout, /# skipped 0/);
});
