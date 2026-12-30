import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createJobs } from "../src/core/jobs.mjs";

test("a queued job gets a new worker when exit precedes IPC disconnect", async t => {
  const fork = t.mock.method(childProcess, "fork", () => Object.assign(new EventEmitter(), {
    connected: true, exitCode: null, signalCode: null,
    ref() {}, unref() {}, channel: { ref() {}, unref() {} },
    send({ options }) {
      if (options.inputPath === "next.wav") {
        this.emit("message", { result: { text: "The ferry leaves at noon." }, notes: { row: {} } });
      }
    },
    disconnect() { this.connected = false; this.emit("exit", 0, null); },
    kill() { this.emit("exit", 0, null); },
  }));
  syncBuiltinESMExports();
  t.after(() => { fork.mock.restore(); syncBuiltinESMExports(); });

  const jobs = createJobs();
  t.after(jobs.stop);
  const transcribe = inputPath => jobs.run("transcribe", { inputPath, offline: true });
  for (const [exitCode, signalCode] of [[23, null], [null, "SIGKILL"]]) {
    const first = transcribe("interview.wav");
    const queued = first.catch(() => transcribe("next.wav"));
    const worker = fork.mock.calls.at(-1).result;
    Object.assign(worker, { exitCode, signalCode });
    worker.send = () => assert.fail("sent the queued job to the exited worker");
    worker.emit("exit", exitCode, signalCode);
    await assert.rejects(first, { errCode: "worker_crashed" });
    assert.equal((await queued).text, "The ferry leaves at noon.");
  }
  assert.equal(fork.mock.callCount(), 3, "reuse the healthy replacement until it exits");
});

function session(t) {
  const mock = new URL("./fixtures/stdio-worker.mjs", import.meta.url);
  const server = new URL("../src/mcp-server.mjs", import.meta.url);
  const child = spawn(process.execPath, ["--import", mock.href, "-e",
    `import(${JSON.stringify(server.href)}).then(m => m.startMcpServer({ discoveryMode: "direct" }))`],
    { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  });
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const call = (id, inputPath, progressToken) => send({
    id, method: "tools/call", params: {
      name: "transcribe", arguments: { inputPath, offline: true }, _meta: { progressToken },
    },
  });
  const cancel = requestId => send({ method: "notifications/cancelled", params: { requestId } });
  const next = async () => JSON.parse((await lines.next()).value);
  const stop = async () => {
    child.stdin.end();
    assert.deepEqual(await exited, [0, null]);
  };
  return { call, cancel, next, stop };
}

test("a cancelled worker callback cannot overwrite the next progress message", { timeout: 12000 }, async t => {
  const { call, cancel, next, stop } = session(t);
  call(7, "first.wav", 0);
  call("7", "skip.wav", "skip");
  call(9, "second.wav", "keep");
  const initial = new Map();
  while (initial.size < 3) {
    const { params } = await next();
    initial.set(params.progressToken, params.message);
  }
  assert.equal(initial.get(0), "First");
  cancel("7");
  cancel(7);
  let sawSecond = false;
  for (;;) {
    const message = await next();
    if ("id" in message) {
      assert.equal(message.id, 9);
      assert.equal(message.result.structuredContent.text, "Finished");
      break;
    }
    assert.equal(message.params.progressToken, "keep");
    assert.equal(message.params.message, "Second");
    sawSecond = true;
  }
  assert.ok(sawSecond);
  await stop();
});

test("EOF reaps a worker blocked in synchronous work", {
  timeout: 12000,
  skip: process.platform === "win32" && "Needs POSIX SIGTERM and SIGKILL semantics. Run on macOS or Linux.",
}, async t => {
  const { call, next, stop } = session(t);
  call(1, "blocked.wav", "busy");
  const pid = Number((await next()).params.message);
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  process.kill(pid, 0);
  await stop();
  try {
    process.kill(pid, 0);
  } catch (err) {
    assert.equal(err.code, "ESRCH");
    return;
  }
  process.kill(pid, "SIGKILL");
  assert.fail("The blocked worker outlived its server");
});
