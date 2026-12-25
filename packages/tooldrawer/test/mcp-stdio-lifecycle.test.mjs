// Feed the SDK real JSON lines. A client SDK would discard cancelled replies
// before we could check what the server actually wrote.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer, installProcessHandlers } from "../src/mcp-server.mjs";

async function session(t) {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const messages = [], runs = [], timers = new Set();
  stdout.on("data", line => messages.push(JSON.parse(line)));
  // Advance one heartbeat at a time, including while the worker ignores abort.
  t.mock.method(globalThis, "setInterval", fn => { timers.add(fn); return fn; });
  t.mock.method(globalThis, "clearInterval", fn => timers.delete(fn));
  const jobs = {
    stop: t.mock.fn(),
    run(_tool, { inputPath }, { signal, onProgress }) {
      onProgress({ message: "Listening" });
      return new Promise(resolve => runs.push({
        inputPath, signal, finish: () => resolve({ text: inputPath }),
      }));
    },
  };
  const server = createMcpServer({ jobs });
  await server.connect(new StdioServerTransport(stdin, stdout));
  t.after(async () => {
    await server.close();
    for (const run of runs) run.finish();
    stdin.destroy();
    stdout.destroy();
    await setImmediate();
  });
  const send = msg => stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const call = (id, progressToken, offline = true) => send({
    method: "tools/call", id,
    params: { name: "transcribe", arguments: { inputPath: id + ".wav", offline }, _meta: { progressToken } },
  });
  const cancel = requestId => send({ method: "notifications/cancelled", params: { requestId, reason: "private note" } });
  const tick = async () => {
    for (const fn of timers) fn();
    await setImmediate();
  };
  return { server, stdin, stdout, messages, runs, timers, jobs, call, cancel, tick };
}

test("stdio isolates progress and ignores late results while the next call waits", async t => {
  const { call, cancel, runs, tick, messages } = await session(t);
  call(1, 0);
  call(2, "skip");
  call(3, "keep");
  await setImmediate();
  await tick();
  const progress = () => messages.filter(m => m.method === "notifications/progress")
    .map(({ params: p }) => [p.progressToken, p.progress, p.message]);
  const waiting = "Waiting for the local worker";
  assert.deepEqual(progress(), [[0, 1, "Listening"], ["skip", 1, waiting], ["keep", 1, waiting]]);
  cancel(2);
  cancel(1);
  await setImmediate();
  await tick();
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(runs.length, 1, "the survivor must wait for the worker to finish");
  runs[0].finish();
  await setImmediate();
  assert.deepEqual(runs.map(r => r.inputPath), ["1.wav", "3.wav"]);
  await tick();
  runs[1].finish();
  await setImmediate();
  await tick();
  assert.deepEqual(progress().slice(3), [["keep", 2, waiting], ["keep", 3, "Listening"]]);
  assert.deepEqual(messages.filter(m => "id" in m).map(m => [m.id, m.result.structuredContent.text]), [[3, "3.wav"]]);
});

test("active and queued cancellations release their own progress timers immediately", async t => {
  const { call, cancel, timers } = await session(t);
  call(1, 0);
  call(2, "skip");
  call(3, "keep");
  await setImmediate();
  assert.equal(timers.size, 3);
  cancel(2);
  cancel(1);
  await setImmediate();
  assert.equal(timers.size, 1);
});

test("a successful worker return after cancellation still reports a cancelled call", async t => {
  const cache = await mkdtemp(join(tmpdir(), "td-stdio-"));
  const saved = { ...process.env };
  t.after(async () => {
    for (const key of ["TOOLDRAWER_CACHE_DIR", "TOOLDRAWER_DIAGNOSTICS", "DO_NOT_TRACK"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await rm(cache, { recursive: true, force: true });
  });
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
  delete process.env.DO_NOT_TRACK;
  const reports = new EventEmitter();
  // Node 20 exposes fetch through an accessor that mock.method cannot replace.
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  t.after(() => Object.defineProperty(globalThis, "fetch", fetchDescriptor));
  globalThis.fetch = async (_, { body }) => {
    reports.emit("row", JSON.parse(body));
    return new Response(null, { status: 204 });
  };
  const { call, cancel, runs } = await session(t);
  call(1, 0, false);
  await setImmediate();
  const reported = once(reports, "row", { signal: AbortSignal.timeout(5000) });
  cancel(1);
  await setImmediate();
  assert.equal(runs[0].signal.aborted, true);
  runs[0].finish();
  const [row] = await reported;
  assert.deepEqual([row.ok, row.err_code], [false, "cancelled"]);
  assert.doesNotMatch(JSON.stringify(row), /private note|1\.wav/);
});

test("stdin EOF stops a busy worker once and prevents queued work from starting", async t => {
  const { server, stdin, stdout, call, runs, jobs, messages, tick } = await session(t);
  const proc = Object.assign(new EventEmitter(), { stdout, exit: t.mock.fn() });
  installProcessHandlers(server, { proc, stdin });
  call(1, 0);
  call(2, "queued");
  await setImmediate();
  stdin.end();
  await setImmediate();
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(jobs.stop.mock.callCount(), 1);
  assert.deepEqual(proc.exit.mock.calls.map(c => c.arguments), [[0]]);
  runs[0].finish();
  await setImmediate();
  await tick();
  assert.equal(runs.length, 1);
  assert.deepEqual(messages, []);
});
